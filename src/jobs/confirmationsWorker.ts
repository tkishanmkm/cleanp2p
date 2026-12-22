import { safeErrorLabel } from '@/lib/security/safe-log';
import { getRpcUrlForNetwork } from '@/lib/blockchain/rpc-url';
import { isPositiveDecimalAmount } from '@/lib/security/bounded-amount';
import { resolveWorkerFeatureFlags } from '@/jobs/worker-config';
import { supabaseService as serviceRoleClient } from '@/lib/supabase/service-role';
import { randomUUID } from 'node:crypto';
import { ethers } from 'ethers';
import { normalizeDepositNetwork } from '@/lib/hd-derivation-engine';
import { CANONICAL_USDT_CONTRACTS } from '@/jobs/depositIngestion';
import { verifyUtxoDepositOutput } from '@/lib/blockchain/verify-utxo-deposit';
import { verifyEvmDepositEvidence } from '@/lib/blockchain/verify-evm-deposit';
import { verifyTronTransferEvent } from '@/lib/blockchain/verify-tron-deposit';
import { getConfiguredTronApiKey, TRON_CONFIG } from '@/lib/blockchain/tron';
import { withProviderTimeout } from '@/lib/blockchain/provider-timeout.mjs';
import { screenOnchainOperation } from '@/lib/compliance/onchain-kyt-screening';

// Initialize Supabase admin client with service role key
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

// This worker mutates financial state and must never fall back to an anon key or placeholder.
// No anon-key or placeholder fallback is permitted for balance-credit workers.
const supabaseAdmin = supabaseUrl && supabaseKey ? serviceRoleClient : null;

const REQUIRED_DEPOSIT_CONFIRMATIONS: Readonly<Record<string, number>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, number>, {
    BTC: 3,
    LTC: 6,
    ETH: 12,
    ERC20: 12,
    BEP20: 15,
    TRC20: 19,
  }),
);

function getRequiredDepositConfirmations(network: string): number | null {
  return Object.prototype.hasOwnProperty.call(REQUIRED_DEPOSIT_CONFIRMATIONS, network)
    ? REQUIRED_DEPOSIT_CONFIRMATIONS[network]
    : null;
}


export interface ConfirmationWorkerResult {
  totalScanned: number;
  confirmedCount: number;
  pendingCount: number;
  failedCount: number;
  details: Array<{
    depositId: string;
    txHash: string;
    network: string;
    previousConfirmations: number;
    newConfirmations: number;
    requiredConfirmations: number;
    status: string;
    error?: string;
  }>;
}



/**
 * Polls on-chain confirmation count for a given transaction hash and network
 */
async function fetchOnChainConfirmations(
  txHash: string,
  network: string,
  destinationAddress?: string,
  outputIndex = 0,
  expectedAmount?: string | number
): Promise<{ confirmations: number; blockNumber?: number; blockHash: string; fromAddress?: string; fromAddresses?: string[] } | null> {
  const norm = normalizeDepositNetwork(network);

  // Handle Tron TRC-20
  if (norm === 'TRC20') {
    try {
      const tronHost = TRON_CONFIG.fullHost.replace(/\/$/, '');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const tronApiKey = await getConfiguredTronApiKey();
      if (tronApiKey) {
        headers['TRON-PRO-API-KEY'] = tronApiKey;
      }

      const res = await fetch(`${tronHost}/wallet/gettransactioninfobyid`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ value: txHash }),
        signal: AbortSignal.timeout(8000),
        cache: 'no-store',
      });

      if (!res.ok) return null;
      const data = await res.json();

      if (!data || typeof data.id !== 'string' || data.id.toLowerCase() !== txHash.toLowerCase() ||
          !Number.isSafeInteger(data.blockNumber) || data.blockNumber <= 0 ||
          data.receipt?.result !== 'SUCCESS') {
        return null;
      }

      // A full-node receipt is not finality proof. Require the transaction to be
      // present in the Solidity-node block at the reported height (solidified view).
      const solidifiedBlockRes = await fetch(`${tronHost}/walletsolidity/getblockbynum`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ num: data.blockNumber }),
        signal: AbortSignal.timeout(8000),
        cache: 'no-store',
      });
      if (!solidifiedBlockRes.ok) return null;
      const solidifiedBlock = await solidifiedBlockRes.json();
      const solidifiedTransactions = Array.isArray(solidifiedBlock?.transactions)
        ? solidifiedBlock.transactions
        : [];
      if (
        solidifiedBlock?.block_header?.raw_data?.number !== data.blockNumber ||
        typeof solidifiedBlock?.blockID !== 'string' ||
        !/^[a-fA-F0-9]{64}$/.test(solidifiedBlock.blockID) ||
        !solidifiedTransactions.some((item: any) =>
          typeof item?.txID === 'string' && item.txID.toLowerCase() === txHash.toLowerCase()
        )
      ) {
        return null;
      }

      // Count only solidified blocks, never the potentially unconfirmed full-node tip.
      const nowRes = await fetch(`${tronHost}/walletsolidity/getnowblock`, {
        method: 'POST',
        headers,
        signal: AbortSignal.timeout(8000),
        cache: 'no-store',
      });
      if (!nowRes.ok) return null;
      const nowData = await nowRes.json();
      const currentBlock = nowData?.block_header?.raw_data?.number;

      if (!Number.isSafeInteger(currentBlock) || !Number.isSafeInteger(data.blockNumber) ||
          currentBlock < data.blockNumber || data.blockNumber <= 0) {
        return null;
      }

      // A successful TRON receipt is not enough: verify the exact canonical USDT
      // Transfer event, destination, raw amount, event index and block before credit.
      if (!destinationAddress || !isPositiveDecimalAmount(expectedAmount)) {
        return null;
      }
      const tokenContract = CANONICAL_USDT_CONTRACTS['TRC20'];
      const eventsRes = await fetch(
        `${tronHost}/v1/transactions/${encodeURIComponent(txHash)}/events?only_confirmed=true&limit=200`,
        { headers, signal: AbortSignal.timeout(8000), cache: 'no-store' }
      );
      if (!eventsRes.ok || !tokenContract) return null;
      const events = await eventsRes.json();
      const verifiedEvent = verifyTronTransferEvent({
        txHash,
        destinationAddress,
        expectedAmount,
        outputIndex,
        tokenContract,
        blockNumber: data.blockNumber,
        events,
      });
      if (!verifiedEvent) return null;

      const confs = currentBlock - data.blockNumber + 1;
      return {
        confirmations: confs,
        blockNumber: data.blockNumber,
        blockHash: solidifiedBlock.blockID,
        fromAddress: verifiedEvent.fromAddress,
        fromAddresses: verifiedEvent.fromAddress ? [verifiedEvent.fromAddress] : [],
      };
    } catch (tronErr) {
      console.warn('[Confirmations Worker] TRON provider query failed; deposit confirmation deferred.', { network: norm });
      return null;
    }
  }

  // UTXO confirmation counts must come from the actual tip height, and the exact
  // output address/value must match the pending deposit record before credit is attempted.
  if (norm === 'BTC' || norm === 'LTC') {
    try {
      const expected = expectedAmount;
      if (!destinationAddress || !isPositiveDecimalAmount(expected)) return null;
      const verified = await verifyUtxoDepositOutput(
        norm,
        txHash,
        destinationAddress,
        outputIndex
      );
      if (!verified) return null;
      let expectedUnits: bigint;
      let verifiedUnits: bigint;
      try {
        expectedUnits = ethers.parseUnits(String(expected).trim(), 8);
        verifiedUnits = ethers.parseUnits(verified.amount, 8);
      } catch {
        return null;
      }
      if (expectedUnits <= 0n || verifiedUnits !== expectedUnits) return null;
      return {
        confirmations: verified.confirmations,
        blockNumber: verified.blockHeight ?? undefined,
        blockHash: verified.blockHash,
        fromAddresses: verified.fromAddresses,
      };
    } catch (utxoErr) {
      console.warn('[Confirmations Worker] UTXO provider verification failed; deposit confirmation deferred.', { network: norm });
      return null;
    }
  }

  // Only supported EVM asset networks reach the EVM provider. Unknown networks
  // must not trigger even a read against the default Ethereum RPC.
  if (norm !== 'ETH' && norm !== 'ERC20' && norm !== 'BEP20') return null;

  // Bound all RPC work and destroy the transport on timeout so the caller can
  // release the row lease and let a later dispatch retry safely.
  try {
    const rpcUrl = getRpcUrlForNetwork(norm);
    const provider = new ethers.JsonRpcProvider(rpcUrl);
    try {
      const [receipt, transaction, currentBlock, providerNetwork] = await withProviderTimeout(
        Promise.all([
          provider.getTransactionReceipt(txHash),
          provider.getTransaction(txHash),
          provider.getBlockNumber(),
          provider.getNetwork(),
        ]),
        20000,
      );

      const expectedChainId = norm === 'BEP20' ? 56n : 1n;
      if (providerNetwork.chainId !== expectedChainId) {
        console.error('[Confirmations Worker] Refusing EVM deposit verification: RPC chain ID mismatch for ' + norm + '.');
        return null;
      }
      const tokenContract = CANONICAL_USDT_CONTRACTS[norm] || null;
      // Require the active canonical block hash to match receipt and transaction.
      const canonicalBlock = receipt && Number.isSafeInteger(receipt.blockNumber) && receipt.blockNumber > 0
        ? await withProviderTimeout(provider.getBlock(receipt.blockNumber), 10000)
        : null;
      return verifyEvmDepositEvidence({
        network: norm,
        chainId: providerNetwork.chainId,
        txHash,
        destinationAddress: destinationAddress || '',
        expectedAmount: expectedAmount ?? '',
        outputIndex,
        tokenContract,
        transaction,
        receipt,
        currentBlock,
        canonicalBlockHash: typeof canonicalBlock?.hash === 'string' ? canonicalBlock.hash : null,
      });
    } finally {
      provider.destroy();
    }
  } catch (err: any) {
    console.warn('[Confirmations Worker] EVM provider check failed or timed out; deposit confirmation deferred.', { network });
    return null;
  }
}

/**
 * Main worker logic: Polling and ingestion processor for pending deposits via canonical process_deposit_atomic RPC
 */
async function executeConfirmationsWorker(): Promise<ConfirmationWorkerResult> {
  const result: ConfirmationWorkerResult = {
    totalScanned: 0,
    confirmedCount: 0,
    pendingCount: 0,
    failedCount: 0,
    details: [],
  };

  try {
    if (!resolveWorkerFeatureFlags(process.env).depositConfirmations) {
      console.warn('[Confirmations Worker] Disabled; explicit enable and deposit-credit approval are both required.');
      result.failedCount = 1;
      return result;
    }

    if (!supabaseAdmin) {
      console.error('[Confirmations Worker] Missing Supabase URL or service-role key; refusing to run financial writes.');
      result.failedCount = 1;
      return result;
    }

    // Claim a bounded batch in Postgres before contacting any blockchain provider.
    // SKIP LOCKED + an owner token prevents separate worker processes from verifying
    // and crediting the same pending row concurrently.
    const workerLeaseToken = randomUUID();
    const { data: pendingDeposits, error: claimError } = await supabaseAdmin.rpc(
      'claim_pending_deposit_confirmations',
      {
        p_owner_token: workerLeaseToken,
        p_limit: 10,
        p_lease_seconds: 300,
      }
    );
    if (claimError) {
      console.error('[Confirmations Worker] Could not claim pending deposits.', { errorCode: safeErrorLabel(claimError) });
      result.failedCount++;
      return result;
    }
    if (!Array.isArray(pendingDeposits) || pendingDeposits.length === 0) return result;

    const releaseDepositClaim = async (depositId: string): Promise<void> => {
      const { error } = await supabaseAdmin.rpc('release_pending_deposit_confirmation_claim', {
        p_deposit_id: depositId,
        p_owner_token: workerLeaseToken,
      });
      if (error) {
        console.error('[Confirmations Worker] Could not release a deposit lease:', {
          depositId,
          code: error.code || null,
        });
      }
    };

    result.totalScanned = pendingDeposits.length;

    // 2. Iterate only rows claimed by this worker process. Every path releases
    // an unconsumed lease; successful DB crediting finalizes the lease atomically.
    for (const deposit of pendingDeposits) {
      const normNet = normalizeDepositNetwork(deposit.network);
      const prevConfs = deposit.confirmations || 0;
      const requiredConfs = getRequiredDepositConfirmations(normNet);
      if (requiredConfs === null || deposit.required_confirmations !== requiredConfs) {
        result.failedCount++;
        result.details.push({
          depositId: deposit.id,
          txHash: deposit.tx_hash,
          network: normNet,
          previousConfirmations: prevConfs,
          newConfirmations: 0,
          requiredConfirmations: requiredConfs ?? 0,
          status: 'ERROR',
          error: requiredConfs === null
            ? 'Unsupported deposit network; refusing credit.'
            : `Stored confirmation threshold mismatch: expected ${requiredConfs}, found ${deposit.required_confirmations}. Reconciliation required; no credit attempted.`,
        });
        await releaseDepositClaim(deposit.id);
        continue;
      }
      const destinationAddress = deposit.to_address || deposit.address;
      const assetSymbol = (deposit.asset_symbol || 'USDT').toUpperCase().trim();
      // Native ETH is verified as a transaction, so its canonical index is zero.
      // Token transfers and UTXO deposits must carry the exact persisted event/output index;
      // never guess zero when the index is absent.
      const outputIndex = normNet === 'ETH' && assetSymbol === 'ETH'
        ? 0
        : (deposit.output_index ?? deposit.log_index ?? -1);
      const tokenContract = CANONICAL_USDT_CONTRACTS[normNet] || null;

      if (!Number.isSafeInteger(outputIndex) || outputIndex < 0) {
        result.pendingCount++;
        result.details.push({
          depositId: deposit.id,
          txHash: deposit.tx_hash,
          network: normNet,
          previousConfirmations: prevConfs,
          newConfirmations: 0,
          requiredConfirmations: requiredConfs,
          status: 'PENDING',
          error: 'Missing or invalid persisted transaction output/event index; no credit attempted.',
        });
        await releaseDepositClaim(deposit.id);
        continue;
      }

      try {
        const onChainData = await fetchOnChainConfirmations(
          deposit.tx_hash,
          normNet,
          destinationAddress,
          outputIndex,
          deposit.amount
        );

        // Never use stale DB confirmations when the chain provider is unavailable or
        // the transaction/output cannot be independently verified. In particular, do
        // not call the crediting RPC with previously stored confirmations.
        if (!onChainData) {
          result.pendingCount++;
          result.details.push({
            depositId: deposit.id,
            txHash: deposit.tx_hash,
            network: normNet,
            previousConfirmations: prevConfs,
            newConfirmations: 0,
            requiredConfirmations: requiredConfs,
            status: 'PENDING',
            error: 'Independent on-chain verification unavailable or mismatched; no credit attempted.',
          });
          continue;
        }

        const currentConfirmations = onChainData.confirmations;
        const blockNumber = onChainData.blockNumber ?? null;
        const blockHash = onChainData.blockHash;
        const fromAddress = onChainData.fromAddress ?? null;

        // The canonical credit RPC derives its effective confirmation count from this
        // submitted value. Keep the worker-side threshold gate as an independent guard:
        // the RPC is never called until current chain evidence meets the network threshold.
        if (currentConfirmations < requiredConfs) {
          result.pendingCount++;
          result.details.push({
            depositId: deposit.id,
            txHash: deposit.tx_hash,
            network: normNet,
            previousConfirmations: prevConfs,
            newConfirmations: currentConfirmations,
            requiredConfirmations: requiredConfs,
            status: 'PENDING',
            error: 'Verified chain confirmations are below threshold; credit RPC not called.',
          });
          continue;
        }

        // Screen every source wallet after independently verifying the exact
        // confirmed chain output/event, but before the atomic financial credit RPC.
        // BTC can have multiple input wallets; all must be scored in one bounded batch.
        const sourceAddresses = Array.from(new Set(
          (onChainData.fromAddresses?.length
            ? onChainData.fromAddresses
            : fromAddress ? [fromAddress] : [])
            .filter((value): value is string => typeof value === 'string')
            .map((value) => value.trim())
            .filter(Boolean),
        ));
        const transactionParticipants = Array.from(new Set([
          ...sourceAddresses,
          ...(typeof destinationAddress === 'string' ? [destinationAddress.trim()] : []),
        ].filter(Boolean)));
        if (
          sourceAddresses.length === 0 ||
          transactionParticipants.length < 2 ||
          transactionParticipants.length > 100
        ) {
          result.pendingCount++;
          result.details.push({
            depositId: deposit.id,
            txHash: deposit.tx_hash,
            network: normNet,
            previousConfirmations: prevConfs,
            newConfirmations: currentConfirmations,
            requiredConfirmations: requiredConfs,
            status: 'KYT_UNAVAILABLE',
            error: 'Verified source wallet evidence is missing or exceeds the provider batch limit; no credit attempted.',
          });
          await releaseDepositClaim(deposit.id);
          continue;
        }

        const { data: previousKyt, error: previousKytError } = await supabaseAdmin
          .from('onchain_kyt_screenings')
          .select('counterparty_addresses, tx_hash, network_code, asset_code, decision, canonical_outcome, block_hash, expires_at, evaluated_at, transaction_screening_reference, transaction_decision, transaction_block_number, transaction_focus_address')
          .eq('operation_type', 'deposit')
          .eq('operation_id', deposit.id)
          .order('evaluated_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (previousKytError) {
          result.failedCount++;
          result.details.push({
            depositId: deposit.id,
            txHash: deposit.tx_hash,
            network: normNet,
            previousConfirmations: prevConfs,
            newConfirmations: currentConfirmations,
            requiredConfirmations: requiredConfs,
            status: 'KYT_AUDIT_UNAVAILABLE',
            error: 'Could not read the prior KYT audit record; no credit attempted.',
          });
          await releaseDepositClaim(deposit.id);
          continue;
        }

        const sortedSources = [...sourceAddresses].sort();
        const previousSources = Array.isArray(previousKyt?.counterparty_addresses)
          ? previousKyt.counterparty_addresses.filter((value: unknown): value is string => typeof value === 'string').sort()
          : [];
        const sameScreeningIdentity = previousKyt &&
          String(previousKyt.tx_hash || '').toLowerCase() === String(deposit.tx_hash || '').toLowerCase() &&
          String(previousKyt.network_code || '').toUpperCase() === normNet &&
          String(previousKyt.asset_code || '').toUpperCase() === assetSymbol &&
          JSON.stringify(previousSources) === JSON.stringify(sortedSources);
        const previousEvaluatedAt = previousKyt?.evaluated_at ? Date.parse(previousKyt.evaluated_at) : Number.NaN;
        const previousAgeMs = Number.isFinite(previousEvaluatedAt) ? Date.now() - previousEvaluatedAt : Number.POSITIVE_INFINITY;

        if (sameScreeningIdentity && ['REJECTED', 'MANUAL_REVIEW'].includes(String(previousKyt.decision))) {
          result.pendingCount++;
          result.details.push({
            depositId: deposit.id,
            txHash: deposit.tx_hash,
            network: normNet,
            previousConfirmations: prevConfs,
            newConfirmations: currentConfirmations,
            requiredConfirmations: requiredConfs,
            status: 'KYT_HOLD',
            error: 'Existing KYT decision requires compliance review; no credit attempted.',
          });
          await releaseDepositClaim(deposit.id);
          continue;
        }

        const sameBlockHash = Boolean(
          !previousKyt?.block_hash ||
          !blockHash ||
          String(previousKyt.block_hash).toLowerCase() === String(blockHash).toLowerCase(),
        );
        const notExpired = Boolean(
          !previousKyt?.expires_at ||
          Date.parse(String(previousKyt.expires_at)) > Date.now(),
        );
        const canonicalOk = Boolean(
          !previousKyt?.canonical_outcome ||
          previousKyt.canonical_outcome === 'APPROVED',
        );
        const sameTransactionScreening = Boolean(
          previousKyt &&
          typeof previousKyt.transaction_screening_reference === 'string' &&
          previousKyt.transaction_screening_reference.length > 0 &&
          previousKyt.transaction_decision === 'allow' &&
          Number(previousKyt.transaction_block_number) === blockNumber &&
          String(previousKyt.transaction_focus_address || '') === destinationAddress,
        );
        let kytApproved = Boolean(
          sameScreeningIdentity &&
          sameTransactionScreening &&
          sameBlockHash &&
          notExpired &&
          canonicalOk &&
          previousKyt.decision === 'APPROVED' &&
          previousAgeMs >= 0 &&
          previousAgeMs <= 15 * 60 * 1000,
        );

        if (
          !kytApproved &&
          sameScreeningIdentity &&
          previousKyt.decision === 'SCREENING_UNAVAILABLE' &&
          previousAgeMs >= 0 &&
          previousAgeMs < 60 * 1000
        ) {
          result.pendingCount++;
          result.details.push({
            depositId: deposit.id,
            txHash: deposit.tx_hash,
            network: normNet,
            previousConfirmations: prevConfs,
            newConfirmations: currentConfirmations,
            requiredConfirmations: requiredConfs,
            status: 'KYT_UNAVAILABLE',
            error: 'Recent provider failure is under retry cooldown; no credit attempted.',
          });
          await releaseDepositClaim(deposit.id);
          continue;
        }

        if (!kytApproved) {
          const kytResult = await screenOnchainOperation({
            direction: 'deposit',
            asset: assetSymbol as 'BTC' | 'LTC' | 'ETH' | 'USDT',
            networkCode: normNet as 'BTC' | 'LTC' | 'ETH' | 'ERC20' | 'BEP20' | 'BSC' | 'TRC20' | 'TRON',
            address: sourceAddresses[0],
            addresses: transactionParticipants,
            txHash: deposit.tx_hash,
            // PublicAML screens addresses; the exact transaction amount is verified
            // from chain data separately. USDT is approximately USD-parity here.
            amountUsd: assetSymbol === 'USDT' ? Number(deposit.amount) : 0,
            amountNative: String(deposit.amount ?? ''),
            userId: deposit.user_id,
            transactionFocusAddress: destinationAddress,
            blockNumber: typeof blockNumber === 'number' ? blockNumber : Number.NaN,
            blockHash: blockHash ?? undefined,
            tokenContract: tokenContract ?? null,
            verifiedTransactionEvidence: {
              verificationMethod: normNet === 'BTC' || normNet === 'LTC'
                ? 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT'
                : normNet === 'TRC20'
                  ? 'TRON_SOLIDITY_RECEIPT_AND_TRANSFER'
                  : 'EVM_CANONICAL_RECEIPT_AND_TRANSFER',
              txHash: deposit.tx_hash,
              blockNumber: typeof blockNumber === 'number' ? blockNumber : Number.NaN,
              blockHash: blockHash ?? '',
              focusAddress: destinationAddress,
              participantAddresses: transactionParticipants,
              tokenContract: tokenContract ?? null,
            },
          });

          const { error: kytAuditError } = await supabaseAdmin.from('onchain_kyt_screenings').insert({
            operation_type: 'deposit',
            operation_id: deposit.id,
            user_id: deposit.user_id,
            direction: 'deposit',
            network_code: normNet,
            asset_code: assetSymbol,
            counterparty_addresses: sourceAddresses,
            tx_hash: deposit.tx_hash,
            provider_name: kytResult.providerName,
            decision: kytResult.decision,
            canonical_outcome: kytResult.outcome ?? null,
            policy_version: kytResult.policyVersion ?? null,
            provider_contract_version: kytResult.providerContractVersion ?? null,
            raw_response_sha256: kytResult.rawResponseSha256 ?? null,
            risk_path_status: kytResult.riskPathStatus ?? null,
            warnings: kytResult.warnings ?? [],
            partial_evidence: kytResult.partialEvidence ?? false,
            deprecated_endpoint_detected: kytResult.deprecatedEndpointDetected ?? false,
            participant_addresses: kytResult.participantAddresses ?? sourceAddresses,
            block_hash: blockHash ?? null,
            token_contract: tokenContract ?? null,
            expires_at: kytResult.expiresAtIso ?? null,
            risk_score: kytResult.riskScore,
            reason_codes: kytResult.reasonCodes,
            screening_reference: kytResult.screeningId,
            transaction_screening_reference: kytResult.transactionScreeningReference ?? null,
            transaction_risk_score: kytResult.transactionRiskScore ?? null,
            transaction_risk_level: kytResult.transactionRiskLevel ?? null,
            transaction_decision: kytResult.transactionDecision ?? null,
            transaction_block_number: kytResult.transactionBlockNumber ?? null,
            transaction_focus_address: kytResult.transactionFocusAddress ?? null,
            evaluated_at: kytResult.evaluatedAtIso,
          });

          if (kytAuditError) {
            result.failedCount++;
            result.details.push({
              depositId: deposit.id,
              txHash: deposit.tx_hash,
              network: normNet,
              previousConfirmations: prevConfs,
              newConfirmations: currentConfirmations,
              requiredConfirmations: requiredConfs,
              status: 'KYT_AUDIT_WRITE_FAILED',
              error: 'KYT result could not be persisted; no credit attempted.',
            });
            await releaseDepositClaim(deposit.id);
            continue;
          }

          if (kytResult.decision !== 'APPROVED') {
            result.pendingCount++;
            result.details.push({
              depositId: deposit.id,
              txHash: deposit.tx_hash,
              network: normNet,
              previousConfirmations: prevConfs,
              newConfirmations: currentConfirmations,
              requiredConfirmations: requiredConfs,
              status: kytResult.decision === 'REJECTED' || kytResult.decision === 'MANUAL_REVIEW'
                ? 'KYT_HOLD'
                : 'KYT_UNAVAILABLE',
              error: 'KYT did not approve the source wallets; no credit attempted.',
            });
            await releaseDepositClaim(deposit.id);
            continue;
          }
          kytApproved = true;
        }

        if (!kytApproved) {
          result.pendingCount++;
          await releaseDepositClaim(deposit.id);
          continue;
        }

        // The leased wrapper checks ownership and the exact deposit identity under
        // row lock, then calls the canonical financial RPC in the same transaction.
        const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('process_deposit_atomic_with_lease', {
          p_deposit_id: deposit.id,
          p_lease_token: workerLeaseToken,
          p_destination_address: destinationAddress,
          p_asset_symbol: assetSymbol,
          p_network_code: normNet,
          p_amount: deposit.amount,
          p_tx_hash: deposit.tx_hash,
          p_output_index: outputIndex,
          p_block_number: blockNumber,
          p_block_hash: blockHash,
          p_from_address: fromAddress,
          p_token_contract: tokenContract,
          p_confirmations: currentConfirmations,
          p_provider: 'confirmations_worker',
        });

        if (rpcErr) {
          console.error('[Confirmations Worker] Deposit credit RPC failed.', { depositId: deposit.id, code: typeof rpcErr?.code === 'string' ? rpcErr.code : 'UNKNOWN' });
          result.failedCount++;
          result.details.push({
            depositId: deposit.id,
            txHash: deposit.tx_hash,
            network: normNet,
            previousConfirmations: prevConfs,
            newConfirmations: currentConfirmations,
            requiredConfirmations: requiredConfs,
            status: 'ERROR',
            error: 'Deposit credit RPC failed; reconcile using the deposit reference.',
          });
        } else {
          const parsedRes = typeof rpcData === 'string' ? JSON.parse(rpcData) : rpcData;
          // Accept only the exact deployed SQL RPC success/replay shapes. A status
          // string or compatibility alias must never independently authorize credit.
          const isCredited = parsedRes?.success === true && (
            (
              parsedRes?.status === 'CONFIRMED' &&
              parsedRes?.credited === true &&
              parsedRes?.already_credited === false
            ) || (
              parsedRes?.status === 'ALREADY_CREDITED' &&
              parsedRes?.credited === false &&
              parsedRes?.already_credited === true
            )
          );

          if (isCredited) {
            result.confirmedCount++;
            result.details.push({
              depositId: deposit.id,
              txHash: deposit.tx_hash,
              network: normNet,
              previousConfirmations: prevConfs,
              newConfirmations: currentConfirmations,
              requiredConfirmations: requiredConfs,
              status: 'CREDITED',
            });
          } else {
            result.failedCount++;
            result.details.push({
              depositId: deposit.id,
              txHash: deposit.tx_hash,
              network: normNet,
              previousConfirmations: prevConfs,
              newConfirmations: currentConfirmations,
              requiredConfirmations: requiredConfs,
              status: 'ERROR',
              error: typeof parsedRes?.code === 'string'
                ? 'Credit RPC rejected deposit: ' + parsedRes.code
                : 'Credit RPC returned an unrecognized or unsuccessful response; credit not confirmed.',
            });
          }
        }
      } catch (depositErr: any) {
        console.error('[Confirmations Worker] Pending deposit processing failed.', { depositId: deposit.id, errorType: depositErr instanceof Error ? depositErr.name : 'UnknownError' });
        result.failedCount++;
        result.details.push({
          depositId: deposit.id,
          txHash: deposit.tx_hash,
          network: normNet,
          previousConfirmations: prevConfs,
          newConfirmations: prevConfs,
          requiredConfirmations: requiredConfs,
          status: 'ERROR',
          error: depositErr?.message || 'Unknown processing error',
        });
      } finally {
        await releaseDepositClaim(deposit.id);
      }
    }

    return result;
  } catch (err: any) {
    console.error('Fatal error in runConfirmationsWorker.', { errorCode: safeErrorLabel(err) });
    result.failedCount++;
    return result;
  }
}

let activeWorkerRun: Promise<ConfirmationWorkerResult> | null = null;

/**
 * Share one in-flight run within this Node.js process so route invocations and
 * the optional interval scheduler cannot process the same batch concurrently.
 * Cross-process coordination still requires a database claim/lease.
 */
export function runConfirmationsWorker(): Promise<ConfirmationWorkerResult> {
  if (activeWorkerRun) return activeWorkerRun;

  activeWorkerRun = executeConfirmationsWorker().finally(() => {
    activeWorkerRun = null;
  });
  return activeWorkerRun;
}

let workerIntervalHandle: NodeJS.Timeout | null = null;

export function startConfirmationsWorker(intervalMs: number = 30000): void {
  if (workerIntervalHandle) {
    console.log('Confirmations worker already running.');
    return;
  }

  console.log(`Starting confirmations worker polling every ${intervalMs}ms...`);
  runConfirmationsWorker().catch((err) => console.error('Initial confirmations worker run failed.', { errorCode: safeErrorLabel(err) }));

  workerIntervalHandle = setInterval(() => {
    runConfirmationsWorker().catch((err) => console.error('Periodic confirmations worker run failed.', { errorCode: safeErrorLabel(err) }));
  }, intervalMs);
}

export function stopConfirmationsWorker(): void {
  if (workerIntervalHandle) {
    clearInterval(workerIntervalHandle);
    workerIntervalHandle = null;
    console.log('Confirmations worker stopped.');
  }
}

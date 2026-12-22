import { safeErrorLabel } from '@/lib/security/safe-log';
import { isValidHexBytes } from '@/lib/security/bounded-hex';
import { createHash, randomUUID } from 'node:crypto';
import * as bitcoin from 'bitcoinjs-lib';
import { ethers } from 'ethers';
import {
  assertNonExportableSignerAvailable,
  buildUnsignedBitcoinPsbtForIntent,
  CANONICAL_CHAIN_CONTRACTS,
  LITECOIN_MAINNET_PARAMS,
  resolveNonExportableSigner,
  type NonExportableSignerProvider,
  type SigningIntentContract,
} from '@/lib/custody/non-exportable-signer';
import { type PolicyAttestorClient } from '@/lib/custody/policy-attestor-client';
import {
  resolveWorkerDurableSignerStore,
  signCanonicalIntentWithAttestor,
} from '@/lib/custody/worker-signing-helper';
import { KYT_POLICY_VERSION, screenOnchainOperation } from '@/lib/compliance/onchain-kyt-screening';
import { getTronHotWalletAddress } from '@/lib/security/custody-vault';
import {
  getEvmHotWalletProviderAndAddress,
  getEvmHotWalletSigner,
  getFinalizedEvmWithdrawalReceiptProof,
  verifyEvmWithdrawalEvidence,
  getEvmProvider,
  normalizeNetworkCode,
  getTokenDecimals,
  getTokenContractAddress,
  getEip1559FeeOverrides,
  getTransactionConfirmations,
  SUPPORTED_EVM_CHAINS,
  ERC20_ABI,
} from '@/lib/blockchain/providers';
import {
  prepareSignedTrc20Transfer,
  broadcastSignedTrc20Transfer,
  getTronTransactionConfirmations,
  getConfiguredTronApiKey,
  getConfiguredTronHotWalletAddress,
  TRON_CONFIG,
  isValidTronAddress,
  getTronWeb,
  parseUnitsTron,
} from '@/lib/blockchain/tron';
import { verifyTronSignedWithdrawalPayload } from '@/lib/blockchain/verify-tron-withdrawal';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { resolveWorkerFeatureFlags } from './worker-config';
import {
  hasRequiredConfirmations,
  verifyBitcoinLikePayoutEvidence,
  verifyBitcoinLikeSignedIntent,
  verifyUtxoMerkleInclusionProof,
  type SignedUtxoIntent,
} from '@/lib/blockchain/utxo-withdrawal-validation';
import {
  broadcastSignedUtxoWithdrawal,
  getUtxoWithdrawalHotWalletAddress,
  hashSignedUtxoBytes,
  prepareUtxoWithdrawalPlan,
  signUtxoWithdrawalPlan,
} from '@/lib/blockchain/utxo-withdrawal';
export { supabaseAdmin };

export interface WithdrawalProcessResult {
  processed: boolean;
  withdrawalId?: string;
  txHash?: string;
  nonce?: number;
  status?: string;
  error?: string;
}

/**
 * Checks platform settings & circuit breakers
 */
export async function checkCircuitBreakers(): Promise<{ allowed: boolean; reason?: string }> {
  try {
    const { data: settings, error } = await supabaseAdmin
      .from('platform_settings')
      .select('withdrawals_enabled, global_kill_switch_active, max_single_withdrawal_usd')
      .eq('id', 1)
      .maybeSingle();

    if (error || !settings) {
      // Fail closed: an unavailable settings row must never bypass the platform
      // withdrawal pause or emergency kill switch.
      return { allowed: false, reason: 'Withdrawal controls could not be verified; dispatch is paused' };
    }
    if (settings.global_kill_switch_active) {
      return { allowed: false, reason: 'Global emergency kill switch is currently active' };
    }
    if (!settings.withdrawals_enabled) {
      return { allowed: false, reason: 'Platform withdrawals are paused by administrator' };
    }
    return { allowed: true };
  } catch (err) {
    return { allowed: false, reason: 'Withdrawal controls could not be verified; dispatch is paused' };
  }
}

function parseStrictControlBoolean(value: unknown): boolean | null {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return null;
}

/**
 * Re-check dispatch controls immediately before signing/rebroadcasting.
 * The database claim gate is authoritative too; this closes the worker's
 * post-claim window when an administrator disables a specific network.
 */
async function isWithdrawalDispatchAllowed(assetSymbol: string, network: string): Promise<boolean> {
  try {
    const normalizedAsset = assetSymbol.trim().toUpperCase();
    const normalizedNetwork = normalizeNetworkCode(network);
    if (!normalizedAsset || !normalizedNetwork) return false;

    const [platformResult, pauseResult, networkResult] = await Promise.all([
      supabaseAdmin
        .from('platform_settings')
        .select('global_kill_switch_active, withdrawals_enabled, utxo_withdrawals_enabled')
        .eq('id', 1)
        .maybeSingle(),
      supabaseAdmin
        .from('system_settings')
        .select('key, value')
        .in('key', ['prevent_withdrawals', 'emergency_mode']),
      supabaseAdmin
        .from('asset_networks')
        .select('is_enabled, is_withdrawal_enabled')
        .eq('asset_code', normalizedAsset)
        .eq('network_code', normalizedNetwork)
        .maybeSingle(),
    ]);

    if (
      platformResult.error || !platformResult.data ||
      pauseResult.error || !Array.isArray(pauseResult.data) ||
      networkResult.error || !networkResult.data
    ) return false;

    const pauseRows = new Map<string, unknown>(
      pauseResult.data.map((row: { key: string; value: unknown }) => [row.key, row.value]),
    );
    const preventWithdrawals = parseStrictControlBoolean(pauseRows.get('prevent_withdrawals'));
    const emergencyMode = parseStrictControlBoolean(pauseRows.get('emergency_mode'));
    if (preventWithdrawals !== false || emergencyMode !== false) return false;

    const platform = platformResult.data;
    if (
      platform.global_kill_switch_active !== false ||
      platform.withdrawals_enabled !== true
    ) return false;

    if (
      (normalizedAsset === 'BTC' || normalizedAsset === 'LTC') &&
      platform.utxo_withdrawals_enabled !== true
    ) return false;

    return networkResult.data.is_enabled === true &&
      networkResult.data.is_withdrawal_enabled === true;
  } catch {
    return false;
  }
}

/**
 * Fail closed unless the newest persisted KYT record still approves this exact
 * withdrawal immediately before signing/rebroadcasting. A durable signed payload
 * is not permission to ignore a newer REVIEW/BLOCKED result.
 */
async function assertLatestApprovedWithdrawalKyt(input: {
  withdrawal: { id: string; user_id?: string | null };
  network: string;
  assetSymbol: string;
  destination: string;
}): Promise<void> {
  const { withdrawal, network, assetSymbol, destination } = input;
  const userId = String(withdrawal.user_id || '').trim();
  if (!userId) throw new Error('WITHDRAWAL_KYT_USER_MISSING');
  const expectedNetwork = normalizeNetworkCode(network);
  const normalizedAsset = assetSymbol.trim().toUpperCase();
  const expectedContract = CANONICAL_CHAIN_CONTRACTS[`${normalizedAsset}:${expectedNetwork}` as keyof typeof CANONICAL_CHAIN_CONTRACTS] ?? null;
  const isEvmNetwork = expectedNetwork === 'ERC20' || expectedNetwork === 'BEP20';
  const { data: rows, error } = await supabaseAdmin
    .from('onchain_kyt_screenings')
    .select('id, operation_id, user_id, provider_name, screening_reference, transaction_screening_reference, counterparty_addresses, participant_addresses, transaction_focus_address, transaction_decision, network_code, asset_code, token_contract, decision, canonical_outcome, policy_version, raw_response_sha256, risk_path_status, warnings, partial_evidence, deprecated_endpoint_detected, evaluated_at, expires_at')
    .eq('operation_type', 'withdrawal')
    .eq('direction', 'withdrawal')
    .eq('operation_id', withdrawal.id)
    .eq('user_id', userId)
    .order('evaluated_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1);
  if (error || !Array.isArray(rows) || !rows[0]) throw new Error('WITHDRAWAL_KYT_AUDIT_UNAVAILABLE');
  const row = rows[0];
  const rowNetwork = normalizeNetworkCode(String(row.network_code || ''));
  const rowAsset = String(row.asset_code || '').trim().toUpperCase();
  const addresses = Array.isArray(row.counterparty_addresses) ? row.counterparty_addresses : [];
  const participants = Array.isArray(row.participant_addresses) ? row.participant_addresses : [];
  const addressMatches = addresses.some((value: unknown) => typeof value === 'string' && (
    isEvmNetwork ? value.trim().toLowerCase() === destination.trim().toLowerCase() : value.trim() === destination.trim()
  ));
  const focusMatches = typeof row.transaction_focus_address === 'string' && (
    isEvmNetwork
      ? row.transaction_focus_address.trim().toLowerCase() === destination.trim().toLowerCase()
      : row.transaction_focus_address.trim() === destination.trim()
  );
  const contractMatches = !expectedContract || Boolean(row.token_contract && (
    isEvmNetwork
      ? String(row.token_contract).trim().toLowerCase() === expectedContract.toLowerCase()
      : String(row.token_contract).trim() === expectedContract
  ));
  const evaluatedMs = row.evaluated_at ? Date.parse(String(row.evaluated_at)) : Number.NaN;
  const expiresMs = row.expires_at ? Date.parse(String(row.expires_at)) : Number.NaN;
  const nowMs = Date.now();
  const fresh = Number.isFinite(evaluatedMs) && evaluatedMs <= nowMs + 60_000 && nowMs - evaluatedMs <= 15 * 60_000;
  const notExpired = Number.isFinite(expiresMs) && expiresMs > nowMs;
  const evidenceComplete = Boolean(
    typeof row.provider_name === 'string' && row.provider_name.trim() &&
    typeof row.screening_reference === 'string' && row.screening_reference.trim() &&
    typeof row.transaction_screening_reference === 'string' && row.transaction_screening_reference.trim() &&
    typeof row.raw_response_sha256 === 'string' && /^[a-f0-9]{64}$/i.test(row.raw_response_sha256) &&
    row.risk_path_status === 'complete' && row.transaction_decision === 'allow' &&
    Array.isArray(row.warnings) && row.warnings.length === 0 &&
    participants.length > 0 && participants.length <= 100 &&
    row.partial_evidence === false && row.deprecated_endpoint_detected === false
  );
  if (
    String(row.operation_id || '').toLowerCase() !== withdrawal.id.toLowerCase() ||
    String(row.user_id || '').toLowerCase() !== userId.toLowerCase() ||
    rowNetwork !== expectedNetwork || rowAsset !== normalizedAsset || !contractMatches ||
    row.decision !== 'APPROVED' || row.canonical_outcome !== 'APPROVED' ||
    !row.policy_version || !addressMatches || !focusMatches || !evidenceComplete || !fresh || !notExpired
  ) throw new Error('WITHDRAWAL_KYT_LATEST_APPROVAL_NOT_CURRENT');
}

/**
 * Allocates a sequential, collision-free transaction nonce for an EVM hot wallet
 */
export async function allocateEvmNonce(
  withdrawalId: string,
  workerId: string,
  network: string,
  walletAddress: string,
  provider: ethers.JsonRpcProvider
): Promise<number> {
  const normNet = normalizeNetworkCode(network);
  const onchainPending = await provider.getTransactionCount(walletAddress, 'pending');
  const { data: allocatedNonce, error } = await supabaseAdmin.rpc('allocate_onchain_withdrawal_nonce', {
    p_withdrawal_id: withdrawalId,
    p_worker_id: workerId,
    p_network: normNet,
    p_wallet_address: walletAddress,
    p_onchain_pending_nonce: onchainPending,
  });
  if (error || allocatedNonce === null || allocatedNonce === undefined) {
    const databaseCode = String((error as { code?: string } | null)?.code || '');
    if (databaseCode === '55P03') {
      throw new Error(`HOT_WALLET_NONCE_STREAM_BUSY: ${error?.message || 'An earlier hot-wallet transaction is unresolved'}`);
    }
    throw new Error(`Lease-bound nonce allocation failed for ${normNet}: ${error?.message || 'RPC returned no nonce'}`);
  }
  const nonce = Number(allocatedNonce);
  if (!Number.isSafeInteger(nonce) || nonce < onchainPending) {
    throw new Error(`Lease-bound nonce allocation returned an invalid or stale nonce for ${normNet}`);
  }
  return nonce;
}

async function verifyDurableTronWithdrawalPayload(
  withdrawal: {
    id: string;
    tx_hash?: string | null;
    network?: string | null;
    asset_symbol?: string | null;
    to_address?: string | null;
    amount: string | number;
  },
  observedTransaction?: unknown,
  signedTransactionOverride?: unknown
): Promise<{ verified: true } | { verified: false; reason: string }> {
  try {
    const { data: durable, error } = await supabaseAdmin
      .from('onchain_withdrawal_broadcasts')
      .select('network, signed_tx, tx_hash, status, signed_tx_sha256, payout_intent_hash')
      .eq('withdrawal_id', withdrawal.id)
      .maybeSingle();

    if (error || !durable || !durable.signed_tx || !durable.tx_hash) {
      return { verified: false, reason: error?.message || 'DURABLE_SIGNED_PAYLOAD_MISSING' };
    }

    const durableSignedText = String(durable.signed_tx);
    const computedSignedSha256 = createHash('sha256').update(durableSignedText, 'utf8').digest('hex');
    if (
      computedSignedSha256 !== String(durable.signed_tx_sha256 || '').toLowerCase() ||
      !/^[a-f0-9]{64}$/i.test(String(durable.payout_intent_hash || ''))
    ) {
      return { verified: false, reason: 'DURABLE_TRON_SIGNED_BYTES_OR_PAYOUT_INTENT_HASH_MISMATCH' };
    }

    const durableNetwork = normalizeNetworkCode(String(durable.network || ''));
    const durableHash = String(durable.tx_hash || '').toLowerCase();
    const expectedHash = withdrawal.tx_hash ? String(withdrawal.tx_hash).toLowerCase() : durableHash;
    const durableStatus = String(durable.status || '').toUpperCase();
    if (
      durableNetwork !== 'TRC20' ||
      durableHash !== expectedHash ||
      !/^[a-f0-9]{64}$/.test(durableHash) ||
      !['READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED'].includes(durableStatus) ||
      normalizeNetworkCode(String(withdrawal.network || '')) !== 'TRC20' ||
      String(withdrawal.asset_symbol || '').toUpperCase() !== 'USDT' ||
      !withdrawal.to_address ||
      !isValidTronAddress(String(withdrawal.to_address))
    ) {
      return { verified: false, reason: 'DURABLE_WITHDRAWAL_IDENTITY_MISMATCH' };
    }

    const durableSignedTransaction = JSON.parse(String(durable.signed_tx)) as Record<string, unknown>;
    const signedTransaction = (signedTransactionOverride ?? durableSignedTransaction) as Record<string, unknown>;
    if (
      String(signedTransaction.txID || '').toLowerCase() !== durableHash ||
      String(signedTransaction.raw_data_hex || '').replace(/^0x/i, '').toLowerCase() !==
        String(durableSignedTransaction.raw_data_hex || '').replace(/^0x/i, '').toLowerCase() ||
      (signedTransactionOverride !== undefined && JSON.stringify(signedTransaction) !== durableSignedText)
    ) {
      return { verified: false, reason: 'CANDIDATE_SIGNED_PAYLOAD_DIFFERS_FROM_DURABLE_RECORD' };
    }
    const tronWeb = await getTronWeb(false);
    let expectedSender = '';
    try {
      expectedSender = await getConfiguredTronHotWalletAddress();
    } catch {
      expectedSender = '';
    }
    if (!expectedSender || !isValidTronAddress(expectedSender)) {
      return { verified: false, reason: 'TRON_HOT_WALLET_ADDRESS_UNAVAILABLE' };
    }
    const transactionUtils = (tronWeb as any).utils?.transaction;
    if (
      typeof transactionUtils?.txJsonToPb !== 'function' ||
      typeof transactionUtils?.txPbToRawDataHex !== 'function' ||
      typeof transactionUtils?.txPbToTxID !== 'function'
    ) {
      return { verified: false, reason: 'TRON_TRANSACTION_PROTOBUF_VERIFIER_UNAVAILABLE' };
    }
    const transactionPb = transactionUtils.txJsonToPb(signedTransaction);
    const canonicalRawDataHex = String(transactionUtils.txPbToRawDataHex(transactionPb) || '').toLowerCase();
    const canonicalTxHash = String(transactionUtils.txPbToTxID(transactionPb) || '').replace(/^0x/i, '').toLowerCase();
    if (
      canonicalRawDataHex !== String(signedTransaction.raw_data_hex || '').replace(/^0x/i, '').toLowerCase() ||
      canonicalTxHash !== durableHash
    ) {
      return { verified: false, reason: 'TRON_SIGNED_PROTOBUF_IDENTITY_MISMATCH' };
    }

    const expectedAmountUnits = parseUnitsTron(String(withdrawal.amount), TRON_CONFIG.usdtDecimals);
    return verifyTronSignedWithdrawalPayload({
      txHash: durableHash,
      signedTransaction,
      expectedSenderHex: tronWeb.address.toHex(expectedSender),
      expectedDestinationHex: tronWeb.address.toHex(String(withdrawal.to_address)),
      expectedTokenContractHex: tronWeb.address.toHex(TRON_CONFIG.usdtContract),
      expectedAmountUnits,
      ...(observedTransaction !== undefined ? { observedTransaction } : {}),
    });
  } catch (error) {
    return {
      verified: false,
      reason: error instanceof Error ? error.message.slice(0, 300) : 'TRON_DURABLE_PAYLOAD_VALIDATION_FAILED',
    };
  }
}

async function verifyDurableUtxoWithdrawalPayload(
  withdrawal: {
    id: string;
    network?: string | null;
    asset_symbol?: string | null;
    to_address?: string | null;
    amount: string | number;
  },
  durable: {
    network?: string | null;
    signed_tx?: string | null;
    tx_hash?: string | null;
    status?: string | null;
    signed_tx_sha256?: string | null;
    payout_intent_hash?: string | null;
    signed_utxo_intent?: unknown;
    signed_utxo_intent_sha256?: string | null;
  },
): Promise<{ verified: true; intent: SignedUtxoIntent } | { verified: false; reason: string }> {
  try {
    const network = normalizeNetworkCode(String(withdrawal.network || ''));
    const asset = String(withdrawal.asset_symbol || '').toUpperCase();
    const rawTransactionHex = String(durable.signed_tx || '').toLowerCase();
    const txid = String(durable.tx_hash || '').toLowerCase();
    if (
      !['BTC', 'LTC'].includes(network) ||
      asset !== network ||
      network !== asset ||
      !withdrawal.to_address ||
      normalizeNetworkCode(String(durable.network || '')) !== network ||
      !['READY_TO_BROADCAST', 'RECOVERY_REQUIRED', 'BROADCASTED'].includes(String(durable.status || '').toUpperCase()) ||
      !/^[0-9a-f]{64}$/.test(txid) ||
      !isValidHexBytes(rawTransactionHex, 8_000_000) ||
      !/^[0-9a-f]{64}$/.test(String(durable.signed_tx_sha256 || '').toLowerCase()) ||
      !/^[0-9a-f]{64}$/.test(String(durable.payout_intent_hash || '').toLowerCase()) ||
      !/^[0-9a-f]{64}$/.test(String(durable.signed_utxo_intent_sha256 || '').toLowerCase())
    ) {
      return { verified: false, reason: 'DURABLE_UTXO_BROADCAST_IDENTITY_INVALID' };
    }

    if (hashSignedUtxoBytes(rawTransactionHex) !== String(durable.signed_tx_sha256).toLowerCase()) {
      return { verified: false, reason: 'DURABLE_UTXO_SIGNED_BYTES_HASH_MISMATCH' };
    }
    const intent = durable.signed_utxo_intent as SignedUtxoIntent | null;
    if (!intent || typeof intent !== 'object' || intent.network !== network) {
      return { verified: false, reason: 'DURABLE_UTXO_MANIFEST_MISSING_OR_INVALID' };
    }
    const changeAddress = intent.outputs.some((output) => output?.role === 'change')
      ? await getUtxoWithdrawalHotWalletAddress(network as 'BTC' | 'LTC')
      : null;
    const manifestEvidence = verifyBitcoinLikeSignedIntent({
      rawTransactionHex,
      expectedTxHash: txid,
      intent,
      expectedChangeAddress: changeAddress,
    });
    if (!manifestEvidence.verified) {
      return { verified: false, reason: manifestEvidence.reason };
    }
    const payoutEvidence = verifyBitcoinLikePayoutEvidence(
      rawTransactionHex,
      txid,
      String(withdrawal.to_address),
      String(withdrawal.amount),
      network as 'BTC' | 'LTC',
    );
    if (!payoutEvidence.verified) return { verified: false, reason: payoutEvidence.reason };

    const { data: reservations, error: reservationError } = await supabaseAdmin
      .from('utxo_reservations')
      .select('txid,vout,value_sat,network,status')
      .eq('withdrawal_id', withdrawal.id);
    if (reservationError || !Array.isArray(reservations)) {
      return { verified: false, reason: 'DURABLE_UTXO_RESERVATIONS_UNAVAILABLE' };
    }
    const acceptableStates = String(durable.status).toUpperCase() === 'READY_TO_BROADCAST'
      ? new Set(['SIGNED'])
      : String(durable.status).toUpperCase() === 'RECOVERY_REQUIRED'
        ? new Set(['RECOVERY_REQUIRED'])
        : new Set(['BROADCASTED']);
    if (reservations.length !== intent.inputs.length) {
      return { verified: false, reason: 'DURABLE_UTXO_RESERVATION_COUNT_MISMATCH' };
    }
    const reservationMap = new Map(
      reservations.map((row: any) => [
        String(row.txid).toLowerCase() + ':' + String(row.vout),
        row,
      ]),
    );
    for (const input of intent.inputs) {
      const row = reservationMap.get(input.txid.toLowerCase() + ':' + Number(input.vout)) as any;
      if (
        !row ||
        String(row.value_sat) !== input.value_sat ||
        String(row.network).toUpperCase() !== network ||
        !acceptableStates.has(String(row.status).toUpperCase())
      ) {
        return { verified: false, reason: 'DURABLE_UTXO_RESERVATION_MANIFEST_MISMATCH' };
      }
    }

    return { verified: true, intent };
  } catch {
    return { verified: false, reason: 'DURABLE_UTXO_VERIFICATION_UNAVAILABLE' };
  }
}

function verifyPersistedEvmWithdrawalPayload(input: {
  signedBytes: string;
  txHash: string;
  network: string;
  assetSymbol: string;
  amount: string;
  destination: string;
  expectedSender: string;
  expectedNonce: number | null;
  signedTxSha256?: string | null;
  payoutIntentHash?: string | null;
}): { verified: true } | { verified: false; reason: string } {
  try {
    const {
      signedBytes,
      txHash,
      network,
      assetSymbol,
      amount,
      destination,
      expectedSender,
      expectedNonce,
      signedTxSha256,
      payoutIntentHash,
    } = input;
    const normNet = normalizeNetworkCode(network);
    const chain = SUPPORTED_EVM_CHAINS[normNet];
    if (!chain || !expectedSender || !destination || expectedNonce === null || !Number.isSafeInteger(expectedNonce)) {
      return { verified: false, reason: 'PERSISTED_EVM_WITHDRAWAL_IDENTITY_MISSING' };
    }

    if (!signedBytes.startsWith('0x') || !isValidHexBytes(signedBytes.slice(2), 131_072)) {
      return { verified: false, reason: 'PERSISTED_EVM_SIGNED_BYTES_INVALID' };
    }
    const computedSignedTxSha256 = createHash('sha256')
      .update(Buffer.from(signedBytes.slice(2), 'hex'))
      .digest('hex');
    if (
      computedSignedTxSha256 !== String(signedTxSha256 || '').toLowerCase() ||
      !/^[a-f0-9]{64}$/i.test(String(payoutIntentHash || ''))
    ) {
      return { verified: false, reason: 'PERSISTED_EVM_SIGNED_BYTES_OR_PAYOUT_INTENT_HASH_MISMATCH' };
    }

    const signed = ethers.Transaction.from(signedBytes);
    const computedHash = ethers.keccak256(signedBytes).toLowerCase();
    if (
      computedHash !== txHash.toLowerCase() ||
      signed.from?.toLowerCase() !== expectedSender.toLowerCase() ||
      signed.chainId !== BigInt(chain.chainId) ||
      signed.nonce !== expectedNonce
    ) {
      return { verified: false, reason: 'PERSISTED_EVM_SIGNED_TRANSACTION_IDENTITY_MISMATCH' };
    }

    if (assetSymbol === chain.nativeSymbol) {
      const expectedValue = ethers.parseUnits(amount, chain.nativeDecimals);
      if (
        signed.to?.toLowerCase() !== destination.toLowerCase() ||
        signed.value !== expectedValue ||
        (signed.data && signed.data !== '0x')
      ) {
        return { verified: false, reason: 'PERSISTED_EVM_NATIVE_PAYOUT_MISMATCH' };
      }
      return { verified: true };
    }

    const tokenContract = getTokenContractAddress(network, assetSymbol);
    if (!tokenContract || signed.to?.toLowerCase() !== tokenContract.toLowerCase() || signed.value !== 0n) {
      return { verified: false, reason: 'PERSISTED_EVM_TOKEN_CONTRACT_MISMATCH' };
    }

    const tokenInterface = new ethers.Interface(ERC20_ABI);
    const decoded = tokenInterface.decodeFunctionData('transfer', signed.data || '0x');
    const decodedDestination = String(decoded[0] || '');
    const decodedAmount = BigInt(decoded[1]);
    const expectedAmount = ethers.parseUnits(amount, getTokenDecimals(network, assetSymbol));
    if (
      decodedDestination.toLowerCase() !== destination.toLowerCase() ||
      decodedAmount !== expectedAmount
    ) {
      return { verified: false, reason: 'PERSISTED_EVM_TOKEN_PAYOUT_MISMATCH' };
    }

    return { verified: true };
  } catch {
    return { verified: false, reason: 'PERSISTED_EVM_SIGNED_TRANSACTION_INVALID' };
  }
}

/**
 * Processes a single pending withdrawal from the onchain_withdrawals queue
 */
export async function processWithdrawalQueue(workerId: string = randomUUID()): Promise<WithdrawalProcessResult> {
  return processWithdrawalQueueWithSigner(workerId);
}

export async function processWithdrawalQueueWithSigner(
  workerId: string = randomUUID(),
  options?: { signerProvider?: NonExportableSignerProvider; attestorClient?: PolicyAttestorClient },
): Promise<WithdrawalProcessResult> {
  if (!workerId || workerId.trim().length === 0 || workerId.length > 128) {
    return { processed: false, error: 'WITHDRAWAL_WORKER_ID_REQUIRED' };
  }

  // Enforce the three independent operational approvals at the shared worker
  // boundary so every route and standalone caller is covered before any claim.
  if (!resolveWorkerFeatureFlags(process.env).withdrawal) {
    return { processed: false, error: 'WITHDRAWAL_WORKER_NOT_APPROVED' };
  }

  // Fail closed before claiming a queue row or allocating nonces when a
  // production/remote non-exportable signer or durable store is required but unprovisioned.
  let durableSignerStore;
  try {
    durableSignerStore = resolveWorkerDurableSignerStore(process.env);
    assertNonExportableSignerAvailable(process.env, options?.signerProvider, durableSignerStore);
  } catch (signerErr: unknown) {
    return {
      processed: false,
      error: signerErr instanceof Error ? signerErr.message : 'CUSTODY_SIGNER_UNAVAILABLE',
    };
  }
  const remoteSigner = resolveNonExportableSigner(
    process.env,
    options?.signerProvider,
    durableSignerStore,
  );

  const circuitCheck = await checkCircuitBreakers();
  if (!circuitCheck.allowed) {
    console.warn(`[Withdrawal Worker] Dispatch halted: ${circuitCheck.reason}`);
    return { processed: false, error: circuitCheck.reason };
  }

  // Claim earliest PENDING withdrawal atomically
  const { data: queue, error } = await supabaseAdmin.rpc('claim_pending_withdrawals', {
    p_limit: 1,
    p_worker_id: workerId,
  });

  if (error) {
    const databaseError = error as { code?: string; message?: string };
    console.error("[Withdrawal Worker] Queue claim RPC failed:", { code: databaseError.code || "UNKNOWN_DATABASE_ERROR" });
    return { processed: false, error: "WITHDRAWAL_QUEUE_CLAIM_FAILED" };
  }

  if (!Array.isArray(queue)) {
    console.error("[Withdrawal Worker] Queue claim RPC returned a non-array response.");
    return { processed: false, error: "WITHDRAWAL_QUEUE_INVALID_RESPONSE" };
  }

  if (queue.length === 0) {
    return { processed: false };
  }

  const withdrawal = queue[0];

  // Fail closed before any chain broadcast if the paired user-facing withdrawal
  // row is missing or not in a dispatchable state. The broadcast recorder also
  // requires both rows, so sending first could create an irreversible payout
  // that cannot be persisted/reconciled atomically.
  const { data: pairedWithdrawal, error: pairedWithdrawalError } = await supabaseAdmin
    .from('withdrawals')
    .select('id, status, usd_equivalent')
    .eq('id', withdrawal.id)
    .maybeSingle();

  if (pairedWithdrawalError || !pairedWithdrawal) {
    const reason = pairedWithdrawalError?.message || 'paired withdrawals record is missing';
    console.error(`[Withdrawal Worker] Refusing to broadcast ${withdrawal.id}: ${reason}`);
    return { processed: false, withdrawalId: withdrawal.id, error: 'PAIRED_WITHDRAWAL_RECORD_UNAVAILABLE' };
  }

  const pairedStatus = String(pairedWithdrawal.status || '').toLowerCase();
  if (!['queued', 'pending', 'approved', 'processing'].includes(pairedStatus)) {
    console.error(`[Withdrawal Worker] Refusing to broadcast ${withdrawal.id}: paired status ${pairedStatus || '(empty)'} is not dispatchable`);
    return { processed: false, withdrawalId: withdrawal.id, error: 'PAIRED_WITHDRAWAL_STATUS_NOT_DISPATCHABLE' };
  }

  const network = withdrawal.network || 'TRC20';
  const assetSymbol = (withdrawal.asset_symbol || 'USDT').toUpperCase().trim();
  const amountStr = withdrawal.amount.toString();
  const destination = withdrawal.to_address.trim();

  if (!(await isWithdrawalDispatchAllowed(assetSymbol, network))) {
    return {
      processed: false,
      withdrawalId: withdrawal.id,
      error: 'WITHDRAWAL_DISPATCH_CONTROLS_CLOSED',
    };
  }
  // Refund is allowed only after a successful durable-payload lookup proves
  // that no signed transaction exists for this withdrawal. Start fail-closed.
  let isLocalCheckStage = false;
  let reservedEvmNonce: number | null = null;
  // Retain the exact transaction hash if persistence or broadcast acknowledgement is uncertain.
  let broadcastTxHash = '';

  try {
    // A previously persisted signed transaction must be rebroadcast byte-for-byte.
    // Never sign a replacement when a durable payload already exists for this withdrawal.
    const { data: existingBroadcast, error: existingBroadcastError } = await supabaseAdmin
      .from('onchain_withdrawal_broadcasts')
      .select('network, signed_tx, tx_hash, nonce, status, signed_tx_sha256, payout_intent_hash, signed_utxo_intent, signed_utxo_intent_sha256')
      .eq('withdrawal_id', withdrawal.id)
      .maybeSingle();

    if (existingBroadcastError) {
      throw new Error(`Unable to inspect durable withdrawal payload: ${existingBroadcastError.message}`);
    }

    if (existingBroadcast) {
      // The presence of any durable payload forbids a pre-broadcast refund,
      // even if its fields are malformed and require manual reconciliation.
      isLocalCheckStage = false;
      const persistedNetwork = normalizeNetworkCode(String(existingBroadcast.network || ''));
      const expectedNetwork = normalizeNetworkCode(network);
      const persistedHash = String(existingBroadcast.tx_hash || '');
      const persistedBytes = String(existingBroadcast.signed_tx || '');
      if (
        persistedNetwork !== expectedNetwork ||
        !persistedHash ||
        !persistedBytes ||
        !existingBroadcast.signed_tx_sha256 ||
        !existingBroadcast.payout_intent_hash ||
        !['READY_TO_BROADCAST', 'RECOVERY_REQUIRED', 'BROADCASTED'].includes(String(existingBroadcast.status || '').toUpperCase())
      ) {
        throw new Error('Existing durable withdrawal payload is incomplete or does not match the claimed network');
      }

      broadcastTxHash = persistedHash;
      isLocalCheckStage = false;

      if (expectedNetwork === 'TRC20') {
        const signedTron = JSON.parse(persistedBytes) as Record<string, unknown>;
        const payloadCheck = await verifyDurableTronWithdrawalPayload(withdrawal, undefined, signedTron);
        if (!payloadCheck.verified) {
          throw new Error(`Persisted TRON payload failed payout-identity verification: ${payloadCheck.reason}`);
        }
        await assertLatestApprovedWithdrawalKyt({ withdrawal, network, assetSymbol, destination });
    if (!(await isWithdrawalDispatchAllowed(assetSymbol, network))) {
          return {
            processed: false,
            withdrawalId: withdrawal.id,
            error: 'WITHDRAWAL_DISPATCH_CONTROLS_CLOSED',
          };
        }
        const rebroadcast = await broadcastSignedTrc20Transfer(signedTron);
        if (rebroadcast.txHash.toLowerCase() !== persistedHash.toLowerCase()) {
          throw new Error('Rebroadcast TRON transaction ID does not match the persisted payload');
        }
      } else if (expectedNetwork === 'BTC' || expectedNetwork === 'LTC') {
        if (process.env.ENABLE_UTXO_WITHDRAWALS !== 'true') {
          throw new Error('UTXO_WITHDRAWALS_RELEASE_INTERLOCK_DISABLED');
        }
        const payloadCheck = await verifyDurableUtxoWithdrawalPayload(withdrawal, existingBroadcast);
        if (!payloadCheck.verified) {
          throw new Error(`Persisted UTXO payload failed payout-identity verification: ${payloadCheck.reason}`);
        }
        await assertLatestApprovedWithdrawalKyt({ withdrawal, network, assetSymbol, destination });
    if (!(await isWithdrawalDispatchAllowed(assetSymbol, network))) {
          return {
            processed: false,
            withdrawalId: withdrawal.id,
            error: 'WITHDRAWAL_DISPATCH_CONTROLS_CLOSED',
          };
        }
        const rebroadcast = await broadcastSignedUtxoWithdrawal({
          network: expectedNetwork,
          rawTransactionHex: persistedBytes.toLowerCase(),
          expectedTxid: persistedHash.toLowerCase(),
        });
        if (rebroadcast.txid.toLowerCase() !== persistedHash.toLowerCase()) {
          throw new Error('Rebroadcast UTXO transaction ID does not match the persisted payload');
        }
      } else {
        const { provider, address } = await getEvmHotWalletProviderAndAddress(network);
        const expectedNonce = existingBroadcast.nonce === null || existingBroadcast.nonce === undefined
          ? null
          : Number(existingBroadcast.nonce);
        const payloadCheck = verifyPersistedEvmWithdrawalPayload({
          signedBytes: persistedBytes,
          txHash: persistedHash,
          network,
          assetSymbol,
          amount: amountStr,
          destination,
          expectedSender: address || '',
          expectedNonce,
          signedTxSha256: existingBroadcast.signed_tx_sha256,
          payoutIntentHash: existingBroadcast.payout_intent_hash,
        });
        if (!payloadCheck.verified) {
          throw new Error(`Persisted EVM payload failed payout-identity verification: ${payloadCheck.reason}`);
        }
        await assertLatestApprovedWithdrawalKyt({ withdrawal, network, assetSymbol, destination });
    if (!(await isWithdrawalDispatchAllowed(assetSymbol, network))) {
          return {
            processed: false,
            withdrawalId: withdrawal.id,
            error: 'WITHDRAWAL_DISPATCH_CONTROLS_CLOSED',
          };
        }
        const rebroadcast = await provider.broadcastTransaction(persistedBytes);
        if (rebroadcast.hash.toLowerCase() !== persistedHash.toLowerCase()) {
          throw new Error('Rebroadcast EVM transaction hash does not match the persisted payload');
        }
      }

      const { data: recorded, error: recordError } = await supabaseAdmin.rpc('record_onchain_withdrawal_broadcast', {
        p_withdrawal_id: withdrawal.id,
        p_worker_id: workerId,
        p_tx_hash: persistedHash,
      });
      if (recordError || !recorded || recorded.success !== true) {
        throw new Error(`Persisted transaction rebroadcast but broadcast state was not recorded: ${recordError?.message || JSON.stringify(recorded)}`);
      }

      return {
        processed: true,
        withdrawalId: withdrawal.id,
        txHash: persistedHash,
        ...(existingBroadcast.nonce !== null ? { nonce: Number(existingBroadcast.nonce) } : {}),
        status: 'BROADCASTED',
      };
    }

    // A successful query returning no row is the only event that opens the
    // verified-unbroadcast refund path. Read errors and existing payload rows
    // leave the worker fail-closed.
    isLocalCheckStage = true;

    const resolveApprovedWithdrawalKytId = async (): Promise<{
      screeningId: string;
      evaluatedAtIso: string;
      policyVersion: string;
    }> => {
      if (!withdrawal.user_id) {
        throw new Error('WITHDRAWAL_KYT_USER_MISSING: Cannot verify withdrawal KYT audit without user_id.');
      }
      const expectedNet = normalizeNetworkCode(network);
      const expectedContract =
        CANONICAL_CHAIN_CONTRACTS[
          `${assetSymbol}:${expectedNet}` as keyof typeof CANONICAL_CHAIN_CONTRACTS
        ] ?? null;
      const { data: kytRows, error: kytErr } = await supabaseAdmin
        .from('onchain_kyt_screenings')
        .select('id, operation_id, user_id, screening_reference, transaction_screening_reference, counterparty_addresses, participant_addresses, transaction_focus_address, transaction_decision, network_code, asset_code, token_contract, decision, canonical_outcome, policy_version, raw_response_sha256, risk_path_status, warnings, partial_evidence, deprecated_endpoint_detected, evaluated_at, expires_at')
        .eq('operation_type', 'withdrawal')
        .eq('direction', 'withdrawal')
        .eq('operation_id', withdrawal.id)
        .eq('user_id', withdrawal.user_id)
        .order('evaluated_at', { ascending: false })
        .limit(1);
      if (kytErr || !Array.isArray(kytRows)) {
        throw new Error('WITHDRAWAL_KYT_AUDIT_UNAVAILABLE: Unable to verify approved KYT record before signing.');
      }
      const isEvmNet = expectedNet === 'ERC20' || expectedNet === 'BEP20';
      const nowMs = Date.now();
      // Inspect only the newest persisted record for this exact withdrawal.
      // Never skip a newer REVIEW/BLOCKED/UNAVAILABLE row to reuse an older approval.
      const match = kytRows[0];
      const rowNet = match ? normalizeNetworkCode(String(match.network_code || '')) : '';
      const rowAsset = match ? String(match.asset_code || '').toUpperCase().trim() : '';
      const operationMatches = Boolean(match && String(match.operation_id || '').toLowerCase() === String(withdrawal.id).toLowerCase());
      const userMatches = Boolean(match && String(match.user_id || '').toLowerCase() === String(withdrawal.user_id).toLowerCase());
      const contractMatches = !expectedContract || Boolean(match?.token_contract && (
        isEvmNet
          ? String(match.token_contract).trim().toLowerCase() === expectedContract.toLowerCase()
          : String(match.token_contract).trim() === expectedContract
      ));
      const addresses = Array.isArray(match?.counterparty_addresses) ? match.counterparty_addresses : [];
      const participants = Array.isArray(match?.participant_addresses) ? match.participant_addresses : [];
      const addressMatches = addresses.some((addr: unknown) =>
        typeof addr === 'string' && (isEvmNet
          ? addr.trim().toLowerCase() === destination.toLowerCase()
          : addr.trim() === destination),
      );
      const focusMatches = typeof match?.transaction_focus_address === 'string' && (
        isEvmNet
          ? match.transaction_focus_address.trim().toLowerCase() === destination.toLowerCase()
          : match.transaction_focus_address.trim() === destination
      );
      const evaluatedMs = match?.evaluated_at ? Date.parse(String(match.evaluated_at)) : Number.NaN;
      const expiresMs = match?.expires_at ? Date.parse(String(match.expires_at)) : Number.NaN;
      const fresh = Number.isFinite(evaluatedMs) && evaluatedMs <= nowMs + 60_000 && nowMs - evaluatedMs <= 15 * 60_000;
      const notExpired = Number.isFinite(expiresMs) && expiresMs > nowMs;
      const evidenceComplete = Boolean(
        match &&
        typeof match.screening_reference === 'string' && match.screening_reference.trim() &&
        typeof match.transaction_screening_reference === 'string' && match.transaction_screening_reference.trim() &&
        typeof match.raw_response_sha256 === 'string' && /^[a-f0-9]{64}$/i.test(match.raw_response_sha256) &&
        match.risk_path_status === 'complete' &&
        match.transaction_decision === 'allow' &&
        Array.isArray(match.warnings) && match.warnings.length === 0 &&
        participants.length > 0 && participants.length <= 100 &&
        match.partial_evidence === false && match.deprecated_endpoint_detected === false
      );
      if (
        match && match.decision === 'APPROVED' && match.canonical_outcome === 'APPROVED' &&
        match.policy_version && operationMatches && userMatches && rowNet === expectedNet &&
        rowAsset === assetSymbol && contractMatches && addressMatches && focusMatches &&
        evidenceComplete && fresh && notExpired
      ) {
        return {
          screeningId: String(match.id),
          evaluatedAtIso: String(match.evaluated_at),
          policyVersion: String(match.policy_version),
        };
      }

      // Stale or missing pre-signing KYT triggers fresh fail-closed worker re-screening.
      const rescreenNet = expectedNet === 'ERC20' ? 'ERC20' : expectedNet === 'BEP20' ? 'BEP20' : expectedNet === 'TRC20' ? 'TRC20' : expectedNet;
      const freshResult = await screenOnchainOperation({
        direction: 'withdrawal',
        asset: assetSymbol as 'BTC' | 'LTC' | 'ETH' | 'USDT',
        networkCode: rescreenNet as 'BTC' | 'LTC' | 'ETH' | 'ERC20' | 'BEP20' | 'BSC' | 'TRC20' | 'TRON',
        address: destination,
        tokenContract: expectedContract,
        amountUsd: Number(withdrawal.usd_equivalent ?? 0),
        amountNative: String(withdrawal.amount ?? ''),
        userId: String(withdrawal.user_id),
      });
      const { data: insertedAudit, error: insertErr } = await supabaseAdmin
        .from('onchain_kyt_screenings')
        .insert({
          operation_type: 'withdrawal',
          operation_id: withdrawal.id,
          user_id: withdrawal.user_id,
          direction: 'withdrawal',
          network_code: expectedNet,
          asset_code: assetSymbol,
          token_contract: expectedContract,
          counterparty_addresses: [destination],
          tx_hash: null,
          provider_name: freshResult.providerName,
          decision: freshResult.decision,
          canonical_outcome: freshResult.outcome ?? null,
          policy_version: freshResult.policyVersion ?? KYT_POLICY_VERSION,
          provider_contract_version: freshResult.providerContractVersion ?? null,
          raw_response_sha256: freshResult.rawResponseSha256 ?? null,
          risk_path_status: freshResult.riskPathStatus ?? null,
          sanitized_evidence: freshResult.sanitizedEvidence ?? {},
          warnings: freshResult.warnings ?? [],
          partial_evidence: freshResult.partialEvidence ?? false,
          deprecated_endpoint_detected: freshResult.deprecatedEndpointDetected ?? false,
          participant_addresses: freshResult.participantAddresses ?? [],
          expires_at: freshResult.expiresAtIso ?? null,
          risk_score: freshResult.riskScore,
          reason_codes: freshResult.reasonCodes,
          screening_reference: freshResult.screeningId,
          transaction_screening_reference: freshResult.transactionScreeningReference ?? null,
          transaction_risk_score: freshResult.transactionRiskScore ?? null,
          transaction_risk_level: freshResult.transactionRiskLevel ?? null,
          transaction_decision: freshResult.transactionDecision ?? null,
          transaction_block_number: freshResult.transactionBlockNumber ?? null,
          transaction_focus_address: freshResult.transactionFocusAddress ?? null,
          evaluated_at: freshResult.evaluatedAtIso,
        })
        .select('id, screening_reference, evaluated_at, policy_version')
        .maybeSingle();
      const freshEvalMs = Date.parse(String(freshResult.evaluatedAtIso || ''));
      const freshExpiryMs = Date.parse(String(freshResult.expiresAtIso || ''));
      const freshEvidenceComplete = Boolean(
        freshResult.decision === 'APPROVED' && freshResult.outcome === 'APPROVED' &&
        freshResult.screeningId && freshResult.transactionScreeningReference &&
        typeof freshResult.rawResponseSha256 === 'string' && /^[a-f0-9]{64}$/i.test(freshResult.rawResponseSha256) &&
        freshResult.riskPathStatus === 'complete' && freshResult.transactionDecision === 'allow' &&
        Array.isArray(freshResult.warnings) && freshResult.warnings.length === 0 &&
        Array.isArray(freshResult.participantAddresses) && freshResult.participantAddresses.length > 0 &&
        freshResult.partialEvidence === false && freshResult.deprecatedEndpointDetected === false &&
        Number.isFinite(freshEvalMs) && freshEvalMs <= Date.now() + 60_000 && Date.now() - freshEvalMs <= 15 * 60_000 &&
        Number.isFinite(freshExpiryMs) && freshExpiryMs > Date.now() && freshResult.policyVersion
      );
      if (insertErr || !insertedAudit?.id || !freshEvidenceComplete) {
        throw new Error('WITHDRAWAL_KYT_APPROVAL_MISSING: No complete, persisted, approved KYT screening record matches this withdrawal.');
      }
      return {
        screeningId: String(insertedAudit.id),
        evaluatedAtIso: String(freshResult.evaluatedAtIso),
        policyVersion: String(freshResult.policyVersion),
      };
    };

    const buildApprovalDigest = (): string =>
      createHash('sha256')
        .update([
          'wayones-withdrawal-approval',
          String(withdrawal.id),
          String(withdrawal.user_id || ''),
          normalizeNetworkCode(network),
          assetSymbol,
          destination,
          amountStr,
        ].join('|'))
        .digest('hex');

    // BRANCH A: TRON Network (TRC-20 USDT)
    if (normalizeNetworkCode(network) === 'TRC20') {
      if (assetSymbol !== 'USDT' || !isValidTronAddress(destination)) {
        throw new Error('Only USDT TRC20 withdrawals to a valid TRON address are supported');
      }

      let prepared: { txHash: string; signedTransaction: Record<string, unknown>; signerAddress: string };
      if (remoteSigner) {
        const kytAudit = await resolveApprovedWithdrawalKytId();
        const signerAddress = await getTronHotWalletAddress();
        const tronWeb = await getTronWeb(false);
        const rawAmount = parseUnitsTron(amountStr, TRON_CONFIG.usdtDecimals).toString();
        const trigger = await tronWeb.transactionBuilder.triggerSmartContract(
          TRON_CONFIG.usdtContract,
          'transfer(address,uint256)',
          { feeLimit: 100_000_000, callValue: 0 },
          [
            { type: 'address', value: destination },
            { type: 'uint256', value: rawAmount },
          ],
          tronWeb.address.toHex(signerAddress),
        );
        if (!trigger?.result?.result || !trigger?.transaction) {
          throw new Error('TRON node did not create a valid TRC-20 transfer transaction');
        }
        const txJson = trigger.transaction as unknown as Record<string, unknown>;
        const rawDataHex = String(txJson.raw_data_hex || '').replace(/^0x/i, '').toLowerCase();
        const txHash = createHash('sha256').update(Buffer.from(rawDataHex, 'hex')).digest('hex').toLowerCase();
        const rawMeta = (txJson.raw_data && typeof txJson.raw_data === 'object')
          ? (txJson.raw_data as Record<string, unknown>)
          : null;
        const tronMetadata =
          rawMeta &&
          typeof rawMeta.ref_block_bytes === 'string' &&
          typeof rawMeta.ref_block_hash === 'string' &&
          Number.isFinite(Number(rawMeta.expiration))
            ? {
                expirationMs: Number(rawMeta.expiration),
                refBlockBytes: String(rawMeta.ref_block_bytes),
                refBlockHash: String(rawMeta.ref_block_hash),
                feeLimitSun: String(rawMeta.fee_limit ?? '100000000'),
                timestampMs: Number.isFinite(Number(rawMeta.timestamp)) ? Number(rawMeta.timestamp) : undefined,
              }
            : undefined;
        const rawUsd = Number((pairedWithdrawal as { usd_equivalent?: unknown }).usd_equivalent);
        const intent: SigningIntentContract = {
          requestId: randomUUID(),
          idempotencyKey: `wd:${withdrawal.id}:trc20:${txHash.slice(0, 16)}`,
          operationId: `wd:${withdrawal.id}`,
          operationType: 'WITHDRAWAL',
          asset: 'USDT',
          networkCode: 'TRC20',
          tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:TRC20'],
          tokenDecimals: 6,
          sourceHotWalletAddress: signerAddress,
          destinationAddress: destination,
          amountBaseUnits: rawAmount,
          maxFeeBaseUnits: '100000000',
          nonceOrUtxoDigest: txHash,
          approvalDigest: buildApprovalDigest(),
          expiresAtIso: new Date(Date.now() + 5 * 60_000).toISOString(),
          policyContext: {
            initiatorUserId: String(withdrawal.user_id || '').trim() || undefined,
            ...(Number.isFinite(rawUsd) && rawUsd > 0 ? { usdAmount: rawUsd } : {}),
            kytDecision: 'APPROVED',
            kytOutcome: 'APPROVED',
            kytScreeningId: kytAudit.screeningId,
            kytPolicyVersion: kytAudit.policyVersion,
            kytEvaluatedAtIso: kytAudit.evaluatedAtIso,
            tronRawDataHex: rawDataHex,
            tronContractType: 'TriggerSmartContract',
            ...(tronMetadata ? { tronMetadata } : {}),
          },
        };
        const envelope = await signCanonicalIntentWithAttestor({
          signer: remoteSigner,
          intent,
          attestorClient: options?.attestorClient,
          expectedTxHash: txHash,
        });
        const signedTransaction: Record<string, unknown> = {
          ...txJson,
          txID: txHash,
          signature: [envelope.rawSignedTxHex.replace(/^0x/i, '').toLowerCase()],
        };
        const payloadVerify = verifyTronSignedWithdrawalPayload({
          txHash,
          signedTransaction,
          expectedSenderHex: tronWeb.address.toHex(signerAddress),
          expectedDestinationHex: tronWeb.address.toHex(destination),
          expectedTokenContractHex: tronWeb.address.toHex(TRON_CONFIG.usdtContract),
          expectedAmountUnits: rawAmount,
        });
        if (!payloadVerify.verified) {
          throw new Error(`TRON signed payload failed independent verification: ${payloadVerify.reason}`);
        }
        prepared = { txHash, signedTransaction, signerAddress };
      } else {
        prepared = await prepareSignedTrc20Transfer({
          toAddress: destination,
          amount: amountStr,
        });
      }
      broadcastTxHash = prepared.txHash;
      // From this point onward, a DB timeout may have persisted the signed bytes.
      // Never automatically refund; preserve the reservation for exact-byte recovery.
      isLocalCheckStage = false;

      const { data: persisted, error: persistError } = await supabaseAdmin.rpc('persist_signed_onchain_withdrawal', {
        p_withdrawal_id: withdrawal.id,
        p_worker_id: workerId,
        p_network: 'TRC20',
        p_signed_tx: JSON.stringify(prepared.signedTransaction),
        p_tx_hash: prepared.txHash,
        p_nonce: null,
        p_signer_address: prepared.signerAddress,
      });
      if (persistError || !persisted || persisted.success !== true) {
        throw new Error(`TRON signed payload was not durably confirmed: ${persistError?.message || JSON.stringify(persisted)}`);
      }

      const payloadCheck = await verifyDurableTronWithdrawalPayload(withdrawal, undefined, prepared.signedTransaction);
      if (!payloadCheck.verified) {
        throw new Error(`Newly persisted TRON payload failed payout-intent verification: ${payloadCheck.reason}`);

      }

      await assertLatestApprovedWithdrawalKyt({ withdrawal, network, assetSymbol, destination });
    if (!(await isWithdrawalDispatchAllowed(assetSymbol, network))) {
        return {
          processed: false,
          withdrawalId: withdrawal.id,
          error: 'WITHDRAWAL_DISPATCH_CONTROLS_CLOSED',
        };
      }
      const sent = await broadcastSignedTrc20Transfer(prepared.signedTransaction);
      if (sent.txHash.toLowerCase() !== prepared.txHash.toLowerCase()) {
        throw new Error('TRON broadcast returned a different hash than the durable signed payload');
      }

      const { data: recorded, error: recordError } = await supabaseAdmin.rpc('record_onchain_withdrawal_broadcast', {
        p_withdrawal_id: withdrawal.id,
        p_worker_id: workerId,
        p_tx_hash: prepared.txHash,
      });
      if (recordError || !recorded || recorded.success !== true) {
        throw new Error(`TRON transaction ${prepared.txHash} broadcast but durable broadcast state was not recorded: ${recordError?.message || JSON.stringify(recorded)}`);
      }

      return {
        processed: true,
        withdrawalId: withdrawal.id,
        txHash: prepared.txHash,
        status: 'BROADCASTED',
      };
    }

    // BRANCH B: BTC/LTC UTXO withdrawals. Inputs are independently confirmed
    // by two providers, parent bytes are compared/verified, shared reservations
    // are committed before signing, and only immutable persisted bytes are broadcast.
    const normNet = normalizeNetworkCode(network);
    if (normNet === 'BTC' || normNet === 'LTC') {
      if (
        process.env.ENABLE_UTXO_WITHDRAWALS !== 'true' ||
        assetSymbol !== normNet
      ) {
        throw new Error('UTXO withdrawal pair or release interlock is not enabled.');
      }
      const utxoNetwork = normNet as 'BTC' | 'LTC';
      const { data: currentReservations, error: currentReservationError } = await supabaseAdmin
        .from('utxo_reservations')
        .select('txid,vout,value_sat,status,network')
        .eq('withdrawal_id', withdrawal.id);

      if (currentReservationError || !Array.isArray(currentReservations)) {
        throw new Error('Unable to inspect existing shared UTXO reservations; no signing attempted.');
      }
      if (currentReservations.some((row: any) =>
        String(row.network).toUpperCase() !== utxoNetwork ||
        !['RESERVED'].includes(String(row.status).toUpperCase())
      )) {
        isLocalCheckStage = false;
        throw new Error('Existing UTXO reservations are no longer in unsigned RESERVED state; operator reconciliation required.');
      }

      const plan = await prepareUtxoWithdrawalPlan({
        network: utxoNetwork,
        destinationAddress: destination,
        amount: amountStr,
        maximumFee: String(withdrawal.fee ?? '0'),
        existingReservations: currentReservations.length
          ? currentReservations.map((row: any) => ({
              txid: String(row.txid).toLowerCase(),
              vout: Number(row.vout),
              value_sat: String(row.value_sat),
            }))
          : undefined,
      });

      // A reservation RPC can commit even when its response is lost. From this
      // point all failures preserve the wallet lock; automatic refund is forbidden.
      isLocalCheckStage = false;
      const { data: reservationResult, error: reservationError } = await supabaseAdmin.rpc(
        'reserve_utxos_for_withdrawal',
        {
          p_withdrawal_id: withdrawal.id,
          p_worker_id: workerId,
          p_network: utxoNetwork,
          p_utxos: plan.inputs.map((input) => ({
            txid: input.txid,
            vout: input.vout,
            value_sat: input.value_sat,
          })),
          p_lease_seconds: 300,
        },
      );
      if (
        reservationError ||
        !reservationResult ||
        reservationResult.success !== true ||
        Number(reservationResult.count) !== plan.inputs.length
      ) {
        throw new Error('Shared UTXO input reservations were not durably confirmed: ' +
          (reservationError?.message || JSON.stringify(reservationResult)));
      }

      let signed: { network: 'BTC' | 'LTC'; txid: string; rawTransactionHex: string; intent: SignedUtxoIntent; feeSat: string };
      if (remoteSigner) {
        const kytAudit = await resolveApprovedWithdrawalKytId();
        const btcNetworkParams = utxoNetwork === 'BTC' ? bitcoin.networks.bitcoin : LITECOIN_MAINNET_PARAMS;
        const hotWalletScriptHex = bitcoin.address
          .toOutputScript(plan.hotWalletAddress, btcNetworkParams)
          .toString('hex');
        const nonceOrUtxoDigest = createHash('sha256')
          .update(plan.inputs.map((inp) => `${inp.txid}:${inp.vout}:${inp.value_sat}`).join('|'))
          .digest('hex');
        const utxoOutputsSpec: Array<{ address: string; valueSat: string; role: 'payout' | 'change' }> = [
          { address: destination, valueSat: plan.amountSat, role: 'payout' },
          ...(BigInt(plan.changeSat) > 0n
            ? [{ address: plan.hotWalletAddress, valueSat: plan.changeSat, role: 'change' as const }]
            : []),
        ];
        const utxoInputsWithScripts = plan.inputs.map((inp) => ({
          txid: inp.txid,
          vout: inp.vout,
          valueSat: inp.value_sat,
          scriptPubKeyHex: hotWalletScriptHex,
        }));
        const psbtBundle =
          utxoNetwork === 'BTC'
            ? buildUnsignedBitcoinPsbtForIntent({
                network: 'BTC',
                inputs: utxoInputsWithScripts.map((inp) => ({
                  txid: inp.txid,
                  vout: inp.vout,
                  valueSat: inp.valueSat,
                  witnessUtxoScriptHex: inp.scriptPubKeyHex,
                })),
                outputs: utxoOutputsSpec,
              })
            : null;
        const rawUtxoUsd = Number((pairedWithdrawal as { usd_equivalent?: unknown }).usd_equivalent);
        const intent: SigningIntentContract = {
          requestId: randomUUID(),
          idempotencyKey: `wd:${withdrawal.id}:${utxoNetwork.toLowerCase()}:${nonceOrUtxoDigest.slice(0, 16)}`,
          operationId: `wd:${withdrawal.id}`,
          operationType: 'WITHDRAWAL',
          asset: utxoNetwork,
          networkCode: utxoNetwork,
          tokenContract: null,
          tokenDecimals: 8,
          sourceHotWalletAddress: plan.hotWalletAddress,
          destinationAddress: destination,
          amountBaseUnits: plan.amountSat,
          maxFeeBaseUnits: plan.feeSat,
          nonceOrUtxoDigest,
          approvalDigest: buildApprovalDigest(),
          expiresAtIso: new Date(Date.now() + 5 * 60_000).toISOString(),
          policyContext: {
            initiatorUserId: String(withdrawal.user_id || '').trim() || undefined,
            ...(Number.isFinite(rawUtxoUsd) && rawUtxoUsd > 0 ? { usdAmount: rawUtxoUsd } : {}),
            kytDecision: 'APPROVED',
            kytOutcome: 'APPROVED',
            kytScreeningId: kytAudit.screeningId,
            kytPolicyVersion: kytAudit.policyVersion,
            kytEvaluatedAtIso: kytAudit.evaluatedAtIso,
            utxoInputs: utxoInputsWithScripts,
            utxoOutputs: utxoOutputsSpec,
            ...(psbtBundle
              ? { psbtBase64: psbtBundle.psbtBase64, psbtDigest: psbtBundle.psbtDigest }
              : {}),
          },
        };
        const envelope = await signCanonicalIntentWithAttestor({
          signer: remoteSigner,
          intent,
          attestorClient: options?.attestorClient,
        });
        const rawTransactionHex = envelope.rawSignedTxHex.replace(/^0x/i, '').toLowerCase();
        const txid = envelope.txHash.toLowerCase();
        const signedIntent: SignedUtxoIntent = {
          format_version: 1,
          network: utxoNetwork,
          destination_address: destination,
          input_total_sat: plan.inputTotalSat,
          output_total_sat: plan.outputTotalSat,
          fee_sat: plan.feeSat,
          inputs: plan.inputs.map((inp) => ({
            txid: inp.txid,
            vout: inp.vout,
            value_sat: inp.value_sat,
          })),
          outputs: utxoOutputsSpec.map((out, index) => ({
            role: out.role,
            index,
            address: out.address,
            script_hex: bitcoin.address.toOutputScript(out.address, btcNetworkParams).toString('hex'),
            value_sat: out.valueSat,
          })),
        };
        const evidence = verifyBitcoinLikeSignedIntent({
          rawTransactionHex,
          expectedTxHash: txid,
          intent: signedIntent,
          expectedChangeAddress: BigInt(plan.changeSat) > 0n ? plan.hotWalletAddress : null,
        });
        if (!evidence.verified || evidence.feeSat !== plan.feeSat) {
          throw new Error(
            'Remote signed UTXO transaction failed independent intent verification: ' +
              (evidence.verified ? 'fee mismatch' : evidence.reason),
          );
        }
        signed = { network: utxoNetwork, txid, rawTransactionHex, intent: signedIntent, feeSat: plan.feeSat };
      } else {
        signed = await signUtxoWithdrawalPlan(plan);
      }
      broadcastTxHash = signed.txid;
      const { data: persisted, error: persistError } = await supabaseAdmin.rpc(
        'persist_signed_utxo_withdrawal',
        {
          p_withdrawal_id: withdrawal.id,
          p_worker_id: workerId,
          p_network: utxoNetwork,
          p_signed_tx: signed.rawTransactionHex,
          p_tx_hash: signed.txid,
          p_signed_utxo_intent: signed.intent,
        },
      );
      if (persistError || !persisted || persisted.success !== true) {
        throw new Error('UTXO signed transaction and manifest were not durably confirmed: ' +
          (persistError?.message || JSON.stringify(persisted)));
      }

      const { data: durableUtxo, error: durableUtxoError } = await supabaseAdmin
        .from('onchain_withdrawal_broadcasts')
        .select('network,signed_tx,tx_hash,nonce,status,signed_tx_sha256,payout_intent_hash,signed_utxo_intent,signed_utxo_intent_sha256')
        .eq('withdrawal_id', withdrawal.id)
        .maybeSingle();
      if (
        durableUtxoError ||
        !durableUtxo ||
        String(durableUtxo.network).toUpperCase() !== utxoNetwork ||
        String(durableUtxo.signed_tx || '').toLowerCase() !== signed.rawTransactionHex ||
        String(durableUtxo.tx_hash || '').toLowerCase() !== signed.txid ||
        String(durableUtxo.status || '').toUpperCase() !== 'READY_TO_BROADCAST' ||
        durableUtxo.nonce !== null
      ) {
        throw new Error('Persisted UTXO transaction does not exactly match the locally signed bytes.');
      }
      const payloadCheck = await verifyDurableUtxoWithdrawalPayload(withdrawal, durableUtxo);
      if (!payloadCheck.verified) {
        throw new Error('Newly persisted UTXO payload failed independent verification: ' + payloadCheck.reason);
      }

      await assertLatestApprovedWithdrawalKyt({ withdrawal, network, assetSymbol, destination });
    if (!(await isWithdrawalDispatchAllowed(assetSymbol, network))) {
        return {
          processed: false,
          withdrawalId: withdrawal.id,
          error: 'WITHDRAWAL_DISPATCH_CONTROLS_CLOSED',
        };
      }
      const sent = await broadcastSignedUtxoWithdrawal({
        network: utxoNetwork,
        rawTransactionHex: String(durableUtxo.signed_tx).toLowerCase(),
        expectedTxid: String(durableUtxo.tx_hash).toLowerCase(),
      });
      if (sent.txid.toLowerCase() !== signed.txid.toLowerCase()) {
        throw new Error('UTXO broadcast returned a different transaction ID than the durable signed payload.');
      }
      const { data: recorded, error: recordError } = await supabaseAdmin.rpc('record_onchain_withdrawal_broadcast', {
        p_withdrawal_id: withdrawal.id,
        p_worker_id: workerId,
        p_tx_hash: signed.txid,
      });
      if (recordError || !recorded || recorded.success !== true) {
        throw new Error('UTXO transaction was broadcast but its database transition was not confirmed: ' +
          (recordError?.message || JSON.stringify(recorded)));
      }
      return {
        processed: true,
        withdrawalId: withdrawal.id,
        txHash: signed.txid,
        status: 'BROADCASTED',
      };
    }

    // BRANCH C: EVM Networks (ERC20, BEP20)
    const chainConfig = SUPPORTED_EVM_CHAINS[normNet];
    if (!chainConfig || !['USDT', 'ETH'].includes(assetSymbol)) {
      throw new Error(`Unsupported canonical withdrawal pair ${assetSymbol}/${network}`);
    }
    if (assetSymbol === 'ETH' && normNet !== 'ERC20') {
      throw new Error('Native ETH withdrawal is only supported on Ethereum ERC20 network');
    }

    let provider: ethers.JsonRpcProvider;
    let signer: ethers.Wallet | null = null;
    let address: string | null = null;
    if (remoteSigner) {
      const addrOnly = await getEvmHotWalletProviderAndAddress(network);
      provider = addrOnly.provider;
      address = addrOnly.address;
      if (!address) {
        throw new Error(`EVM hot-wallet public address is unavailable for ${network}`);
      }
    } else {
      const localCreds = await getEvmHotWalletSigner(network);
      provider = localCreds.provider;
      signer = localCreds.signer;
      address = localCreds.address;
      if (!signer || !address) {
        throw new Error(`EVM hot-wallet signer is unavailable for ${network}`);
      }
    }
    const actualChain = await provider.getNetwork();
    if (Number(actualChain.chainId) !== chainConfig.chainId) {
      throw new Error(`EVM RPC chain mismatch for ${network}: expected ${chainConfig.chainId}, received ${actualChain.chainId}`);
    }

    // Complete fallible quote/estimation work before reserving a sequential nonce.
    const feeOverrides = await getEip1559FeeOverrides(provider, 1.25);
    const isNativeTransfer = assetSymbol === chainConfig.nativeSymbol;
    let unsignedTx: ethers.TransactionRequest;
    let evmAmountBaseUnits: string;
    let evmCalldataHex = '0x';
    let evmTokenContract: string | null = null;

    if (isNativeTransfer) {
      const nativeValue = ethers.parseUnits(amountStr, chainConfig.nativeDecimals);
      evmAmountBaseUnits = nativeValue.toString();
      const gasLimit = await provider.estimateGas({ from: address, to: destination, value: nativeValue });
      unsignedTx = {
        to: destination,
        value: nativeValue,
        gasLimit,
        chainId: chainConfig.chainId,
        ...feeOverrides,
      };
    } else {
      const contractAddress = getTokenContractAddress(network, assetSymbol);
      if (!contractAddress) {
        throw new Error(`No approved token contract configured for ${assetSymbol} on ${network}`);
      }
      evmTokenContract = contractAddress;
      const tokenInterface = new ethers.Interface(ERC20_ABI);
      const tokenAmountUnits = ethers.parseUnits(amountStr, getTokenDecimals(network, assetSymbol));
      evmAmountBaseUnits = tokenAmountUnits.toString();
      const data = tokenInterface.encodeFunctionData('transfer', [
        destination,
        tokenAmountUnits,
      ]);
      evmCalldataHex = data;
      const gasLimit = await provider.estimateGas({ from: address, to: contractAddress, data });
      unsignedTx = {
        to: contractAddress,
        data,
        gasLimit,
        chainId: chainConfig.chainId,
        ...feeOverrides,
      };
    }

    // Reserve only when all validation, fee quoting and gas estimation succeeded.
    // If signing fails after this point, retain the reservation and retry this same nonce.
    const kytAuditForRemote = remoteSigner ? await resolveApprovedWithdrawalKytId() : null;
    const nonce = await allocateEvmNonce(withdrawal.id, workerId, network, address, provider);
    reservedEvmNonce = nonce;
    let signedTransaction: string;
    if (remoteSigner) {
      const gasLimitBig = BigInt(unsignedTx.gasLimit ?? 0n);
      const feePerGasBig = BigInt(unsignedTx.maxFeePerGas ?? unsignedTx.gasPrice ?? 0n);
      const maxFeeBaseUnits = (gasLimitBig * feePerGasBig).toString();
      const nonceDigest = createHash('sha256')
        .update(`${normNet}:${address.toLowerCase()}:${nonce}`)
        .digest('hex');
      const tokenDecimals = evmTokenContract
        ? getTokenDecimals(network, assetSymbol)
        : chainConfig.nativeDecimals;
      const gasParameters = {
        type: (unsignedTx.maxFeePerGas !== undefined && unsignedTx.maxFeePerGas !== null ? 2 : 0) as 0 | 2,
        gasLimit: gasLimitBig.toString(),
        ...(unsignedTx.maxFeePerGas !== undefined && unsignedTx.maxFeePerGas !== null
          ? { maxFeePerGas: BigInt(unsignedTx.maxFeePerGas).toString() }
          : {}),
        ...(unsignedTx.maxPriorityFeePerGas !== undefined && unsignedTx.maxPriorityFeePerGas !== null
          ? { maxPriorityFeePerGas: BigInt(unsignedTx.maxPriorityFeePerGas).toString() }
          : {}),
        ...(unsignedTx.gasPrice !== undefined && unsignedTx.gasPrice !== null
          ? { gasPrice: BigInt(unsignedTx.gasPrice).toString() }
          : {}),
      };
      const rawEvmUsd = Number((pairedWithdrawal as { usd_equivalent?: unknown }).usd_equivalent);
      const intent: SigningIntentContract = {
        requestId: randomUUID(),
        idempotencyKey: `wd:${withdrawal.id}:${normNet.toLowerCase()}:nonce:${nonce}`,
        operationId: `wd:${withdrawal.id}`,
        operationType: 'WITHDRAWAL',
        asset: assetSymbol as 'ETH' | 'USDT',
        networkCode: normNet as 'ERC20' | 'BEP20',
        chainId: chainConfig.chainId,
        tokenContract: evmTokenContract,
        tokenDecimals,
        sourceHotWalletAddress: address,
        destinationAddress: destination,
        amountBaseUnits: evmAmountBaseUnits,
        maxFeeBaseUnits,
        txNonce: nonce,
        nonceOrUtxoDigest: nonceDigest,
        approvalDigest: buildApprovalDigest(),
        expiresAtIso: new Date(Date.now() + 5 * 60_000).toISOString(),
        policyContext: {
          initiatorUserId: String(withdrawal.user_id || '').trim() || undefined,
          ...(Number.isFinite(rawEvmUsd) && rawEvmUsd > 0 ? { usdAmount: rawEvmUsd } : {}),
          kytDecision: 'APPROVED',
          kytOutcome: 'APPROVED',
          kytScreeningId: kytAuditForRemote!.screeningId,
          kytPolicyVersion: kytAuditForRemote!.policyVersion,
          kytEvaluatedAtIso: kytAuditForRemote!.evaluatedAtIso,
          calldataHex: evmCalldataHex,
          gasParameters,
        },
      };
      const envelope = await signCanonicalIntentWithAttestor({
        signer: remoteSigner,
        intent,
        attestorClient: options?.attestorClient,
      });
      signedTransaction = envelope.rawSignedTxHex.startsWith('0x')
        ? envelope.rawSignedTxHex
        : `0x${envelope.rawSignedTxHex}`;
    } else {
      signedTransaction = await signer!.signTransaction({ ...unsignedTx, nonce });
    }
    const txHash = ethers.keccak256(signedTransaction);
    broadcastTxHash = txHash;
    // Persist the exact serialized signed bytes before any blockchain broadcast.
    isLocalCheckStage = false;

    const { data: persisted, error: persistError } = await supabaseAdmin.rpc('persist_signed_onchain_withdrawal', {
      p_withdrawal_id: withdrawal.id,
      p_worker_id: workerId,
      p_network: normNet,
      p_signed_tx: signedTransaction,
      p_tx_hash: txHash,
      p_nonce: nonce,
      p_signer_address: address,
    });
    if (persistError || !persisted || persisted.success !== true) {
      throw new Error(`EVM signed payload was not durably confirmed: ${persistError?.message || JSON.stringify(persisted)}`);
    }

    const { data: durableEvmPayload, error: durableEvmPayloadError } = await supabaseAdmin
      .from('onchain_withdrawal_broadcasts')
      .select('network, signed_tx, tx_hash, nonce, status, signed_tx_sha256, payout_intent_hash')
      .eq('withdrawal_id', withdrawal.id)
      .maybeSingle();

    if (
      durableEvmPayloadError ||
      !durableEvmPayload ||
      normalizeNetworkCode(String(durableEvmPayload.network || '')) !== normNet ||
      String(durableEvmPayload.signed_tx || '') !== signedTransaction ||
      String(durableEvmPayload.tx_hash || '').toLowerCase() !== txHash.toLowerCase() ||
      Number(durableEvmPayload.nonce) !== nonce ||
      String(durableEvmPayload.status || '').toUpperCase() !== 'READY_TO_BROADCAST'
    ) {
      throw new Error(`Persisted EVM payload does not exactly match the signed payout: ${durableEvmPayloadError?.message || 'durable payload mismatch'}`);
    }

    const payloadCheck = verifyPersistedEvmWithdrawalPayload({
      signedBytes: String(durableEvmPayload.signed_tx),
      txHash: String(durableEvmPayload.tx_hash),
      network: normNet,
      assetSymbol,
      amount: amountStr,
      destination,
      expectedSender: address,
      expectedNonce: nonce,
      signedTxSha256: durableEvmPayload.signed_tx_sha256,
      payoutIntentHash: durableEvmPayload.payout_intent_hash,
    });
    if (!payloadCheck.verified) {
      throw new Error(`Newly persisted EVM payload failed payout-intent verification: ${payloadCheck.reason}`);
    }

    await assertLatestApprovedWithdrawalKyt({ withdrawal, network, assetSymbol, destination });
    if (!(await isWithdrawalDispatchAllowed(assetSymbol, network))) {
      return {
        processed: false,
        withdrawalId: withdrawal.id,
        error: 'WITHDRAWAL_DISPATCH_CONTROLS_CLOSED',
      };
    }
    const sent = await provider.broadcastTransaction(String(durableEvmPayload.signed_tx));
    if (sent.hash.toLowerCase() !== txHash.toLowerCase()) {
      throw new Error('EVM broadcast returned a different hash than the durable signed payload');
    }

    const { data: recorded, error: recordError } = await supabaseAdmin.rpc('record_onchain_withdrawal_broadcast', {
      p_withdrawal_id: withdrawal.id,
      p_worker_id: workerId,
      p_tx_hash: txHash,
    });
    if (recordError || !recorded || recorded.success !== true) {
      throw new Error(`EVM transaction ${txHash} broadcast but durable broadcast state was not recorded: ${recordError?.message || JSON.stringify(recorded)}`);
    }

    return {
      processed: true,
      withdrawalId: withdrawal.id,
      txHash,
      nonce,
      status: 'BROADCASTED',
    };

  } catch (err: any) {
    console.error(`[Withdrawal Worker] Failed dispatching withdrawal ${withdrawal.id}:`, safeErrorLabel(err));

    if (isLocalCheckStage && String(err?.message || '').startsWith('HOT_WALLET_NONCE_STREAM_BUSY:')) {
      // Another operation owns the preceding nonce on this same hot wallet.
      // Keep this withdrawal queued for lease-based retry; do not refund funds.
      return {
        processed: false,
        withdrawalId: withdrawal.id,
        status: 'NONCE_STREAM_WAITING',
        error: String(err.message).slice(0, 1000),
      };
    }

    if (isLocalCheckStage) {
      // The nonce RPC may have committed even if its response was lost. Inspect the
      // durable reservation before refunding; an unsigned reserved EVM nonce must
      // be retried byte-for-byte at the same nonce, never silently discarded.
      if (['ERC20', 'BEP20'].includes(normalizeNetworkCode(network))) {
        const { data: nonceReservation, error: nonceReservationError } = await supabaseAdmin
          .from('onchain_withdrawal_nonce_reservations')
          .select('nonce, status')
          .eq('withdrawal_id', withdrawal.id)
          .maybeSingle();
        if (nonceReservationError) {
          console.error(`[Withdrawal Worker] Cannot verify nonce reservation for ${withdrawal.id}; refund withheld:`, safeErrorLabel(nonceReservationError));
          return {
            processed: false,
            withdrawalId: withdrawal.id,
            ...(reservedEvmNonce !== null ? { nonce: reservedEvmNonce } : {}),
            status: 'NONCE_RESERVATION_CHECK_REQUIRED',
            error: 'Nonce reservation state could not be verified; funds remain reserved.',
          };
        }
        if (nonceReservation) {
          const reservationStatus = String(nonceReservation.status || '').toUpperCase();
          const originalError = String(err?.message || 'Unknown nonce allocation error');
          const nonceNeedsManualReconciliation =
            /already consumed on-chain|no longer unsigned|exact durable transaction recovery is required/i.test(originalError);
          const canRetrySameReservedNonce =
            reservationStatus === 'RESERVED' && !nonceNeedsManualReconciliation;
          console.warn(`[Withdrawal Worker] Preserving EVM nonce ${nonceReservation.nonce} for ${withdrawal.id} in ${reservationStatus}; automatic refund blocked pending exact-nonce retry/reconciliation.`);
          return {
            processed: false,
            withdrawalId: withdrawal.id,
            nonce: Number(nonceReservation.nonce),
            status: canRetrySameReservedNonce ? 'NONCE_RESERVED_RETRY' : 'NONCE_RESERVATION_RECONCILIATION_REQUIRED',
            error: `Nonce reservation remains ${reservationStatus}; ${nonceNeedsManualReconciliation ? 'the chain reports this nonce is already consumed or its signed state is inconsistent, so operator reconciliation is required. ' : 'funds stay reserved and the nonce must not be reused. '}Original error: ${originalError}`,
          };
        }
      }

      console.warn(`[Withdrawal Worker] Pre-broadcast validation failure: refunding withdrawal ${withdrawal.id}`);
      try {
        const { data: refundData, error: refundError } = await supabaseAdmin.rpc('process_failed_withdrawal_with_dispatch_lease', {
          p_withdrawal_id: withdrawal.id,
          p_worker_id: workerId,
          p_error_reason: err.message || 'Transaction pre-broadcast validation failure',
          p_actual_gas_amount: 0,
          p_gas_asset: null,
          p_is_verified_unbroadcast: true,
        });
        if (refundError || !refundData || refundData.success !== true) {
          throw new Error(refundError?.message || 'Refund RPC did not confirm successful settlement');
        }
        return {
          processed: true,
          withdrawalId: withdrawal.id,
          status: 'FAILED',
          error: `Pre-broadcast failure. Refund successful: ${err.message}`,
        };
      } catch (refundErr: any) {
        console.error(`[Withdrawal Worker] Refund RPC failed for ${withdrawal.id}:`, safeErrorLabel(refundErr));
        return {
          processed: false,
          withdrawalId: withdrawal.id,
          status: 'REFUND_PENDING_RECONCILIATION',
          error: `Pre-broadcast failure; refund was not confirmed and funds may remain reserved. Manual reconciliation required. Original error: ${err.message}`,
        };
      }
    } else {
      // A durable-payload read failure or malformed persisted record may leave
      // the transaction hash unknown to this process. Never invent an ambiguity
      // transition with an empty hash, and never attempt an unbroadcast refund.
      if (!broadcastTxHash) {
        console.error(`[Withdrawal Worker] Durable signed payload state is unverified for ${withdrawal.id}; funds remain reserved for reconciliation.`);
        return {
          processed: false,
          withdrawalId: withdrawal.id,
          status: 'DURABLE_PAYLOAD_RECONCILIATION_REQUIRED',
          error: 'The signed transaction state could not be verified. No automatic refund or replacement transaction was attempted.',
        };
      }

      console.warn(`[Withdrawal Worker] Ambiguous broadcast result for withdrawal ${withdrawal.id}. Transitioning to AMBIGUOUS_BROADCAST and preserving funds reservation.`);
      try {
        const { data: ambiguousData, error: ambiguousError } = await supabaseAdmin.rpc('mark_withdrawal_ambiguous_broadcast', {
          p_withdrawal_id: withdrawal.id,
          p_worker_id: workerId,
          p_tx_hash: broadcastTxHash,
          p_error_reason: `Ambiguous broadcast error: ${err.message}`,
        });
        if (ambiguousError || !ambiguousData || ambiguousData.success !== true) {
          throw new Error(ambiguousError?.message || 'Atomic ambiguous-broadcast RPC did not confirm success');
        }
      } catch (statusErr) {
        // Funds remain reserved. Do not attempt an automatic refund when broadcast outcome is uncertain.
        console.error(`[Withdrawal Worker] Atomic AMBIGUOUS_BROADCAST transition failed for ${withdrawal.id}; manual reconciliation required:`, safeErrorLabel(statusErr));
      }

      return {
        processed: true,
        withdrawalId: withdrawal.id,
        ...(broadcastTxHash ? { txHash: broadcastTxHash } : {}),
        status: 'AMBIGUOUS_BROADCAST',
        error: `Ambiguous broadcast error: ${err.message}. Funds remain reserved in in_withdrawal pending manual/reconciliation resolution.`,
      };
    }
  }
}

type VerifiedEvmWithdrawalReceiptProof = Extract<
  Awaited<ReturnType<typeof getFinalizedEvmWithdrawalReceiptProof>>,
  { verified: true }
>;

type VerifiedEvmWithdrawalPayoutEvidence = Extract<
  Awaited<ReturnType<typeof verifyEvmWithdrawalEvidence>>,
  { verified: true }
>;

async function persistEvmWithdrawalReceiptProof(
  withdrawal: {
    id: string;
    network: string;
    asset_symbol: string | null;
    amount: string | number;
    to_address: string | null;
  },
  proof: VerifiedEvmWithdrawalReceiptProof,
  confirmationWorkerId: string,
  payoutEvidence: VerifiedEvmWithdrawalPayoutEvidence | null
): Promise<void> {
  if (
    (proof.receiptStatus === 1 && !payoutEvidence) ||
    (proof.receiptStatus === 0 && payoutEvidence !== null)
  ) {
    throw new Error('EVM receipt status and payout-event evidence type do not match');
  }

  const { data: durable, error: durableError } = await supabaseAdmin
    .from('onchain_withdrawal_broadcasts')
    .select('network, signed_tx, tx_hash, nonce, status, signed_tx_sha256, payout_intent_hash')
    .eq('withdrawal_id', withdrawal.id)
    .maybeSingle();
  if (
    durableError ||
    !durable ||
    !durable.signed_tx ||
    !durable.tx_hash ||
    !durable.signed_tx_sha256 ||
    !durable.payout_intent_hash
  ) {
    throw new Error(`Durable EVM signed withdrawal payload is unavailable: ${durableError?.message || 'missing broadcast row or integrity hashes'}`);
  }

  const durableSignedBytes = String(durable.signed_tx);
  const payloadCheck = verifyPersistedEvmWithdrawalPayload({
    signedBytes: durableSignedBytes,
    txHash: String(durable.tx_hash),
    network: String(durable.network),
    assetSymbol: String(withdrawal.asset_symbol || ''),
    amount: String(withdrawal.amount),
    destination: String(withdrawal.to_address || ''),
    expectedSender: proof.signerAddress,
    expectedNonce: proof.transactionNonce,
    signedTxSha256: String(durable.signed_tx_sha256),
    payoutIntentHash: String(durable.payout_intent_hash),
  });

  if (
    normalizeNetworkCode(String(withdrawal.network || '')) !== proof.network ||
    String(durable.tx_hash).toLowerCase() !== proof.txHash.toLowerCase() ||
    !['READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED'].includes(String(durable.status || '').toUpperCase()) ||
    Number(durable.nonce) !== proof.transactionNonce ||
    !payloadCheck.verified
  ) {
    throw new Error(`Persisted EVM bytes or payout intent do not match the finalized receipt proof: ${payloadCheck.verified ? 'durable identity mismatch' : payloadCheck.reason}`);
  }

  const { data, error } = await supabaseAdmin.rpc('record_evm_withdrawal_receipt_proof_with_confirmation_lease', {
    p_withdrawal_id: withdrawal.id,
    p_network: proof.network,
    p_tx_hash: proof.txHash,
    p_receipt_status: proof.receiptStatus,
    p_chain_id: proof.chainId,
    p_transaction_nonce: proof.transactionNonce,
    p_signer_address: proof.signerAddress,
    p_block_number: proof.blockNumber,
    p_block_hash: proof.blockHash,
    p_confirmations: proof.confirmations,
    p_gas_used: proof.gasUsed,
    p_effective_gas_price: proof.effectiveGasPrice,
    p_confirmation_worker_id: confirmationWorkerId,
    p_payout_kind: payoutEvidence?.kind ?? null,
    p_payout_from_address: payoutEvidence?.fromAddress ?? null,
    p_payout_to_address: payoutEvidence?.toAddress ?? null,
    p_payout_amount_units: payoutEvidence?.amountUnits ?? null,
    p_payout_token_contract_address: payoutEvidence?.tokenContract ?? null,
    p_payout_event_index: payoutEvidence?.eventIndex ?? null,
  });
  if (error || !data || data.success !== true) {
    throw new Error(`EVM withdrawal receipt proof could not be persisted: ${error?.message || data?.message || 'RPC did not confirm success'}`);
  }
}

async function recordEvmWithdrawalNonceIncident(params: {
  withdrawalId: string;
  network: string;
  walletAddress: string;
  expectedNonce: number;
  expectedTxHash: string;
  observedLatestNonce: number;
  observedPendingNonce: number;
  reason: string;
  confirmationWorkerId: string;
}): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('record_evm_withdrawal_nonce_incident_with_confirmation_lease', {
    p_withdrawal_id: params.withdrawalId,
    p_network: params.network,
    p_wallet_address: params.walletAddress,
    p_expected_nonce: params.expectedNonce,
    p_expected_tx_hash: params.expectedTxHash,
    p_observed_latest_nonce: params.observedLatestNonce,
    p_observed_pending_nonce: params.observedPendingNonce,
    p_reason: params.reason.slice(0, 1000),
    p_confirmation_worker_id: params.confirmationWorkerId,
  });
  if (error || !data || data.success !== true) {
    throw new Error(`EVM nonce incident could not be persisted: ${error?.message || data?.message || 'RPC did not confirm success'}`);
  }
}

async function invalidateEvmWithdrawalReceiptProof(
  withdrawalId: string,
  network: string,
  txHash: string,
  reason: string,
  confirmationWorkerId: string
): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('invalidate_evm_withdrawal_receipt_proof_with_confirmation_lease', {
    p_withdrawal_id: withdrawalId,
    p_network: network,
    p_tx_hash: txHash,
    p_reason: reason.slice(0, 1000),
    p_confirmation_worker_id: confirmationWorkerId,
  });
  if (error || !data || data.success !== true) {
    throw new Error(`EVM receipt proof invalidation failed: ${error?.message || data?.message || 'RPC did not confirm success'}`);
  }
}

async function invalidateTronWithdrawalReceiptProof(
  withdrawalId: string,
  txHash: string,
  reason: string,
  confirmationWorkerId: string
): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('invalidate_tron_withdrawal_receipt_proof_lease', {
    p_withdrawal_id: withdrawalId,
    p_tx_hash: txHash,
    p_reason: reason.slice(0, 1000),
    p_confirmation_worker_id: confirmationWorkerId,
  });
  if (error || !data || data.success !== true) {
    throw new Error(`TRON receipt proof invalidation failed: ${error?.message || data?.message || 'RPC did not confirm success'}`);
  }
}

function isValidTronGasAmount(value: string): boolean {
  const decimal = value.trim();
  if (!decimal) return false;

  const separator = decimal.indexOf('.');
  if (separator >= 0 && decimal.indexOf('.', separator + 1) >= 0) return false;

  const whole = separator >= 0 ? decimal.slice(0, separator) : decimal;
  const fraction = separator >= 0 ? decimal.slice(separator + 1) : '';
  if (!whole || (separator >= 0 && (fraction.length < 1 || fraction.length > 6))) {
    return false;
  }

  for (const character of whole + fraction) {
    if (character < '0' || character > '9') return false;
  }
  return true;
}

async function persistTronWithdrawalReceiptProof(params: {
  withdrawalId: string;
  confirmationWorkerId: string;
  txHash: string;
  receiptResult: string;
  blockNumber: number;
  blockHash: string;
  confirmations: number;
  actualGasAmount: string;
  payoutEvent?: {
    eventIndex: number;
    tokenContractHex: string;
    fromHex: string;
    toAddress: string;
    toHex: string;
    amountUnits: string;
    callData: string;
  };
}): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('record_tron_withdrawal_receipt_proof_with_confirmation_lease', {
    p_withdrawal_id: params.withdrawalId,
    p_tx_hash: params.txHash,
    p_receipt_result: params.receiptResult,
    p_block_number: params.blockNumber,
    p_block_hash: params.blockHash,
    p_confirmations: params.confirmations,
    p_actual_gas_amount: params.actualGasAmount,
    p_gas_asset: 'TRX',
    p_payout_event_index: params.payoutEvent?.eventIndex ?? null,
    p_payout_token_contract_hex: params.payoutEvent?.tokenContractHex ?? null,
    p_payout_from_hex: params.payoutEvent?.fromHex ?? null,
    p_payout_to_address: params.payoutEvent?.toAddress ?? null,
    p_payout_to_hex: params.payoutEvent?.toHex ?? null,
    p_payout_amount_units: params.payoutEvent?.amountUnits ?? null,
    p_payout_call_data: params.payoutEvent?.callData ?? null,
    p_confirmation_worker_id: params.confirmationWorkerId,
  });
  if (error || !data || data.success !== true) {
    throw new Error(`TRON receipt proof could not be persisted: ${error?.message || data?.message || 'RPC did not confirm success'}`);
  }
}


type VerifiedUtxoWithdrawalConfirmation = {
  verified: true;
  blockHeight: number;
  blockHash: string;
  confirmations: number;
  feeUnits: string;
  feeAmount: string;
  blockHeaderHex: string;
  merkleRoot: string;
  merkleBranch: string[];
  merklePosition: number;
} | {
  verified: false;
  reason: string;
};

/**
 * Re-check one UTXO receipt against the transaction-status endpoint, the
 * canonical block at the reported height, and the block's best-chain status.
 * A mempool or unknown/reorganised transaction is never settlement evidence.
 */
async function verifyCanonicalUtxoWithdrawalConfirmation(params: {
  apiBase: string;
  txData: unknown;
  txHash: string;
  requiredConfirmations: number;
}): Promise<VerifiedUtxoWithdrawalConfirmation> {
  try {
    if (!params.txData || typeof params.txData !== 'object') {
      return { verified: false, reason: 'UTXO_TRANSACTION_RESPONSE_MISSING' };
    }

    const tx = params.txData as {
      txid?: unknown;
      fee?: unknown;
      status?: { confirmed?: unknown; block_height?: unknown; block_hash?: unknown };
    };
    const txHash = String(tx.txid || '').toLowerCase();
    const blockHeight = Number(tx.status?.block_height);
    const blockHash = String(tx.status?.block_hash || '').toLowerCase();

    if (
      txHash !== params.txHash.toLowerCase() ||
      tx.status?.confirmed !== true ||
      !Number.isSafeInteger(blockHeight) ||
      blockHeight <= 0 ||
      !/^[a-f0-9]{64}$/.test(blockHash) ||
      typeof tx.fee !== 'number' ||
      !Number.isSafeInteger(tx.fee) ||
      tx.fee < 0 ||
      !Number.isSafeInteger(params.requiredConfirmations) ||
      params.requiredConfirmations < 1
    ) {
      return { verified: false, reason: 'UTXO_TRANSACTION_FINALITY_FIELDS_INVALID' };
    }

    const encodedHash = encodeURIComponent(blockHash);
    const encodedTxHash = encodeURIComponent(txHash);
    const [tipResponse, heightResponse, blockStatusResponse, transactionStatusResponse, merkleProofResponse, blockHeaderResponse] = await Promise.all([
      fetch(`${params.apiBase}/blocks/tip/height`),
      fetch(`${params.apiBase}/block-height/${blockHeight}`),
      fetch(`${params.apiBase}/block/${encodedHash}/status`),
      fetch(`${params.apiBase}/tx/${encodedTxHash}/status`),
      fetch(`${params.apiBase}/tx/${encodedTxHash}/merkle-proof`),
      fetch(`${params.apiBase}/block/${encodedHash}/header`),
    ]);

    if (
      !tipResponse.ok ||
      !heightResponse.ok ||
      !blockStatusResponse.ok ||
      !transactionStatusResponse.ok ||
      !merkleProofResponse.ok ||
      !blockHeaderResponse.ok
    ) {
      return { verified: false, reason: 'UTXO_CANONICAL_BLOCK_LOOKUP_UNAVAILABLE' };
    }

    const tipText = (await tipResponse.text()).trim();
    const canonicalHeightHash = (await heightResponse.text()).trim().toLowerCase();
    const blockHeaderHex = (await blockHeaderResponse.text()).trim().toLowerCase();
    const [blockStatus, transactionStatus, merkleProof] = await Promise.all([
      blockStatusResponse.json() as Promise<{ in_best_chain?: unknown; height?: unknown }>,
      transactionStatusResponse.json() as Promise<{ confirmed?: unknown; block_height?: unknown; block_hash?: unknown }>,
      merkleProofResponse.json() as Promise<{ block_height?: unknown; merkle?: unknown; pos?: unknown }>,
    ]);

    const tipHeight = /^\d+$/.test(tipText) ? Number(tipText) : NaN;
    if (
      !Number.isSafeInteger(tipHeight) ||
      canonicalHeightHash !== blockHash ||
      blockStatus.in_best_chain !== true ||
      transactionStatus.confirmed !== true ||
      Number(transactionStatus.block_height) !== blockHeight ||
      String(transactionStatus.block_hash || '').toLowerCase() !== blockHash ||
      !hasRequiredConfirmations(blockHeight, tipHeight, params.requiredConfirmations)
    ) {
      return { verified: false, reason: 'UTXO_RECEIPT_BLOCK_NOT_CANONICAL_OR_FINAL' };
    }

    const merkleEvidence = verifyUtxoMerkleInclusionProof({
      txHash,
      blockHash,
      blockHeaderHex,
      expectedBlockHeight: blockHeight,
      proof: merkleProof,
    });
    if (!merkleEvidence.verified) {
      return { verified: false, reason: merkleEvidence.reason };
    }

    const feeUnits = BigInt(tx.fee).toString();
    const feeWhole = BigInt(tx.fee) / 100000000n;
    const feeFraction = (BigInt(tx.fee) % 100000000n).toString().padStart(8, '0');
    const feeAmount = `${feeWhole}.${feeFraction}`;

    return {
      verified: true,
      blockHeight,
      blockHash,
      confirmations: tipHeight - blockHeight + 1,
      feeUnits,
      feeAmount,
      blockHeaderHex,
      merkleRoot: merkleEvidence.merkleRoot,
      merkleBranch: (merkleProof.merkle as string[]).map((branchHash) => branchHash.toLowerCase()),
      merklePosition: Number(merkleProof.pos),
    };
  } catch {
    return { verified: false, reason: 'UTXO_CANONICAL_RECEIPT_VERIFICATION_UNAVAILABLE' };
  }
}

/**
 * Checks previously BROADCASTED, PROCESSING, or AMBIGUOUS_BROADCAST withdrawals and confirms them once confirmations are met
 */
export async function checkSubmittedWithdrawals(): Promise<{
  checked: number;
  confirmed: number;
}> {
  // Receipt confirmation and settlement are also financial side effects.
  // Do not let the background loop bypass withdrawal settlement approval.
  if (!resolveWorkerFeatureFlags(process.env).withdrawal) {
    return { checked: 0, confirmed: 0 };
  }

  let checked = 0;
  let confirmed = 0;

  try {
    const confirmationWorkerId = randomUUID();
    const { data: pendingTxs, error } = await supabaseAdmin.rpc('claim_pending_withdrawal_confirmations', {
      p_worker_id: confirmationWorkerId,
      p_limit: 10,
      p_lease_seconds: 300,
    });

    if (error) {
      console.error('[Withdrawal Worker] Failed to load submitted withdrawals for confirmation:', safeErrorLabel(error));
      return { checked: 0, confirmed: 0 };
    }

    if (!Array.isArray(pendingTxs)) {
      console.error('[Withdrawal Worker] Confirmation claim RPC returned an invalid response.');
      return { checked: 0, confirmed: 0 };
    }

    if (pendingTxs.length === 0) {
      return { checked: 0, confirmed: 0 };
    }

    checked = pendingTxs.length;

    for (const w of pendingTxs) {
      // The database claim assigned this row to confirmationWorkerId with a
      // 5-minute lease. Settlement/refund RPCs re-check this exact lease.
      const normNet = normalizeNetworkCode(w.network);

      if (normNet === 'TRC20') {
        // Re-evaluate every receipt from current chain data. A prior proof is
        // never reusable after this confirmation pass begins.
        try {
          await invalidateTronWithdrawalReceiptProof(
            w.id,
            w.tx_hash,
            'TRON receipt proof invalidated before canonical revalidation',
            confirmationWorkerId
          );
        } catch (invalidationError) {
          console.error(`[Withdrawal Worker] Could not invalidate stale TRON receipt proof for ${w.id}; refund/settlement held:`, safeErrorLabel(invalidationError));
          continue;
        }

        const { isConfirmed, confirmations, success, actualCostTrx, blockNumber, blockHash, receiptResult } = await getTronTransactionConfirmations(w.tx_hash);

        if (isConfirmed && success) {
          // A successful transaction receipt alone does not prove this was the
          // requested payout. Verify the confirmed canonical USDT Transfer event.
          if (
            !blockNumber ||
            !blockHash ||
            !/^[a-fA-F0-9]{64}$/.test(String(blockHash)) ||
            !/^[a-fA-F0-9]{64}$/.test(String(w.tx_hash || ''))
          ) {
            console.error(`[Withdrawal Worker] TRON payout block/transaction evidence unavailable for ${w.id}; settlement withheld`);
            continue;
          }
          const tronWeb = await getTronWeb(false);
          let expectedSender = '';
          try {
            expectedSender = await getConfiguredTronHotWalletAddress();
          } catch {
            expectedSender = '';
          }
          if (!expectedSender || !isValidTronAddress(expectedSender)) {
            console.error(`[Withdrawal Worker] TRON hot-wallet address unavailable for ${w.id}; settlement withheld`);
            continue;
          }
          const observedTronTransaction = await tronWeb.trx.getTransaction(w.tx_hash);
          const durablePayloadCheck = await verifyDurableTronWithdrawalPayload(w, observedTronTransaction);
          if (!durablePayloadCheck.verified) {
            console.error(`[Withdrawal Worker] TRON durable payout payload rejected for ${w.id}: ${durablePayloadCheck.reason}; settlement withheld`);
            continue;
          }
          const eventUrl = `${TRON_CONFIG.fullHost.replace(/\/$/, '')}/v1/transactions/${encodeURIComponent(w.tx_hash)}/events?only_confirmed=true`;
          const eventHeaders: Record<string, string> = {};
          const tronApiKey = await getConfiguredTronApiKey();
          if (tronApiKey) eventHeaders['TRON-PRO-API-KEY'] = tronApiKey;
          let eventResponse: Response;
          let eventPayload: unknown;
          try {
            eventResponse = await fetch(eventUrl, { headers: eventHeaders, signal: AbortSignal.timeout(8000) });
            if (!eventResponse.ok) throw new Error(`TRON event API returned HTTP ${eventResponse.status}`);
            eventPayload = await eventResponse.json();
          } catch (eventError) {
            console.error(`[Withdrawal Worker] TRON confirmed event lookup failed for ${w.id}; settlement withheld:`, safeErrorLabel(eventError));
            continue;
          }
          const { verifyTronWithdrawalEvidence } = await import('@/lib/blockchain/verify-tron-withdrawal');
          const payoutEvidence = verifyTronWithdrawalEvidence({
            txHash: String(w.tx_hash),
            destinationAddress: String(w.to_address || ''),
            expectedAmount: w.amount,
            expectedSender,
            blockNumber,
            tokenContract: TRON_CONFIG.usdtContract,
            events: eventPayload,
          });
          if (!payoutEvidence.verified) {
            console.error(`[Withdrawal Worker] TRON payout evidence rejected for ${w.id}: ${payoutEvidence.reason}; settlement withheld`);
            continue;
          }
          if (receiptResult !== 'SUCCESS') {
            console.error(`[Withdrawal Worker] TRON successful payout did not have an explicit SUCCESS receipt result for ${w.id}; settlement withheld`);
            continue;
          }

          const confirmedTransfer = Array.isArray((eventPayload as any)?.data)
            ? (eventPayload as any).data.find((event: any) => Number(event?.event_index) === payoutEvidence.eventIndex)
            : null;
          const signedContracts = (observedTronTransaction as any)?.raw_data?.contract;
          const signedValue = Array.isArray(signedContracts) && signedContracts.length === 1
            ? signedContracts[0]?.parameter?.value
            : null;
          const transferResult = confirmedTransfer?.result;
          const actualTrxStr = actualCostTrx && actualCostTrx.trim().length > 0 ? actualCostTrx.trim() : '0';
          let payoutEvent: {
            eventIndex: number;
            tokenContractHex: string;
            fromHex: string;
            toAddress: string;
            toHex: string;
            amountUnits: string;
            callData: string;
          };
          try {
            const transferTo = String(transferResult?.to || '');
            const transferFrom = String(transferResult?.from || '');
            const tokenContractHex = tronWeb.address.toHex(String(confirmedTransfer?.contract_address || '')).replace(/^0x/i, '').toLowerCase();
            const fromHex = tronWeb.address.toHex(transferFrom).replace(/^0x/i, '').toLowerCase();
            const toHex = tronWeb.address.toHex(transferTo).replace(/^0x/i, '').replace(/^41/i, '').toLowerCase();
            const callData = String(signedValue?.data || '').replace(/^0x/i, '').toLowerCase();
            const amountUnits = String(transferResult?.value ?? '');
            if (
              !confirmedTransfer ||
              !Number.isSafeInteger(payoutEvidence.eventIndex) ||
              !transferTo ||
              !transferFrom ||
              !/^[a-f0-9]{42}$/.test(tokenContractHex) ||
              !/^[a-f0-9]{42}$/.test(fromHex) ||
              !/^[a-f0-9]{40}$/.test(toHex) ||
              !/^\d+$/.test(amountUnits) ||
              !/^a9059cbb[a-f0-9]{128}$/.test(callData)
            ) {
              throw new Error('Verified TRON transfer event is missing the fields required for database settlement proof');
            }
            payoutEvent = {
              eventIndex: payoutEvidence.eventIndex,
              tokenContractHex,
              fromHex,
              toAddress: transferTo,
              toHex,
              amountUnits,
              callData,
            };
          } catch (eventProofError) {
            console.error(`[Withdrawal Worker] TRON payout event proof rejected for ${w.id}; settlement withheld.`);
            continue;
          }

          try {
            await persistTronWithdrawalReceiptProof({
              withdrawalId: w.id,
              confirmationWorkerId,
              txHash: String(w.tx_hash),
              receiptResult: String(receiptResult || 'SUCCESS'),
              blockNumber,
              blockHash,
              confirmations,
              actualGasAmount: actualTrxStr,
              payoutEvent,
            });
          } catch (proofError) {
            console.error(`[Withdrawal Worker] TRON successful receipt proof could not be persisted for ${w.id}; settlement withheld.`);
            continue;
          }

          const { data: settlementData, error: confErr } = await supabaseAdmin.rpc('complete_onchain_withdrawal_with_confirmation_lease', {
            p_withdrawal_id: w.id,
            p_tx_hash: w.tx_hash,
            p_actual_gas_amount: actualTrxStr,
            p_gas_asset: 'TRX',
            p_confirmation_worker_id: confirmationWorkerId,
          });
          if (confErr || !settlementData || settlementData.success !== true) {
            console.error(`[Withdrawal Worker] TRON settlement not confirmed for ${w.id}:`, safeErrorLabel(confErr));
          } else {
            confirmed++;
          }
        } else if (success === false && confirmations >= TRON_CONFIG.requiredConfirmations) {
          // A reverted TRON receipt can be orphaned; do not refund until the canonical block,
          // failed receipt, and exact persisted signed payout bytes all match.
          if (
            !blockNumber ||
            !blockHash ||
            !/^[a-fA-F0-9]{64}$/.test(String(blockHash)) ||
            !receiptResult ||
            !/^[a-fA-F0-9]{64}$/.test(String(w.tx_hash || ''))
          ) {
            console.error(`[Withdrawal Worker] TRON revert finality evidence is incomplete for ${w.id}; refund held`);
            continue;
          }
          const tronWeb = await getTronWeb(false);
          const observedTronTransaction = await tronWeb.trx.getTransaction(w.tx_hash);
          const durablePayloadCheck = await verifyDurableTronWithdrawalPayload(w, observedTronTransaction);
          if (!durablePayloadCheck.verified) {
            console.error(`[Withdrawal Worker] TRON revert payload rejected for ${w.id}: ${durablePayloadCheck.reason}; refund held`);
            continue;
          }
          const measuredTrxText = String(actualCostTrx || '').trim();
          const measuredTrx = Number(measuredTrxText);
          if (
            !isValidTronGasAmount(measuredTrxText) ||
            !Number.isFinite(measuredTrx) ||
            measuredTrx <= 0 ||
            !receiptResult
          ) {
            console.error(`[Withdrawal Worker] TRON revert gas/receipt result is unavailable for ${w.id}; refund held for reconciliation`);
            continue;
          }

          // Persist the worker-verified failed receipt before calling the
          // refund RPC. The database rechecks this proof against the locked
          // canonical, paired and durable signed-payload records.
          try {
            await persistTronWithdrawalReceiptProof({
              withdrawalId: w.id,
              confirmationWorkerId,
              txHash: String(w.tx_hash),
              receiptResult,
              blockNumber,
              blockHash,
              confirmations,
              actualGasAmount: measuredTrxText,
            });
          } catch (proofError) {
            console.error(`[Withdrawal Worker] TRON failed receipt proof could not be persisted for ${w.id}; refund withheld:`, safeErrorLabel(proofError));
            continue;
          }

          const { data: refundData, error: refundError } = await supabaseAdmin.rpc('process_failed_withdrawal_with_confirmation_lease', {
            p_withdrawal_id: w.id,
            p_tx_hash: w.tx_hash,
            p_error_reason: 'TRON transaction reverted on-chain',
            p_actual_gas_amount: measuredTrxText,
            p_gas_asset: 'TRX',
            p_is_verified_unbroadcast: true,
            p_confirmation_worker_id: confirmationWorkerId,
          });
          if (refundError || !refundData || refundData.success !== true) {
            console.error(`[Withdrawal Worker] TRON revert refund not confirmed for ${w.id}:`, safeErrorLabel(refundError));
          }
        }
      } else if (SUPPORTED_EVM_CHAINS[normNet]) {
        const chain = SUPPORTED_EVM_CHAINS[normNet];
        // Invalidate any previous receipt before provider access so a provider,
        // evidence, or proof-write failure cannot leave stale evidence current.
        try {
          await invalidateEvmWithdrawalReceiptProof(
            w.id,
            normNet,
            w.tx_hash,
            'Starting fresh EVM canonical receipt and payout-evidence revalidation',
            confirmationWorkerId
          );
        } catch (invalidationError) {
          console.error('[Withdrawal Worker] Could not invalidate prior EVM receipt proof for ' + w.id + '; settlement/refund held:', safeErrorLabel(invalidationError));
          continue;
        }
        const provider = getEvmProvider(normNet);
        const { confirmations, status } = await getTransactionConfirmations(provider, w.tx_hash);
        const gasAsset = normNet === 'BEP20' ? 'BNB' : 'ETH';

        if (confirmations < chain.requiredConfirmations || (status !== 0 && status !== 1)) {
          if (
            status === undefined &&
            confirmations === 0 &&
            Number.isSafeInteger(Number(w.nonce)) &&
            Number(w.nonce) >= 0
          ) {
            try {
              const hotWallet = await getEvmHotWalletProviderAndAddress(normNet);
              const [expectedTransaction, expectedReceipt] = await Promise.all([
                provider.getTransaction(w.tx_hash),
                provider.getTransactionReceipt(w.tx_hash),
              ]);
              if (hotWallet.address && !expectedTransaction && !expectedReceipt) {
                const [latestNonce, pendingNonce] = await Promise.all([
                  provider.getTransactionCount(hotWallet.address, 'latest'),
                  provider.getTransactionCount(hotWallet.address, 'pending'),
                ]);
                const expectedNonce = Number(w.nonce);
                if (
                  Number.isSafeInteger(latestNonce) &&
                  Number.isSafeInteger(pendingNonce) &&
                  (latestNonce > expectedNonce || pendingNonce > expectedNonce)
                ) {
                  await recordEvmWithdrawalNonceIncident({
                    withdrawalId: w.id,
                    network: normNet,
                    walletAddress: hotWallet.address,
                    expectedNonce,
                    expectedTxHash: String(w.tx_hash),
                    observedLatestNonce: latestNonce,
                    observedPendingNonce: pendingNonce,
                    reason: 'Persisted withdrawal transaction and receipt are unavailable while the shared hot-wallet nonce has advanced.',
                    confirmationWorkerId,
                  });
                  console.error(
                    `[Withdrawal Worker] EVM nonce incident recorded for ${w.id}; withdrawal and nonce reservations remain locked for manual reconciliation.`
                  );
                }
              }
            } catch (incidentError) {
              console.error(
                `[Withdrawal Worker] Could not record EVM nonce incident for ${w.id}; funds remain reserved:`,
                safeErrorLabel(incidentError)
              );
            }
          }

          try {
            await invalidateEvmWithdrawalReceiptProof(w.id, normNet, w.tx_hash, 'Receipt missing, non-canonical, or below finality threshold on latest confirmation pass', confirmationWorkerId);
          } catch (invalidationError) {
            console.error(`[Withdrawal Worker] Could not invalidate stale EVM receipt proof for ${w.id}:`, safeErrorLabel(invalidationError));
          }
          continue;
        }

        // A missing/unknown receipt status is not proof of success; only an explicit
        // EVM receipt status of 1 may release the reserved withdrawal liability.
        if (confirmations >= chain.requiredConfirmations && status === 1) {
          const hotWallet = await getEvmHotWalletProviderAndAddress(normNet);
          if (!hotWallet.address || w.nonce === null || w.nonce === undefined || !Number.isSafeInteger(Number(w.nonce))) {
            try {
              await invalidateEvmWithdrawalReceiptProof(w.id, normNet, w.tx_hash, 'Hot-wallet signer or durable nonce identity unavailable during finality recheck', confirmationWorkerId);
            } catch (invalidationError) {
              console.error(`[Withdrawal Worker] Could not invalidate EVM proof with missing signer/nonce for ${w.id}:`, safeErrorLabel(invalidationError));
            }
            console.error(`[Withdrawal Worker] EVM signer/nonce identity unavailable for ${w.id}; settlement withheld`);
            continue;
          }
          const receiptProof = await getFinalizedEvmWithdrawalReceiptProof({
            provider,
            txHash: w.tx_hash,
            network: normNet,
            expectedSender: hotWallet.address,
            expectedNonce: Number(w.nonce),
          });
          if (!receiptProof.verified || receiptProof.receiptStatus !== 1) {
            try {
              await invalidateEvmWithdrawalReceiptProof(w.id, normNet, w.tx_hash, `Success receipt proof revalidation failed: ${receiptProof.verified ? 'receipt status changed' : receiptProof.reason}`, confirmationWorkerId);
            } catch (invalidationError) {
              console.error(`[Withdrawal Worker] Could not invalidate stale EVM success proof for ${w.id}:`, safeErrorLabel(invalidationError));
            }
            console.error(`[Withdrawal Worker] EVM success receipt proof rejected for ${w.id}: ${receiptProof.verified ? 'receipt status changed' : receiptProof.reason}; settlement withheld`);
            continue;
          }

          // Bind the payout event to the exact canonical receipt block that passed finality.
          const evidence = await verifyEvmWithdrawalEvidence({
            provider,
            txHash: w.tx_hash,
            network: normNet,
            assetSymbol: String(w.asset_symbol || ''),
            destinationAddress: String(w.to_address || ''),
            amount: w.amount,
            expectedSender: hotWallet.address,
          });
          if (
            !evidence.verified ||
            evidence.txHash.toLowerCase() !== receiptProof.txHash.toLowerCase() ||
            evidence.blockNumber !== receiptProof.blockNumber ||
            evidence.blockHash.toLowerCase() !== receiptProof.blockHash.toLowerCase()
          ) {
            const reason = evidence.verified
              ? 'payout event receipt block does not match finalized canonical receipt'
              : evidence.reason;
            try {
              await invalidateEvmWithdrawalReceiptProof(w.id, normNet, w.tx_hash, `Payout evidence rejected: ${reason}`, confirmationWorkerId);
            } catch (invalidationError) {
              console.error(`[Withdrawal Worker] Could not invalidate rejected EVM receipt proof for ${w.id}:`, safeErrorLabel(invalidationError));
            }
            console.error(`[Withdrawal Worker] EVM payout evidence rejected for ${w.id}: ${reason}; settlement withheld`);
            continue;
          }

          try {
            await persistEvmWithdrawalReceiptProof(w, receiptProof, confirmationWorkerId, evidence);
          } catch (proofError) {
            console.error(`[Withdrawal Worker] EVM success receipt proof not persisted for ${w.id}; settlement withheld:`, safeErrorLabel(proofError));
            continue;
          }
          const actualGasStr = receiptProof.actualGasAmount;
          const { data: settlementData, error: confErr } = await supabaseAdmin.rpc('complete_onchain_withdrawal_with_confirmation_lease', {
            p_withdrawal_id: w.id,
            p_tx_hash: w.tx_hash,
            p_actual_gas_amount: actualGasStr,
            p_gas_asset: gasAsset,
            p_confirmation_worker_id: confirmationWorkerId,
          });
          if (confErr || !settlementData || settlementData.success !== true) {
            console.error(`[Withdrawal Worker] EVM settlement not confirmed for ${w.id}:`, safeErrorLabel(confErr));
          } else {
            confirmed++;
          }
        } else if (status === 0 && confirmations >= chain.requiredConfirmations) {
          // A reverted receipt can be reorged just like a successful receipt.
          // Persist canonical receipt, signer and nonce evidence before refunding.
          const hotWallet = await getEvmHotWalletProviderAndAddress(normNet);
          if (!hotWallet.address || w.nonce === null || w.nonce === undefined || !Number.isSafeInteger(Number(w.nonce))) {
            try {
              await invalidateEvmWithdrawalReceiptProof(w.id, normNet, w.tx_hash, 'Hot-wallet signer or durable nonce identity unavailable during revert finality recheck', confirmationWorkerId);
            } catch (invalidationError) {
              console.error(`[Withdrawal Worker] Could not invalidate EVM revert proof with missing signer/nonce for ${w.id}:`, safeErrorLabel(invalidationError));
            }
            console.error(`[Withdrawal Worker] EVM signer/nonce identity unavailable for reverted withdrawal ${w.id}; refund held`);
            continue;
          }
          const receiptProof = await getFinalizedEvmWithdrawalReceiptProof({
            provider,
            txHash: w.tx_hash,
            network: normNet,
            expectedSender: hotWallet.address,
            expectedNonce: Number(w.nonce),
          });
          if (!receiptProof.verified || receiptProof.receiptStatus !== 0) {
            try {
              await invalidateEvmWithdrawalReceiptProof(w.id, normNet, w.tx_hash, `Revert receipt proof revalidation failed: ${receiptProof.verified ? 'receipt status changed' : receiptProof.reason}`, confirmationWorkerId);
            } catch (invalidationError) {
              console.error(`[Withdrawal Worker] Could not invalidate stale EVM revert proof for ${w.id}:`, safeErrorLabel(invalidationError));
            }
            console.error(`[Withdrawal Worker] EVM revert receipt proof rejected for ${w.id}: ${receiptProof.verified ? 'receipt status changed' : receiptProof.reason}; refund held`);
            continue;
          }
          try {
            await persistEvmWithdrawalReceiptProof(w, receiptProof, confirmationWorkerId, null);
          } catch (proofError) {
            console.error(`[Withdrawal Worker] EVM revert receipt proof not persisted for ${w.id}; refund withheld:`, safeErrorLabel(proofError));
            continue;
          }
          const measuredGas = receiptProof.actualGasAmount;
          const { data: refundData, error: refundError } = await supabaseAdmin.rpc('process_failed_withdrawal_with_confirmation_lease', {
            p_withdrawal_id: w.id,
            p_tx_hash: w.tx_hash,
            p_error_reason: `EVM transaction reverted on-chain on network ${w.network}`,
            p_actual_gas_amount: measuredGas,
            p_gas_asset: gasAsset,
            p_is_verified_unbroadcast: true,
            p_confirmation_worker_id: confirmationWorkerId,
          });
          if (refundError || !refundData || refundData.success !== true) {
            console.error(`[Withdrawal Worker] EVM revert refund not confirmed for ${w.id}:`, safeErrorLabel(refundError));
          }
        }
      } else if (normNet === 'BTC' || normNet === 'LTC') {
        const utxoNetwork = normNet;
        const apiBase = (
          utxoNetwork === 'BTC'
            ? process.env.BTC_MEMPOOL_API || 'https://mempool.space/api'
            : process.env.LTC_MEMPOOL_API || 'https://litecoinspace.org/api'
        ).replace(/\/+$/, '');
        try {
          const { data: invalidated, error: invalidateError } = await supabaseAdmin.rpc(
            'invalidate_utxo_withdrawal_receipt_proof_lease',
            {
              p_withdrawal_id: w.id,
              p_network: utxoNetwork,
              p_tx_hash: w.tx_hash,
              p_reason: 'UTXO receipt proof invalidated before canonical block and payout revalidation',
              p_confirmation_worker_id: confirmationWorkerId,
            }
          );
          if (invalidateError || !invalidated || invalidated.success !== true) {
            console.error(
              '[Withdrawal Worker] Could not invalidate prior ' + utxoNetwork + ' receipt proof for ' + w.id + '; settlement held:',
              safeErrorLabel(invalidateError)
            );
            continue;
          }

          const encodedTxHash = encodeURIComponent(w.tx_hash);
          const [txResponse, rawTransactionResponse] = await Promise.all([
            fetch(apiBase + '/tx/' + encodedTxHash),
            fetch(apiBase + '/tx/' + encodedTxHash + '/hex'),
          ]);
          if (!txResponse.ok || !rawTransactionResponse.ok) {
            console.warn('[Withdrawal Worker] ' + utxoNetwork + ' transaction or raw-byte lookup unavailable for ' + w.id);
            continue;
          }
          const txData = await txResponse.json();
          const rawTransactionHex = (await rawTransactionResponse.text()).trim();
          const payoutEvidence = verifyBitcoinLikePayoutEvidence(
            rawTransactionHex,
            w.tx_hash,
            w.to_address,
            w.amount,
            utxoNetwork
          );
          if (!payoutEvidence.verified) {
            console.error(
              '[Withdrawal Worker] ' + utxoNetwork + ' payout output rejected for ' + w.id + ': ' + payoutEvidence.reason + '; settlement withheld'
            );
            continue;
          }

          const minimumConfirmations = utxoNetwork === 'BTC' ? 3 : 6;
          const configuredConfirmations = Number.parseInt(
            utxoNetwork === 'BTC'
              ? process.env.BTC_REQUIRED_CONFIRMATIONS || String(minimumConfirmations)
              : process.env.LTC_REQUIRED_CONFIRMATIONS || String(minimumConfirmations),
            10
          );
          const requiredConfirmations = Number.isSafeInteger(configuredConfirmations) && configuredConfirmations > 0
            ? Math.max(minimumConfirmations, configuredConfirmations)
            : minimumConfirmations;

          const canonicalProof = await verifyCanonicalUtxoWithdrawalConfirmation({
            apiBase,
            txData,
            txHash: w.tx_hash,
            requiredConfirmations,
          });
          if (!canonicalProof.verified) {
            console.warn(
              '[Withdrawal Worker] ' + utxoNetwork + ' canonical receipt proof unavailable for ' + w.id + ': ' + canonicalProof.reason + '; funds remain reserved'
            );
            continue;
          }

          const { data: proofData, error: proofError } = await supabaseAdmin.rpc(
            'record_utxo_withdrawal_receipt_proof_lease',
            {
              p_withdrawal_id: w.id,
              p_network: utxoNetwork,
              p_tx_hash: w.tx_hash,
              p_block_height: canonicalProof.blockHeight,
              p_block_hash: canonicalProof.blockHash,
              p_confirmations: canonicalProof.confirmations,
              p_destination_address: w.to_address,
              p_output_index: payoutEvidence.outputIndex,
              p_amount_units: payoutEvidence.amountUnits,
              p_fee_units: canonicalProof.feeUnits,
              p_block_header_hex: canonicalProof.blockHeaderHex,
              p_merkle_root: canonicalProof.merkleRoot,
              p_merkle_branch: canonicalProof.merkleBranch,
              p_merkle_position: canonicalProof.merklePosition,
              p_confirmation_worker_id: confirmationWorkerId,
            }
          );
          if (proofError || !proofData || proofData.success !== true) {
            console.error(
              '[Withdrawal Worker] ' + utxoNetwork + ' canonical payout proof was not persisted for ' + w.id + ':',
              safeErrorLabel(proofError)
            );
            continue;
          }

          const { data: settlementData, error: confErr } = await supabaseAdmin.rpc(
            'complete_onchain_withdrawal_with_confirmation_lease',
            {
              p_withdrawal_id: w.id,
              p_tx_hash: w.tx_hash,
              p_actual_gas_amount: canonicalProof.feeAmount,
              p_gas_asset: utxoNetwork,
              p_confirmation_worker_id: confirmationWorkerId,
            }
          );
          if (confErr || !settlementData || settlementData.success !== true) {
            console.error(
              '[Withdrawal Worker] ' + utxoNetwork + ' settlement not confirmed for ' + w.id + ':',
              safeErrorLabel(confErr)
            );
          } else {
            confirmed++;
          }
        } catch (utxoErr) {
          console.warn('[Withdrawal Worker] ' + utxoNetwork + ' confirmation check failed; settlement remains pending.', { withdrawalId: w.id, errorType: utxoErr instanceof Error ? utxoErr.name : 'UnknownError' });
        }
      }
    }
  } catch (err) {
    console.error('[Withdrawal Worker] Error verifying submitted confirmations:', safeErrorLabel(err));
  }

  return { checked, confirmed };
}

/**
 * Processes all pending withdrawals in sequence up to maxBatch.
 * The claim RPC supplies atomic per-withdrawal worker_id/lease_expires_at fencing;
 * this worker intentionally does not use a process-wide advisory lease.
 */
export async function processAllPendingWithdrawals(maxBatch: number = 20): Promise<{
  totalProcessed: number;
  results: WithdrawalProcessResult[];
  locked?: boolean;
  error?: string;
}> {
  // The canonical claim RPC performs SKIP LOCKED plus a per-withdrawal
  // worker_id/lease_expires_at fence. A process-wide advisory lease is not
  // safe across independent PostgREST database sessions and is not required.
  const batchLimit = Number.isSafeInteger(maxBatch) && maxBatch > 0
    ? Math.min(maxBatch, 100)
    : 20;
  const workerId = randomUUID();
  const results: WithdrawalProcessResult[] = [];
  let count = 0;

  while (count < batchLimit) {
    const result = await processWithdrawalQueue(workerId);
    if (!result.processed) {
      if (result.error) {
        results.push(result);
        return { totalProcessed: count, results, error: result.error };
      }
      break;
    }
    results.push(result);
    count++;
  }

  return { totalProcessed: count, results };
}

export const processPendingWithdrawals = processAllPendingWithdrawals;

let workerTimer: NodeJS.Timeout | null = null;
let isWorkerRunning = false;

/**
 * Starts continuous background withdrawal worker loop
 */
export function startWithdrawalWorker(
  intervalMs: number = 15000,
  trackActivePromise?: (promise: Promise<void>) => void,
): void {
  if (workerTimer) return;
  isWorkerRunning = true;
  console.log(`[Withdrawal Worker] Service started with interval ${intervalMs}ms`);

  const runLoop = async () => {
    if (!isWorkerRunning) return;
    const tick = (async () => {
      try {
        const batchResult = await processAllPendingWithdrawals(10);
        if (batchResult.error) {
          console.error("[Withdrawal Worker Loop] Dispatch stopped:", batchResult.error);
        }
        await checkSubmittedWithdrawals();
      } catch (err) {
        console.error('[Withdrawal Worker Loop Error]:', safeErrorLabel(err));
      } finally {
        if (isWorkerRunning) {
          workerTimer = setTimeout(runLoop, intervalMs);
        }
      }
    })();
    trackActivePromise?.(tick);
    await tick;
  };

  workerTimer = setTimeout(runLoop, 1000);
}

/**
 * Stops continuous background withdrawal worker loop
 */
export function stopWithdrawalWorker(): void {
  isWorkerRunning = false;
  if (workerTimer) {
    clearTimeout(workerTimer);
    workerTimer = null;
  }
  console.log('[Withdrawal Worker] Service stopped');
}

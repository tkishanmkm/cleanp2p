import { createHash } from 'node:crypto';
import { assertLegacyExportableSigningDisabled } from '@/lib/security/production-funds-readiness';
import { parsePlainDecimalParts } from '@/lib/security/bounded-amount';
import { TronWeb } from 'tronweb';
import {
  getTronHotWalletAddress,
  getTronHotWalletCredentials,
  getTronProviderApiKey,
} from '@/lib/security/custody-vault';
import { recoverTronAddressFromProtobufDigest } from '@/lib/blockchain/tron-protobuf-signer';
import { verifyTronSignedWithdrawalPayload } from '@/lib/blockchain/verify-tron-withdrawal';

export interface TronConfig {
  fullHost: string;
  secondaryFullHost: string | null;
  usdtContract: string;
  usdtDecimals: number;
  requiredConfirmations: number;
}

export const TRON_CONFIG: TronConfig = {
  fullHost: process.env.TRON_RPC_URL || 'https://api.trongrid.io',
  secondaryFullHost: process.env.TRON_BACKUP_RPC_URL?.trim() || process.env.TRON_SECONDARY_RPC_URL?.trim() || null,
  // TRON mainnet USDT contract is fixed to prevent counterfeit-token payouts.
  usdtContract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  usdtDecimals: 6,
  requiredConfirmations: 19,
};

let cachedReadOnlyTronWeb: { host: string; apiKey: string | undefined; instance: TronWeb } | null = null;

/**
 * Resolves a TronWeb instance asynchronously using allowlisted Supabase Vault
 * provider & custody credentials. Private keys are never cached across calls and
 * are loaded only when `withSigner` is true.
 */
export async function getTronWeb(withSigner: boolean = false): Promise<TronWeb> {
  if (withSigner) assertLegacyExportableSigningDisabled();
  const apiKey = await getTronProviderApiKey();
  const headers: Record<string, string> = {};
  if (apiKey) {
    headers['TRON-PRO-API-KEY'] = apiKey;
  }

  if (!withSigner) {
    if (
      cachedReadOnlyTronWeb &&
      cachedReadOnlyTronWeb.host === TRON_CONFIG.fullHost &&
      cachedReadOnlyTronWeb.apiKey === apiKey
    ) {
      return cachedReadOnlyTronWeb.instance;
    }
    const instance = new TronWeb({
      fullHost: TRON_CONFIG.fullHost,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
    });
    cachedReadOnlyTronWeb = { host: TRON_CONFIG.fullHost, apiKey, instance };
    return instance;
  }

  const rpcHost = new URL(TRON_CONFIG.fullHost).hostname.toLowerCase();
  if (/(^|[.-])(testnet|nile|shasta)([.-]|$)/i.test(rpcHost)) {
    throw new Error('TRON signing is disabled on a testnet RPC; the configured payout contract is TRON mainnet USDT.');
  }

  const { address: configuredAddress, privateKey } = await getTronHotWalletCredentials();

  const instance = new TronWeb({
    fullHost: TRON_CONFIG.fullHost,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    privateKey,
  });

  const signerAddress = instance.defaultAddress?.base58;
  if (!signerAddress || signerAddress !== configuredAddress || !instance.isAddress(configuredAddress)) {
    throw new Error('TRON hot-wallet signer does not match the configured TRON_HOT_WALLET_ADDRESS.');
  }

  return instance;
}

export async function getConfiguredTronHotWalletAddress(): Promise<string> {
  return getTronHotWalletAddress();
}

export async function getConfiguredTronApiKey(): Promise<string | undefined> {
  return getTronProviderApiKey();
}

/**
 * Validates a base58 TRON address without loading provider secrets or private keys.
 */
export function isValidTronAddress(address: string): boolean {
  if (!address || typeof address !== 'string') return false;
  try {
    return TronWeb.isAddress(address.trim());
  } catch {
    return false;
  }
}

/**
 * Converts a strictly positive decimal amount to atomic units without rounding.
 * Rejects signs, exponent notation, zero, invalid decimals, and excess precision.
 */
export function parseUnitsTron(amount: string | number, decimals: number = 6): bigint {
  if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new Error('Invalid token decimal precision');
  }

  const text = String(amount).trim();
  const parts = parsePlainDecimalParts(text, { maxLength: 128, maxDecimals: 18 });
  if (!parts) {
    throw new Error('Amount must be a plain positive decimal number');
  }

  const whole = parts.whole;
  const fraction = parts.fraction;
  if (fraction.length > decimals) {
    throw new Error(`Amount exceeds supported precision of ${decimals} decimal places`);
  }

  const atomic = BigInt(whole) * (10n ** BigInt(decimals))
    + BigInt((fraction.padEnd(decimals, '0') || '0'));
  if (atomic <= 0n) {
    throw new Error('Amount must be greater than zero');
  }
  return atomic;
}

/**
 * Builds and signs a TRC-20 transfer without broadcasting it.
 * The caller must durably persist signedTransaction and txHash before sending
 * the transaction to a public node.
 */
export async function prepareSignedTrc20Transfer(params: {
  toAddress: string;
  amount: string | number;
  contractAddress?: string;
}): Promise<{
  txHash: string;
  signedTransaction: Record<string, unknown>;
  signerAddress: string;
}> {
  assertLegacyExportableSigningDisabled();
  const { toAddress, amount, contractAddress } = params;

  if (contractAddress && contractAddress !== TRON_CONFIG.usdtContract) {
    throw new Error('Unapproved TRC20 token contract; refusing to sign');
  }
  if (!isValidTronAddress(toAddress)) {
    throw new Error(`Invalid TRON destination address: ${toAddress}`);
  }

  const tronWeb = await getTronWeb(true);
  if (!tronWeb.defaultPrivateKey) {
    throw new Error('TRON hot wallet private key is not configured');
  }

  const signerAddress = tronWeb.defaultAddress?.base58;
  if (!signerAddress || !isValidTronAddress(signerAddress)) {
    throw new Error('TRON hot wallet address is unavailable');
  }

  const rawAmount = parseUnitsTron(amount, TRON_CONFIG.usdtDecimals).toString();
  const prepared = await tronWeb.transactionBuilder.triggerSmartContract(
    TRON_CONFIG.usdtContract,
    'transfer(address,uint256)',
    { feeLimit: 100_000_000, callValue: 0 },
    [
      { type: 'address', value: toAddress },
      { type: 'uint256', value: rawAmount },
    ],
    tronWeb.address.toHex(signerAddress)
  );

  if (!prepared?.result?.result || !prepared?.transaction) {
    throw new Error('TRON node did not create a valid TRC-20 transfer transaction');
  }

  const signedTransaction = await tronWeb.trx.sign(
    prepared.transaction,
    tronWeb.defaultPrivateKey
  );
  const txHash = String((signedTransaction as any)?.txID || '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(txHash)) {
    throw new Error('Signed TRON transaction has an invalid transaction ID');
  }
  const signatures = (signedTransaction as any)?.signature;
  if (!Array.isArray(signatures) || signatures.length !== 1 || typeof signatures[0] !== 'string') {
    throw new Error('TRON transaction signing did not produce a canonical single signature');
  }

  // Independent protobuf hash & secp256k1 65-byte low-S signer recovery verification
  const txUtils = (tronWeb as any).utils?.transaction;
  if (
    typeof txUtils?.txJsonToPb !== 'function' ||
    typeof txUtils?.txPbToRawDataHex !== 'function' ||
    typeof txUtils?.txPbToTxID !== 'function'
  ) {
    throw new Error('TRON transaction protobuf verifier is unavailable; refusing unsigned/unverified transaction');
  }
  const pb = txUtils.txJsonToPb(signedTransaction);
  const canonicalRawDataHex = String(txUtils.txPbToRawDataHex(pb) || '').replace(/^0x/i, '').toLowerCase();
  const canonicalTxHash = String(txUtils.txPbToTxID(pb) || '').replace(/^0x/i, '').toLowerCase();
  const suppliedRawDataHex = String((signedTransaction as any)?.raw_data_hex || '').replace(/^0x/i, '').toLowerCase();
  const shaDigest = canonicalRawDataHex
    ? createHash('sha256').update(Buffer.from(canonicalRawDataHex, 'hex')).digest('hex').toLowerCase()
    : '';
  if (!canonicalRawDataHex || canonicalRawDataHex !== suppliedRawDataHex || canonicalTxHash !== txHash || shaDigest !== txHash) {
    throw new Error('TRON signed protobuf raw_data_hex or txID does not match SHA-256 protobuf digest');
  }

  const recovered = recoverTronAddressFromProtobufDigest(shaDigest, signatures[0]);
  if (recovered.recoveredAddress !== signerAddress) {
    throw new Error('TRON 65-byte ECDSA signature recovery failed to match configured hot wallet');
  }

  const payloadCheck = verifyTronSignedWithdrawalPayload({
    signedTransaction,
    txHash,
    expectedSenderHex: tronWeb.address.toHex(signerAddress),
    expectedDestinationHex: tronWeb.address.toHex(toAddress),
    expectedTokenContractHex: tronWeb.address.toHex(TRON_CONFIG.usdtContract),
    expectedAmountUnits: rawAmount,
  });
  if (!payloadCheck.verified) {
    throw new Error(`TRON signed payload failed independent policy verification: ${payloadCheck.reason}`);
  }

  return {
    txHash,
    signedTransaction: signedTransaction as unknown as Record<string, unknown>,
    signerAddress,
  };
}

/**
 * Broadcasts an already-signed TRON transaction. It never signs or changes bytes.
 */
export async function broadcastSignedTrc20Transfer(
  signedTransaction: Record<string, unknown>
): Promise<{ txHash: string; broadcasted: boolean }> {
  const txHash = String((signedTransaction as any)?.txID || '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(txHash)) {
    throw new Error('Cannot broadcast a TRON transaction without a valid signed txID');
  }
  const tronWeb = await getTronWeb(false);
  const transactionUtils = (tronWeb as any).utils?.transaction;
  if (
    typeof transactionUtils?.txJsonToPb !== 'function' ||
    typeof transactionUtils?.txPbToRawDataHex !== 'function' ||
    typeof transactionUtils?.txPbToTxID !== 'function'
  ) {
    throw new Error('TRON transaction protobuf verifier is unavailable; refusing to broadcast');
  }
  const transactionPb = transactionUtils.txJsonToPb(signedTransaction);
  const canonicalRawDataHex = String(transactionUtils.txPbToRawDataHex(transactionPb) || '').toLowerCase();
  const canonicalTxHash = String(transactionUtils.txPbToTxID(transactionPb) || '').replace(/^0x/i, '').toLowerCase();
  const suppliedRawDataHex = String((signedTransaction as any).raw_data_hex || '').replace(/^0x/i, '').toLowerCase();
  if (
    !/^[a-f0-9]{64}$/.test(canonicalTxHash) ||
    canonicalTxHash !== txHash ||
    !suppliedRawDataHex ||
    canonicalRawDataHex !== suppliedRawDataHex
  ) {
    throw new Error('TRON signed transaction protobuf does not match its persisted raw data and txID');
  }
  if (!Array.isArray((signedTransaction as any).signature) || (signedTransaction as any).signature.length === 0) {
    throw new Error('TRON signed transaction has no signature; refusing to broadcast');
  }
  const result = await tronWeb.trx.sendRawTransaction(signedTransaction as any);
  if (!result?.result) {
    throw new Error(`TRON broadcast was not acknowledged for ${txHash}: ${result?.message || 'unknown node response'}`);
  }
  return { txHash, broadcasted: true };
}

/**
 * @deprecated Direct hot-wallet broadcasts bypass durable sweep/withdrawal state.
 * Use the durable worker flow: prepare -> persist -> broadcast.
 */
export async function sendTrc20Transfer(_params: {
  toAddress: string;
  amount: string | number;
  contractAddress?: string;
}): Promise<{ txHash: string; broadcasted: boolean }> {
  throw new Error('Direct TRC20 hot-wallet transfers are disabled; use the durable worker flow');
}

/**
 * @deprecated Direct native hot-wallet broadcasts bypass durable sweep/withdrawal state.
 */
export async function sendTrxTransfer(_params: {
  toAddress: string;
  amountInTrx: string | number;
}): Promise<{ txHash: string; broadcasted: boolean }> {
  throw new Error('Direct TRX hot-wallet transfers are disabled; use the durable worker flow');
}

/**
 * Checks confirmations and execution status of a TRON transaction
 */
export async function getTronTransactionConfirmations(txHash: string, tronWebOverride?: any): Promise<{
  confirmations: number;
  isConfirmed: boolean;
  success: boolean | undefined;
  blockNumber?: number;
  blockHash?: string;
  receiptResult?: string;
  actualCostTrx?: string;
}> {
  try {
    const tronWeb = tronWebOverride || (await getTronWeb(false));

    // Missing/indexing-lag responses are UNKNOWN, not proof of a reverted transaction.
    // An RPC outage must never trigger an automatic refund.
    const txInfo = await tronWeb.trx.getTransactionInfo(txHash);
    if (
      !txInfo ||
      !txInfo.blockNumber ||
      String((txInfo as any).id || '').toLowerCase() !== txHash.toLowerCase()
    ) {
      return { confirmations: 0, isConfirmed: false, success: undefined };
    }

    // Confirm the transaction is present in the canonical block at its reported height.
    const [currentBlock, canonicalBlock] = await Promise.all([
      tronWeb.trx.getCurrentBlock(),
      tronWeb.trx.getBlock(txInfo.blockNumber),
    ]);
    const currentHeight = currentBlock.block_header?.raw_data?.number;
    const blockHash = String((canonicalBlock as any)?.blockID || '').toLowerCase();
    const blockNumber = Number((canonicalBlock as any)?.block_header?.raw_data?.number);
    const blockContainsTransaction = Array.isArray((canonicalBlock as any)?.transactions)
      && (canonicalBlock as any).transactions.some((transaction: any) =>
        String(transaction?.txID || '').toLowerCase() === txHash.toLowerCase()
      );
    if (
      !/^[a-f0-9]{64}$/.test(blockHash) ||
      blockNumber !== Number(txInfo.blockNumber) ||
      !blockContainsTransaction
    ) {
      return { confirmations: 0, isConfirmed: false, success: undefined, blockNumber: txInfo.blockNumber };
    }

    // Actual burned TRX fee (fee in Sun / 1,000,000) using exact integer arithmetic
    const feeSun = BigInt(txInfo.fee || 0);
    const wholeTrx = feeSun / 1000000n;
    const fractionSun = (feeSun % 1000000n).toString().padStart(6, '0');
    const actualCostTrx = `${wholeTrx}.${fractionSun}`;

    const receiptResult = String(txInfo.receipt?.result ?? (txInfo as any).ret?.[0]?.contractRet ?? '').trim().toUpperCase();
    const knownFailureResults = new Set([
      'FAILED',
      'REVERT',
      'OUT_OF_ENERGY',
      'OUT_OF_TIME',
      'OUT_OF_BANDWIDTH',
      'OUT_OF_MEMORY',
      'CONTRACT_VALIDATE_ERROR',
      'CONTRACT_EXE_ERROR',
      'ILLEGAL_OPERATION',
      'DUP_TRANSACTION_ERROR',
      'BANDWIDTH_ERROR',
    ]);
    const success = receiptResult === 'SUCCESS'
      ? true
      : knownFailureResults.has(receiptResult)
        ? false
        : undefined;

    if (typeof currentHeight !== 'number') {
      return { confirmations: 0, isConfirmed: false, success: undefined, blockNumber: txInfo.blockNumber, blockHash, receiptResult, actualCostTrx };
    }

    const confirmations = Math.max(0, currentHeight - txInfo.blockNumber + 1);

    return {
      confirmations,
      isConfirmed: confirmations >= TRON_CONFIG.requiredConfirmations && success === true,
      success,
      blockNumber: txInfo.blockNumber,
      blockHash,
      receiptResult,
      actualCostTrx,
    };
  } catch (err) {
    // RPC errors are indeterminate, not proof of an on-chain failure.
    return { confirmations: 0, isConfirmed: false, success: undefined };
  }
}

export interface TronQuorumResult {
  status: 'QUORUM_CONFIRMED' | 'PROVIDER_DIVERGENCE' | 'SINGLE_SOURCE_ONLY' | 'INDETERMINATE';
  confirmations: number;
  blockNumber?: number;
  blockHash?: string;
  success?: boolean;
  reason?: string;
}

async function fetchTronSolidifiedBlockHeight(
  hostUrl: string,
  apiKey: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<number | null> {
  try {
    const parsed = new URL(hostUrl);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers['TRON-PRO-API-KEY'] = apiKey;
    const response = await fetchImpl(new URL('/walletsolidity/getnowblock', parsed.origin), {
      method: 'POST',
      headers,
      body: JSON.stringify({ visible: true }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { block_header?: { raw_data?: { number?: unknown } } };
    const height = body.block_header?.raw_data?.number;
    return typeof height === 'number' && Number.isSafeInteger(height) && height > 0 ? height : null;
  } catch {
    return null;
  }
}

/**
 * Compares primary and independent secondary TRON FullNode/Solidity providers to
 * fail closed on single-provider spoofing, stale nodes, or chain divergence.
 */
export async function probeAndVerifyTronQuorum(
  txHash: string,
  options?: {
    primaryHost?: string;
    secondaryHost?: string | null;
    primaryTronWeb?: any;
    secondaryTronWeb?: any;
    fetchImpl?: typeof fetch;
    maxTipHeightDelta?: number;
  },
): Promise<TronQuorumResult> {
  const primaryHost = (options?.primaryHost ?? TRON_CONFIG.fullHost).trim();
  const secondaryHost = (options?.secondaryHost ?? TRON_CONFIG.secondaryFullHost ?? '').trim();
  const maxDelta = options?.maxTipHeightDelta ?? 5;

  if (!secondaryHost) {
    return {
      status: 'SINGLE_SOURCE_ONLY',
      confirmations: 0,
      reason: 'TRON_SECONDARY_RPC_URL_MISSING',
    };
  }

  let primaryOrigin: string;
  let secondaryOrigin: string;
  try {
    primaryOrigin = new URL(primaryHost).origin;
    secondaryOrigin = new URL(secondaryHost).origin;
  } catch {
    return { status: 'INDETERMINATE', confirmations: 0, reason: 'TRON_RPC_URL_INVALID' };
  }

  if (primaryOrigin.toLowerCase() === secondaryOrigin.toLowerCase()) {
    return {
      status: 'SINGLE_SOURCE_ONLY',
      confirmations: 0,
      reason: 'TRON_PROVIDERS_NOT_INDEPENDENT',
    };
  }

  const apiKey = await getTronProviderApiKey();
  const secondaryInstance =
    options?.secondaryTronWeb ||
    new TronWeb({ fullHost: secondaryOrigin });

  const [primaryObs, secondaryObs, primaryHeight, secondaryHeight, primaryGenesis, secondaryGenesis] = await Promise.all([
    getTronTransactionConfirmations(txHash, options?.primaryTronWeb),
    getTronTransactionConfirmations(txHash, secondaryInstance),
    options?.primaryTronWeb ? Promise.resolve(primaryObsFallbackHeight(options.primaryTronWeb)) : fetchTronSolidifiedBlockHeight(primaryOrigin, apiKey, options?.fetchImpl),
    options?.secondaryTronWeb ? Promise.resolve(primaryObsFallbackHeight(options.secondaryTronWeb)) : fetchTronSolidifiedBlockHeight(secondaryOrigin, undefined, options?.fetchImpl),
    fetchTronGenesisBlockId(options?.primaryTronWeb),
    fetchTronGenesisBlockId(secondaryInstance),
  ]);

  if (primaryGenesis && secondaryGenesis && primaryGenesis !== secondaryGenesis) {
    return {
      status: 'PROVIDER_DIVERGENCE',
      confirmations: 0,
      reason: 'TRON_GENESIS_NETWORK_MISMATCH',
    };
  }

  if (primaryHeight === null || secondaryHeight === null) {
    return {
      status: 'INDETERMINATE',
      confirmations: 0,
      reason: 'TRON_BLOCK_HEIGHT_UNAVAILABLE',
    };
  }

  if (Math.abs(primaryHeight - secondaryHeight) > maxDelta) {
    return {
      status: 'PROVIDER_DIVERGENCE',
      confirmations: 0,
      reason: 'TRON_TIP_HEIGHT_DIVERGENCE',
    };
  }

  if (!primaryObs.isConfirmed || !secondaryObs.isConfirmed) {
    return {
      status: 'INDETERMINATE',
      confirmations: Math.min(primaryObs.confirmations, secondaryObs.confirmations),
      blockNumber: primaryObs.blockNumber ?? secondaryObs.blockNumber,
      blockHash: primaryObs.blockHash ?? secondaryObs.blockHash,
      success: primaryObs.success === secondaryObs.success ? primaryObs.success : undefined,
      reason: 'TRON_CONFIRMATIONS_NOT_FINAL',
    };
  }

  if (
    primaryObs.blockNumber !== secondaryObs.blockNumber ||
    primaryObs.blockHash !== secondaryObs.blockHash ||
    primaryObs.success !== secondaryObs.success
  ) {
    return {
      status: 'PROVIDER_DIVERGENCE',
      confirmations: 0,
      reason: 'TRON_TRANSACTION_EVIDENCE_MISMATCH',
    };
  }

  return {
    status: 'QUORUM_CONFIRMED',
    confirmations: Math.min(primaryObs.confirmations, secondaryObs.confirmations),
    blockNumber: primaryObs.blockNumber,
    blockHash: primaryObs.blockHash,
    success: primaryObs.success,
  };
}

async function primaryObsFallbackHeight(instance: any): Promise<number | null> {
  try {
    const b = await instance?.trx?.getCurrentBlock?.();
    const n = b?.block_header?.raw_data?.number;
    return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

async function fetchTronGenesisBlockId(instance: any): Promise<string | null> {
  try {
    const genesis = await instance?.trx?.getBlockByNumber?.(0);
    const id = String(genesis?.blockID || '').trim().toLowerCase();
    return /^[0-9a-f]{64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

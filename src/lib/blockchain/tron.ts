import { TronWeb } from 'tronweb';
import {
  getTronHotWalletAddress,
  getTronHotWalletCredentials,
  getTronProviderApiKey,
} from '@/lib/security/custody-vault';

export interface TronConfig {
  fullHost: string;
  usdtContract: string;
  usdtDecimals: number;
  requiredConfirmations: number;
}

export const TRON_CONFIG: TronConfig = {
  fullHost: process.env.TRON_RPC_URL || 'https://api.trongrid.io',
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
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) {
    throw new Error('Amount must be a plain positive decimal number');
  }

  const whole = match[1];
  const fraction = match[2] ?? '';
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
  if (!Array.isArray((signedTransaction as any)?.signature) || (signedTransaction as any).signature.length === 0) {
    throw new Error('TRON transaction signing did not produce a signature');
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

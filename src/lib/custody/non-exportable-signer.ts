import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readBoundedResponseText } from '@/lib/security/bounded-hex';
import * as bitcoin from 'bitcoinjs-lib';
import { ethers } from 'ethers';
import { TronWeb } from 'tronweb';
import * as ecc from 'tiny-secp256k1';
import { getOwnRecordValue } from '@/lib/security/own-record-value';
import { isProductionCapabilityReleased } from '@/lib/security/production-funds-readiness';
import type { SignedPolicyAuthorization } from '@/lib/custody/policy-authorization-attestor';

bitcoin.initEccLib(ecc);

export type SupportedCustodyNetwork = 'BTC' | 'LTC' | 'ERC20' | 'BEP20' | 'TRC20';
export type SupportedCustodyAsset = 'BTC' | 'LTC' | 'ETH' | 'BNB' | 'TRX' | 'USDT';
export type SigningOperationType =
  | 'WITHDRAWAL'
  | 'SWEEP'
  | 'GAS_FUNDING'
  | 'RESOURCE_DELEGATION'
  | 'RESOURCE_UNDELEGATION';

export const SECP256K1_ORDER =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
export const SECP256K1_HALF_ORDER = SECP256K1_ORDER / 2n;

export const LITECOIN_MAINNET_PARAMS: bitcoin.Network = {
  messagePrefix: '\x19Litecoin Signed Message:\n',
  bech32: 'ltc',
  bip32: { public: 0x019da462, private: 0x019d9cfe },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
};

export const CANONICAL_CHAIN_CONTRACTS: Readonly<Record<string, string | null>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, string | null>, {
    'BTC:BTC': null,
    'LTC:LTC': null,
    'ETH:ERC20': null,
    'BNB:BEP20': null,
    'TRX:TRC20': null,
    'USDT:ERC20': '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    'USDT:BEP20': '0x55d398326f99059fF775485246999027B3197955',
    'USDT:TRC20': 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  }),
);

export const CANONICAL_TOKEN_DECIMALS: Readonly<Record<string, number>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, number>, {
    'BTC:BTC': 8,
    'LTC:LTC': 8,
    'ETH:ERC20': 18,
    'BNB:BEP20': 18,
    'TRX:TRC20': 6,
    'USDT:ERC20': 6,
    'USDT:BEP20': 18,
    'USDT:TRC20': 6,
  }),
);

export const CANONICAL_EVM_CHAIN_IDS: Readonly<Record<string, number>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, number>, {
    ERC20: 1,
    BEP20: 56,
  }),
);

export interface CustodyGasParameters {
  type?: 0 | 2;
  gasLimit: string;
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
  gasPrice?: string;
}

export interface CustodyTronPermissionKey {
  address: string;
  weight: number;
}

export interface CustodyTronMetadata {
  expirationMs: number;
  timestampMs?: number;
  refBlockBytes: string;
  refBlockHash: string;
  feeLimitSun: string;
  permissionId?: number;
  requiredSignatureWeight?: number;
  signerPermissions?: CustodyTronPermissionKey[];
}

const ERC20_TRANSFER_IFACE = new ethers.Interface([
  'function transfer(address to, uint256 value)',
]);

export interface CustodyApprovalRecord {
  approverId: string;
  role: string;
  totpVerified: boolean;
  approvedAtIso: string;
  approvalSignatureDigest: string;
}

export interface CustodyUtxoInputSpec {
  txid: string;
  vout: number;
  valueSat: string;
  scriptPubKeyHex?: string;
}

export interface CustodyUtxoOutputSpec {
  address: string;
  valueSat: string;
  role: 'payout' | 'change';
}

export interface CustodySigningPolicyContext {
  initiatorUserId?: string;
  walletId?: string;
  usdAmount?: number;
  perTxLimitUsd?: number;
  dailyWindowLimitUsd?: number;
  dailySpentUsd?: number;
  dualApprovalThresholdUsd?: number;
  allowlistedDestinations?: string[];
  kytDecision?: 'APPROVED' | 'MANUAL_REVIEW' | 'REJECTED' | 'SCREENING_UNAVAILABLE';
  kytOutcome?: 'APPROVED' | 'REVIEW' | 'BLOCKED' | 'UNAVAILABLE';
  kytScreeningId?: string | null;
  kytPolicyVersion?: string;
  kytEvaluatedAtIso?: string;
  kytMaxAgeMs?: number;
  approvals?: CustodyApprovalRecord[];
  calldataHex?: string;
  gasParameters?: CustodyGasParameters;
  utxoInputs?: CustodyUtxoInputSpec[];
  utxoOutputs?: CustodyUtxoOutputSpec[];
  psbtBase64?: string;
  psbtDigest?: string;
  tronRawDataHex?: string;
  tronContractType?:
    | 'TriggerSmartContract'
    | 'TransferContract'
    | 'DelegateResourceContract'
    | 'UnDelegateResourceContract';
  tronMetadata?: CustodyTronMetadata;
  derivationIndex?: number;
  derivationPath?: string;
  expectedSignerPublicKeyHex?: string;
}

export interface SigningIntentContract {
  requestId?: string;
  idempotencyKey?: string;
  keyId?: string;
  operationId: string;
  operationType: SigningOperationType;
  asset: SupportedCustodyAsset;
  networkCode: SupportedCustodyNetwork;
  chainId?: number;
  tokenContract: string | null;
  tokenDecimals?: number;
  sourceHotWalletAddress: string;
  destinationAddress: string;
  amountBaseUnits: string;
  maxFeeBaseUnits: string;
  txNonce?: number;
  nonceOrUtxoDigest: string;
  approvalDigest: string;
  expiresAtIso: string;
  policyContext?: CustodySigningPolicyContext;
  policyAuthorization?: SignedPolicyAuthorization;
}

export interface SignedTransactionEnvelope {
  signerProvider: string;
  keyId: string;
  intentDigest: string;
  rawSignedTxHex: string;
  txHash: string;
  signedPsbtBase64?: string;
  tronSignaturesHex?: string[];
  tronPermissionId?: number;
  signingSessionId?: string;
  participatingPeers?: number[];
  attestedAtIso: string;
}

export interface CustodySignerOperationStore {
  verifyReady?(): Promise<void>;
  retireInterruptedOperations?(operationId?: string): Promise<number>;
  reserveOperation(input: {
    requestId: string;
    idempotencyKey: string;
    keyId: string;
    signerProvider: string;
    intentDigest: string;
    intent: SigningIntentContract;
    signingSessionId?: string;
    thresholdRequired?: number;
    attestationId?: string;
    attestorKeyId?: string;
  }): Promise<
    | { outcome: 'RESERVED'; operationRowId: string; kytScreeningId: string; signingSessionId: string }
    | {
        outcome: 'IDEMPOTENT_REPLAY';
        operationRowId: string;
        status: string;
        txHash: string | null;
        signedEnvelopeSha256: string | null;
        signingSessionId: string | null;
        participatingPeers: number[];
      }
  >;
  recordOutcome(input: {
    operationRowId: string;
    status: 'SIGNING' | 'SIGNED' | 'BROADCASTED' | 'CONFIRMED' | 'REJECTED' | 'FAILED' | 'EXPIRED' | 'RETIRED';
    txHash?: string | null;
    signedEnvelopeSha256?: string | null;
    signingSessionId?: string | null;
    participatingPeers?: number[];
    failureReason?: string | null;
  }): Promise<void>;
}

export interface SignerVerificationResult {
  valid: boolean;
  reason?: string;
  intentDigest?: string;
}

export interface SignerExecutionContext {
  signingSessionId: string;
  thresholdRequired: number;
  keyId?: string;
}

export interface NonExportableSignerProvider {
  readonly providerName: string;
  signCanonicalIntent(
    intent: SigningIntentContract,
    expectedIntentDigest: string,
    executionContext?: SignerExecutionContext,
  ): Promise<SignedTransactionEnvelope>;
}

function isPositiveIntegerString(value: string): boolean {
  return /^[1-9][0-9]{0,77}$/.test(value) || value === '0';
}

function normalizeNetworkAddress(networkCode: SupportedCustodyNetwork, address: string): string {
  const trimmed = address.trim();
  if (networkCode === 'ERC20' || networkCode === 'BEP20') {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

/**
 * Verifies BIP-62 / EIP-2 canonical low-S secp256k1 signature scalar bounds to
 * reject ECDSA transaction malleability across BTC, LTC, EVM, and TRON.
 */
export function isCanonicalLowSEcdsa(rHex: string, sHex: string): boolean {
  const cleanR = rHex.replace(/^0x/i, '').toLowerCase();
  const cleanS = sHex.replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanR) || !/^[0-9a-f]{64}$/.test(cleanS)) {
    return false;
  }
  try {
    const r = BigInt('0x' + cleanR);
    const s = BigInt('0x' + cleanS);
    return r > 0n && r < SECP256K1_ORDER && s > 0n && s <= SECP256K1_HALF_ORDER;
  } catch {
    return false;
  }
}

/**
 * Computes a deterministic canonical digest over all security-critical fields of
 * a transaction intent so UI deception or post-approval mutation is rejected.
 */
function canonicalSigningJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value) as string;
  if (typeof value === 'number') return Number.isFinite(value) ? String(JSON.stringify(value)) : 'null';
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalSigningJson(entry)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => {
      const entry = record[key];
      return entry !== undefined && typeof entry !== 'function' && typeof entry !== 'symbol';
    }).sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalSigningJson(record[key])}`).join(',')}}`;
  }
  return 'null';
}

export function computeCanonicalSigningIntentDigest(intent: SigningIntentContract): string {
  const ctx = intent.policyContext;
  const canonicalPolicyContext = ctx ? [
    ctx.initiatorUserId ?? null,
    ctx.walletId ?? null,
    ctx.usdAmount ?? null,
    ctx.perTxLimitUsd ?? null,
    ctx.dailyWindowLimitUsd ?? null,
    ctx.dailySpentUsd ?? null,
    ctx.dualApprovalThresholdUsd ?? null,
    Array.isArray(ctx.allowlistedDestinations)
      ? [...ctx.allowlistedDestinations].sort()
      : null,
    ctx.kytDecision ?? null,
    ctx.kytScreeningId ?? null,
    // Caller-supplied approval claims are not authoritative; the signed policy attestation binds verified approvals.
    null,
    typeof ctx.calldataHex === 'string' ? ctx.calldataHex.trim().toLowerCase() : null,
    Array.isArray(ctx.utxoInputs)
      ? ctx.utxoInputs.map((input) => input && typeof input === 'object'
          ? [input.txid ?? null, input.vout ?? null, input.valueSat ?? null]
          : null).sort((a, b) => {
            const left = JSON.stringify(a);
            const right = JSON.stringify(b);
            return left < right ? -1 : left > right ? 1 : 0;
          })
      : null,
    Array.isArray(ctx.utxoOutputs)
      ? ctx.utxoOutputs.map((output) => output && typeof output === 'object'
          ? [output.address ?? null, output.valueSat ?? null, output.role ?? null]
          : null).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      : null,
    typeof ctx.tronRawDataHex === 'string'
      ? ctx.tronRawDataHex.trim().replace(/^0x/i, '').trim().toLowerCase()
      : null,
    ctx.tronContractType ?? null,
    ctx.derivationIndex ?? null,
    typeof ctx.derivationPath === 'string' ? ctx.derivationPath.trim() : null,
    typeof ctx.expectedSignerPublicKeyHex === 'string'
      ? ctx.expectedSignerPublicKeyHex.trim().replace(/^0x/i, '').trim().toLowerCase()
      : null,
  ] : null;

  const hasExtendedInputFields = Boolean(
    Array.isArray(ctx?.utxoInputs) && ctx.utxoInputs.some((inp) => inp && typeof inp.scriptPubKeyHex === 'string'),
  );
  const hasExtendedFields = Boolean(
    intent.requestId !== undefined ||
    intent.idempotencyKey !== undefined ||
    intent.keyId !== undefined ||
    intent.tokenDecimals !== undefined ||
    intent.txNonce !== undefined ||
    ctx?.kytOutcome !== undefined ||
    ctx?.kytPolicyVersion !== undefined ||
    ctx?.kytEvaluatedAtIso !== undefined ||
    ctx?.kytMaxAgeMs !== undefined ||
    ctx?.gasParameters !== undefined ||
    ctx?.psbtBase64 !== undefined ||
    ctx?.psbtDigest !== undefined ||
    ctx?.tronMetadata !== undefined ||
    hasExtendedInputFields,
  );

  const basePayload: unknown[] = [
    'wayones-signing-intent-v2',
    intent.operationId.trim(),
    intent.operationType,
    intent.asset,
    intent.networkCode,
    intent.chainId ?? null,
    intent.tokenContract ? intent.tokenContract.trim() : null,
    intent.sourceHotWalletAddress.trim(),
    intent.destinationAddress.trim(),
    intent.amountBaseUnits.trim(),
    intent.maxFeeBaseUnits.trim(),
    intent.nonceOrUtxoDigest.trim(),
    intent.approvalDigest.trim(),
    intent.expiresAtIso.trim(),
    canonicalPolicyContext,
  ];

  const payload = hasExtendedFields
    ? [
        ...basePayload,
        'wayones-signing-intent-ext-v1',
        intent.requestId?.trim() ?? null,
        intent.idempotencyKey?.trim() ?? null,
        intent.keyId?.trim() ?? null,
        intent.tokenDecimals ?? null,
        intent.txNonce ?? null,
        ctx?.kytOutcome ?? null,
        ctx?.kytPolicyVersion?.trim() ?? null,
        ctx?.kytEvaluatedAtIso?.trim() ?? null,
        ctx?.kytMaxAgeMs ?? null,
        ctx?.gasParameters ?? null,
        ctx?.psbtDigest?.trim().toLowerCase() ?? null,
        ctx?.psbtBase64
          ? createHash('sha256').update(ctx.psbtBase64.trim(), 'utf8').digest('hex')
          : null,
        ctx?.tronMetadata ?? null,
        hasExtendedInputFields
          ? ctx?.utxoInputs?.map((i) => i?.scriptPubKeyHex?.trim().toLowerCase() ?? null) ?? null
          : null,
      ]
    : basePayload;

  return createHash('sha256').update(canonicalSigningJson(payload)).digest('hex');
}

export function canonicalSweepDerivationPath(
  networkCode: SupportedCustodyNetwork,
  derivationIndex: number,
): string {
  if (!Number.isSafeInteger(derivationIndex) || derivationIndex < 1 || derivationIndex > 0x7fffffff) {
    throw new Error('SIGNING_DERIVATION_INDEX_INVALID');
  }
  switch (networkCode) {
    case 'BTC':
      return `m/84'/0'/0'/0/${derivationIndex}`;
    case 'LTC':
      return `m/84'/2'/0'/0/${derivationIndex}`;
    case 'TRC20':
      return `m/44'/195'/0'/0/${derivationIndex}`;
    case 'ERC20':
    case 'BEP20':
      return `m/44'/60'/0'/0/${derivationIndex}`;
  }
}

function isOperationPairSupported(
  operationType: SigningOperationType,
  pairKey: string,
): boolean {
  switch (operationType) {
    case 'WITHDRAWAL':
    case 'SWEEP':
      return ['BTC:BTC', 'LTC:LTC', 'ETH:ERC20', 'USDT:ERC20', 'USDT:BEP20', 'USDT:TRC20'].includes(pairKey);
    case 'GAS_FUNDING':
      return ['ETH:ERC20', 'BNB:BEP20', 'TRX:TRC20'].includes(pairKey);
    case 'RESOURCE_DELEGATION':
    case 'RESOURCE_UNDELEGATION':
      return pairKey === 'TRX:TRC20';
    default:
      return false;
  }
}

function validatePolicyContext(
  intent: SigningIntentContract,
  nowMs: number,
): { valid: true } | { valid: false; reason: string } {
  const ctx = intent.policyContext;
  if (!ctx || typeof ctx !== 'object') {
    return { valid: false, reason: 'SIGNING_POLICY_CONTEXT_REQUIRED' };
  }

  // Every money-moving signing intent must carry an explicit, correlated, and fresh
  // KYT approval. Missing, non-APPROVED, or stale evidence is rejected fail-closed.
  if (
    ctx.kytDecision !== 'APPROVED' ||
    (ctx.kytOutcome !== undefined && ctx.kytOutcome !== 'APPROVED') ||
    typeof ctx.kytScreeningId !== 'string' ||
    !ctx.kytScreeningId.trim()
  ) {
    return { valid: false, reason: 'SIGNING_KYT_NOT_APPROVED' };
  }
  if (ctx.kytEvaluatedAtIso !== undefined) {
    const kytTime = Date.parse(ctx.kytEvaluatedAtIso);
    const maxAge = ctx.kytMaxAgeMs ?? 15 * 60_000;
    if (!Number.isFinite(kytTime) || kytTime > nowMs + 60_000) {
      return { valid: false, reason: 'SIGNING_KYT_TIMESTAMP_INVALID' };
    }
    if (nowMs - kytTime > maxAge) {
      return { valid: false, reason: 'SIGNING_KYT_EVIDENCE_STALE' };
    }
  }

  if ((intent.networkCode === 'ERC20' || intent.networkCode === 'BEP20') &&
      typeof ctx.calldataHex !== 'string') {
    return { valid: false, reason: 'SIGNING_EVM_CALLDATA_MISSING' };
  }
  if ((intent.networkCode === 'BTC' || intent.networkCode === 'LTC') &&
      (!Array.isArray(ctx.utxoInputs) || ctx.utxoInputs.length === 0 ||
       !Array.isArray(ctx.utxoOutputs) || ctx.utxoOutputs.length === 0)) {
    return { valid: false, reason: 'SIGNING_UTXO_PLAN_INCOMPLETE' };
  }
  if (intent.networkCode === 'TRC20' &&
      (typeof ctx.tronRawDataHex !== 'string' || !ctx.tronRawDataHex.trim())) {
    return { valid: false, reason: 'SIGNING_TRON_RAW_DATA_MISSING' };
  }

  // 2. Per-tx and rolling daily spend limits
  if (ctx.usdAmount !== undefined) {
    if (!Number.isFinite(ctx.usdAmount) || ctx.usdAmount <= 0) {
      return { valid: false, reason: 'SIGNING_USD_AMOUNT_INVALID' };
    }
    if (ctx.perTxLimitUsd !== undefined && ctx.usdAmount > ctx.perTxLimitUsd) {
      return { valid: false, reason: 'SIGNING_EXCEEDS_PER_TX_LIMIT' };
    }
    if (
      ctx.dailyWindowLimitUsd !== undefined &&
      ctx.usdAmount + (ctx.dailySpentUsd ?? 0) > ctx.dailyWindowLimitUsd
    ) {
      return { valid: false, reason: 'SIGNING_EXCEEDS_DAILY_WINDOW_LIMIT' };
    }
  }

  // 3. Destination allowlist enforcement (when allowlist policy is configured)
  if (ctx.allowlistedDestinations !== undefined) {
    if (!Array.isArray(ctx.allowlistedDestinations) || ctx.allowlistedDestinations.length === 0) {
      return { valid: false, reason: 'SIGNING_ALLOWLIST_EMPTY' };
    }
    const targetNorm = normalizeNetworkAddress(intent.networkCode, intent.destinationAddress);
    const allowedSet = new Set(
      ctx.allowlistedDestinations.map((addr) => normalizeNetworkAddress(intent.networkCode, addr)),
    );
    if (!allowedSet.has(targetNorm)) {
      return { valid: false, reason: 'SIGNING_DESTINATION_NOT_ALLOWLISTED' };
    }
  }

  // Approval authority is deliberately excluded from caller-controlled policy context.
  // The gateway requires a separately signed PolicyAuthorization from the isolated attestor.

  // 5. Anti-blind-signing EVM calldata verification (never allow ERC20 approve or arbitrary calldata)
  if (ctx.calldataHex !== undefined && (intent.networkCode === 'ERC20' || intent.networkCode === 'BEP20')) {
    const cleanCalldata = ctx.calldataHex.trim().toLowerCase();
    if (intent.tokenContract === null) {
      if (cleanCalldata !== '' && cleanCalldata !== '0x') {
        return { valid: false, reason: 'SIGNING_NATIVE_EVM_CANNOT_HAVE_CALLDATA' };
      }
    } else {
      const normalizedHex = cleanCalldata.startsWith('0x') ? cleanCalldata : `0x${cleanCalldata}`;
      if (!normalizedHex.startsWith('0xa9059cbb') || normalizedHex.length !== 138) {
        return { valid: false, reason: 'SIGNING_EVM_UNAPPROVED_CALLDATA_SELECTOR' };
      }
      try {
        const decoded = ERC20_TRANSFER_IFACE.decodeFunctionData('transfer', normalizedHex);
        const decodedTo = String(decoded[0] || '').toLowerCase();
        const decodedAmt = BigInt(decoded[1]).toString();
        if (decodedTo !== intent.destinationAddress.trim().toLowerCase()) {
          return { valid: false, reason: 'SIGNING_EVM_CALLDATA_RECIPIENT_MISMATCH' };
        }
        if (decodedAmt !== intent.amountBaseUnits.trim()) {
          return { valid: false, reason: 'SIGNING_EVM_CALLDATA_AMOUNT_MISMATCH' };
        }
      } catch {
        return { valid: false, reason: 'SIGNING_EVM_CALLDATA_DECODE_FAILED' };
      }
    }
  }

  // 5b. EVM gas parameters & nonce verification
  if (ctx.gasParameters !== undefined && (intent.networkCode === 'ERC20' || intent.networkCode === 'BEP20')) {
    const gp = ctx.gasParameters;
    if (
      !isPositiveIntegerString(gp.gasLimit || '') ||
      gp.gasLimit === '0'
    ) {
      return { valid: false, reason: 'SIGNING_EVM_GAS_LIMIT_INVALID' };
    }
    const gasLimitBig = BigInt(gp.gasLimit);
    const feePerGasStr = gp.type === 0 ? gp.gasPrice : (gp.maxFeePerGas ?? gp.gasPrice);
    if (!feePerGasStr || !isPositiveIntegerString(feePerGasStr) || feePerGasStr === '0') {
      return { valid: false, reason: 'SIGNING_EVM_FEE_PER_GAS_INVALID' };
    }
    const feePerGasBig = BigInt(feePerGasStr);
    if (gp.maxPriorityFeePerGas !== undefined) {
      if (!isPositiveIntegerString(gp.maxPriorityFeePerGas) || BigInt(gp.maxPriorityFeePerGas) > feePerGasBig) {
        return { valid: false, reason: 'SIGNING_EVM_PRIORITY_FEE_INVALID' };
      }
    }
    if (gasLimitBig * feePerGasBig > BigInt(intent.maxFeeBaseUnits)) {
      return { valid: false, reason: 'SIGNING_EVM_FEE_CAP_EXCEEDED' };
    }
  }
  if (intent.txNonce !== undefined) {
    if (!Number.isSafeInteger(intent.txNonce) || intent.txNonce < 0) {
      return { valid: false, reason: 'SIGNING_TX_NONCE_INVALID' };
    }
  }

  // 6. Anti-blind-signing UTXO inputs/outputs check + BIP-174 PSBT consistency check
  if (ctx.utxoInputs !== undefined || ctx.utxoOutputs !== undefined) {
    if (
      !Array.isArray(ctx.utxoInputs) || ctx.utxoInputs.length === 0 ||
      !Array.isArray(ctx.utxoOutputs) || ctx.utxoOutputs.length === 0
    ) {
      return { valid: false, reason: 'SIGNING_UTXO_PLAN_INCOMPLETE' };
    }
    if (
      ctx.utxoInputs.some((input) => !input || typeof input !== 'object') ||
      ctx.utxoOutputs.some((output) => !output || typeof output !== 'object')
    ) {
      return { valid: false, reason: 'SIGNING_UTXO_PLAN_INVALID' };
    }
    const seenOutpoints = new Set<string>();
    let inputSum = 0n;
    for (const input of ctx.utxoInputs) {
      if (
        !/^[0-9a-f]{64}$/i.test(input.txid || '') ||
        !Number.isSafeInteger(input.vout) || input.vout < 0 || input.vout > 0xffffffff ||
        !/^[1-9][0-9]{0,15}$/.test(input.valueSat || '')
      ) {
        return { valid: false, reason: 'SIGNING_UTXO_INPUT_INVALID' };
      }
      const outpoint = input.txid.toLowerCase() + ':' + input.vout;
      if (seenOutpoints.has(outpoint)) {
        return { valid: false, reason: 'SIGNING_UTXO_DUPLICATE_INPUT' };
      }
      seenOutpoints.add(outpoint);
      inputSum += BigInt(input.valueSat);
    }

    const payoutOutputs = ctx.utxoOutputs.filter((o) => o.role === 'payout');
    const changeOutputs = ctx.utxoOutputs.filter((o) => o.role === 'change');
    if (payoutOutputs.length !== 1 || ctx.utxoOutputs.length > 2 ||
        ctx.utxoOutputs.some((output) =>
          !output || typeof output.address !== 'string' || !output.address.trim() ||
          !/^[1-9][0-9]{0,15}$/.test(output.valueSat || '') ||
          (output.role !== 'payout' && output.role !== 'change')
        )) {
      return { valid: false, reason: 'SIGNING_UTXO_OUTPUT_STRUCTURE_INVALID' };
    }
    if (
      payoutOutputs[0].address.trim() !== intent.destinationAddress.trim() ||
      payoutOutputs[0].valueSat !== intent.amountBaseUnits.trim()
    ) {
      return { valid: false, reason: 'SIGNING_UTXO_PAYOUT_MISMATCH' };
    }
    for (const ch of changeOutputs) {
      if (ch.address.trim() !== intent.sourceHotWalletAddress.trim()) {
        return { valid: false, reason: 'SIGNING_UTXO_UNAUTHORIZED_CHANGE_ADDRESS' };
      }
    }
    const outputSum = ctx.utxoOutputs.reduce((acc, out) => acc + BigInt(out.valueSat), 0n);
    const fee = inputSum - outputSum;
    if (fee <= 0n || fee > BigInt(intent.maxFeeBaseUnits)) {
      return { valid: false, reason: 'SIGNING_UTXO_FEE_OUT_OF_BOUNDS' };
    }

    if (ctx.psbtBase64 !== undefined || ctx.psbtDigest !== undefined) {
      const psbtCheck = validateBip174PsbtAgainstIntent(intent);
      if (!psbtCheck.valid) {
        return { valid: false, reason: psbtCheck.reason || 'SIGNING_PSBT_INVALID' };
      }
    }
  }

  // 7. TRON raw_data_hex protobuf digest consistency & metadata check
  if (ctx.tronRawDataHex !== undefined && intent.networkCode === 'TRC20') {
    const cleanRaw = ctx.tronRawDataHex.replace(/^0x/i, '').toLowerCase();
    if (!/^[0-9a-f]{16,}$/.test(cleanRaw) || cleanRaw.length % 2 !== 0) {
      return { valid: false, reason: 'SIGNING_TRON_RAW_DATA_HEX_INVALID' };
    }
    const computedTxId = createHash('sha256').update(Buffer.from(cleanRaw, 'hex')).digest('hex');
    if (computedTxId !== intent.nonceOrUtxoDigest.trim().toLowerCase()) {
      return { valid: false, reason: 'SIGNING_TRON_RAW_DATA_DIGEST_MISMATCH' };
    }
    if (ctx.tronContractType !== undefined) {
      const expectedTypes =
        intent.operationType === 'GAS_FUNDING'
          ? ['TransferContract']
          : intent.operationType === 'RESOURCE_DELEGATION'
            ? ['DelegateResourceContract']
            : intent.operationType === 'RESOURCE_UNDELEGATION'
              ? ['UnDelegateResourceContract']
              : ['TriggerSmartContract'];
      if (!expectedTypes.includes(ctx.tronContractType)) {
        return { valid: false, reason: 'SIGNING_TRON_CONTRACT_TYPE_MISMATCH' };
      }
    }
    if (ctx.tronMetadata !== undefined) {
      const meta = ctx.tronMetadata;
      if (!Number.isSafeInteger(meta.expirationMs) || meta.expirationMs <= nowMs) {
        return { valid: false, reason: 'SIGNING_TRON_TRANSACTION_EXPIRED' };
      }
      if (!/^[0-9a-f]{4}$/i.test(meta.refBlockBytes || '') || !/^[0-9a-f]{16}$/i.test(meta.refBlockHash || '')) {
        return { valid: false, reason: 'SIGNING_TRON_TAPOS_REFERENCE_INVALID' };
      }
      if (!isPositiveIntegerString(meta.feeLimitSun || '') || BigInt(meta.feeLimitSun) > BigInt(intent.maxFeeBaseUnits)) {
        return { valid: false, reason: 'SIGNING_TRON_FEE_LIMIT_EXCEEDED' };
      }
      if (meta.permissionId !== undefined && (!Number.isSafeInteger(meta.permissionId) || meta.permissionId < 0 || meta.permissionId > 9)) {
        return { valid: false, reason: 'SIGNING_TRON_PERMISSION_ID_INVALID' };
      }
      if (meta.requiredSignatureWeight !== undefined && (!Number.isSafeInteger(meta.requiredSignatureWeight) || meta.requiredSignatureWeight < 1)) {
        return { valid: false, reason: 'SIGNING_TRON_SIGNATURE_WEIGHT_INVALID' };
      }
    }
  }

  // 8. HD child derivation path verification (deposit sweeps only; hot-wallet ops never derive child keys)
  if (ctx.derivationIndex !== undefined || ctx.derivationPath !== undefined) {
    if (intent.operationType !== 'SWEEP') {
      return { valid: false, reason: 'SIGNING_DERIVATION_ONLY_ALLOWED_FOR_SWEEPS' };
    }
    if (
      typeof ctx.derivationIndex !== 'number' ||
      !Number.isSafeInteger(ctx.derivationIndex) ||
      ctx.derivationIndex < 1 ||
      ctx.derivationIndex > 0x7fffffff
    ) {
      return { valid: false, reason: 'SIGNING_DERIVATION_INDEX_INVALID' };
    }
    const expectedPath = canonicalSweepDerivationPath(intent.networkCode, ctx.derivationIndex);
    if (typeof ctx.derivationPath !== 'string' || ctx.derivationPath.trim() !== expectedPath) {
      return { valid: false, reason: 'SIGNING_DERIVATION_PATH_MISMATCH' };
    }
  }

  return { valid: true };
}

export function buildUnsignedBitcoinPsbtForIntent(params: {
  network: 'BTC' | 'LTC';
  inputs: Array<{
    txid: string;
    vout: number;
    valueSat: string;
    witnessUtxoScriptHex: string;
    nonWitnessUtxoHex?: string;
    bip32Derivation?: {
      masterFingerprintHex: string;
      path: string;
      pubkeyHex: string;
    };
  }>;
  outputs: CustodyUtxoOutputSpec[];
  sighashType?: number;
}): { psbtBase64: string; psbtDigest: string } {
  const net = params.network === 'BTC' ? bitcoin.networks.bitcoin : LITECOIN_MAINNET_PARAMS;
  const psbt = new bitcoin.Psbt({ network: net });
  psbt.setVersion(2);
  psbt.setLocktime(0);

  for (const inp of params.inputs) {
    const val = Number(inp.valueSat);
    if (!Number.isSafeInteger(val) || val <= 0) {
      throw new Error('SIGNING_UTXO_INPUT_INVALID');
    }
    const inputObj: Parameters<bitcoin.Psbt['addInput']>[0] = {
      hash: inp.txid,
      index: inp.vout,
      sequence: 0xfffffffd,
      witnessUtxo: {
        script: Buffer.from(inp.witnessUtxoScriptHex, 'hex'),
        value: val,
      },
      sighashType: params.sighashType ?? bitcoin.Transaction.SIGHASH_ALL,
    };
    if (inp.nonWitnessUtxoHex) {
      inputObj.nonWitnessUtxo = Buffer.from(inp.nonWitnessUtxoHex, 'hex');
    }
    if (inp.bip32Derivation) {
      inputObj.bip32Derivation = [
        {
          masterFingerprint: Buffer.from(inp.bip32Derivation.masterFingerprintHex, 'hex'),
          path: inp.bip32Derivation.path,
          pubkey: Buffer.from(inp.bip32Derivation.pubkeyHex, 'hex'),
        },
      ];
    }
    psbt.addInput(inputObj);
  }

  for (const out of params.outputs) {
    const val = Number(out.valueSat);
    if (!Number.isSafeInteger(val) || val <= 0) {
      throw new Error('SIGNING_UTXO_OUTPUT_STRUCTURE_INVALID');
    }
    psbt.addOutput({
      address: out.address.trim(),
      value: val,
    });
  }

  const psbtBase64 = psbt.toBase64();
  const psbtDigest = createHash('sha256').update(psbtBase64, 'utf8').digest('hex');
  return { psbtBase64, psbtDigest };
}

/**
 * Independently parses and verifies a BIP-174 PSBT against immutable intent
 * inputs, prevout scripts/amounts, derivation paths, SIGHASH_ALL policy,
 * payout & change outputs, and maximum fee limits.
 */
export function validateBip174PsbtAgainstIntent(
  intent: SigningIntentContract,
): SignerVerificationResult {
  const ctx = intent.policyContext;
  if (!ctx?.psbtBase64?.trim() || !ctx?.psbtDigest?.trim()) {
    return { valid: false, reason: 'SIGNING_PSBT_MISSING' };
  }
  const cleanDigest = ctx.psbtDigest.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanDigest)) {
    return { valid: false, reason: 'SIGNING_PSBT_DIGEST_INVALID' };
  }
  const computedDigest = createHash('sha256').update(ctx.psbtBase64.trim(), 'utf8').digest('hex');
  if (computedDigest !== cleanDigest) {
    return { valid: false, reason: 'SIGNING_PSBT_DIGEST_MISMATCH' };
  }

  if (intent.networkCode !== 'BTC' && intent.networkCode !== 'LTC') {
    return { valid: false, reason: 'SIGNING_PSBT_NETWORK_UNSUPPORTED' };
  }
  const network = intent.networkCode === 'BTC' ? bitcoin.networks.bitcoin : LITECOIN_MAINNET_PARAMS;

  let psbt: bitcoin.Psbt;
  try {
    psbt = bitcoin.Psbt.fromBase64(ctx.psbtBase64.trim(), { network });
  } catch {
    return { valid: false, reason: 'SIGNING_PSBT_PARSE_FAILED' };
  }

  const expectedInputs = ctx.utxoInputs || [];
  const expectedOutputs = ctx.utxoOutputs || [];
  if (psbt.inputCount !== expectedInputs.length || psbt.txOutputs.length !== expectedOutputs.length) {
    return { valid: false, reason: 'SIGNING_PSBT_IO_COUNT_MISMATCH' };
  }

  let inputSum = 0n;
  for (let idx = 0; idx < psbt.inputCount; idx += 1) {
    const psbtTxIn = psbt.txInputs[idx];
    const psbtMeta = psbt.data.inputs[idx];
    const expectedInp = expectedInputs[idx];
    const actualTxid = Buffer.from(psbtTxIn.hash).reverse().toString('hex').toLowerCase();
    if (actualTxid !== expectedInp.txid.toLowerCase() || psbtTxIn.index !== expectedInp.vout) {
      return { valid: false, reason: 'SIGNING_PSBT_INPUT_MISMATCH' };
    }
    if (psbtMeta.sighashType !== undefined && psbtMeta.sighashType !== bitcoin.Transaction.SIGHASH_ALL) {
      return { valid: false, reason: 'SIGNING_PSBT_SIGHASH_POLICY_REJECTED' };
    }

    let prevValueSat: bigint | null = null;
    let prevScriptHex: string | null = null;
    if (psbtMeta.witnessUtxo) {
      prevValueSat = BigInt(psbtMeta.witnessUtxo.value);
      prevScriptHex = Buffer.from(psbtMeta.witnessUtxo.script).toString('hex').toLowerCase();
    } else if (psbtMeta.nonWitnessUtxo) {
      const prevTx = bitcoin.Transaction.fromBuffer(psbtMeta.nonWitnessUtxo);
      if (prevTx.getId().toLowerCase() !== expectedInp.txid.toLowerCase()) {
        return { valid: false, reason: 'SIGNING_PSBT_NON_WITNESS_TXID_MISMATCH' };
      }
      const prevOut = prevTx.outs[expectedInp.vout];
      if (!prevOut) {
        return { valid: false, reason: 'SIGNING_PSBT_NON_WITNESS_VOUT_MISSING' };
      }
      prevValueSat = BigInt(prevOut.value);
      prevScriptHex = Buffer.from(prevOut.script).toString('hex').toLowerCase();
    }

    if (prevValueSat === null || !prevScriptHex || prevValueSat.toString() !== expectedInp.valueSat) {
      return { valid: false, reason: 'SIGNING_PSBT_PREVOUT_MISMATCH' };
    }
    if (expectedInp.scriptPubKeyHex && prevScriptHex !== expectedInp.scriptPubKeyHex.trim().toLowerCase()) {
      return { valid: false, reason: 'SIGNING_PSBT_PREVOUT_SCRIPT_MISMATCH' };
    }
    if (ctx.derivationPath && Array.isArray(psbtMeta.bip32Derivation) && psbtMeta.bip32Derivation.length > 0) {
      if (!psbtMeta.bip32Derivation.some((d) => d.path === ctx.derivationPath)) {
        return { valid: false, reason: 'SIGNING_PSBT_DERIVATION_PATH_MISMATCH' };
      }
    }
    if (ctx.expectedSignerPublicKeyHex && Array.isArray(psbtMeta.bip32Derivation) && psbtMeta.bip32Derivation.length > 0) {
      const expPub = ctx.expectedSignerPublicKeyHex.trim().toLowerCase();
      if (!psbtMeta.bip32Derivation.some((d) => Buffer.from(d.pubkey).toString('hex').toLowerCase() === expPub)) {
        return { valid: false, reason: 'SIGNING_PSBT_PUBKEY_MISMATCH' };
      }
    }
    inputSum += prevValueSat;
  }

  let outputSum = 0n;
  const remainingOutputs = [...expectedOutputs];
  for (const out of psbt.txOutputs) {
    let outAddr: string;
    try {
      outAddr = bitcoin.address.fromOutputScript(out.script, network);
    } catch {
      return { valid: false, reason: 'SIGNING_PSBT_OUTPUT_SCRIPT_INVALID' };
    }
    const valStr = BigInt(out.value).toString();
    const matchIdx = remainingOutputs.findIndex((e) => e.address.trim() === outAddr && e.valueSat === valStr);
    if (matchIdx < 0) {
      return { valid: false, reason: 'SIGNING_PSBT_OUTPUT_MISMATCH' };
    }
    remainingOutputs.splice(matchIdx, 1);
    outputSum += BigInt(out.value);
  }
  if (remainingOutputs.length !== 0) {
    return { valid: false, reason: 'SIGNING_PSBT_OUTPUT_MISMATCH' };
  }

  const fee = inputSum - outputSum;
  if (fee <= 0n || fee > BigInt(intent.maxFeeBaseUnits)) {
    return { valid: false, reason: 'SIGNING_PSBT_FEE_EXCEEDS_MAX' };
  }

  return { valid: true, intentDigest: computeCanonicalSigningIntentDigest(intent) };
}

/**
 * Independent pre-signing policy boundary: verifies every transaction intent field
 * against canonical mainnet contracts, chain IDs, expiry, nonzero approvals, and
 * any attached policyContext (KYT, spend limits, allowlists, quorum, calldata, UTXO, TRON protobuf)
 * before an isolated KMS/HSM/MPC signer can be invoked.
 */
export function verifySigningIntentPolicy(
  intent: SigningIntentContract,
  expectedIntentDigest?: string,
  nowMs: number = Date.now(),
): SignerVerificationResult {
  if (!intent || typeof intent !== 'object') {
    return { valid: false, reason: 'SIGNING_INTENT_MISSING' };
  }
  if (!/^[A-Za-z0-9:_-]{8,128}$/.test(intent.operationId || '')) {
    return { valid: false, reason: 'SIGNING_OPERATION_ID_INVALID' };
  }
  if (!/^[0-9a-f]{64}$/i.test(intent.approvalDigest || '')) {
    return { valid: false, reason: 'SIGNING_APPROVAL_DIGEST_MISSING' };
  }
  if (!/^[0-9a-f]{64}$/i.test(intent.nonceOrUtxoDigest || '')) {
    return { valid: false, reason: 'SIGNING_NONCE_OR_UTXO_DIGEST_INVALID' };
  }
  if (
    !intent.sourceHotWalletAddress?.trim() ||
    !intent.destinationAddress?.trim() ||
    intent.sourceHotWalletAddress.trim() === intent.destinationAddress.trim()
  ) {
    return { valid: false, reason: 'SIGNING_ENDPOINT_ADDRESS_INVALID' };
  }

  const pairKey = `${intent.asset}:${intent.networkCode}`;
  const canonicalContract = getOwnRecordValue(CANONICAL_CHAIN_CONTRACTS, pairKey);
  if (canonicalContract === undefined || !isOperationPairSupported(intent.operationType, pairKey)) {
    return { valid: false, reason: 'SIGNING_PAIR_UNSUPPORTED' };
  }

  const normalizedProvidedContract = intent.tokenContract ? intent.tokenContract.trim() : null;
  if (canonicalContract === null) {
    if (normalizedProvidedContract !== null) {
      return { valid: false, reason: 'SIGNING_NATIVE_ASSET_CANNOT_HAVE_CONTRACT' };
    }
  } else {
    const matchesContract =
      intent.networkCode === 'TRC20'
        ? normalizedProvidedContract === canonicalContract
        : normalizedProvidedContract?.toLowerCase() === canonicalContract.toLowerCase();
    if (!matchesContract) {
      return { valid: false, reason: 'SIGNING_TOKEN_CONTRACT_MISMATCH' };
    }
  }

  const expectedChainId = getOwnRecordValue(CANONICAL_EVM_CHAIN_IDS, intent.networkCode);
  if (expectedChainId !== undefined && intent.chainId !== expectedChainId) {
    return { valid: false, reason: 'SIGNING_EVM_CHAIN_ID_MISMATCH' };
  }

  if (intent.tokenDecimals !== undefined) {
    const expectedDecimals = getOwnRecordValue(CANONICAL_TOKEN_DECIMALS, pairKey);
    if (expectedDecimals === undefined || intent.tokenDecimals !== expectedDecimals) {
      return { valid: false, reason: 'SIGNING_TOKEN_DECIMALS_MISMATCH' };
    }
  }

  if (
    !isPositiveIntegerString(intent.amountBaseUnits || '') ||
    intent.amountBaseUnits === '0' ||
    !isPositiveIntegerString(intent.maxFeeBaseUnits || '')
  ) {
    return { valid: false, reason: 'SIGNING_AMOUNT_OR_FEE_INVALID' };
  }

  const expiresMs = Date.parse(intent.expiresAtIso || '');
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return { valid: false, reason: 'SIGNING_INTENT_EXPIRED' };
  }

  const computedDigest = computeCanonicalSigningIntentDigest(intent);
  if (expectedIntentDigest) {
    const normalizedExpected = expectedIntentDigest.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(normalizedExpected)) {
      return { valid: false, reason: 'SIGNING_EXPECTED_DIGEST_INVALID' };
    }
    if (!timingSafeEqual(Buffer.from(computedDigest, 'hex'), Buffer.from(normalizedExpected, 'hex'))) {
      return { valid: false, reason: 'SIGNING_INTENT_TAMPERED' };
    }
  }

  const ctxCheck = validatePolicyContext(intent, nowMs);
  if (!ctxCheck.valid) {
    return ctxCheck;
  }

  return { valid: true, intentDigest: computedDigest };
}

/**
 * Re-parses a signed transaction envelope returned by a remote KMS/HSM signer
 * and proves its recovered signer, chain ID, destination, token contract, amount,
 * change output, and low-S ECDSA properties still match the immutable intent.
 */
export function verifyReconstructedSignedEnvelope(
  intent: SigningIntentContract,
  envelope: SignedTransactionEnvelope,
): SignerVerificationResult {
  const expectedDigest = computeCanonicalSigningIntentDigest(intent);
  if (envelope.intentDigest !== expectedDigest) {
    return { valid: false, reason: 'ENVELOPE_INTENT_DIGEST_MISMATCH' };
  }
  const policyCheck = verifySigningIntentPolicy(intent, expectedDigest);
  if (!policyCheck.valid) {
    return { valid: false, reason: 'ENVELOPE_INTENT_POLICY_REJECTED:' + policyCheck.reason };
  }

  if (intent.networkCode === 'ERC20' || intent.networkCode === 'BEP20') {
    try {
      const hex = envelope.rawSignedTxHex.startsWith('0x')
        ? envelope.rawSignedTxHex
        : `0x${envelope.rawSignedTxHex}`;
      const tx = ethers.Transaction.from(hex);
      const computedHash = ethers.keccak256(hex).toLowerCase();
      if (computedHash !== envelope.txHash.toLowerCase()) {
        return { valid: false, reason: 'ENVELOPE_EVM_TX_HASH_MISMATCH' };
      }
      if (!tx.signature || !isCanonicalLowSEcdsa(tx.signature.r, tx.signature.s)) {
        return { valid: false, reason: 'ENVELOPE_EVM_SIGNATURE_NOT_LOW_S' };
      }
      if (tx.from?.toLowerCase() !== intent.sourceHotWalletAddress.trim().toLowerCase()) {
        return { valid: false, reason: 'ENVELOPE_EVM_SIGNER_MISMATCH' };
      }
      if (intent.policyContext?.expectedSignerPublicKeyHex) {
        const expectedEvmFromPub = ethers.computeAddress(
          intent.policyContext.expectedSignerPublicKeyHex.startsWith('0x')
            ? intent.policyContext.expectedSignerPublicKeyHex
            : `0x${intent.policyContext.expectedSignerPublicKeyHex}`,
        ).toLowerCase();
        if (tx.from?.toLowerCase() !== expectedEvmFromPub) {
          return { valid: false, reason: 'ENVELOPE_EVM_PUBKEY_SIGNER_MISMATCH' };
        }
      }
      if (intent.txNonce !== undefined && tx.nonce !== intent.txNonce) {
        return { valid: false, reason: 'ENVELOPE_EVM_NONCE_MISMATCH' };
      }
      const gp = intent.policyContext?.gasParameters;
      if (gp) {
        if (gp.type !== undefined && tx.type !== gp.type) {
          return { valid: false, reason: 'ENVELOPE_EVM_TX_TYPE_MISMATCH' };
        }
        if (tx.gasLimit.toString() !== gp.gasLimit) {
          return { valid: false, reason: 'ENVELOPE_EVM_GAS_LIMIT_MISMATCH' };
        }
        if (gp.maxFeePerGas && (tx.maxFeePerGas ?? 0n).toString() !== gp.maxFeePerGas) {
          return { valid: false, reason: 'ENVELOPE_EVM_MAX_FEE_PER_GAS_MISMATCH' };
        }
        if (gp.maxPriorityFeePerGas && (tx.maxPriorityFeePerGas ?? 0n).toString() !== gp.maxPriorityFeePerGas) {
          return { valid: false, reason: 'ENVELOPE_EVM_PRIORITY_FEE_MISMATCH' };
        }
      }
      if (tx.chainId !== BigInt(intent.chainId ?? 0)) {
        return { valid: false, reason: 'ENVELOPE_EVM_CHAIN_ID_MISMATCH' };
      }
      const feePerGas = tx.maxFeePerGas ?? tx.gasPrice ?? 0n;
      if (
        tx.gasLimit <= 0n ||
        feePerGas <= 0n ||
        tx.gasLimit * feePerGas > BigInt(intent.maxFeeBaseUnits)
      ) {
        return { valid: false, reason: 'ENVELOPE_EVM_FEE_CAP_EXCEEDED' };
      }
      const expectedCalldataRaw = intent.policyContext?.calldataHex?.trim().toLowerCase() || '';
      const expectedCalldata = expectedCalldataRaw === ''
        ? '0x'
        : expectedCalldataRaw.startsWith('0x') ? expectedCalldataRaw : '0x' + expectedCalldataRaw;
      if (intent.tokenContract === null) {
        if (
          tx.to?.toLowerCase() !== intent.destinationAddress.trim().toLowerCase() ||
          tx.value.toString() !== intent.amountBaseUnits.trim() ||
          (tx.data || '0x').toLowerCase() !== expectedCalldata
        ) {
          return { valid: false, reason: 'ENVELOPE_EVM_NATIVE_PAYOUT_MISMATCH' };
        }
      } else {
        if (tx.to?.toLowerCase() !== intent.tokenContract.trim().toLowerCase() || tx.value !== 0n) {
          return { valid: false, reason: 'ENVELOPE_EVM_TOKEN_CONTRACT_MISMATCH' };
        }
        if ((tx.data || '0x').toLowerCase() !== expectedCalldata) {
          return { valid: false, reason: 'ENVELOPE_EVM_CALLDATA_MISMATCH' };
        }
        const decoded = ERC20_TRANSFER_IFACE.decodeFunctionData('transfer', tx.data);
        if (
          String(decoded[0] || '').toLowerCase() !== intent.destinationAddress.trim().toLowerCase() ||
          BigInt(decoded[1]).toString() !== intent.amountBaseUnits.trim()
        ) {
          return { valid: false, reason: 'ENVELOPE_EVM_TOKEN_PAYOUT_MISMATCH' };
        }
      }
      return { valid: true, intentDigest: expectedDigest };
    } catch {
      return { valid: false, reason: 'ENVELOPE_EVM_PARSE_FAILED' };
    }
  }

  if (intent.networkCode === 'BTC' || intent.networkCode === 'LTC') {
    try {
      const cleanHex = envelope.rawSignedTxHex.replace(/^0x/i, '').toLowerCase();
      const tx = bitcoin.Transaction.fromHex(cleanHex);
      if (tx.getId().toLowerCase() !== envelope.txHash.toLowerCase()) {
        return { valid: false, reason: 'ENVELOPE_UTXO_TXID_MISMATCH' };
      }
      const network = intent.networkCode === 'BTC' ? bitcoin.networks.bitcoin : LITECOIN_MAINNET_PARAMS;
      const expectedInputs = intent.policyContext?.utxoInputs || [];
      const expectedOutputs = intent.policyContext?.utxoOutputs || [];
      if (tx.ins.length !== expectedInputs.length || tx.outs.length !== expectedOutputs.length) {
        return { valid: false, reason: 'ENVELOPE_UTXO_INPUT_OR_OUTPUT_COUNT_MISMATCH' };
      }

      const expectedOutpoints = expectedInputs.map((input) =>
        input.txid.toLowerCase() + ':' + input.vout,
      ).sort();
      const actualOutpoints = tx.ins.map((input) =>
        Buffer.from(input.hash).reverse().toString('hex').toLowerCase() + ':' + input.index,
      ).sort();
      if (
        new Set(actualOutpoints).size !== actualOutpoints.length ||
        expectedOutpoints.length !== actualOutpoints.length ||
        JSON.stringify(expectedOutpoints) !== JSON.stringify(actualOutpoints)
      ) {
        return { valid: false, reason: 'ENVELOPE_UTXO_INPUT_SET_MISMATCH' };
      }

      let inputTotal = 0n;
      for (const input of expectedInputs) inputTotal += BigInt(input.valueSat);
      let outputTotal = 0n;
      const unmatchedOutputs = [...expectedOutputs];
      for (const out of tx.outs) {
        const outAddr = bitcoin.address.fromOutputScript(out.script, network);
        const valueSat = BigInt(out.value);
        const expectedIndex = unmatchedOutputs.findIndex((expected) =>
          expected.address.trim() === outAddr && expected.valueSat === valueSat.toString(),
        );
        if (expectedIndex < 0) {
          return { valid: false, reason: 'ENVELOPE_UTXO_OUTPUT_OR_CHANGE_MISMATCH' };
        }
        unmatchedOutputs.splice(expectedIndex, 1);
        outputTotal += valueSat;
      }
      if (unmatchedOutputs.length !== 0) {
        return { valid: false, reason: 'ENVELOPE_UTXO_OUTPUT_OR_CHANGE_MISMATCH' };
      }
      const actualFee = inputTotal - outputTotal;
      if (actualFee <= 0n || actualFee > BigInt(intent.maxFeeBaseUnits)) {
        return { valid: false, reason: 'ENVELOPE_UTXO_FEE_OUT_OF_BOUNDS' };
      }
      for (const inp of tx.ins) {
        const derSig = inp.witness?.[0];
        if (!derSig || derSig.length < 9) {
          return { valid: false, reason: 'ENVELOPE_UTXO_WITNESS_SIGNATURE_MISSING' };
        }
        const decodedSig = bitcoin.script.signature.decode(derSig);
        if (decodedSig.hashType !== bitcoin.Transaction.SIGHASH_ALL) {
          return { valid: false, reason: 'ENVELOPE_UTXO_SIGHASH_NOT_ALL' };
        }
        const rHex = Buffer.from(decodedSig.signature.subarray(0, 32)).toString('hex');
        const sHex = Buffer.from(decodedSig.signature.subarray(32, 64)).toString('hex');
        if (!isCanonicalLowSEcdsa(rHex, sHex)) {
          return { valid: false, reason: 'ENVELOPE_UTXO_SIGNATURE_NOT_LOW_S' };
        }
        if (intent.policyContext?.expectedSignerPublicKeyHex) {
          const witnessPubHex = inp.witness?.[1]
            ? Buffer.from(inp.witness[1]).toString('hex').toLowerCase()
            : '';
          if (witnessPubHex !== intent.policyContext.expectedSignerPublicKeyHex.trim().toLowerCase()) {
            return { valid: false, reason: 'ENVELOPE_UTXO_WITNESS_PUBKEY_MISMATCH' };
          }
        }
      }
      return { valid: true, intentDigest: expectedDigest };
    } catch {
      return { valid: false, reason: 'ENVELOPE_UTXO_PARSE_FAILED' };
    }
  }

  if (intent.networkCode === 'TRC20') {
    const rawDataHex = intent.policyContext?.tronRawDataHex?.replace(/^0x/i, '').trim().toLowerCase() || '';
    if (!/^[0-9a-f]+$/.test(rawDataHex) || rawDataHex.length < 16 || rawDataHex.length % 2 !== 0) {
      return { valid: false, reason: 'ENVELOPE_TRON_RAW_DATA_MISSING' };
    }
    const rawDataDigest = createHash('sha256').update(Buffer.from(rawDataHex, 'hex')).digest('hex');
    if (rawDataDigest !== intent.nonceOrUtxoDigest.trim().toLowerCase()) {
      return { valid: false, reason: 'ENVELOPE_TRON_RAW_DATA_DIGEST_MISMATCH' };
    }
    const suppliedTxHash = envelope.txHash.replace(/^0x/i, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(suppliedTxHash) || suppliedTxHash !== rawDataDigest) {
      return { valid: false, reason: 'ENVELOPE_TRON_TX_HASH_MISMATCH' };
    }
    const cleanSig = envelope.rawSignedTxHex.replace(/^0x/i, '').toLowerCase();
    if (!/^[0-9a-f]+$/.test(cleanSig) || cleanSig.length < 130 || cleanSig.length % 130 !== 0) {
      return { valid: false, reason: 'ENVELOPE_TRON_SIGNATURE_NOT_65_BYTES' };
    }

    const sigCount = cleanSig.length / 130;
    const tronMeta = intent.policyContext?.tronMetadata;
    const isMultisig = sigCount > 1 || Boolean(tronMeta?.signerPermissions?.length);
    if (!isMultisig && sigCount !== 1) {
      return { valid: false, reason: 'ENVELOPE_TRON_SIGNATURE_NOT_65_BYTES' };
    }

    const recoveredAddresses: string[] = [];
    for (let idx = 0; idx < sigCount; idx += 1) {
      const slice = cleanSig.slice(idx * 130, (idx + 1) * 130);
      const rHex = slice.slice(0, 64);
      const sHex = slice.slice(64, 128);
      if (!isCanonicalLowSEcdsa(rHex, sHex)) {
        return { valid: false, reason: 'ENVELOPE_TRON_SIGNATURE_NOT_LOW_S' };
      }
      const recoveryByte = Number.parseInt(slice.slice(128, 130), 16);
      const yParity: 0 | 1 | null = recoveryByte === 0 || recoveryByte === 27
        ? 0
        : recoveryByte === 1 || recoveryByte === 28
          ? 1
          : null;
      if (yParity === null) {
        return { valid: false, reason: 'ENVELOPE_TRON_RECOVERY_BYTE_INVALID' };
      }
      try {
        const recoveredPublicKey = ethers.SigningKey.recoverPublicKey('0x' + rawDataDigest, {
          r: '0x' + rHex,
          s: '0x' + sHex,
          yParity,
        });
        const recoveredEvmAddress = ethers.keccak256('0x' + recoveredPublicKey.slice(4)).slice(-40).toLowerCase();
        const recoveredTronAddress = TronWeb.address.fromHex('41' + recoveredEvmAddress);
        if (recoveredAddresses.includes(recoveredTronAddress)) {
          return { valid: false, reason: 'ENVELOPE_TRON_DUPLICATE_SIGNER' };
        }
        recoveredAddresses.push(recoveredTronAddress);
      } catch {
        return { valid: false, reason: 'ENVELOPE_TRON_SIGNATURE_RECOVERY_FAILED' };
      }
    }

    if (tronMeta?.signerPermissions && tronMeta.signerPermissions.length > 0) {
      const weightByAddr = new Map(tronMeta.signerPermissions.map((k) => [k.address.trim(), k.weight]));
      let accumulatedWeight = 0;
      for (const addr of recoveredAddresses) {
        const weight = weightByAddr.get(addr);
        if (weight === undefined || weight <= 0) {
          return { valid: false, reason: 'ENVELOPE_TRON_UNKNOWN_SIGNER' };
        }
        accumulatedWeight += weight;
      }
      const threshold = tronMeta.requiredSignatureWeight ?? 2;
      if (accumulatedWeight < threshold) {
        return { valid: false, reason: 'ENVELOPE_TRON_INSUFFICIENT_SIGNATURE_WEIGHT' };
      }
    } else {
      if (recoveredAddresses[0] !== intent.sourceHotWalletAddress.trim()) {
        return { valid: false, reason: 'ENVELOPE_TRON_SIGNER_MISMATCH' };
      }
    }
    return { valid: true, intentDigest: expectedDigest };
  }

  return { valid: false, reason: 'ENVELOPE_NETWORK_UNSUPPORTED' };
}

/**
 * Isolated HTTPS/HSM/KMS remote signer gateway client.
 * Fails closed unless BOTH the source-controlled nonExportableSigner gate
 * and verified remote signer endpoint/credentials are present, AND re-parses
 * the returned signed transaction against the approved immutable intent.
 */
const MAX_REMOTE_SIGNER_RESPONSE_BYTES = 1_048_576;
const MAX_REMOTE_SIGNED_TRANSACTION_HEX_CHARS = 524_288;
const MAX_REMOTE_SIGNER_ATTESTATION_AGE_MS = 5 * 60_000;
const MAX_REMOTE_SIGNER_CLOCK_SKEW_MS = 30_000;

function isFreshSignerAttestationTimestamp(
  value: unknown,
  nowMs = Date.now(),
  allowHistoricalReplay = false,
): value is string {
  if (
    typeof value !== 'string' ||
    value.length > 64 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)
  ) {
    return false;
  }
  const timestampMs = Date.parse(value);
  return Number.isFinite(timestampMs) &&
    timestampMs <= nowMs + MAX_REMOTE_SIGNER_CLOCK_SKEW_MS &&
    (allowHistoricalReplay || timestampMs >= nowMs - MAX_REMOTE_SIGNER_ATTESTATION_AGE_MS);
}

export class RemoteKmsSignerAdapter implements NonExportableSignerProvider {
  readonly providerName: string;
  private readonly seenOperationDigests = new Map<string, string>();
  private readonly seenIdempotencyDigests = new Map<string, string>();
  private static readonly MAX_LOCAL_REPLAY_RECORDS = 10_000;

  constructor(
    private readonly env: Readonly<Record<string, string | undefined>> = process.env,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly durableStore?: CustodySignerOperationStore,
    providerName = 'remote_non_exportable_kms_gateway',
  ) {
    this.providerName = providerName;
  }

  async signCanonicalIntent(
    intent: SigningIntentContract,
    expectedIntentDigest: string,
  ): Promise<SignedTransactionEnvelope> {
    const singleServerMode = this.providerName === 'supabase_edge_single_signer';
    const requiredCapability = singleServerMode ? 'singleServerSigner' : 'nonExportableSigner';
    if (!isProductionCapabilityReleased(requiredCapability, this.env)) {
      throw new Error('CUSTODY_SIGNER_NOT_PROVISIONED: Selected signer capability is disabled in source release gates.');
    }

    const endpointRaw = this.env.CUSTODY_SIGNER_ENDPOINT?.trim() || '';
    const hmacKey = this.env.CUSTODY_SIGNER_HMAC_SECRET?.trim() || '';
    const keyId = intent.keyId?.trim() || this.env.CUSTODY_SIGNER_KEY_ID?.trim() || '';

    if (!endpointRaw || !hmacKey || !keyId) {
      throw new Error('CUSTODY_SIGNER_CONFIG_MISSING: Remote signer endpoint or key configuration is incomplete.');
    }

    if (Buffer.byteLength(hmacKey, 'utf8') < 32) {
      throw new Error('CUSTODY_SIGNER_HMAC_SECRET_TOO_WEAK');
    }

    let endpoint: URL;
    try {
      endpoint = new URL(endpointRaw);
    } catch {
      throw new Error('CUSTODY_SIGNER_ENDPOINT_INVALID');
    }
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) {
      throw new Error('CUSTODY_SIGNER_ENDPOINT_MUST_BE_HTTPS');
    }

    const policyCheck = verifySigningIntentPolicy(intent, expectedIntentDigest);
    if (!policyCheck.valid || !policyCheck.intentDigest) {
      throw new Error(`CUSTODY_SIGNING_POLICY_REJECTED: ${policyCheck.reason}`);
    }

    const requireDurable =
      this.env.NODE_ENV === 'production' || this.env.CUSTODY_REQUIRE_DURABLE_STORE === 'true';
    if (requireDurable) {
      if (!this.durableStore) {
        throw new Error(
          'CUSTODY_SIGNER_DURABLE_STORE_REQUIRED: Production custody signing cannot proceed without verified durable database storage.',
        );
      }
      if (this.durableStore.verifyReady) {
        await this.durableStore.verifyReady();
      }
    }

    const requireAttestation =
      this.env.NODE_ENV === 'production' || this.env.CUSTODY_REQUIRE_POLICY_ATTESTATION === 'true';
    if (requireAttestation && !intent.policyAuthorization) {
      throw new Error(
        'CUSTODY_SIGNER_POLICY_ATTESTATION_REQUIRED: Cryptographically signed policy authorization is required.',
      );
    }

    const operationId = intent.operationId.trim();
    const idempKey = intent.idempotencyKey?.trim();
    const priorOperationDigest = this.seenOperationDigests.get(operationId);
    const priorIdempotencyDigest = idempKey
      ? this.seenIdempotencyDigests.get(idempKey)
      : undefined;
    // Reuse of a caller-supplied idempotency key with a changed digest is the
    // most actionable conflict and must win when both operation/key mappings differ.
    if (priorIdempotencyDigest && priorIdempotencyDigest !== policyCheck.intentDigest) {
      throw new Error('CUSTODY_SIGNER_IDEMPOTENCY_CONFLICT');
    }
    if (priorOperationDigest && priorOperationDigest !== policyCheck.intentDigest) {
      throw new Error('CUSTODY_SIGNER_OPERATION_DIGEST_CONFLICT');
    }
    if (!priorOperationDigest && this.seenOperationDigests.size >= RemoteKmsSignerAdapter.MAX_LOCAL_REPLAY_RECORDS) {
      throw new Error('CUSTODY_SIGNER_LOCAL_REPLAY_CAPACITY_REACHED');
    }
    if (idempKey && !priorIdempotencyDigest && this.seenIdempotencyDigests.size >= RemoteKmsSignerAdapter.MAX_LOCAL_REPLAY_RECORDS) {
      throw new Error('CUSTODY_SIGNER_LOCAL_IDEMPOTENCY_CAPACITY_REACHED');
    }

    const durableIdempotencyKey = idempKey || `op:${intent.operationId.trim()}:${policyCheck.intentDigest}`;
    // Request IDs are one-use transport nonces. Idempotency is keyed separately
    // by durableIdempotencyKey + intent digest; Supabase returns the original
    // signingSessionId on replay while this retry uses a fresh request ID.
    const requestId = randomUUID();
    let reservation:
      | Awaited<ReturnType<CustodySignerOperationStore['reserveOperation']>>
      | null = null;
    if (this.durableStore) {
      reservation = await this.durableStore.reserveOperation({
        requestId,
        idempotencyKey: durableIdempotencyKey,
        keyId,
        signerProvider: this.providerName,
        intentDigest: policyCheck.intentDigest,
        intent,
        ...(intent.policyAuthorization
          ? {
              attestationId: intent.policyAuthorization.payload.attestationId,
              attestorKeyId: intent.policyAuthorization.attestorKeyId,
            }
          : {}),
        signingSessionId: requestId,
        thresholdRequired: singleServerMode ? 1 : 2,
      });
    }

    const expectedSigningSessionId = reservation?.outcome === 'IDEMPOTENT_REPLAY'
      ? reservation.signingSessionId
      : requestId;
    if (this.durableStore && reservation?.outcome === 'RESERVED') {
      await this.durableStore.recordOutcome({
        operationRowId: reservation.operationRowId,
        status: 'SIGNING',
        signingSessionId: expectedSigningSessionId,
      });
    }

    const bodyJson = JSON.stringify({
      requestId,
      ...(idempKey ? { idempotencyKey: idempKey } : {}),
      ...(singleServerMode ? { signingSessionId: expectedSigningSessionId } : {}),
      keyId,
      intentDigest: policyCheck.intentDigest,
      intent,
      ...(intent.policyAuthorization ? { policyAuthorization: intent.policyAuthorization } : {}),
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', hmacKey)
      .update(`${timestamp}.${requestId}.${policyCheck.intentDigest}.${bodyJson}`)
      .digest('hex');

    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Wayones-Signer-Request-Id': requestId,
          ...(idempKey ? { 'X-Wayones-Signer-Idempotency-Key': idempKey } : {}),
          'X-Wayones-Signer-Timestamp': timestamp,
          'X-Wayones-Signer-Signature': signature,
        },
        body: bodyJson,
        signal: AbortSignal.timeout(10_000),
        cache: 'no-store',
        redirect: 'error',
      });
    } catch {
      if (this.durableStore && reservation?.outcome === 'RESERVED') {
        await this.durableStore.recordOutcome({
          operationRowId: reservation.operationRowId,
          status: 'FAILED',
          failureReason: 'CUSTODY_SIGNER_TRANSPORT_ERROR',
        }).catch(() => {});
      }
      throw new Error('CUSTODY_SIGNER_TRANSPORT_ERROR');
    }

    if (!response.ok) {
      if (this.durableStore && reservation?.outcome === 'RESERVED') {
        await this.durableStore.recordOutcome({
          operationRowId: reservation.operationRowId,
          status: response.status >= 400 && response.status < 500 ? 'REJECTED' : 'FAILED',
          failureReason: `CUSTODY_SIGNER_HTTP_ERROR_${response.status}`,
        }).catch(() => {});
      }
      throw new Error(`CUSTODY_SIGNER_HTTP_ERROR_${response.status}`);
    }

    let envelope: Partial<SignedTransactionEnvelope> | null;
    try {
      const responseText = await readBoundedResponseText(response, MAX_REMOTE_SIGNER_RESPONSE_BYTES);
      const parsed: unknown = JSON.parse(responseText);
      envelope = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Partial<SignedTransactionEnvelope>
        : null;
    } catch {
      throw new Error('CUSTODY_SIGNER_INVALID_RESPONSE');
    }

    const returnedKeyId = typeof envelope?.keyId === 'string' ? envelope.keyId.trim() : '';
    const returnedProvider = typeof envelope?.signerProvider === 'string'
      ? envelope.signerProvider.trim()
      : '';
    const rawSignedTxHex = typeof envelope?.rawSignedTxHex === 'string'
      ? envelope.rawSignedTxHex
      : '';
    const txHash = typeof envelope?.txHash === 'string' ? envelope.txHash.trim() : '';
    const returnedSigningSessionId = typeof envelope?.signingSessionId === 'string'
      ? envelope.signingSessionId.trim()
      : '';
    const returnedParticipatingPeers = Array.isArray(envelope?.participatingPeers)
      ? envelope.participatingPeers
      : [];
    const validQuorumEvidence = singleServerMode
      ? returnedSigningSessionId.length > 0 &&
        returnedSigningSessionId === expectedSigningSessionId && returnedParticipatingPeers.length === 0
      : returnedSigningSessionId.length > 0 &&
        returnedSigningSessionId === expectedSigningSessionId &&
        returnedParticipatingPeers.length >= 2 &&
        returnedParticipatingPeers.length <= 3 &&
        returnedParticipatingPeers.every((peer) => Number.isSafeInteger(peer) && peer > 0) &&
        new Set(returnedParticipatingPeers).size === returnedParticipatingPeers.length;
    const replayQuorumMatches = reservation?.outcome !== 'IDEMPOTENT_REPLAY' || (singleServerMode
      ? Array.isArray(reservation.participatingPeers) && reservation.participatingPeers.length === 0
      : Array.isArray(reservation.participatingPeers) && reservation.participatingPeers.length >= 2 &&
        [...reservation.participatingPeers].sort((a, b) => a - b).join(',') ===
          [...returnedParticipatingPeers].sort((a, b) => a - b).join(','));
    const tronSignaturesValid = envelope?.tronSignaturesHex === undefined ||
      (Array.isArray(envelope.tronSignaturesHex) &&
        envelope.tronSignaturesHex.length > 0 &&
        envelope.tronSignaturesHex.length <= 8 &&
        envelope.tronSignaturesHex.every((signature) =>
          typeof signature === 'string' && /^[0-9a-fA-F]{130}$/.test(signature),
        ));
    if (
      !envelope ||
      envelope.intentDigest !== policyCheck.intentDigest ||
      returnedKeyId !== keyId ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(returnedProvider) ||
      (singleServerMode && returnedProvider !== this.providerName) ||
      !isFreshSignerAttestationTimestamp(
        envelope.attestedAtIso,
        Date.now(),
        reservation?.outcome === 'IDEMPOTENT_REPLAY',
      ) ||
      rawSignedTxHex.length > MAX_REMOTE_SIGNED_TRANSACTION_HEX_CHARS ||
      !/^(0x)?[0-9a-fA-F]{32,}$/.test(rawSignedTxHex) ||
      !/^(0x)?[0-9a-fA-F]{64}$/.test(txHash) ||
      (envelope.signedPsbtBase64 !== undefined &&
        (typeof envelope.signedPsbtBase64 !== 'string' ||
          envelope.signedPsbtBase64.length > 700_000 ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(envelope.signedPsbtBase64))) ||
      !tronSignaturesValid ||
      (this.durableStore !== undefined && (!validQuorumEvidence || !replayQuorumMatches)) ||
      (envelope.tronPermissionId !== undefined &&
        (!Number.isSafeInteger(envelope.tronPermissionId) ||
          (envelope.tronPermissionId as number) < 0 ||
          (envelope.tronPermissionId as number) > 255))
    ) {
      if (this.durableStore && reservation?.outcome === 'RESERVED') {
        await this.durableStore.recordOutcome({
          operationRowId: reservation.operationRowId,
          status: 'REJECTED',
          failureReason: 'CUSTODY_SIGNER_INVALID_RESPONSE',
        }).catch(() => {});
      }
      throw new Error('CUSTODY_SIGNER_INVALID_RESPONSE');
    }

    const normalizedEnvelope: SignedTransactionEnvelope = {
      // Preserve the remote signer's declared provider identity for durable audit.
      // It is not, by itself, hardware attestation; production release still requires
      // out-of-band verification of the actual KMS/HSM/MPC provider and key policy.
      signerProvider: returnedProvider,
      keyId,
      intentDigest: envelope.intentDigest,
      rawSignedTxHex,
      txHash,
      ...(typeof envelope.signedPsbtBase64 === 'string'
        ? { signedPsbtBase64: envelope.signedPsbtBase64 }
        : {}),
      ...(Array.isArray(envelope.tronSignaturesHex)
        ? { tronSignaturesHex: envelope.tronSignaturesHex }
        : {}),
      ...(typeof envelope.tronPermissionId === 'number'
        ? { tronPermissionId: envelope.tronPermissionId }
        : {}),
      signingSessionId: returnedSigningSessionId || undefined,
      participatingPeers: validQuorumEvidence ? returnedParticipatingPeers : undefined,
      attestedAtIso: envelope.attestedAtIso!,
    };

    const verification = verifyReconstructedSignedEnvelope(intent, normalizedEnvelope);
    if (!verification.valid) {
      if (this.durableStore && reservation?.outcome === 'RESERVED') {
        await this.durableStore.recordOutcome({
          operationRowId: reservation.operationRowId,
          status: 'REJECTED',
          failureReason: 'CUSTODY_SIGNER_ENVELOPE_REJECTED',
        }).catch(() => {});
      }
      throw new Error('CUSTODY_SIGNER_ENVELOPE_REJECTED');
    }

    const envelopeDigest = createHash('sha256')
      .update(
        JSON.stringify([
          normalizedEnvelope.intentDigest.toLowerCase(),
          normalizedEnvelope.txHash.toLowerCase(),
          normalizedEnvelope.rawSignedTxHex.replace(/^0x/i, '').toLowerCase(),
        ]),
      )
      .digest('hex');

    if (reservation?.outcome === 'IDEMPOTENT_REPLAY') {
      if (
        (reservation.txHash && reservation.txHash.toLowerCase() !== normalizedEnvelope.txHash.toLowerCase()) ||
        (reservation.signedEnvelopeSha256 && reservation.signedEnvelopeSha256 !== envelopeDigest)
      ) {
        throw new Error('CUSTODY_SIGNER_IDEMPOTENCY_ENVELOPE_MISMATCH');
      }
      if (singleServerMode && this.durableStore && reservation.status === 'SIGNING') {
        await this.durableStore.recordOutcome({
          operationRowId: reservation.operationRowId,
          status: 'SIGNED',
          txHash: normalizedEnvelope.txHash,
          signedEnvelopeSha256: envelopeDigest,
          signingSessionId: normalizedEnvelope.signingSessionId ?? null,
          participatingPeers: [],
        });
      }
    } else if (this.durableStore && reservation?.outcome === 'RESERVED') {
      await this.durableStore.recordOutcome({
        operationRowId: reservation.operationRowId,
        status: 'SIGNED',
        txHash: normalizedEnvelope.txHash,
        signedEnvelopeSha256: envelopeDigest,
        signingSessionId: normalizedEnvelope.signingSessionId ?? null,
        participatingPeers: normalizedEnvelope.participatingPeers,
      });
    }


    this.seenOperationDigests.set(operationId, policyCheck.intentDigest);
    if (idempKey) this.seenIdempotencyDigests.set(idempKey, policyCheck.intentDigest);

    return normalizedEnvelope;
  }
}

/**
 * Resolves the authoritative non-exportable custody signer boundary.
 *
 * - An explicit injected provider (isolated test harness) is always honored.
 * - In production (NODE_ENV === 'production') OR whenever CUSTODY_SIGNER_ENDPOINT
 *   is configured, this always returns RemoteKmsSignerAdapter (which fails closed
 *   unless nonExportableSigner is released in source and HTTPS+HMAC+KeyId config
 *   is complete). Production workers must NEVER fall back to exportable Vault keys
 *   or master mnemonics.
 * - Only in isolated non-production development/test without CUSTODY_SIGNER_ENDPOINT
 *   does this return null so unit suites can exercise local test-only keys.
 */
export function resolveNonExportableSigner(
  env: Readonly<Record<string, string | undefined>> = process.env,
  override?: NonExportableSignerProvider,
  durableStore?: CustodySignerOperationStore,
): NonExportableSignerProvider | null {
  if (override) {
    return override;
  }
  if (env.NODE_ENV === 'production' || Boolean(env.CUSTODY_SIGNER_ENDPOINT?.trim())) {
    const providerName = env.CUSTODY_SIGNER_MODE?.trim() === 'single_server'
      ? 'supabase_edge_single_signer'
      : 'remote_non_exportable_kms_gateway';
    return new RemoteKmsSignerAdapter(env, fetch, durableStore, providerName);
  }
  return null;
}

/**
 * Fail-closed preflight check before allocating nonces or reserving UTXOs when
 * a non-exportable signer is required.
 */
export function assertNonExportableSignerAvailable(
  env: Readonly<Record<string, string | undefined>> = process.env,
  override?: NonExportableSignerProvider,
  durableStore?: CustodySignerOperationStore,
): void {
  const signer = resolveNonExportableSigner(env, override, durableStore);
  if (!signer) return;
  if (signer instanceof RemoteKmsSignerAdapter) {
    const requiredCapability = signer.providerName === 'supabase_edge_single_signer' ? 'singleServerSigner' : 'nonExportableSigner';
    if (!isProductionCapabilityReleased(requiredCapability, env)) {
      throw new Error('CUSTODY_SIGNER_NOT_PROVISIONED: Selected signer capability is disabled in source release gates.');
    }
    const endpointRaw = env.CUSTODY_SIGNER_ENDPOINT?.trim() || '';
    const hmacKey = env.CUSTODY_SIGNER_HMAC_SECRET?.trim() || '';
    const keyId = env.CUSTODY_SIGNER_KEY_ID?.trim() || '';
    if (!endpointRaw || !hmacKey || !keyId) {
      throw new Error(
        'CUSTODY_SIGNER_CONFIG_MISSING: Remote signer endpoint or key configuration is incomplete.',
      );
    }
    if ((env.NODE_ENV === 'production' || env.CUSTODY_REQUIRE_DURABLE_STORE === 'true') && !durableStore) {
      throw new Error(
        'CUSTODY_SIGNER_DURABLE_STORE_REQUIRED: Production custody signing cannot proceed without verified durable database storage.',
      );
    }
  }
}

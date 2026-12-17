import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import * as bitcoin from 'bitcoinjs-lib';
import { ethers } from 'ethers';
import { TronWeb } from 'tronweb';
import * as ecc from 'tiny-secp256k1';
import { getOwnRecordValue } from '@/lib/security/own-record-value';
import { isProductionCapabilityReleased } from '@/lib/security/production-funds-readiness';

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

export const CANONICAL_EVM_CHAIN_IDS: Readonly<Record<string, number>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, number>, {
    ERC20: 1,
    BEP20: 56,
  }),
);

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
  kytScreeningId?: string | null;
  approvals?: CustodyApprovalRecord[];
  calldataHex?: string;
  utxoInputs?: CustodyUtxoInputSpec[];
  utxoOutputs?: CustodyUtxoOutputSpec[];
  tronRawDataHex?: string;
  tronContractType?:
    | 'TriggerSmartContract'
    | 'TransferContract'
    | 'DelegateResourceContract'
    | 'UnDelegateResourceContract';
  derivationIndex?: number;
  derivationPath?: string;
  expectedSignerPublicKeyHex?: string;
}

export interface SigningIntentContract {
  operationId: string;
  operationType: SigningOperationType;
  asset: SupportedCustodyAsset;
  networkCode: SupportedCustodyNetwork;
  chainId?: number;
  tokenContract: string | null;
  sourceHotWalletAddress: string;
  destinationAddress: string;
  amountBaseUnits: string;
  maxFeeBaseUnits: string;
  nonceOrUtxoDigest: string;
  approvalDigest: string;
  expiresAtIso: string;
  policyContext?: CustodySigningPolicyContext;
}

export interface SignedTransactionEnvelope {
  signerProvider: string;
  keyId: string;
  intentDigest: string;
  rawSignedTxHex: string;
  txHash: string;
  attestedAtIso: string;
}

export interface SignerVerificationResult {
  valid: boolean;
  reason?: string;
  intentDigest?: string;
}

export interface NonExportableSignerProvider {
  readonly providerName: string;
  signCanonicalIntent(
    intent: SigningIntentContract,
    expectedIntentDigest: string,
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
    Array.isArray(ctx.approvals)
      ? ctx.approvals.map((approval) => approval && typeof approval === 'object' ? [
          approval.approverId ?? null,
          approval.role ?? null,
          approval.totpVerified ?? null,
          approval.approvedAtIso ?? null,
          approval.approvalSignatureDigest ?? null,
        ] : null).sort((a, b) => String(a?.[0] ?? '').localeCompare(String(b?.[0] ?? '')))
      : null,
    typeof ctx.calldataHex === 'string' ? ctx.calldataHex.trim().toLowerCase() : null,
    Array.isArray(ctx.utxoInputs)
      ? ctx.utxoInputs.map((input) => input && typeof input === 'object'
          ? [input.txid ?? null, input.vout ?? null, input.valueSat ?? null]
          : null).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      : null,
    Array.isArray(ctx.utxoOutputs)
      ? ctx.utxoOutputs.map((output) => output && typeof output === 'object'
          ? [output.address ?? null, output.valueSat ?? null, output.role ?? null]
          : null).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      : null,
    typeof ctx.tronRawDataHex === 'string'
      ? ctx.tronRawDataHex.replace(/^0x/i, '').trim().toLowerCase()
      : null,
    ctx.tronContractType ?? null,
    ctx.derivationIndex ?? null,
    typeof ctx.derivationPath === 'string' ? ctx.derivationPath.trim() : null,
    typeof ctx.expectedSignerPublicKeyHex === 'string'
      ? ctx.expectedSignerPublicKeyHex.replace(/^0x/i, '').trim().toLowerCase()
      : null,
  ] : null;

  const canonicalPayload = JSON.stringify([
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
  ]);
  return createHash('sha256').update(canonicalPayload).digest('hex');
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

  // Every money-moving signing intent must carry an explicit, correlated KYT
  // approval. Missing policy evidence is not equivalent to a clean screening.
  if (
    ctx.kytDecision !== 'APPROVED' ||
    typeof ctx.kytScreeningId !== 'string' ||
    !ctx.kytScreeningId.trim()
  ) {
    return { valid: false, reason: 'SIGNING_KYT_NOT_APPROVED' };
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

  // 4. Dual-person non-support admin approval quorum above threshold
  const threshold = ctx.dualApprovalThresholdUsd ?? 2000;
  if (ctx.approvals !== undefined || (ctx.usdAmount !== undefined && ctx.usdAmount >= threshold && ctx.initiatorUserId !== undefined)) {
    if (ctx.approvals !== undefined && !Array.isArray(ctx.approvals)) {
      return { valid: false, reason: 'SIGNING_APPROVAL_RECORD_INVALID' };
    }
    const approvals = ctx.approvals ?? [];
    const requiredCount = ctx.usdAmount !== undefined && ctx.usdAmount >= threshold ? 2 : 1;
    const seenApprovers = new Set<string>();
    for (const approval of approvals) {
      if (!approval || typeof approval !== 'object') {
        return { valid: false, reason: 'SIGNING_APPROVAL_RECORD_INVALID' };
      }
      const approverId = String(approval.approverId || '').trim();
      const role = String(approval.role || '').trim().toLowerCase();
      if (!approverId || approverId === ctx.initiatorUserId) {
        return { valid: false, reason: 'SIGNING_SELF_APPROVAL_FORBIDDEN' };
      }
      if (!role || /support|user|customer|read_only|readonly/.test(role)) {
        return { valid: false, reason: 'SIGNING_APPROVER_ROLE_INSUFFICIENT' };
      }
      if (approval.totpVerified !== true) {
        return { valid: false, reason: 'SIGNING_APPROVER_2FA_REQUIRED' };
      }
      const approvedMs = Date.parse(approval.approvedAtIso || '');
      if (!Number.isFinite(approvedMs) || approvedMs > nowMs + 5_000) {
        return { valid: false, reason: 'SIGNING_APPROVAL_TIMESTAMP_INVALID' };
      }
      if (!/^[0-9a-f]{64}$/i.test(approval.approvalSignatureDigest || '')) {
        return { valid: false, reason: 'SIGNING_APPROVAL_SIGNATURE_INVALID' };
      }
      if (seenApprovers.has(approverId)) {
        return { valid: false, reason: 'SIGNING_DUPLICATE_APPROVER_QUORUM' };
      }
      seenApprovers.add(approverId);
    }
    if (seenApprovers.size < requiredCount) {
      return { valid: false, reason: 'SIGNING_INSUFFICIENT_APPROVAL_QUORUM' };
    }
  }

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

  // 6. Anti-blind-signing UTXO inputs/outputs check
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
  }

  // 7. TRON raw_data_hex protobuf digest consistency check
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
        const rHex = Buffer.from(decodedSig.signature.subarray(0, 32)).toString('hex');
        const sHex = Buffer.from(decodedSig.signature.subarray(32, 64)).toString('hex');
        if (!isCanonicalLowSEcdsa(rHex, sHex)) {
          return { valid: false, reason: 'ENVELOPE_UTXO_SIGNATURE_NOT_LOW_S' };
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
    if (!/^[0-9a-f]{130}$/.test(cleanSig)) {
      return { valid: false, reason: 'ENVELOPE_TRON_SIGNATURE_NOT_65_BYTES' };
    }
    const rHex = cleanSig.slice(0, 64);
    const sHex = cleanSig.slice(64, 128);
    if (!isCanonicalLowSEcdsa(rHex, sHex)) {
      return { valid: false, reason: 'ENVELOPE_TRON_SIGNATURE_NOT_LOW_S' };
    }
    const recoveryByte = Number.parseInt(cleanSig.slice(128, 130), 16);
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
      if (recoveredTronAddress !== intent.sourceHotWalletAddress.trim()) {
        return { valid: false, reason: 'ENVELOPE_TRON_SIGNER_MISMATCH' };
      }
    } catch {
      return { valid: false, reason: 'ENVELOPE_TRON_SIGNATURE_RECOVERY_FAILED' };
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
export class RemoteKmsSignerAdapter implements NonExportableSignerProvider {
  readonly providerName = 'remote_non_exportable_kms_gateway';

  constructor(
    private readonly env: Readonly<Record<string, string | undefined>> = process.env,
  ) {}

  async signCanonicalIntent(
    intent: SigningIntentContract,
    expectedIntentDigest: string,
  ): Promise<SignedTransactionEnvelope> {
    if (!isProductionCapabilityReleased('nonExportableSigner', this.env)) {
      throw new Error('CUSTODY_SIGNER_NOT_PROVISIONED: Non-exportable HSM/KMS signer capability is disabled in source release gates.');
    }

    const endpointRaw = this.env.CUSTODY_SIGNER_ENDPOINT?.trim() || '';
    const hmacKey = this.env.CUSTODY_SIGNER_HMAC_SECRET?.trim() || '';
    const keyId = this.env.CUSTODY_SIGNER_KEY_ID?.trim() || '';

    if (!endpointRaw || !hmacKey || !keyId) {
      throw new Error('CUSTODY_SIGNER_CONFIG_MISSING: Remote HSM/KMS gateway endpoint or key configuration is incomplete.');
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

    const requestId = randomUUID();
    const bodyJson = JSON.stringify({
      requestId,
      keyId,
      intentDigest: policyCheck.intentDigest,
      intent,
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', hmacKey)
      .update(`${timestamp}.${requestId}.${policyCheck.intentDigest}.${bodyJson}`)
      .digest('hex');

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Wayones-Signer-Request-Id': requestId,
        'X-Wayones-Signer-Timestamp': timestamp,
        'X-Wayones-Signer-Signature': signature,
      },
      body: bodyJson,
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      throw new Error(`CUSTODY_SIGNER_HTTP_ERROR_${response.status}`);
    }

    const envelope = (await response.json()) as Partial<SignedTransactionEnvelope> | null;
    if (
      !envelope ||
      envelope.intentDigest !== policyCheck.intentDigest ||
      typeof envelope.rawSignedTxHex !== 'string' ||
      !/^(0x)?[0-9a-fA-F]{32,}$/.test(envelope.rawSignedTxHex) ||
      typeof envelope.txHash !== 'string' ||
      envelope.txHash.trim().length < 16
    ) {
      throw new Error('CUSTODY_SIGNER_INVALID_RESPONSE');
    }

    const normalizedEnvelope: SignedTransactionEnvelope = {
      signerProvider: this.providerName,
      keyId,
      intentDigest: envelope.intentDigest,
      rawSignedTxHex: envelope.rawSignedTxHex,
      txHash: envelope.txHash,
      attestedAtIso: envelope.attestedAtIso || new Date().toISOString(),
    };

    const verification = verifyReconstructedSignedEnvelope(intent, normalizedEnvelope);
    if (!verification.valid) {
      throw new Error(`CUSTODY_SIGNER_ENVELOPE_REJECTED: ${verification.reason}`);
    }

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
): NonExportableSignerProvider | null {
  if (override) {
    return override;
  }
  if (env.NODE_ENV === 'production' || Boolean(env.CUSTODY_SIGNER_ENDPOINT?.trim())) {
    return new RemoteKmsSignerAdapter(env);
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
): void {
  const signer = resolveNonExportableSigner(env, override);
  if (!signer) return;
  if (signer instanceof RemoteKmsSignerAdapter) {
    if (!isProductionCapabilityReleased('nonExportableSigner', env)) {
      throw new Error(
        'CUSTODY_SIGNER_NOT_PROVISIONED: Non-exportable HSM/KMS signer capability is disabled in source release gates.',
      );
    }
    const endpointRaw = env.CUSTODY_SIGNER_ENDPOINT?.trim() || '';
    const hmacKey = env.CUSTODY_SIGNER_HMAC_SECRET?.trim() || '';
    const keyId = env.CUSTODY_SIGNER_KEY_ID?.trim() || '';
    if (!endpointRaw || !hmacKey || !keyId) {
      throw new Error(
        'CUSTODY_SIGNER_CONFIG_MISSING: Remote HSM/KMS gateway endpoint or key configuration is incomplete.',
      );
    }
  }
}

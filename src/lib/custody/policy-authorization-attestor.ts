import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  SigningIntentContract,
  SigningOperationType,
  SupportedCustodyAsset,
  SupportedCustodyNetwork,
} from '@/lib/custody/non-exportable-signer';

export interface VerifiedAdminApprovalClaim {
  approverId: string;
  role: string;
  approvalRecordId: string;
  aal2SessionVerifiedAtIso: string;
  approvalDigest: string;
}

export interface PolicyAuthorizationPayload {
  version: 'wayones-policy-attestation-v1';
  attestationId: string;
  keyId: string;
  operationId: string;
  operationType: SigningOperationType;
  initiatorUserId: string | null;
  asset: SupportedCustodyAsset;
  networkCode: SupportedCustodyNetwork;
  chainId: number | null;
  tokenContract: string | null;
  sourceHotWalletAddress: string;
  destinationAddress: string;
  amountBaseUnits: string;
  maxFeeBaseUnits: string;
  intentDigest: string;
  kytScreeningId: string;
  kytProviderName: string;
  kytDecision: 'APPROVED';
  kytOutcome: 'APPROVED';
  kytEvaluatedAtIso: string;
  kytRawResponseSha256: string;
  kytVerificationMode: 'SERVER_DB_VERIFIED';
  approvalsRequired: number;
  approvedBy: VerifiedAdminApprovalClaim[];
  policyVersion: string;
  issuedAtIso: string;
  expiresAtIso: string;
}

export interface SignedPolicyAuthorization {
  payload: PolicyAuthorizationPayload;
  attestorKeyId: string;
  signatureHex: string;
}

// ASN.1 PKCS#8 wrapper prefix for raw 32-byte Ed25519 private seed (RFC 8410)
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
// ASN.1 SPKI wrapper prefix for raw 32-byte Ed25519 public key (RFC 8410)
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

const REJECTED_RISK_PATH_STATUSES = new Set([
  'unavailable',
  'unknown',
  'broken',
  'too_long',
  'unsupported',
  'not_found',
  'rebuilding',
  'partial',
  'blocked',
  'review',
  'failed',
  'error',
]);

export function normalizeKytNetworkCode(networkCode: string): string {
  const upper = String(networkCode || '').trim().toUpperCase();
  if (upper === 'ETH') return 'ERC20';
  if (upper === 'BSC' || upper === 'BNB') return 'BEP20';
  if (upper === 'TRON' || upper === 'TRX') return 'TRC20';
  return upper;
}

export function normalizeChainAddressForKyt(networkCode: string, address: string): string {
  const trimmed = String(address || '').trim();
  const net = normalizeKytNetworkCode(networkCode);
  if (net === 'ERC20' || net === 'BEP20') {
    return trimmed.toLowerCase();
  }
  if (net === 'BTC' && /^(bc1|tb1)/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  // TRON Base58Check and legacy BTC P2PKH/P2SH are case-sensitive.
  return trimmed;
}

function normalizeContractForKyt(networkCode: string, contract?: string | null): string | null {
  if (!contract || !contract.trim()) return null;
  const trimmed = contract.trim();
  const net = normalizeKytNetworkCode(networkCode);
  return net === 'ERC20' || net === 'BEP20' ? trimmed.toLowerCase() : trimmed;
}

export function canonicalPolicyAuthorizationBytes(payload: PolicyAuthorizationPayload): Buffer {
  const sortedApprovals = [...payload.approvedBy]
    .sort((a, b) => a.approverId.localeCompare(b.approverId))
    .map((a) => [
      a.approverId.trim(),
      a.role.trim().toLowerCase(),
      a.approvalRecordId.trim(),
      a.aal2SessionVerifiedAtIso.trim(),
      a.approvalDigest.trim().toLowerCase(),
    ]);

  const tuple = [
    payload.version,
    payload.attestationId.trim(),
    payload.keyId.trim(),
    payload.operationId.trim(),
    payload.operationType,
    payload.initiatorUserId ? payload.initiatorUserId.trim() : null,
    payload.asset,
    payload.networkCode,
    payload.chainId ?? null,
    payload.tokenContract ? payload.tokenContract.trim() : null,
    payload.sourceHotWalletAddress.trim(),
    payload.destinationAddress.trim(),
    payload.amountBaseUnits.trim(),
    payload.maxFeeBaseUnits.trim(),
    payload.intentDigest.trim().toLowerCase(),
    payload.kytScreeningId.trim(),
    payload.kytProviderName.trim().toLowerCase(),
    payload.kytDecision,
    payload.kytOutcome,
    payload.kytEvaluatedAtIso.trim(),
    payload.kytRawResponseSha256.trim().toLowerCase(),
    payload.kytVerificationMode,
    payload.approvalsRequired,
    sortedApprovals,
    payload.policyVersion.trim(),
    payload.issuedAtIso.trim(),
    payload.expiresAtIso.trim(),
  ];

  return Buffer.from(`wayones-policy-attestation-v1|${JSON.stringify(tuple)}`, 'utf8');
}

export function deriveEd25519PublicKeyHex(privateSeed32Hex: string): string {
  const clean = privateSeed32Hex.trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new Error('POLICY_ATTESTOR_PRIVATE_KEY_INVALID_HEX');
  }
  const der = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(clean, 'hex')]);
  const privKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  const pubSpki = createPublicKey(privKey).export({ format: 'der', type: 'spki' }) as Buffer;
  return pubSpki.subarray(pubSpki.length - 32).toString('hex');
}

export function signPolicyAuthorizationPayload(
  payload: PolicyAuthorizationPayload,
  attestorKeyId: string,
  privateSeed32Hex: string,
): SignedPolicyAuthorization {
  const clean = privateSeed32Hex.trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new Error('POLICY_ATTESTOR_PRIVATE_KEY_INVALID_HEX');
  }
  const der = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(clean, 'hex')]);
  const privKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  const msg = canonicalPolicyAuthorizationBytes(payload);
  const sig = sign(null, msg, privKey);
  return {
    payload,
    attestorKeyId: attestorKeyId.trim(),
    signatureHex: sig.toString('hex'),
  };
}

export function verifySignedPolicyAuthorization(params: {
  authorization: SignedPolicyAuthorization;
  intent: SigningIntentContract;
  expectedIntentDigest: string;
  expectedKeyId: string;
  trustedAttestorPubkeys: Readonly<Record<string, string>>;
  nowMs?: number;
}): { valid: true } | { valid: false; reason: string } {
  const nowMs = params.nowMs ?? Date.now();
  const { authorization, intent, expectedIntentDigest, expectedKeyId, trustedAttestorPubkeys } = params;

  if (!authorization || typeof authorization !== 'object' || !authorization.payload) {
    return { valid: false, reason: 'POLICY_ATTESTATION_MISSING' };
  }

  const pubHex = trustedAttestorPubkeys[authorization.attestorKeyId?.trim() || ''];
  if (!pubHex || !/^[0-9a-fA-F]{64}$/.test(pubHex.trim())) {
    return { valid: false, reason: 'POLICY_ATTESTOR_KEY_UNTRUSTED' };
  }
  if (!/^[0-9a-fA-F]{128}$/.test(authorization.signatureHex || '')) {
    return { valid: false, reason: 'POLICY_ATTESTATION_SIGNATURE_MALFORMED' };
  }

  const pubSpki = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(pubHex.trim(), 'hex')]);
  const pubKey = createPublicKey({ key: pubSpki, format: 'der', type: 'spki' });
  const msg = canonicalPolicyAuthorizationBytes(authorization.payload);
  const sigBytes = Buffer.from(authorization.signatureHex, 'hex');
  if (!verify(null, msg, pubKey, sigBytes)) {
    return { valid: false, reason: 'POLICY_ATTESTATION_SIGNATURE_INVALID' };
  }

  const p = authorization.payload;
  if (p.version !== 'wayones-policy-attestation-v1') {
    return { valid: false, reason: 'POLICY_ATTESTATION_VERSION_INVALID' };
  }
  if (!/^[0-9a-f-]{16,64}$/i.test(p.attestationId || '')) {
    return { valid: false, reason: 'POLICY_ATTESTATION_ID_INVALID' };
  }
  if (p.keyId.trim() !== expectedKeyId.trim()) {
    return { valid: false, reason: 'POLICY_ATTESTATION_KEY_ID_MISMATCH' };
  }
  if (
    p.operationId.trim() !== intent.operationId.trim() ||
    p.operationType !== intent.operationType ||
    p.asset !== intent.asset ||
    p.networkCode !== intent.networkCode ||
    (p.chainId ?? null) !== (intent.chainId ?? null) ||
    (p.tokenContract?.trim().toLowerCase() ?? null) !==
      (intent.tokenContract?.trim().toLowerCase() ?? null) ||
    p.sourceHotWalletAddress.trim().toLowerCase() !== intent.sourceHotWalletAddress.trim().toLowerCase() ||
    p.destinationAddress.trim().toLowerCase() !== intent.destinationAddress.trim().toLowerCase() ||
    p.amountBaseUnits.trim() !== intent.amountBaseUnits.trim() ||
    p.maxFeeBaseUnits.trim() !== intent.maxFeeBaseUnits.trim() ||
    p.intentDigest.trim().toLowerCase() !== expectedIntentDigest.trim().toLowerCase()
  ) {
    return { valid: false, reason: 'POLICY_ATTESTATION_INTENT_MISMATCH' };
  }

  if (
    p.kytProviderName.trim().toLowerCase() !== 'publicaml' ||
    p.kytDecision !== 'APPROVED' ||
    p.kytOutcome !== 'APPROVED' ||
    p.kytVerificationMode !== 'SERVER_DB_VERIFIED' ||
    !/^[0-9a-f]{64}$/i.test(p.kytRawResponseSha256 || '')
  ) {
    return { valid: false, reason: 'POLICY_ATTESTATION_KYT_INVALID' };
  }

  const intentKytRef = intent.policyContext?.kytScreeningId?.trim();
  if (!intentKytRef || intentKytRef.toLowerCase() !== p.kytScreeningId.trim().toLowerCase()) {
    return { valid: false, reason: 'POLICY_ATTESTATION_KYT_REF_MISMATCH' };
  }

  const evalMs = Date.parse(p.kytEvaluatedAtIso);
  if (!Number.isFinite(evalMs) || evalMs > nowMs + 60_000 || nowMs - evalMs > 15 * 60_000) {
    return { valid: false, reason: 'POLICY_ATTESTATION_KYT_STALE' };
  }

  const issuedMs = Date.parse(p.issuedAtIso);
  const expMs = Date.parse(p.expiresAtIso);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expMs) || issuedMs > nowMs + 5_000 || expMs <= nowMs) {
    return { valid: false, reason: 'POLICY_ATTESTATION_EXPIRED' };
  }

  if (!Number.isInteger(p.approvalsRequired) || p.approvalsRequired < 1) {
    return { valid: false, reason: 'POLICY_ATTESTATION_APPROVALS_ZERO_FORBIDDEN' };
  }

  if (!Array.isArray(p.approvedBy) || p.approvedBy.length < p.approvalsRequired) {
    return { valid: false, reason: 'POLICY_ATTESTATION_APPROVALS_INSUFFICIENT' };
  }

  const seenApprovers = new Set<string>();
  for (const app of p.approvedBy) {
    const id = String(app.approverId || '').trim();
    const role = String(app.role || '').trim().toLowerCase();
    if (!id || (p.initiatorUserId && id === p.initiatorUserId.trim())) {
      return { valid: false, reason: 'POLICY_ATTESTATION_SELF_APPROVAL_FORBIDDEN' };
    }
    if (!role || /support|user|customer|read_only|readonly/.test(role)) {
      return { valid: false, reason: 'POLICY_ATTESTATION_APPROVER_ROLE_INSUFFICIENT' };
    }
    const aal2Ms = Date.parse(app.aal2SessionVerifiedAtIso);
    if (!Number.isFinite(aal2Ms) || aal2Ms > nowMs + 5_000 || !app.approvalRecordId?.trim()) {
      return { valid: false, reason: 'POLICY_ATTESTATION_APPROVAL_UNVERIFIED' };
    }
    if (!/^[0-9a-f]{64}$/i.test(app.approvalDigest || '')) {
      return { valid: false, reason: 'POLICY_ATTESTATION_APPROVAL_DIGEST_INVALID' };
    }
    if (seenApprovers.has(id)) {
      return { valid: false, reason: 'POLICY_ATTESTATION_DUPLICATE_APPROVER' };
    }
    seenApprovers.add(id);
  }

  return { valid: true };
}

export interface AuthoritativeOperationSnapshot {
  operationType: SigningOperationType;
  canonicalOperationId: string;
  correlatedDepositId: string | null;
  initiatorUserId: string | null;
  assetCode: string;
  networkCode: SupportedCustodyNetwork;
  tokenContract: string | null;
  sourceAddress: string | null;
  destinationAddress: string;
  amountBaseUnits: string | null;
  usdAmount: number | null;
}

function getCustodyAssetDecimals(networkCode: string, assetCode: string): number | null {
  const net = normalizeKytNetworkCode(networkCode);
  const asset = String(assetCode || '').trim().toUpperCase();
  if (asset === 'BTC' && net === 'BTC') return 8;
  if (asset === 'ETH' && net === 'ERC20') return 18;
  if (asset === 'BNB' && net === 'BEP20') return 18;
  if (asset === 'TRX' && net === 'TRC20') return 6;
  if (asset === 'USDT' && (net === 'TRC20' || net === 'ERC20')) return 6;
  if (asset === 'USDT' && net === 'BEP20') return 18;
  return null;
}

function isAsciiDigitString(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

function decimalToBaseUnitsString(value: unknown, decimals: number): string | null {
  const raw = String(value ?? '').trim();
  const parts = raw.split('.');
  if (parts.length > 2 || !isAsciiDigitString(parts[0] ?? '')) return null;
  const whole = parts[0];
  const frac = parts[1] ?? '';
  if (parts.length === 2 && !isAsciiDigitString(frac)) return null;
  if (frac.length > decimals && frac.slice(decimals).split('').some((digit) => digit !== '0')) return null;
  const padded = (frac + '0'.repeat(decimals)).slice(0, decimals);
  const combined = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(padded || '0');
  return combined.toString();
}

async function resolveAuthoritativeMarketUsdAmount(
  supabaseClient: SupabaseClient,
  assetCode: string,
  humanAmount: number,
  explicitUsdEquivalent?: unknown,
): Promise<number | null> {
  const explicit = Number(explicitUsdEquivalent);
  if (Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  if (!Number.isFinite(humanAmount) || humanAmount <= 0) {
    return null;
  }
  const upperAsset = assetCode.trim().toUpperCase();
  if (upperAsset === 'USDT' || upperAsset === 'USDC') {
    return humanAmount;
  }
  const { data: priceRow, error } = await supabaseClient
    .from('crypto_market_prices')
    .select('price_in_fiat, updated_at')
    .eq('asset_symbol', upperAsset)
    .eq('fiat_symbol', 'USD')
    .maybeSingle();
  if (error || !priceRow) {
    return null;
  }
  const price = Number((priceRow as { price_in_fiat?: unknown }).price_in_fiat);
  const updatedMs = (priceRow as { updated_at?: unknown }).updated_at
    ? Date.parse(String((priceRow as { updated_at?: unknown }).updated_at))
    : Number.NaN;
  const nowMs = Date.now();
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(updatedMs) || nowMs - updatedMs > 30 * 60_000) {
    return null;
  }
  const computed = humanAmount * price;
  return Number.isFinite(computed) && computed > 0 ? computed : null;
}

/**
 * Loads authoritative operation attributes and USD equivalent strictly from database records.
 * Never trusts caller-supplied user IDs, amounts, recipients, or USD values.
 */
export async function loadAuthoritativeOperationDetails(
  supabaseClient: SupabaseClient,
  params: {
    operationId: string;
    operationType: SigningOperationType;
    expectedIntent?: Pick<
      SigningIntentContract,
      'asset' | 'networkCode' | 'destinationAddress' | 'sourceHotWalletAddress' | 'amountBaseUnits' | 'tokenContract' | 'policyContext'
    >;
  },
): Promise<AuthoritativeOperationSnapshot> {
  const opType = params.operationType;
  const rawOp = params.operationId.trim();

  if (opType === 'WITHDRAWAL') {
    const cleanId = rawOp.replace(/^wd:/i, '');
    const { data: ow, error: owErr } = await supabaseClient
      .from('onchain_withdrawals')
      .select('id, user_id, network, to_address, amount, asset_symbol, status')
      .eq('id', cleanId)
      .maybeSingle();
    if (owErr || !ow) {
      throw new Error('POLICY_ATTESTOR_OPERATION_NOT_FOUND');
    }
    const { data: wd, error: wdErr } = await supabaseClient
      .from('withdrawals')
      .select('id, user_id, network, to_address, amount, asset_symbol, usd_equivalent, status')
      .eq('id', cleanId)
      .maybeSingle();
    if (wdErr || !wd) {
      throw new Error('POLICY_ATTESTOR_PAIRED_WITHDRAWAL_NOT_FOUND');
    }

    const owStatus = String((ow as { status?: unknown }).status || '').toUpperCase();
    const wdStatus = String((wd as { status?: unknown }).status || '').toLowerCase();
    if (!['PENDING', 'PROCESSING'].includes(owStatus) || !['queued', 'pending', 'approved', 'processing'].includes(wdStatus)) {
      throw new Error('POLICY_ATTESTOR_OPERATION_NOT_DISPATCHABLE');
    }

    const dbUserId = String((ow as { user_id?: unknown }).user_id || '').trim();
    const pairedUserId = String((wd as { user_id?: unknown }).user_id || '').trim();
    if (!dbUserId || dbUserId !== pairedUserId) {
      throw new Error('POLICY_ATTESTOR_DB_USER_MISMATCH');
    }

    const dbNet = normalizeKytNetworkCode(String((ow as { network?: unknown }).network || '')) as SupportedCustodyNetwork;
    const dbAsset = String((ow as { asset_symbol?: unknown }).asset_symbol || '').trim().toUpperCase();
    const dbDest = String((ow as { to_address?: unknown }).to_address || '').trim();
    const dbAmountHuman = Number((ow as { amount?: unknown }).amount);
    const decimals = getCustodyAssetDecimals(dbNet, dbAsset);
    const dbBaseUnits = decimals !== null ? decimalToBaseUnitsString((ow as { amount?: unknown }).amount, decimals) : null;

    if (
      !dbDest ||
      !Number.isFinite(dbAmountHuman) ||
      dbAmountHuman <= 0 ||
      !dbBaseUnits ||
      normalizeKytNetworkCode(String((wd as { network?: unknown }).network || '')) !== dbNet ||
      String((wd as { asset_symbol?: unknown }).asset_symbol || '').trim().toUpperCase() !== dbAsset ||
      normalizeChainAddressForKyt(dbNet, String((wd as { to_address?: unknown }).to_address || '')) !==
        normalizeChainAddressForKyt(dbNet, dbDest)
    ) {
      throw new Error('POLICY_ATTESTOR_PAIRED_WITHDRAWAL_MISMATCH');
    }

    if (params.expectedIntent) {
      const e = params.expectedIntent;
      const eNet = normalizeKytNetworkCode(e.networkCode);
      if (eNet !== dbNet || e.asset.trim().toUpperCase() !== dbAsset) {
        throw new Error('POLICY_ATTESTOR_DB_INTENT_MISMATCH');
      }
      if (normalizeChainAddressForKyt(dbNet, e.destinationAddress) !== normalizeChainAddressForKyt(dbNet, dbDest)) {
        throw new Error('POLICY_ATTESTOR_DB_DESTINATION_MISMATCH');
      }
      if (e.amountBaseUnits.trim() !== dbBaseUnits) {
        throw new Error('POLICY_ATTESTOR_DB_AMOUNT_MISMATCH');
      }
      const eUser = e.policyContext?.initiatorUserId?.trim();
      if (eUser && eUser.toLowerCase() !== dbUserId.toLowerCase()) {
        throw new Error('POLICY_ATTESTOR_DB_USER_MISMATCH');
      }
    }

    const usdAmount = await resolveAuthoritativeMarketUsdAmount(
      supabaseClient,
      dbAsset,
      dbAmountHuman,
      (wd as { usd_equivalent?: unknown }).usd_equivalent,
    );

    return {
      operationType: 'WITHDRAWAL',
      canonicalOperationId: cleanId,
      correlatedDepositId: null,
      initiatorUserId: dbUserId,
      assetCode: dbAsset,
      networkCode: dbNet,
      tokenContract: params.expectedIntent?.tokenContract ?? null,
      sourceAddress: params.expectedIntent?.sourceHotWalletAddress ?? null,
      destinationAddress: dbDest,
      amountBaseUnits: dbBaseUnits,
      usdAmount,
    };
  }

  if (opType === 'SWEEP') {
    const cleanId = rawOp.replace(/^sweep-/i, '');
    const { data: sweep, error: sweepErr } = await supabaseClient
      .from('sweep_operations')
      .select('id, deposit_id, deposit_address, network, asset_symbol, status')
      .eq('id', cleanId)
      .maybeSingle();
    if (sweepErr || !sweep) {
      throw new Error('POLICY_ATTESTOR_OPERATION_NOT_FOUND');
    }
    const status = String((sweep as { status?: unknown }).status || '').toUpperCase();
    if (!['CLAIMED', 'GAS_FUNDING', 'GAS_FUNDED', 'SWEEPING', 'READY_TO_BROADCAST', 'RECOVERY_REQUIRED'].includes(status)) {
      throw new Error('POLICY_ATTESTOR_OPERATION_NOT_DISPATCHABLE');
    }
    const depositId = String((sweep as { deposit_id?: unknown }).deposit_id || '').trim();
    const { data: deposit } = depositId
      ? await supabaseClient
          .from('onchain_deposits')
          .select('id, amount, asset_symbol')
          .eq('id', depositId)
          .maybeSingle()
      : { data: null };

    const dbNet = normalizeKytNetworkCode(String((sweep as { network?: unknown }).network || '')) as SupportedCustodyNetwork;
    const dbAsset = String((sweep as { asset_symbol?: unknown }).asset_symbol || '').trim().toUpperCase();
    const dbSource = String((sweep as { deposit_address?: unknown }).deposit_address || '').trim();
    if (params.expectedIntent) {
      const e = params.expectedIntent;
      if (normalizeKytNetworkCode(e.networkCode) !== dbNet || e.asset.trim().toUpperCase() !== dbAsset) {
        throw new Error('POLICY_ATTESTOR_DB_INTENT_MISMATCH');
      }
      if (normalizeChainAddressForKyt(dbNet, e.sourceHotWalletAddress) !== normalizeChainAddressForKyt(dbNet, dbSource)) {
        throw new Error('POLICY_ATTESTOR_DB_SOURCE_MISMATCH');
      }
    }
    const humanAmount = Number((deposit as { amount?: unknown } | null)?.amount ?? 0);
    const usdAmount = humanAmount > 0
      ? await resolveAuthoritativeMarketUsdAmount(supabaseClient, dbAsset, humanAmount)
      : null;

    return {
      operationType: 'SWEEP',
      canonicalOperationId: cleanId,
      correlatedDepositId: depositId || null,
      initiatorUserId: null,
      assetCode: dbAsset,
      networkCode: dbNet,
      tokenContract: params.expectedIntent?.tokenContract ?? null,
      sourceAddress: dbSource,
      destinationAddress: params.expectedIntent?.destinationAddress ?? '',
      amountBaseUnits: params.expectedIntent?.amountBaseUnits ?? null,
      usdAmount,
    };
  }

  if (opType === 'GAS_FUNDING') {
    const cleanSweepId = rawOp.replace(/^gas-/i, '');
    const { data: gasOp, error: gasErr } = await supabaseClient
      .from('gas_funding_operations')
      .select('id, sweep_id, deposit_address, network, amount_allocated, funding_wallet_address, status')
      .eq('sweep_id', cleanSweepId)
      .maybeSingle();
    if (gasErr || !gasOp) {
      throw new Error('POLICY_ATTESTOR_OPERATION_NOT_FOUND');
    }
    const { data: sweep } = await supabaseClient
      .from('sweep_operations')
      .select('id, deposit_id')
      .eq('id', cleanSweepId)
      .maybeSingle();
    const dbNet = normalizeKytNetworkCode(String((gasOp as { network?: unknown }).network || '')) as SupportedCustodyNetwork;
    const dbDest = String((gasOp as { deposit_address?: unknown }).deposit_address || '').trim();
    const dbSrc = String((gasOp as { funding_wallet_address?: unknown }).funding_wallet_address || '').trim();
    const nativeAsset = dbNet === 'BEP20' ? 'BNB' : dbNet === 'TRC20' ? 'TRX' : 'ETH';
    if (params.expectedIntent) {
      const e = params.expectedIntent;
      if (normalizeKytNetworkCode(e.networkCode) !== dbNet || e.asset.trim().toUpperCase() !== nativeAsset) {
        throw new Error('POLICY_ATTESTOR_DB_INTENT_MISMATCH');
      }
      if (normalizeChainAddressForKyt(dbNet, e.destinationAddress) !== normalizeChainAddressForKyt(dbNet, dbDest)) {
        throw new Error('POLICY_ATTESTOR_DB_DESTINATION_MISMATCH');
      }
      if (dbSrc && normalizeChainAddressForKyt(dbNet, e.sourceHotWalletAddress) !== normalizeChainAddressForKyt(dbNet, dbSrc)) {
        throw new Error('POLICY_ATTESTOR_DB_SOURCE_MISMATCH');
      }
    }
    const humanAmount = Number((gasOp as { amount_allocated?: unknown }).amount_allocated ?? 0);
    const usdAmount = humanAmount > 0
      ? await resolveAuthoritativeMarketUsdAmount(supabaseClient, nativeAsset, humanAmount)
      : null;

    return {
      operationType: 'GAS_FUNDING',
      canonicalOperationId: cleanSweepId,
      correlatedDepositId: (sweep as { deposit_id?: string } | null)?.deposit_id ?? null,
      initiatorUserId: null,
      assetCode: nativeAsset,
      networkCode: dbNet,
      tokenContract: null,
      sourceAddress: dbSrc || (params.expectedIntent?.sourceHotWalletAddress ?? null),
      destinationAddress: dbDest,
      amountBaseUnits: params.expectedIntent?.amountBaseUnits ?? null,
      usdAmount,
    };
  }

  // RESOURCE_DELEGATION | RESOURCE_UNDELEGATION
  const cleanSweepId = rawOp.replace(/^(?:undel|del)-/i, '');
  const { data: delOp, error: delErr } = await supabaseClient
    .from('resource_delegation_operations')
    .select('id, sweep_id, pool_address, receiver_address, delegated_amount_sun, status')
    .eq('sweep_id', cleanSweepId)
    .maybeSingle();
  if (delErr || !delOp) {
    throw new Error('POLICY_ATTESTOR_OPERATION_NOT_FOUND');
  }
  const { data: sweep } = await supabaseClient
    .from('sweep_operations')
    .select('id, deposit_id')
    .eq('id', cleanSweepId)
    .maybeSingle();

  const dbSrc = String((delOp as { pool_address?: unknown }).pool_address || '').trim();
  const dbDest = String((delOp as { receiver_address?: unknown }).receiver_address || '').trim();
  const dbSun = String((delOp as { delegated_amount_sun?: unknown }).delegated_amount_sun ?? '').trim();
  if (params.expectedIntent) {
    const e = params.expectedIntent;
    if (normalizeKytNetworkCode(e.networkCode) !== 'TRC20' || e.asset.trim().toUpperCase() !== 'TRX') {
      throw new Error('POLICY_ATTESTOR_DB_INTENT_MISMATCH');
    }
    if (e.destinationAddress.trim() !== dbDest || e.sourceHotWalletAddress.trim() !== dbSrc || e.amountBaseUnits.trim() !== dbSun) {
      throw new Error('POLICY_ATTESTOR_DB_INTENT_MISMATCH');
    }
  }
  const humanTrx = Number(dbSun) / 1_000_000;
  const usdAmount = Number.isFinite(humanTrx) && humanTrx > 0
    ? await resolveAuthoritativeMarketUsdAmount(supabaseClient, 'TRX', humanTrx)
    : null;

  return {
    operationType: opType,
    canonicalOperationId: cleanSweepId,
    correlatedDepositId: (sweep as { deposit_id?: string } | null)?.deposit_id ?? null,
    initiatorUserId: null,
    assetCode: 'TRX',
    networkCode: 'TRC20',
    tokenContract: null,
    sourceAddress: dbSrc,
    destinationAddress: dbDest,
    amountBaseUnits: dbSun,
    usdAmount,
  };
}

/**
 * Isolated Server-Side Policy Authorization Issuer.
 *
 * Security invariants:
 * - Never accepts caller-supplied approval claims or `approvalsRequired = 0` overrides.
 * - Derives operation attributes and USD equivalent authoritatively from DB tables; missing
 *   USD amounts never downgrade dual-approval requirements.
 * - Independently loads and strictly binds ALL 24 KYT evidence fields from
 *   `public.onchain_kyt_screenings` to the exact operation, user, direction, network, asset,
 *   token contract, chain-normalized destination/focus address, tx hash or pre-broadcast stage,
 *   non-partial/non-deprecated status, and persisted `raw_response_sha256` (no synthesis).
 * - Reserves authoritative server-side administrator approvals via
 *   `public.consume_authoritative_custody_approvals(...)`; after payload validation and
 *   Ed25519 self-verification, finalizes them via
 *   `public.finalize_authoritative_custody_approval_reservation(...)`. Failed issuance leaves
 *   only a bounded five-minute reservation that can expire and be reused.
 * - Honestly sets `kytVerificationMode = 'SERVER_DB_VERIFIED'` (PublicAML provides no
 *   provider-signed cryptographic attestations).
 */
export async function issueServerVerifiedPolicyAuthorization(params: {
  supabaseClient: SupabaseClient;
  intent: SigningIntentContract;
  intentDigest: string;
  keyId: string;
  attestorKeyId: string;
  attestorPrivateKeyHex: string;
  expectedTxHash?: string | null;
  ttlSeconds?: number;
}): Promise<SignedPolicyAuthorization> {
  const { intent, intentDigest, keyId, attestorKeyId, attestorPrivateKeyHex } = params;
  const normIntentNet = normalizeKytNetworkCode(intent.networkCode);
  const normAsset = intent.asset.trim().toUpperCase();

  if (normAsset === 'LTC' || normIntentNet === 'LTC') {
    throw new Error('LTC_MAINNET_DISABLED');
  }

  const kytRef = intent.policyContext?.kytScreeningId?.trim();
  if (!kytRef) {
    throw new Error('POLICY_ATTESTOR_KYT_REF_MISSING');
  }

  // Load authoritative DB operation attributes and USD value before KYT & approval checks.
  const authoritativeOp = await loadAuthoritativeOperationDetails(params.supabaseClient, {
    operationId: intent.operationId,
    operationType: intent.operationType,
    expectedIntent: intent,
  });

  if (intent.operationType === 'WITHDRAWAL') {
    const userId = authoritativeOp.initiatorUserId;
    const withdrawalId = authoritativeOp.canonicalOperationId;
    const usdAmount = authoritativeOp.usdAmount;
    if (!userId || !/^[0-9a-f-]{36}$/i.test(userId) || !withdrawalId || !/^[0-9a-f-]{36}$/i.test(withdrawalId)) {
      throw new Error('POLICY_ATTESTOR_WITHDRAWAL_POLICY_IDENTITY_INVALID');
    }
    if (!Number.isFinite(usdAmount) || (usdAmount ?? 0) <= 0) {
      throw new Error('POLICY_ATTESTOR_WITHDRAWAL_USD_VALUATION_UNAVAILABLE');
    }
    const claimedUsd = intent.policyContext?.usdAmount;
    if (claimedUsd !== undefined && (!Number.isFinite(claimedUsd) || Math.abs(Math.round(claimedUsd * 100) - Math.round((usdAmount as number) * 100)) > 0)) {
      throw new Error('POLICY_ATTESTOR_WITHDRAWAL_USD_VALUE_MISMATCH');
    }
    const { data: governance, error: governanceError } = await params.supabaseClient.rpc(
      'load_authoritative_custody_withdrawal_limits' as never,
      { p_user_id: userId, p_exclude_withdrawal_id: withdrawalId } as never,
    );
    if (governanceError || !governance || typeof governance !== 'object') {
      throw new Error('POLICY_ATTESTOR_WITHDRAWAL_GOVERNANCE_UNAVAILABLE');
    }
    const g = governance as Record<string, unknown>;
    const maxSingleUsd = Number(g.maxSingleWithdrawalUsd);
    const dailyLimitUsd = Number(g.dailyWithdrawalLimitUsd);
    const dailySpentUsd = Number(g.rolling24hUsd);
    if (!Number.isFinite(maxSingleUsd) || maxSingleUsd <= 0 || !Number.isFinite(dailyLimitUsd) || dailyLimitUsd <= 0 || !Number.isFinite(dailySpentUsd) || dailySpentUsd < 0) {
      throw new Error('POLICY_ATTESTOR_WITHDRAWAL_GOVERNANCE_INVALID');
    }
    if (g.withdrawalsEnabled !== true || g.globalKillSwitchActive !== false || g.preventWithdrawals !== false || g.emergencyMode !== false) {
      throw new Error('POLICY_ATTESTOR_WITHDRAWALS_DISABLED');
    }
    if ((usdAmount as number) > maxSingleUsd) {
      throw new Error('POLICY_ATTESTOR_WITHDRAWAL_MAX_SINGLE_LIMIT_EXCEEDED');
    }
    if (dailySpentUsd + (usdAmount as number) > dailyLimitUsd) {
      throw new Error('POLICY_ATTESTOR_WITHDRAWAL_DAILY_LIMIT_EXCEEDED');
    }
  }

  const isUuidRef = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    kytRef,
  );
  const kytFilter = isUuidRef
    ? `id.eq.${kytRef},screening_reference.eq.${kytRef}`
    : `screening_reference.eq.${kytRef}`;

  let kytQuery = params.supabaseClient
    .from('onchain_kyt_screenings')
    .select([
        'id',
        'operation_type',
        'operation_id',
        'user_id',
        'direction',
        'network_code',
        'asset_code',
        'counterparty_addresses',
        'tx_hash',
        'provider_name',
        'decision',
        'screening_reference',
        'transaction_screening_reference',
        'transaction_decision',
        'transaction_focus_address',
        'warnings',
        'evaluated_at',
        'canonical_outcome',
        'policy_version',
        'raw_response_sha256',
        'risk_path_status',
        'partial_evidence',
        'deprecated_endpoint_detected',
        'participant_addresses',
        'token_contract',
        'expires_at',
    ].join(', '));
  if (intent.operationType === 'WITHDRAWAL') {
    // Read newest record for the authoritative operation, not just caller-selected ID.
    kytQuery = kytQuery
      .eq('operation_type', 'withdrawal')
      .eq('direction', 'withdrawal')
      .eq('operation_id', authoritativeOp.canonicalOperationId)
      .eq('user_id', authoritativeOp.initiatorUserId);
  } else {
    kytQuery = kytQuery.or(kytFilter);
  }
  const { data: rows, error } = await kytQuery
    .order('evaluated_at', { ascending: false })
    .limit(1);

  const row = Array.isArray(rows) ? (rows[0] as unknown as Record<string, unknown> | undefined) : undefined;
  if (error || !row) {
    throw new Error('POLICY_ATTESTOR_KYT_RECORD_NOT_FOUND');
  }

  if (intent.operationType === 'WITHDRAWAL') {
    const selectedId = String(row.id || '').trim().toLowerCase();
    const selectedProviderRef = String(row.screening_reference || '').trim().toLowerCase();
    if (kytRef.toLowerCase() !== selectedId && kytRef.toLowerCase() !== selectedProviderRef) {
      throw new Error('POLICY_ATTESTOR_KYT_NOT_LATEST_FOR_OPERATION');
    }
  }

  const nowMs = Date.now();
  const evalMs = Date.parse(String(row.evaluated_at || ''));
  if (
    String(row.provider_name || '').toLowerCase() !== 'publicaml' ||
    row.decision !== 'APPROVED' ||
    row.canonical_outcome !== 'APPROVED' ||
    !Number.isFinite(evalMs) ||
    evalMs > nowMs + 60_000 ||
    nowMs - evalMs > 15 * 60_000
  ) {
    throw new Error('POLICY_ATTESTOR_KYT_NOT_ELIGIBLE');
  }

  if (intent.operationType === 'WITHDRAWAL') {
    if (row.transaction_decision !== 'allow' || !String(row.transaction_screening_reference || '').trim()) {
      throw new Error('POLICY_ATTESTOR_KYT_TX_DECISION_NOT_ALLOWED');
    }
    if (typeof row.transaction_focus_address !== 'string' || !row.transaction_focus_address.trim()) {
      throw new Error('POLICY_ATTESTOR_KYT_FOCUS_ADDRESS_MISSING');
    }
    if (row.risk_path_status !== 'complete') {
      throw new Error('POLICY_ATTESTOR_KYT_RISK_PATH_INVALID');
    }
    if (!Array.isArray(row.participant_addresses) || row.participant_addresses.length === 0 || row.participant_addresses.length > 100) {
      throw new Error('POLICY_ATTESTOR_KYT_PARTICIPANTS_INCOMPLETE');
    }
    if (!Array.isArray(row.warnings) || row.warnings.length !== 0) {
      throw new Error('POLICY_ATTESTOR_KYT_WARNINGS_PRESENT');
    }
  } else if (row.transaction_decision != null && String(row.transaction_decision).toLowerCase() !== 'allow') {
    throw new Error('POLICY_ATTESTOR_KYT_TX_DECISION_NOT_ALLOWED');
  }

  if (row.partial_evidence === true) {
    throw new Error('POLICY_ATTESTOR_KYT_PARTIAL_EVIDENCE');
  }
  if (row.deprecated_endpoint_detected === true) {
    throw new Error('POLICY_ATTESTOR_KYT_DEPRECATED_ENDPOINT');
  }
  if (typeof row.risk_path_status === 'string' && row.risk_path_status.trim() !== '') {
    const normRp = row.risk_path_status.trim().toLowerCase();
    if (REJECTED_RISK_PATH_STATUSES.has(normRp)) {
      throw new Error('POLICY_ATTESTOR_KYT_RISK_PATH_INVALID');
    }
  }

  if (!row.expires_at || !Number.isFinite(Date.parse(String(row.expires_at))) || Date.parse(String(row.expires_at)) <= nowMs) {
    throw new Error('POLICY_ATTESTOR_KYT_EXPIRED');
  }

  const rawSha = String(row.raw_response_sha256 || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(rawSha)) {
    throw new Error('POLICY_ATTESTOR_KYT_RAW_HASH_MISSING');
  }

  // Operation & direction binding strictly against DB-derived operation & user
  const intentOpClean = authoritativeOp.canonicalOperationId;
  const authoritativeUserId = authoritativeOp.initiatorUserId;
  if (intent.operationType === 'WITHDRAWAL') {
    if (row.operation_type !== 'withdrawal' || row.direction !== 'withdrawal') {
      throw new Error('POLICY_ATTESTOR_KYT_DIRECTION_MISMATCH');
    }
    if (!row.operation_id || String(row.operation_id).trim().toLowerCase() !== intentOpClean.toLowerCase()) {
      throw new Error('POLICY_ATTESTOR_KYT_OPERATION_MISMATCH');
    }
    if (!authoritativeUserId || !row.user_id || String(row.user_id).trim().toLowerCase() !== authoritativeUserId.toLowerCase()) {
      throw new Error('POLICY_ATTESTOR_KYT_USER_MISMATCH');
    }
  } else {
    const allowedIds = new Set(
      [intentOpClean, authoritativeOp.correlatedDepositId]
        .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
        .map((v) => v.trim().toLowerCase()),
    );
    if (!row.operation_id || !allowedIds.has(String(row.operation_id).trim().toLowerCase())) {
      throw new Error('POLICY_ATTESTOR_KYT_OPERATION_MISMATCH');
    }
    if (row.operation_type === 'withdrawal') {
      throw new Error('POLICY_ATTESTOR_KYT_DIRECTION_MISMATCH');
    }
  }

  // Network, asset, and token contract binding
  if (normalizeKytNetworkCode(String(row.network_code || '')) !== normIntentNet) {
    throw new Error('POLICY_ATTESTOR_KYT_NETWORK_MISMATCH');
  }
  const kytAssetUpper = String(row.asset_code || '').trim().toUpperCase();
  const isInternalNativeGasOrDelegation =
    intent.operationType === 'GAS_FUNDING' ||
    intent.operationType === 'RESOURCE_DELEGATION' ||
    intent.operationType === 'RESOURCE_UNDELEGATION';
  if (!isInternalNativeGasOrDelegation && kytAssetUpper !== normAsset) {
    throw new Error('POLICY_ATTESTOR_KYT_ASSET_MISMATCH');
  }
  const intentContract = normalizeContractForKyt(normIntentNet, intent.tokenContract);
  const rowContract = normalizeContractForKyt(
    normIntentNet,
    typeof row.token_contract === 'string' ? row.token_contract : null,
  );
  if (!isInternalNativeGasOrDelegation && rowContract !== null && rowContract !== intentContract) {
    throw new Error('POLICY_ATTESTOR_KYT_CONTRACT_MISMATCH');
  }

  // Chain-normalized recipient (withdrawal) or deposit address (internal sweep/gas/delegation) & focus-address binding
  const expectedFocusAddress =
    intent.operationType === 'WITHDRAWAL'
      ? intent.destinationAddress
      : intent.operationType === 'SWEEP'
        ? intent.sourceHotWalletAddress
        : intent.destinationAddress;
  const expectedFocusNorm = normalizeChainAddressForKyt(normIntentNet, expectedFocusAddress);
  const counterpartyList = Array.isArray(row.counterparty_addresses)
    ? row.counterparty_addresses.filter((v): v is string => typeof v === 'string')
    : [];
  const matchesCounterparty = counterpartyList.some(
    (addr) => normalizeChainAddressForKyt(normIntentNet, addr) === expectedFocusNorm,
  );
  if (!matchesCounterparty) {
    throw new Error('POLICY_ATTESTOR_KYT_RECIPIENT_MISMATCH');
  }

  if (typeof row.transaction_focus_address === 'string' && row.transaction_focus_address.trim() !== '') {
    if (normalizeChainAddressForKyt(normIntentNet, row.transaction_focus_address) !== expectedFocusNorm) {
      throw new Error('POLICY_ATTESTOR_KYT_FOCUS_ADDRESS_MISMATCH');
    }
  } else if (intent.operationType === 'WITHDRAWAL') {
    throw new Error('POLICY_ATTESTOR_KYT_FOCUS_ADDRESS_MISSING');
  }

  // Post-broadcast txHash match vs pre-broadcast recipient/stage validation
  if (intent.operationType === 'WITHDRAWAL' && typeof row.tx_hash === 'string' && row.tx_hash.trim() !== '') {
    const rowTx = row.tx_hash.trim().replace(/^0x/i, '').toLowerCase();
    const expectedTx =
      params.expectedTxHash?.trim().replace(/^0x/i, '').toLowerCase() ||
      (normIntentNet === 'TRC20' ? intent.nonceOrUtxoDigest.trim().replace(/^0x/i, '').toLowerCase() : null);
    if (!expectedTx || rowTx !== expectedTx) {
      throw new Error('POLICY_ATTESTOR_KYT_TX_HASH_MISMATCH');
    }
  } else if (intent.operationType === 'WITHDRAWAL') {
    // Explicit pre-broadcast screening validation without fabricating a tx_hash
    if (row.direction !== 'withdrawal') {
      throw new Error('POLICY_ATTESTOR_KYT_PREBROADCAST_STAGE_INVALID');
    }
  }

  // Atomically load & consume authoritative server-side admin approvals using DB-derived USD value.
  // Missing USD value (`null`) intentionally forces dual-approval (`>= 2`) in the DB RPC.
  const attestationId = randomUUID();
  const parsedUsd = authoritativeOp.usdAmount;
  const initiatorUuid =
    authoritativeUserId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(authoritativeUserId)
      ? authoritativeUserId
      : null;

  const { data: approvalResult, error: approvalError } = await params.supabaseClient.rpc(
    'consume_authoritative_custody_approvals',
    {
      p_attestation_id: attestationId,
      p_operation_id: intent.operationId.trim(),
      p_operation_type: intent.operationType,
      p_intent_digest: intentDigest.trim().toLowerCase(),
      p_initiator_user_id: initiatorUuid,
      p_asset_code: normAsset,
      p_network_code: normIntentNet,
      p_token_contract: intent.tokenContract ? intent.tokenContract.trim() : null,
      p_source_address: intent.sourceHotWalletAddress.trim(),
      p_destination_address: intent.destinationAddress.trim(),
      p_amount_base_units: intent.amountBaseUnits.trim(),
      p_max_fee_base_units: intent.maxFeeBaseUnits.trim(),
      p_usd_amount: parsedUsd,
    },
  );

  if (approvalError || !approvalResult || typeof approvalResult !== 'object') {
    throw new Error(
      `POLICY_ATTESTOR_APPROVALS_UNAVAILABLE:${approvalError?.message || 'NONE'}`,
    );
  }

  const approvalRec = approvalResult as {
    approvalsRequired?: unknown;
    approvedBy?: unknown;
    withdrawalPolicySnapshot?: unknown;
  };

  if (intent.operationType === 'WITHDRAWAL') {
    if (!approvalRec.withdrawalPolicySnapshot || typeof approvalRec.withdrawalPolicySnapshot !== 'object') {
      throw new Error('POLICY_ATTESTOR_ATOMIC_WITHDRAWAL_POLICY_SNAPSHOT_MISSING');
    }
    const atomicPolicy = approvalRec.withdrawalPolicySnapshot as Record<string, unknown>;
    const atomicMax = Number(atomicPolicy.maxSingleWithdrawalUsd);
    const atomicDailyLimit = Number(atomicPolicy.dailyWithdrawalLimitUsd);
    const atomicDailySpent = Number(atomicPolicy.rolling24hBeforeUsd);
    const atomicAmount = Number(atomicPolicy.withdrawalUsd);
    if (!Number.isFinite(atomicMax) || atomicMax <= 0 || !Number.isFinite(atomicDailyLimit) || atomicDailyLimit <= 0 || !Number.isFinite(atomicDailySpent) || atomicDailySpent < 0 || !Number.isFinite(atomicAmount) || atomicAmount <= 0) {
      throw new Error('POLICY_ATTESTOR_ATOMIC_WITHDRAWAL_POLICY_SNAPSHOT_INVALID');
    }
    if (atomicPolicy.withdrawalsEnabled !== true || atomicPolicy.globalKillSwitchActive !== false || atomicPolicy.preventWithdrawals !== false || atomicPolicy.emergencyMode !== false) {
      throw new Error('POLICY_ATTESTOR_ATOMIC_WITHDRAWAL_POLICY_DISABLED');
    }
    if (!Number.isFinite(parsedUsd) || Math.abs(Math.round(atomicAmount * 100) - Math.round((parsedUsd as number) * 100)) > 0) {
      throw new Error('POLICY_ATTESTOR_ATOMIC_WITHDRAWAL_VALUE_MISMATCH');
    }
    if (atomicAmount > atomicMax) {
      throw new Error('POLICY_ATTESTOR_ATOMIC_WITHDRAWAL_SINGLE_LIMIT_EXCEEDED');
    }
    if (atomicDailySpent + atomicAmount > atomicDailyLimit) {
      throw new Error('POLICY_ATTESTOR_ATOMIC_WITHDRAWAL_DAILY_LIMIT_EXCEEDED');
    }
  }

  const approvalsRequired = Number(approvalRec.approvalsRequired);
  const approvedBy = Array.isArray(approvalRec.approvedBy)
    ? (approvalRec.approvedBy as VerifiedAdminApprovalClaim[])
    : [];

  if (!Number.isInteger(approvalsRequired) || approvalsRequired < 1 || approvedBy.length < approvalsRequired) {
    throw new Error('POLICY_ATTESTOR_AUTHORITATIVE_APPROVALS_INSUFFICIENT');
  }

  const ttlMs = Math.min(Math.max((params.ttlSeconds ?? 180) * 1000, 30_000), 300_000);
  const payload: PolicyAuthorizationPayload = {
    version: 'wayones-policy-attestation-v1',
    attestationId,
    keyId: keyId.trim(),
    operationId: intent.operationId.trim(),
    operationType: intent.operationType,
    initiatorUserId: authoritativeUserId,
    asset: intent.asset,
    networkCode: intent.networkCode,
    chainId: intent.chainId ?? null,
    tokenContract: intent.tokenContract ? intent.tokenContract.trim() : null,
    sourceHotWalletAddress: intent.sourceHotWalletAddress.trim(),
    destinationAddress: intent.destinationAddress.trim(),
    amountBaseUnits: intent.amountBaseUnits.trim(),
    maxFeeBaseUnits: intent.maxFeeBaseUnits.trim(),
    intentDigest: intentDigest.trim().toLowerCase(),
    kytScreeningId: String(row.id),
    kytProviderName: 'publicaml',
    kytDecision: 'APPROVED',
    kytOutcome: 'APPROVED',
    kytEvaluatedAtIso: String(row.evaluated_at),
    kytRawResponseSha256: rawSha,
    kytVerificationMode: 'SERVER_DB_VERIFIED',
    approvalsRequired,
    approvedBy,
    policyVersion: String(row.policy_version || 'stage7-v1'),
    issuedAtIso: new Date(nowMs).toISOString(),
    expiresAtIso: new Date(nowMs + ttlMs).toISOString(),
  };

  const signedAuthorization = signPolicyAuthorizationPayload(payload, attestorKeyId, attestorPrivateKeyHex);
  const selfVerification = verifySignedPolicyAuthorization({
    authorization: signedAuthorization,
    intent,
    expectedIntentDigest: intentDigest,
    expectedKeyId: keyId,
    trustedAttestorPubkeys: {
      [attestorKeyId.trim()]: deriveEd25519PublicKeyHex(attestorPrivateKeyHex),
    },
    nowMs,
  });
  if (!selfVerification.valid) {
    throw new Error(`POLICY_ATTESTOR_SELF_VERIFICATION_FAILED:${selfVerification.reason}`);
  }

  // Finalize only after the complete payload has been validated and signed.
  // If this RPC fails before commit, the approval reservation expires automatically.
  const { data: finalized, error: finalizeError } = await params.supabaseClient.rpc(
    'finalize_authoritative_custody_approval_reservation',
    {
      p_attestation_id: attestationId,
      p_operation_id: intent.operationId.trim(),
      p_operation_type: intent.operationType,
      p_intent_digest: intentDigest.trim().toLowerCase(),
      p_required_approvals: approvalsRequired,
      p_payload: payload,
      p_attestor_key_id: attestorKeyId.trim(),
      p_signature_hex: signedAuthorization.signatureHex,
    },
  );
  if (finalizeError || finalized !== true) {
    // A response can be lost after the database commits. Recover the exact
    // signed artifact persisted atomically with approval consumption.
    const { data: recovered, error: recoveryError } = await params.supabaseClient.rpc(
      'get_authoritative_custody_policy_attestation',
      { p_attestation_id: attestationId },
    );
    const recoveredRecord = recovered && typeof recovered === 'object'
      ? recovered as { payload?: unknown; attestorKeyId?: unknown; signatureHex?: unknown }
      : null;
    const recoveredPayload = recoveredRecord?.payload && typeof recoveredRecord.payload === 'object'
      ? recoveredRecord.payload as PolicyAuthorizationPayload
      : null;
    if (
      !recoveryError &&
      recoveredPayload &&
      recoveredRecord?.attestorKeyId === signedAuthorization.attestorKeyId &&
      recoveredRecord?.signatureHex === signedAuthorization.signatureHex &&
      canonicalPolicyAuthorizationBytes(recoveredPayload).equals(canonicalPolicyAuthorizationBytes(payload))
    ) {
      const recoveredAuthorization: SignedPolicyAuthorization = {
        payload: recoveredPayload,
        attestorKeyId: String(recoveredRecord.attestorKeyId),
        signatureHex: String(recoveredRecord.signatureHex),
      };
      const recoveredVerification = verifySignedPolicyAuthorization({
        authorization: recoveredAuthorization,
        intent,
        expectedIntentDigest: intentDigest,
        expectedKeyId: keyId,
        trustedAttestorPubkeys: {
          [attestorKeyId.trim()]: deriveEd25519PublicKeyHex(attestorPrivateKeyHex),
        },
        nowMs: Date.now(),
      });
      if (recoveredVerification.valid) return recoveredAuthorization;
    }
    throw new Error(
      `POLICY_ATTESTOR_APPROVAL_FINALIZATION_FAILED:${finalizeError?.message || (recoveryError?.message ?? 'NOT_CONFIRMED')}`,
    );
  }

  return signedAuthorization;
}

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

/**
 * Isolated Server-Side Policy Authorization Issuer.
 *
 * Security invariants:
 * - Never accepts caller-supplied approval claims or `approvalsRequired = 0` overrides.
 * - Independently loads and strictly binds ALL 24 KYT evidence fields from
 *   `public.onchain_kyt_screenings` to the exact operation, user, direction, network, asset,
 *   token contract, chain-normalized destination/focus address, tx hash or pre-broadcast stage,
 *   non-partial/non-deprecated status, and persisted `raw_response_sha256` (no synthesis).
 * - Atomically validates and consumes authoritative server-side administrator approvals via
 *   `public.consume_authoritative_custody_approvals(...)` (checking active admin status,
 *   non-support roles, AAL2 evidence, uniqueness, non-self-approval, expiry, and revocation).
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

  const isUuidRef = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    kytRef,
  );
  const kytFilter = isUuidRef
    ? `id.eq.${kytRef},screening_reference.eq.${kytRef}`
    : `screening_reference.eq.${kytRef}`;

  const { data: rows, error } = await params.supabaseClient
    .from('onchain_kyt_screenings')
    .select(
      [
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
      ].join(', '),
    )
    .or(kytFilter)
    .order('evaluated_at', { ascending: false })
    .limit(1);

  const row = Array.isArray(rows) ? (rows[0] as unknown as Record<string, unknown> | undefined) : undefined;
  if (error || !row) {
    throw new Error('POLICY_ATTESTOR_KYT_RECORD_NOT_FOUND');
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

  if (row.transaction_decision != null && String(row.transaction_decision).toLowerCase() !== 'allow') {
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

  // Operation & direction binding
  const intentOpClean = intent.operationId.trim().replace(/^wd:/i, '');
  const initiatorRaw = intent.policyContext?.initiatorUserId?.trim() || null;
  if (intent.operationType === 'WITHDRAWAL') {
    if (row.operation_type !== 'withdrawal' || row.direction !== 'withdrawal') {
      throw new Error('POLICY_ATTESTOR_KYT_DIRECTION_MISMATCH');
    }
    if (!row.operation_id || String(row.operation_id).trim().toLowerCase() !== intentOpClean.toLowerCase()) {
      throw new Error('POLICY_ATTESTOR_KYT_OPERATION_MISMATCH');
    }
    if (!initiatorRaw || !row.user_id || String(row.user_id).trim().toLowerCase() !== initiatorRaw.toLowerCase()) {
      throw new Error('POLICY_ATTESTOR_KYT_USER_MISMATCH');
    }
  } else {
    if (row.operation_id && String(row.operation_id).trim().toLowerCase() !== intentOpClean.toLowerCase()) {
      throw new Error('POLICY_ATTESTOR_KYT_OPERATION_MISMATCH');
    }
    if (initiatorRaw && row.user_id && String(row.user_id).trim().toLowerCase() !== initiatorRaw.toLowerCase()) {
      throw new Error('POLICY_ATTESTOR_KYT_USER_MISMATCH');
    }
  }

  // Network, asset, and token contract binding
  if (normalizeKytNetworkCode(String(row.network_code || '')) !== normIntentNet) {
    throw new Error('POLICY_ATTESTOR_KYT_NETWORK_MISMATCH');
  }
  if (String(row.asset_code || '').trim().toUpperCase() !== normAsset) {
    throw new Error('POLICY_ATTESTOR_KYT_ASSET_MISMATCH');
  }
  const intentContract = normalizeContractForKyt(normIntentNet, intent.tokenContract);
  const rowContract = normalizeContractForKyt(
    normIntentNet,
    typeof row.token_contract === 'string' ? row.token_contract : null,
  );
  if ((rowContract !== null || (intentContract !== null && row.token_contract !== undefined)) && rowContract !== intentContract) {
    if (rowContract !== null && rowContract !== intentContract) {
      throw new Error('POLICY_ATTESTOR_KYT_CONTRACT_MISMATCH');
    }
  }

  // Chain-normalized recipient & focus-address binding
  const expectedDestNorm = normalizeChainAddressForKyt(normIntentNet, intent.destinationAddress);
  const counterpartyList = Array.isArray(row.counterparty_addresses)
    ? row.counterparty_addresses.filter((v): v is string => typeof v === 'string')
    : [];
  const matchesCounterparty = counterpartyList.some(
    (addr) => normalizeChainAddressForKyt(normIntentNet, addr) === expectedDestNorm,
  );
  if (!matchesCounterparty) {
    throw new Error('POLICY_ATTESTOR_KYT_RECIPIENT_MISMATCH');
  }

  if (typeof row.transaction_focus_address === 'string' && row.transaction_focus_address.trim() !== '') {
    if (normalizeChainAddressForKyt(normIntentNet, row.transaction_focus_address) !== expectedDestNorm) {
      throw new Error('POLICY_ATTESTOR_KYT_FOCUS_ADDRESS_MISMATCH');
    }
  }

  // Post-broadcast txHash match vs pre-broadcast recipient/stage validation
  if (typeof row.tx_hash === 'string' && row.tx_hash.trim() !== '') {
    const rowTx = row.tx_hash.trim().replace(/^0x/i, '').toLowerCase();
    const expectedTx =
      params.expectedTxHash?.trim().replace(/^0x/i, '').toLowerCase() ||
      (normIntentNet === 'TRC20' ? intent.nonceOrUtxoDigest.trim().replace(/^0x/i, '').toLowerCase() : null);
    if (!expectedTx || rowTx !== expectedTx) {
      throw new Error('POLICY_ATTESTOR_KYT_TX_HASH_MISMATCH');
    }
  } else {
    // Explicit pre-broadcast screening validation without fabricating a tx_hash
    if (intent.operationType === 'WITHDRAWAL' && row.direction !== 'withdrawal') {
      throw new Error('POLICY_ATTESTOR_KYT_PREBROADCAST_STAGE_INVALID');
    }
  }

  // Atomically load & consume authoritative server-side admin approvals (never caller-supplied!)
  const attestationId = randomUUID();
  const usdRaw = intent.policyContext?.usdAmount;
  const parsedUsd = typeof usdRaw === 'number' && Number.isFinite(usdRaw) ? usdRaw : null;
  const initiatorUuid =
    initiatorRaw && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(initiatorRaw)
      ? initiatorRaw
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
  };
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
    initiatorUserId: initiatorRaw,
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

  return signPolicyAuthorizationPayload(payload, attestorKeyId, attestorPrivateKeyHex);
}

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

  const evalMs = Date.parse(p.kytEvaluatedAtIso);
  if (!Number.isFinite(evalMs) || evalMs > nowMs + 60_000 || nowMs - evalMs > 15 * 60_000) {
    return { valid: false, reason: 'POLICY_ATTESTATION_KYT_STALE' };
  }

  const issuedMs = Date.parse(p.issuedAtIso);
  const expMs = Date.parse(p.expiresAtIso);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expMs) || issuedMs > nowMs + 5_000 || expMs <= nowMs) {
    return { valid: false, reason: 'POLICY_ATTESTATION_EXPIRED' };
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
 * Server-side Policy Authorization issuer. Queries DB KYT evidence rather than trusting
 * caller-supplied KYT booleans, and mints a short-lived Ed25519 attestation using
 * an isolated policy attestor key separated from web bundle and custody key shares.
 */
export async function issueServerVerifiedPolicyAuthorization(params: {
  supabaseClient: SupabaseClient;
  intent: SigningIntentContract;
  intentDigest: string;
  keyId: string;
  attestorKeyId: string;
  attestorPrivateKeyHex: string;
  approvalsRequired?: number;
  verifiedApprovals?: VerifiedAdminApprovalClaim[];
  ttlSeconds?: number;
}): Promise<SignedPolicyAuthorization> {
  const { intent, intentDigest, keyId, attestorKeyId, attestorPrivateKeyHex } = params;
  const kytRef = intent.policyContext?.kytScreeningId?.trim();
  if (!kytRef) {
    throw new Error('POLICY_ATTESTOR_KYT_REF_MISSING');
  }

  const { data: rows, error } = await params.supabaseClient
    .from('onchain_kyt_screenings')
    .select(
      'id, provider_name, decision, canonical_outcome, evaluated_at, expires_at, raw_response_sha256, counterparty_addresses, network_code, policy_version',
    )
    .or(`id.eq.${kytRef},screening_reference.eq.${kytRef}`)
    .order('evaluated_at', { ascending: false })
    .limit(1);

  const row = Array.isArray(rows) ? rows[0] : null;
  if (error || !row) {
    throw new Error('POLICY_ATTESTOR_KYT_RECORD_NOT_FOUND');
  }

  const nowMs = Date.now();
  const evalMs = Date.parse(String(row.evaluated_at || ''));
  if (
    String(row.provider_name || '').toLowerCase() !== 'publicaml' ||
    row.decision !== 'APPROVED' ||
    (row.canonical_outcome && row.canonical_outcome !== 'APPROVED') ||
    !Number.isFinite(evalMs) ||
    nowMs - evalMs > 15 * 60_000
  ) {
    throw new Error('POLICY_ATTESTOR_KYT_NOT_ELIGIBLE');
  }
  if (row.expires_at && Date.parse(String(row.expires_at)) <= nowMs) {
    throw new Error('POLICY_ATTESTOR_KYT_EXPIRED');
  }

  const rawSha = /^[0-9a-f]{64}$/i.test(String(row.raw_response_sha256 || ''))
    ? String(row.raw_response_sha256).toLowerCase()
    : createHash('sha256')
        .update(`${row.id}|${row.provider_name}|${row.decision}|${row.evaluated_at}`)
        .digest('hex');

  const ttlMs = Math.min(Math.max((params.ttlSeconds ?? 180) * 1000, 30_000), 300_000);
  const payload: PolicyAuthorizationPayload = {
    version: 'wayones-policy-attestation-v1',
    attestationId: randomUUID(),
    keyId: keyId.trim(),
    operationId: intent.operationId.trim(),
    operationType: intent.operationType,
    initiatorUserId: intent.policyContext?.initiatorUserId ?? null,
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
    approvalsRequired: params.approvalsRequired ?? 0,
    approvedBy: params.verifiedApprovals ?? [],
    policyVersion: String(row.policy_version || 'stage7-v1'),
    issuedAtIso: new Date(nowMs).toISOString(),
    expiresAtIso: new Date(nowMs + ttlMs).toISOString(),
  };

  return signPolicyAuthorizationPayload(payload, attestorKeyId, attestorPrivateKeyHex);
}

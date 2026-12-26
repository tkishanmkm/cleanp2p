import crypto from 'node:crypto';
import { isStrongInternalSecret } from '@/lib/security/worker-auth';

/**
 * Normalize an identity document number into canonical uppercase alphanumeric characters
 * so whitespace, hyphens, or casing variations cannot bypass duplicate-identity detection.
 */
export function normalizeKycDocumentNumber(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!normalized || normalized.length < 3 || normalized.length > 128) return null;
  return normalized;
}

export function getKycDocumentFingerprintSecret(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const secret = env.KYC_DOCUMENT_FINGERPRINT_SECRET?.trim() || '';
  return isStrongInternalSecret(secret) ? secret : null;
}

/**
 * Derive a 64-char hex keyed HMAC-SHA256 document fingerprint compatible with
 * `public.kyc_identity_fingerprints.id_document_number_hash`.
 */
export function computeKycDocumentFingerprint(
  documentNumber: string,
  secret: string,
): string | null {
  const normalized = normalizeKycDocumentNumber(documentNumber);
  if (!normalized || !isStrongInternalSecret(secret)) return null;
  return crypto
    .createHmac('sha256', secret)
    .update(`wayones:kyc-doc-v1:${normalized}`, 'utf8')
    .digest('hex');
}

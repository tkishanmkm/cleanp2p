import { X509Certificate } from 'node:crypto';
import type { TLSSocket } from 'node:tls';

/**
 * Extract peer subject alternative names from a verified TLS socket.
 * The caller must check socket.authorized before trusting these identities.
 */
export function extractPolicyAttestorClientSans(socket: TLSSocket): string[] {
  const peerCert = socket.getPeerCertificate(true);
  if (!peerCert || !peerCert.raw) return [];

  const certificate = new X509Certificate(peerCert.raw);
  const sanRaw = certificate.subjectAltName || '';

  return sanRaw
    .split(',')
    .map((entry) => entry.trim().replace(/^DNS:/i, '').replace(/^URI:/i, ''))
    .filter(Boolean);
}

/** Match the certificate SAN against the explicit, configured client identity allowlist. */
export function isAllowedPolicyAttestorClientSan(
  certificateSans: readonly string[],
  allowedSans: readonly string[],
): boolean {
  const allowed = new Set(allowedSans.map((san) => san.trim()).filter(Boolean));
  if (allowed.size === 0) return false;
  return certificateSans.some((san) => allowed.has(san));
}

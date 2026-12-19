import { createHmac, timingSafeEqual } from 'node:crypto';

export interface PolicyAttestorEdgeProxyRequest {
  method: string;
  path: string;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  rawBody: string;
}

export interface PolicyAttestorEdgeProxyVerificationOptions {
  secret: string;
  allowedCertificateSha256: string;
  nowMs?: () => number;
}

export type PolicyAttestorEdgeProxyVerification =
  | { valid: true; certificateFingerprintSha256: string }
  | { valid: false; reason: string };

const EDGE_MODE = 'cloudflare-mtls-v1';
const EDGE_TIMESTAMP_DRIFT_SECONDS = 60;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getHeader(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string {
  const expected = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === expected) {
      const raw = Array.isArray(value) ? value[0] : value;
      return (raw || '').trim();
    }
  }
  return '';
}

function normalizeFingerprint(value: string): string {
  return value.replace(/:/g, '').trim().toLowerCase();
}

function safeHexEquals(expected: string, provided: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(expected) || !/^[0-9a-f]{64}$/i.test(provided)) return false;
  return timingSafeEqual(
    Buffer.from(expected, 'hex'),
    Buffer.from(provided.toLowerCase(), 'hex'),
  );
}

export function verifyPolicyAttestorEdgeProxyRequest(
  request: PolicyAttestorEdgeProxyRequest,
  options: PolicyAttestorEdgeProxyVerificationOptions,
): PolicyAttestorEdgeProxyVerification {
  const secret = options.secret.trim();
  if (secret.length < 32) return { valid: false, reason: 'EDGE_SECRET_INVALID' };
  if (request.method.toUpperCase() !== 'POST' || request.path !== '/v1/attest') {
    return { valid: false, reason: 'EDGE_ROUTE_INVALID' };
  }

  const mode = getHeader(request.headers, 'X-Wayones-Edge-Mode');
  const timestamp = getHeader(request.headers, 'X-Wayones-Edge-Timestamp');
  const requestId = getHeader(request.headers, 'X-Wayones-Edge-Request-Id');
  const fingerprint = normalizeFingerprint(getHeader(request.headers, 'X-Wayones-Edge-Cert-SHA256'));
  const signature = getHeader(request.headers, 'X-Wayones-Edge-Signature');
  const callerRequestId = getHeader(request.headers, 'X-Wayones-Attestor-Request-Id');
  const callerTimestamp = getHeader(request.headers, 'X-Wayones-Attestor-Timestamp');
  const callerSignature = getHeader(request.headers, 'X-Wayones-Attestor-Signature');

  if (
    mode !== EDGE_MODE ||
    !timestamp ||
    !requestId ||
    !fingerprint ||
    !signature ||
    !callerRequestId ||
    !callerTimestamp ||
    !callerSignature
  ) {
    return { valid: false, reason: 'EDGE_AUTH_HEADERS_MISSING' };
  }
  if (
    !/^[0-9]{10}$/.test(timestamp) ||
    !UUID_PATTERN.test(requestId) ||
    !UUID_PATTERN.test(callerRequestId) ||
    !/^[0-9]{10,12}$/.test(callerTimestamp) ||
    !/^[0-9a-f]{64}$/i.test(callerSignature)
  ) {
    return { valid: false, reason: 'EDGE_AUTH_ENVELOPE_INVALID' };
  }
  if (!/^[0-9a-f]{64}$/.test(fingerprint)) {
    return { valid: false, reason: 'EDGE_CERTIFICATE_FINGERPRINT_INVALID' };
  }

  const allowlist = options.allowedCertificateSha256
    .split(',')
    .map(normalizeFingerprint)
    .filter(Boolean);
  if (allowlist.length === 0 || allowlist.some((value) => !/^[0-9a-f]{64}$/.test(value))) {
    return { valid: false, reason: 'EDGE_CERTIFICATE_ALLOWLIST_INVALID' };
  }
  if (!allowlist.includes(fingerprint)) {
    return { valid: false, reason: 'EDGE_CERTIFICATE_NOT_ALLOWLISTED' };
  }

  const timestampSeconds = Number(timestamp);
  const nowSeconds = Math.floor((options.nowMs?.() ?? Date.now()) / 1000);
  if (
    !Number.isSafeInteger(timestampSeconds) ||
    String(timestampSeconds) !== timestamp ||
    Math.abs(nowSeconds - timestampSeconds) > EDGE_TIMESTAMP_DRIFT_SECONDS
  ) {
    return { valid: false, reason: 'EDGE_TIMESTAMP_OUT_OF_WINDOW' };
  }

  const expected = createHmac('sha256', secret)
    .update(
      `${timestamp}.${requestId}.${fingerprint}.POST./v1/attest.${callerRequestId}.${callerTimestamp}.${callerSignature}.${request.rawBody}`,
    )
    .digest('hex');
  if (!safeHexEquals(expected, signature)) {
    return { valid: false, reason: 'EDGE_SIGNATURE_INVALID' };
  }

  return { valid: true, certificateFingerprintSha256: fingerprint };
}

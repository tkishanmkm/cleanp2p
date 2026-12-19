const MAX_BODY_BYTES = 128 * 1024;
const EDGE_MODE = 'cloudflare-mtls-v1';

export interface PolicyAttestorEdgeWorkerEnv {
  ATTESTOR_ORIGIN: string;
  EDGE_ORIGIN_HMAC_SECRET: string;
  ALLOWED_CLIENT_CERT_SHA256: string;
}

interface CloudflareTlsClientAuth {
  certPresented?: string;
  certVerified?: string;
  certRevoked?: string;
  certFingerprintSHA256?: string;
}

interface CloudflareRequest extends Request {
  cf?: { tlsClientAuth?: CloudflareTlsClientAuth };
}

function jsonError(status: number, code: string): Response {
  return new Response(JSON.stringify({ error: code }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function normalizeFingerprint(value: string): string {
  return value.replace(/:/g, '').trim().toLowerCase();
}

function parseAllowedFingerprints(value: string): Set<string> {
  const parts = value.split(',').map(normalizeFingerprint).filter(Boolean);
  if (parts.length === 0 || parts.some((part) => !/^[0-9a-f]{64}$/.test(part))) return new Set();
  return new Set(parts);
}

function resolveOriginUrl(rawOrigin: string, path: '/healthz' | '/v1/attest'): URL | null {
  try {
    const origin = new URL(rawOrigin);
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash) return null;
    return new URL(path, origin);
  } catch {
    return null;
  }
}

async function signEdgeEnvelope(
  secret: string,
  timestamp: string,
  edgeRequestId: string,
  fingerprint: string,
  callerRequestId: string,
  callerTimestamp: string,
  callerSignature: string,
  body: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const message = `${timestamp}.${edgeRequestId}.${fingerprint}.POST./v1/attest.${callerRequestId}.${callerTimestamp}.${callerSignature}.${body}`;
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(mac), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function proxyRequest(
  request: Request,
  env: PolicyAttestorEdgeWorkerEnv,
  path: '/healthz' | '/v1/attest',
  fetcher: typeof fetch,
  envelope?: { fingerprint: string; body: string },
): Promise<Response> {
  const destination = resolveOriginUrl(env.ATTESTOR_ORIGIN, path);
  if (!destination) return jsonError(503, 'ATTESTOR_ORIGIN_CONFIGURATION_INVALID');

  const headers = new Headers({ Accept: 'application/json' });
  const init: RequestInit = { method: request.method, headers, redirect: 'manual' };
  if (path === '/v1/attest') {
    if (!envelope) return jsonError(401, 'CLIENT_CERTIFICATE_REQUIRED');
    headers.set('Content-Type', request.headers.get('content-type') || 'application/json');
    for (const name of [
      'x-wayones-attestor-request-id',
      'x-wayones-attestor-timestamp',
      'x-wayones-attestor-signature',
    ]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const callerRequestId = request.headers.get('x-wayones-attestor-request-id') || '';
    const callerTimestamp = request.headers.get('x-wayones-attestor-timestamp') || '';
    const callerSignature = request.headers.get('x-wayones-attestor-signature') || '';
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(callerRequestId) ||
      !/^[0-9]{10,12}$/.test(callerTimestamp) ||
      !/^[0-9a-f]{64}$/i.test(callerSignature)
    ) {
      return jsonError(401, 'CALLER_ATTESTOR_AUTH_HEADERS_INVALID');
    }
    const timestamp = String(Math.floor(Date.now() / 1000));
    const edgeRequestId = crypto.randomUUID();
    const signature = await signEdgeEnvelope(
      env.EDGE_ORIGIN_HMAC_SECRET,
      timestamp,
      edgeRequestId,
      envelope.fingerprint,
      callerRequestId,
      callerTimestamp,
      callerSignature,
      envelope.body,
    );
    headers.set('X-Wayones-Edge-Mode', EDGE_MODE);
    headers.set('X-Wayones-Edge-Timestamp', timestamp);
    headers.set('X-Wayones-Edge-Request-Id', edgeRequestId);
    headers.set('X-Wayones-Edge-Cert-SHA256', envelope.fingerprint);
    headers.set('X-Wayones-Edge-Signature', signature);
    init.body = envelope.body;
  }

  let response: Response;
  try {
    response = await fetcher(new Request(destination, init));
  } catch {
    return jsonError(502, 'ATTESTOR_ORIGIN_UNAVAILABLE');
  }
  if (response.status >= 300 && response.status < 400) {
    return jsonError(502, 'ATTESTOR_ORIGIN_REDIRECT_REJECTED');
  }
  const responseHeaders = new Headers({ 'Cache-Control': 'no-store' });
  const contentType = response.headers.get('content-type');
  if (contentType) responseHeaders.set('Content-Type', contentType);
  return new Response(response.body, { status: response.status, headers: responseHeaders });
}

export async function handlePolicyAttestorEdgeRequest(
  request: Request,
  env: PolicyAttestorEdgeWorkerEnv,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/healthz' && !url.search) {
    return proxyRequest(request, env, '/healthz', fetcher);
  }
  if (request.method !== 'POST' || url.pathname !== '/v1/attest' || url.search) {
    return jsonError(404, 'NOT_FOUND');
  }
  if (!env.EDGE_ORIGIN_HMAC_SECRET || env.EDGE_ORIGIN_HMAC_SECRET.length < 32) {
    return jsonError(503, 'EDGE_ORIGIN_AUTH_NOT_CONFIGURED');
  }
  const allowed = parseAllowedFingerprints(env.ALLOWED_CLIENT_CERT_SHA256 || '');
  if (allowed.size === 0) return jsonError(503, 'CLIENT_CERTIFICATE_ALLOWLIST_NOT_CONFIGURED');

  const tls = (request as CloudflareRequest).cf?.tlsClientAuth;
  if (!tls || tls.certPresented !== '1' || tls.certVerified !== 'SUCCESS' || tls.certRevoked !== '0') {
    return jsonError(401, 'CLIENT_CERTIFICATE_NOT_TRUSTED');
  }
  const fingerprint = normalizeFingerprint(tls.certFingerprintSHA256 || '');
  if (!/^[0-9a-f]{64}$/.test(fingerprint) || !allowed.has(fingerprint)) {
    return jsonError(403, 'CLIENT_CERTIFICATE_NOT_ALLOWLISTED');
  }

  const length = request.headers.get('content-length');
  if (length && (!/^[0-9]+$/.test(length) || Number(length) > MAX_BODY_BYTES)) {
    return jsonError(413, 'PAYLOAD_TOO_LARGE');
  }
  let bytes: ArrayBuffer;
  try {
    bytes = await request.arrayBuffer();
  } catch {
    return jsonError(400, 'REQUEST_BODY_INVALID');
  }
  if (bytes.byteLength > MAX_BODY_BYTES) return jsonError(413, 'PAYLOAD_TOO_LARGE');

  let body: string;
  try {
    body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return jsonError(400, 'REQUEST_BODY_INVALID_UTF8');
  }
  return proxyRequest(request, env, '/v1/attest', fetcher, { fingerprint, body });
}

export default {
  fetch(request: Request, env: PolicyAttestorEdgeWorkerEnv): Promise<Response> {
    return handlePolicyAttestorEdgeRequest(request, env);
  },
};

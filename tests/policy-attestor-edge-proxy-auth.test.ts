import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { verifyPolicyAttestorEdgeProxyRequest } from '../src/lib/custody/policy-attestor-edge-proxy-auth';

const secret = 'edge-proxy-test-secret-which-is-over-32-bytes';
const fingerprint = 'ab'.repeat(32);
const body = '{"requestId":"11111111-1111-4111-8111-111111111111"}';
const nowMs = 1_800_000_000_000;

function signedRequest(overrides: {
  timestamp?: string;
  requestId?: string;
  fingerprint?: string;
  body?: string;
  signature?: string;
  method?: string;
  path?: string;
} = {}) {
  const timestamp = overrides.timestamp ?? String(Math.floor(nowMs / 1000));
  const requestId = overrides.requestId ?? randomUUID();
  const cert = overrides.fingerprint ?? fingerprint;
  const rawBody = overrides.body ?? body;
  const callerRequestId = '11111111-1111-4111-8111-111111111111';
  const callerTimestamp = String(Math.floor(nowMs / 1000));
  const callerSignature = '22'.repeat(32);
  const expected = createHmac('sha256', secret)
    .update(
      `${timestamp}.${requestId}.${cert}.POST./v1/attest.${callerRequestId}.${callerTimestamp}.${callerSignature}.${rawBody}`,
    )
    .digest('hex');
  return {
    method: overrides.method ?? 'POST',
    path: overrides.path ?? '/v1/attest',
    headers: {
      'X-Wayones-Attestor-Request-Id': callerRequestId,
      'X-Wayones-Attestor-Timestamp': callerTimestamp,
      'X-Wayones-Attestor-Signature': callerSignature,
      'X-Wayones-Edge-Mode': 'cloudflare-mtls-v1',
      'X-Wayones-Edge-Timestamp': timestamp,
      'X-Wayones-Edge-Request-Id': requestId,
      'X-Wayones-Edge-Cert-SHA256': cert,
      'X-Wayones-Edge-Signature': overrides.signature ?? expected,
    },
    rawBody,
  };
}

const options = {
  secret,
  allowedCertificateSha256: fingerprint,
  nowMs: () => nowMs,
};

test('origin accepts a valid, recent edge-signed envelope for a pinned certificate', () => {
  const result = verifyPolicyAttestorEdgeProxyRequest(signedRequest(), options);
  assert.deepEqual(result, { valid: true, certificateFingerprintSha256: fingerprint });
});

test('origin rejects missing or wrong edge mode and malformed request IDs', () => {
  const missing = signedRequest();
  delete (missing.headers as Record<string, string>)['X-Wayones-Edge-Mode'];
  assert.equal(verifyPolicyAttestorEdgeProxyRequest(missing, options).valid, false);

  const badId = signedRequest({ requestId: 'not-a-uuid' });
  assert.equal(verifyPolicyAttestorEdgeProxyRequest(badId, options).valid, false);
});

test('origin rejects stale and future timestamps', () => {
  const old = signedRequest({ timestamp: String(Math.floor(nowMs / 1000) - 61) });
  const future = signedRequest({ timestamp: String(Math.floor(nowMs / 1000) + 61) });
  assert.equal(verifyPolicyAttestorEdgeProxyRequest(old, options).valid, false);
  assert.equal(verifyPolicyAttestorEdgeProxyRequest(future, options).valid, false);
});

test('origin rejects a certificate not included in its independent fingerprint allowlist', () => {
  const request = signedRequest({ fingerprint: 'cd'.repeat(32) });
  assert.equal(
    verifyPolicyAttestorEdgeProxyRequest(request, options).valid,
    false,
  );
});

test('origin rejects body, route, method, and HMAC tampering', () => {
  const valid = signedRequest();
  assert.equal(
    verifyPolicyAttestorEdgeProxyRequest({ ...valid, rawBody: valid.rawBody + ' ' }, options).valid,
    false,
  );
  assert.equal(
    verifyPolicyAttestorEdgeProxyRequest({
      ...valid,
      headers: { ...valid.headers, 'X-Wayones-Attestor-Request-Id': '22222222-2222-4222-8222-222222222222' },
    }, options).valid,
    false,
  );
  assert.equal(
    verifyPolicyAttestorEdgeProxyRequest({
      ...valid,
      headers: { ...valid.headers, 'X-Wayones-Attestor-Signature': '33'.repeat(32) },
    }, options).valid,
    false,
  );
  assert.equal(
    verifyPolicyAttestorEdgeProxyRequest({ ...valid, method: 'GET' }, options).valid,
    false,
  );
  assert.equal(
    verifyPolicyAttestorEdgeProxyRequest({ ...valid, path: '/v1/attest?x=1' }, options).valid,
    false,
  );
  const badSignature = signedRequest({ signature: '00'.repeat(32) });
  assert.equal(verifyPolicyAttestorEdgeProxyRequest(badSignature, options).valid, false);
});

test('origin fails closed for weak secrets, empty and malformed certificate allowlists', () => {
  const request = signedRequest();
  assert.equal(
    verifyPolicyAttestorEdgeProxyRequest(request, { ...options, secret: 'short' }).valid,
    false,
  );
  assert.equal(
    verifyPolicyAttestorEdgeProxyRequest(request, { ...options, allowedCertificateSha256: '' }).valid,
    false,
  );
  assert.equal(
    verifyPolicyAttestorEdgeProxyRequest(request, { ...options, allowedCertificateSha256: 'bad' }).valid,
    false,
  );
});

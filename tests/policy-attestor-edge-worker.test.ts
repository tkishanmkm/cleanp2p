import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handlePolicyAttestorEdgeRequest,
  type PolicyAttestorEdgeWorkerEnv,
} from '../services/policy-attestor-edge-worker/src/index';
import { verifyPolicyAttestorEdgeProxyRequest } from '../src/lib/custody/policy-attestor-edge-proxy-auth';

const fingerprint = 'ab'.repeat(32);
const secret = 'edge-proxy-test-secret-which-is-over-32-bytes';
const env: PolicyAttestorEdgeWorkerEnv = {
  ATTESTOR_ORIGIN: 'https://attestor-staging.example.workers.dev',
  EDGE_ORIGIN_HMAC_SECRET: secret,
  ALLOWED_CLIENT_CERT_SHA256: fingerprint,
};
const trustedTls = {
  certPresented: '1',
  certVerified: 'SUCCESS',
  certRevoked: '0',
  certFingerprintSHA256: fingerprint,
};

function requestWithTls(
  url = 'https://attestor.example.com/v1/attest',
  headers: Record<string, string> = {},
  tls: Record<string, string> | null = trustedTls,
): Request {
  const request = new Request(url, {
    method: url.endsWith('/healthz') ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Wayones-Attestor-Request-Id': '11111111-1111-4111-8111-111111111111',
      'X-Wayones-Attestor-Timestamp': String(Math.floor(Date.now() / 1000)),
      'X-Wayones-Attestor-Signature': '11'.repeat(32),
      ...headers,
    },
    body: url.endsWith('/healthz') ? undefined : '{"requestId":"11111111-1111-4111-8111-111111111111"}',
  });
  Object.defineProperty(request, 'cf', {
    configurable: true,
    value: tls ? { tlsClientAuth: tls } : {},
  });
  return request;
}

function fakeFetch(
  capture: { request?: Request },
  response: Response = new Response('{"ok":true}', {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  }),
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    capture.request = input instanceof Request ? input : new Request(input, init);
    return response;
  }) as typeof fetch;
}

test('edge proxy forwards only a verified and pinned Cloudflare mTLS client', async () => {
  const capture: { request?: Request } = {};
  const response = await handlePolicyAttestorEdgeRequest(
    requestWithTls(),
    env,
    fakeFetch(capture),
  );
  assert.equal(response.status, 200);
  const outbound = capture.request;
  if (!outbound) throw new Error('Expected an outbound origin request');
  assert.equal(outbound.url, 'https://attestor-staging.example.workers.dev/v1/attest');
  assert.equal(outbound.method, 'POST');
  assert.equal(await outbound.clone().text(), '{"requestId":"11111111-1111-4111-8111-111111111111"}');
  assert.equal(outbound.headers.get('x-wayones-edge-mode'), 'cloudflare-mtls-v1');
  assert.equal(outbound.headers.get('x-wayones-edge-cert-sha256'), fingerprint);
  assert.equal(outbound.headers.get('cache-control'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store');

  const verification = verifyPolicyAttestorEdgeProxyRequest({
    method: 'POST',
    path: '/v1/attest',
    headers: Object.fromEntries(outbound.headers.entries()),
    rawBody: await outbound.clone().text(),
  }, {
    secret,
    allowedCertificateSha256: fingerprint,
  });
  assert.deepEqual(verification, { valid: true, certificateFingerprintSha256: fingerprint });
});

test('edge proxy replaces attacker-supplied edge identity and signatures', async () => {
  const capture: { request?: Request } = {};
  const request = requestWithTls('https://attestor.example.com/v1/attest', {
    'X-Wayones-Edge-Mode': 'attacker-mode',
    'X-Wayones-Edge-Cert-SHA256': '00'.repeat(32),
    'X-Wayones-Edge-Signature': '00'.repeat(32),
    'X-Wayones-Edge-Timestamp': '1',
    'X-Wayones-Edge-Request-Id': 'spoofed',
  });
  const response = await handlePolicyAttestorEdgeRequest(request, env, fakeFetch(capture));
  assert.equal(response.status, 200);
  const outbound = capture.request;
  if (!outbound) throw new Error('Expected an outbound origin request');
  assert.equal(outbound.headers.get('x-wayones-edge-mode'), 'cloudflare-mtls-v1');
  assert.notEqual(outbound.headers.get('x-wayones-edge-signature'), '00'.repeat(32));
  assert.notEqual(outbound.headers.get('x-wayones-edge-request-id'), 'spoofed');
  assert.equal(outbound.headers.get('x-wayones-edge-cert-sha256'), fingerprint);
});

test('edge proxy rejects missing, invalid, and revoked client certificates before origin fetch', async () => {
  const badTls = [
    null,
    { ...trustedTls, certPresented: '0' },
    { ...trustedTls, certVerified: 'FAILED:untrusted issuer' },
    { ...trustedTls, certRevoked: '1' },
  ];
  for (const tls of badTls) {
    let fetchCalled = false;
    const response = await handlePolicyAttestorEdgeRequest(
      requestWithTls('https://attestor.example.com/v1/attest', {}, tls),
      env,
      (async () => {
        fetchCalled = true;
        return new Response('ok');
      }) as typeof fetch,
    );
    assert.equal(response.status, 401);
    assert.equal(fetchCalled, false);
  }
});

test('edge proxy rejects an unpinned certificate fingerprint', async () => {
  let fetchCalled = false;
  const request = requestWithTls('https://attestor.example.com/v1/attest', {}, {
    ...trustedTls,
    certFingerprintSHA256: 'cd'.repeat(32),
  });
  const response = await handlePolicyAttestorEdgeRequest(request, env, (async () => {
    fetchCalled = true;
    return new Response('ok');
  }) as typeof fetch);
  assert.equal(response.status, 403);
  assert.equal(fetchCalled, false);
});

test('edge proxy fails closed when origin secret or certificate allowlist is missing', async () => {
  const request = requestWithTls();
  const noSecret = await handlePolicyAttestorEdgeRequest(request, {
    ...env,
    EDGE_ORIGIN_HMAC_SECRET: '',
  }, fakeFetch({}));
  assert.equal(noSecret.status, 503);

  const noAllowlist = await handlePolicyAttestorEdgeRequest(request, {
    ...env,
    ALLOWED_CLIENT_CERT_SHA256: '',
  }, fakeFetch({}));
  assert.equal(noAllowlist.status, 503);
});

test('edge proxy rejects invalid HTTP origins and never follows redirects', async () => {
  const badOrigin = await handlePolicyAttestorEdgeRequest(requestWithTls(), {
    ...env,
    ATTESTOR_ORIGIN: 'http://attestor.example.com',
  }, fakeFetch({}));
  assert.equal(badOrigin.status, 503);

  const redirect = await handlePolicyAttestorEdgeRequest(
    requestWithTls(),
    env,
    fakeFetch({}, new Response(null, { status: 307, headers: { Location: 'https://elsewhere.invalid' } })),
  );
  assert.equal(redirect.status, 502);
});

test('edge proxy restricts path and method and refuses oversized request bodies', async () => {
  const wrongPath = await handlePolicyAttestorEdgeRequest(
    requestWithTls('https://attestor.example.com/other'),
    env,
    fakeFetch({}),
  );
  assert.equal(wrongPath.status, 404);

  const query = await handlePolicyAttestorEdgeRequest(
    requestWithTls('https://attestor.example.com/v1/attest?admin=true'),
    env,
    fakeFetch({}),
  );
  assert.equal(query.status, 404);

  const huge = new Request('https://attestor.example.com/v1/attest', {
    method: 'POST',
    body: 'x'.repeat(128 * 1024 + 1),
  });
  Object.defineProperty(huge, 'cf', { value: { tlsClientAuth: trustedTls } });
  const tooLarge = await handlePolicyAttestorEdgeRequest(huge, env, fakeFetch({}));
  assert.equal(tooLarge.status, 413);
});

test('health probe forwards without client certificate and does not manufacture edge identity', async () => {
  const capture: { request?: Request } = {};
  const response = await handlePolicyAttestorEdgeRequest(
    requestWithTls('https://attestor.example.com/healthz', {}, null),
    env,
    fakeFetch(capture),
  );
  assert.equal(response.status, 200);
  const outbound = capture.request;
  if (!outbound) throw new Error('Expected an outbound health probe request');
  assert.equal(outbound.method, 'GET');
  assert.equal(outbound.url, 'https://attestor-staging.example.workers.dev/healthz');
  assert.equal(outbound.headers.get('x-wayones-edge-mode'), null);
});

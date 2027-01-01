import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { RemotePolicyAttestorClient, resolvePolicyAttestorClient } from '../src/lib/custody/policy-attestor-client';

const common = {
  endpoint: 'https://attestor.internal.example',
  callerHmacSecret: 'policy-attestor-test-hmac-secret-32-bytes-minimum',
};
const noOpFetch: typeof fetch = async () => new Response(JSON.stringify({ authorization: { payload: {}, signatureHex: 'aa' } }), { status: 200 });

test('production attestor client refuses missing mTLS certificate, key, or server CA', () => {
  assert.throws(
    () => new RemotePolicyAttestorClient({ ...common, env: { NODE_ENV: 'production' } }),
    /CUSTODY_POLICY_ATTESTOR_MTLS_REQUIRED/,
  );
});

test('production attestor client refuses injected fetch even when TLS material is present', () => {
  assert.throws(
    () => new RemotePolicyAttestorClient({
      ...common, env: { NODE_ENV: 'production' },
      tlsClientCertPem: 'test-client-cert', tlsClientKeyPem: 'test-client-key', tlsServerCaPem: 'test-server-ca',
      fetchImpl: noOpFetch,
    }),
    /CUSTODY_POLICY_ATTESTOR_MTLS_CUSTOM_FETCH_FORBIDDEN/,
  );
});

test('attestor client rejects partial TLS material outside production', () => {
  assert.throws(
    () => new RemotePolicyAttestorClient({ ...common, env: { NODE_ENV: 'test' }, tlsClientCertPem: 'cert-only' }),
    /CUSTODY_POLICY_ATTESTOR_MTLS_CONFIGURATION_INCOMPLETE/,
  );
});

test('production attestor resolver refuses injected implementations', () => {
  const override = { attestIntent: async () => { throw new Error('SHOULD_NOT_BE_CALLED'); } };
  assert.throws(
    () => resolvePolicyAttestorClient({ NODE_ENV: 'production' }, override),
    /CUSTODY_POLICY_ATTESTOR_OVERRIDE_FORBIDDEN_IN_PRODUCTION/,
  );
});

test('non-production attestor client retains explicit injectable transport for deterministic tests', async () => {
  let called = false;
  const fetchImpl: typeof fetch = async (_input, init) => {
    called = true;
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    assert.ok(init?.signal instanceof AbortSignal);
    assert.ok(new Headers(init?.headers).get('X-Wayones-Attestor-Signature'));
    return new Response(JSON.stringify({ authorization: { payload: {}, signatureHex: 'aa' } }), { status: 200 });
  };
  const client = new RemotePolicyAttestorClient({ ...common, env: { NODE_ENV: 'test' }, fetchImpl });
  const result = await client.attestIntent({
    intent: {} as never,
    intentDigest: 'ab'.repeat(32),
    keyId: 'custody-test-key',
  });
  assert.equal(called, true);
  assert.equal(result.signatureHex, 'aa');
});
test('attestor client bounds remote response size before parsing JSON', async () => {
  const fetchImpl: typeof fetch = async () => new Response(
    JSON.stringify({ authorization: { payload: {}, signatureHex: 'aa' }, padding: 'x'.repeat(140_000) }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
  const client = new RemotePolicyAttestorClient({ ...common, env: { NODE_ENV: 'test' }, fetchImpl });
  await assert.rejects(
    () => client.attestIntent({
      intent: {} as never,
      intentDigest: 'ab'.repeat(32),
      keyId: 'custody-test-key',
    }),
    /response exceeds the configured size limit/i,
  );
});

test('attestor client does not echo arbitrary provider error details', async () => {
  const fetchImpl: typeof fetch = async () => new Response(
    JSON.stringify({ error: 'database password=do-not-log; internal stack trace' }),
    { status: 503, headers: { 'Content-Type': 'application/json' } },
  );
  const client = new RemotePolicyAttestorClient({ ...common, env: { NODE_ENV: 'test' }, fetchImpl });
  await assert.rejects(
    () => client.attestIntent({
      intent: {} as never,
      intentDigest: 'ab'.repeat(32),
      keyId: 'custody-test-key',
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /CUSTODY_POLICY_ATTESTATION_FAILED: HTTP_503/);
      assert.doesNotMatch(error.message, /password|stack trace/);
      return true;
    },
  );
});

test('attestor client rejects PEM file paths outside the configured secret root', () => {
  const outsidePath = resolve(process.cwd(), '..', 'wayones-outside-secret.pem');
  assert.throws(
    () => resolvePolicyAttestorClient({
      NODE_ENV: 'test',
      CUSTODY_POLICY_ATTESTOR_ENDPOINT: common.endpoint,
      CUSTODY_POLICY_ATTESTOR_HMAC_SECRET: common.callerHmacSecret,
      CUSTODY_POLICY_ATTESTOR_SECRET_DIR: process.cwd(),
      CUSTODY_POLICY_ATTESTOR_CLIENT_CERT_PEM_FILE: outsidePath,
    }),
    /CUSTODY_POLICY_ATTESTOR_SECRET_FILE_OUTSIDE_ROOT/,
  );
});

test('attestor client rejects relative PEM file paths', () => {
  assert.throws(
    () => resolvePolicyAttestorClient({
      NODE_ENV: 'test',
      CUSTODY_POLICY_ATTESTOR_ENDPOINT: common.endpoint,
      CUSTODY_POLICY_ATTESTOR_HMAC_SECRET: common.callerHmacSecret,
      CUSTODY_POLICY_ATTESTOR_SECRET_DIR: process.cwd(),
      CUSTODY_POLICY_ATTESTOR_CLIENT_CERT_PEM_FILE: 'relative/client-cert.pem',
    }),
    /CUSTODY_POLICY_ATTESTOR_SECRET_FILE_INVALID/,
  );
});

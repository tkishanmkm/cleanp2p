import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertPolicyAttestorTransportCompatible,
  resolvePolicyAttestorAuthMode,
  resolvePolicyAttestorListenConfig,
  shouldRequirePolicyAttestorMtls,
} from '../src/lib/custody/policy-attestor-deployment';

test('attestor binds to loopback and its default port in local development', () => {
  assert.deepEqual(resolvePolicyAttestorListenConfig({}), {
    host: '127.0.0.1',
    port: 9455,
  });
});

test('attestor uses Render PORT and binds to all interfaces when hosted', () => {
  assert.deepEqual(resolvePolicyAttestorListenConfig({ PORT: '10000' }), {
    host: '0.0.0.0',
    port: 10000,
  });
});

test('attestor honours an explicit host and port override', () => {
  assert.deepEqual(resolvePolicyAttestorListenConfig({
    PORT: '10000',
    CUSTODY_POLICY_ATTESTOR_HOST: '10.0.0.5',
    CUSTODY_POLICY_ATTESTOR_PORT: '9456',
  }), {
    host: '10.0.0.5',
    port: 9456,
  });
});

test('attestor rejects malformed and out-of-range ports', () => {
  for (const value of ['abc', '1000x', '0', '65536', '-1', '1.5', '']) {
    if (value === '') {
      assert.equal(resolvePolicyAttestorListenConfig({}).port, 9455);
      continue;
    }
    assert.throws(
      () => resolvePolicyAttestorListenConfig({ CUSTODY_POLICY_ATTESTOR_PORT: value }),
      /POLICY_ATTESTOR_PORT_INVALID/,
      `Expected invalid port ${JSON.stringify(value)} to be rejected`,
    );
  }
});

test('production attestor defaults to native mTLS when edge proxy mode is absent', () => {
  assert.equal(resolvePolicyAttestorAuthMode({ NODE_ENV: 'production' }, false), 'native-mtls');
});

test('Cloudflare edge proxy mode requires a strong secret and pinned SHA-256 certificate fingerprint', () => {
  const base = {
    CUSTODY_POLICY_ATTESTOR_EDGE_PROXY_MODE: 'cloudflare-mtls-v1',
    CUSTODY_POLICY_ATTESTOR_EDGE_PROXY_HMAC_SECRET: 'edge-proxy-secret-that-is-at-least-32-bytes',
    CUSTODY_POLICY_ATTESTOR_EDGE_ALLOWED_CERT_SHA256: 'ab'.repeat(32),
  };
  assert.equal(resolvePolicyAttestorAuthMode(base, false), 'cloudflare-mtls-edge-proxy');
  assert.throws(
    () => resolvePolicyAttestorAuthMode({ ...base, CUSTODY_POLICY_ATTESTOR_EDGE_PROXY_HMAC_SECRET: 'short' }, false),
    /POLICY_ATTESTOR_EDGE_PROXY_SECRET_REQUIRED/,
  );
  assert.throws(
    () => resolvePolicyAttestorAuthMode({ ...base, CUSTODY_POLICY_ATTESTOR_EDGE_ALLOWED_CERT_SHA256: 'bad' }, false),
    /POLICY_ATTESTOR_EDGE_CERTIFICATE_ALLOWLIST_REQUIRED/,
  );
  assert.throws(
    () => resolvePolicyAttestorAuthMode({ ...base, CUSTODY_POLICY_ATTESTOR_EDGE_PROXY_MODE: 'unknown' }, false),
    /POLICY_ATTESTOR_AUTH_MODE_INVALID/,
  );
  assert.throws(
    () => resolvePolicyAttestorAuthMode(base, true),
    /POLICY_ATTESTOR_EDGE_PROXY_NATIVE_TLS_CONFLICT/,
  );
});

test('attestor refuses to terminate mTLS behind Render edge TLS termination', () => {
  assert.throws(
    () => assertPolicyAttestorTransportCompatible({ RENDER: 'true' }, true),
    /POLICY_ATTESTOR_RENDER_TLS_TERMINATION_INCOMPATIBLE/,
  );
  assert.doesNotThrow(() => assertPolicyAttestorTransportCompatible({ RENDER: 'true' }, false));
  assert.doesNotThrow(() => assertPolicyAttestorTransportCompatible({}, true));
});

test('only the GET health probe bypasses policy-attestor mTLS', () => {
  assert.equal(shouldRequirePolicyAttestorMtls('GET', '/healthz', true, true, true), false);
  assert.equal(shouldRequirePolicyAttestorMtls('GET', '/healthz?check=render', true, true, true), false);
  assert.equal(shouldRequirePolicyAttestorMtls('POST', '/healthz', true, true, true), true);
  assert.equal(shouldRequirePolicyAttestorMtls('GET', '/healthz/', true, true, true), true);
  assert.equal(shouldRequirePolicyAttestorMtls('GET', '/metrics', true, true, true), true);
  assert.equal(shouldRequirePolicyAttestorMtls('POST', '/v1/attest', true, true, true), true);
});

test('staging attestation requires mTLS whenever both CA and SAN allowlist are configured', () => {
  assert.equal(shouldRequirePolicyAttestorMtls('POST', '/v1/attest', false, true, true), true);
  assert.equal(shouldRequirePolicyAttestorMtls('POST', '/v1/attest', false, true, false), false);
  assert.equal(shouldRequirePolicyAttestorMtls('POST', '/v1/attest', false, false, true), false);
  assert.equal(shouldRequirePolicyAttestorMtls('POST', '/v1/attest', false, false, false), false);
});

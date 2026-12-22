import assert from 'node:assert/strict';
import test from 'node:test';
import { assertNonExportableSignerAvailable } from '@/lib/custody/non-exportable-signer';

const validConfig = {
  NODE_ENV: 'test',
  CUSTODY_SIGNER_ENDPOINT: 'https://signer.example.invalid/v1/sign',
  CUSTODY_SIGNER_HMAC_SECRET: 's'.repeat(64),
  CUSTODY_SIGNER_KEY_ID: 'custody-primary',
} as const;

test('remote signer preflight rejects HTTP endpoints before a worker reserves chain resources', () => {
  assert.throws(
    () => assertNonExportableSignerAvailable({ ...validConfig, CUSTODY_SIGNER_ENDPOINT: 'http://signer.example.invalid/sign' }),
    /CUSTODY_SIGNER_ENDPOINT_MUST_BE_HTTPS/,
  );
});

test('remote signer preflight rejects malformed endpoints and weak HMAC secrets', () => {
  assert.throws(
    () => assertNonExportableSignerAvailable({ ...validConfig, CUSTODY_SIGNER_ENDPOINT: 'not-a-url' }),
    /CUSTODY_SIGNER_ENDPOINT_INVALID/,
  );
  assert.throws(
    () => assertNonExportableSignerAvailable({ ...validConfig, CUSTODY_SIGNER_HMAC_SECRET: 'too-short' }),
    /CUSTODY_SIGNER_HMAC_SECRET_TOO_WEAK/,
  );
});

test('valid remote signer transport configuration passes non-production preflight', () => {
  assert.doesNotThrow(() => assertNonExportableSignerAvailable(validConfig));
});

test('production signer capability remains source-gated even with complete transport configuration', () => {
  assert.throws(
    () => assertNonExportableSignerAvailable({ ...validConfig, NODE_ENV: 'production' }),
    /CUSTODY_SIGNER_NOT_PROVISIONED/,
  );
});

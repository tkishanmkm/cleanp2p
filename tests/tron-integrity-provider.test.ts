import assert from 'node:assert/strict';
import test from 'node:test';

import { buildTronIntegrityRequestHeaders } from '../src/lib/blockchain/tron-integrity';

const apiKeyFixture = 'test-only-trongrid-key-not-a-real-credential';

test('TronGrid key is attached to the configured primary HTTPS origin', () => {
  assert.deepEqual(
    buildTronIntegrityRequestHeaders(
      'https://api.trongrid.io',
      'https://api.trongrid.io/',
      apiKeyFixture
    ),
    {
      'Content-Type': 'application/json',
      'TRON-PRO-API-KEY': apiKeyFixture,
    }
  );
});

test('TronGrid key is never forwarded to an independent PublicNode backup', () => {
  assert.deepEqual(
    buildTronIntegrityRequestHeaders(
      'https://tron-solidity-rpc.publicnode.com',
      'https://api.trongrid.io',
      apiKeyFixture
    ),
    { 'Content-Type': 'application/json' }
  );
});

test('same-origin path differences do not prevent primary authentication', () => {
  assert.equal(
    buildTronIntegrityRequestHeaders(
      'https://api.trongrid.io/custom/path',
      'https://api.trongrid.io',
      apiKeyFixture
    )['TRON-PRO-API-KEY'],
    apiKeyFixture
  );
});

test('credentials are not attached to HTTP or invalid provider URLs', () => {
  assert.equal(
    buildTronIntegrityRequestHeaders(
      'http://api.trongrid.io',
      'https://api.trongrid.io',
      apiKeyFixture
    )['TRON-PRO-API-KEY'],
    undefined
  );
  assert.equal(
    buildTronIntegrityRequestHeaders(
      'not-a-url',
      'https://api.trongrid.io',
      apiKeyFixture
    )['TRON-PRO-API-KEY'],
    undefined
  );
});

test('a non-TronGrid primary never receives the TronGrid API key', () => {
  assert.deepEqual(
    buildTronIntegrityRequestHeaders(
      'https://rpc.other-provider.example',
      'https://rpc.other-provider.example',
      apiKeyFixture
    ),
    { 'Content-Type': 'application/json' }
  );
});

test('keyless providers receive only the JSON content type header', () => {
  assert.deepEqual(
    buildTronIntegrityRequestHeaders(
      'https://tron-solidity-rpc.publicnode.com',
      'https://api.trongrid.io',
      undefined
    ),
    { 'Content-Type': 'application/json' }
  );
});

test('integrity worker scopes the key and rejects redirects for provider checks', async () => {
  const { readFileSync } = await import('node:fs');
  const worker = readFileSync('src/jobs/depositIntegrityWorker.ts', 'utf8');
  assert.match(worker, /getConfiguredTronApiKey\(\)/);
  assert.match(worker, /buildTronIntegrityRequestHeaders\(host, primary, tronApiKey\)/);
  assert.match(worker, /redirect:\s*'error'/);
});

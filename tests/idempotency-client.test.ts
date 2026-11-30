import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearSessionIdempotencyKey,
  getOrCreateSessionIdempotencyKey,
} from '../src/lib/idempotency-client';

function installSessionStorage() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  } as Storage;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { sessionStorage: storage },
  });
  return { values };
}

test('same financial intent reuses the persisted key after an ambiguous retry', async () => {
  const { values } = installSessionStorage();
  const fingerprint = JSON.stringify(['user-a', '@recipient', 'USDT', '1.25000000']);
  const first = await getOrCreateSessionIdempotencyKey('pax:idem:v1:transfer', fingerprint);
  const retry = await getOrCreateSessionIdempotencyKey('pax:idem:v1:transfer', fingerprint);
  assert.equal(retry, first);
  assert.equal(values.size, 1);
});

test('changed recipient, amount, asset or operation rotates the key', async () => {
  installSessionStorage();
  const first = await getOrCreateSessionIdempotencyKey(
    'pax:idem:v1:transfer',
    JSON.stringify(['user-a', 'alice', 'USDT', '1.25']),
  );
  const recipientChanged = await getOrCreateSessionIdempotencyKey(
    'pax:idem:v1:transfer',
    JSON.stringify(['user-a', 'bob', 'USDT', '1.25']),
  );
  assert.notEqual(recipientChanged, first);

  const amountChanged = await getOrCreateSessionIdempotencyKey(
    'pax:idem:v1:transfer',
    JSON.stringify(['user-a', 'bob', 'USDT', '1.26']),
  );
  assert.notEqual(amountChanged, recipientChanged);

  const assetChanged = await getOrCreateSessionIdempotencyKey(
    'pax:idem:v1:transfer',
    JSON.stringify(['user-a', 'bob', 'BTC', '1.26']),
  );
  assert.notEqual(assetChanged, amountChanged);

  const operationChanged = await getOrCreateSessionIdempotencyKey(
    'pax:idem:v1:p2p-trade',
    JSON.stringify(['user-a', 'bob', 'BTC', '1.26']),
  );
  assert.notEqual(operationChanged, assetChanged);
});

test('session storage contains a digest, not the raw recipient fingerprint', async () => {
  const { values } = installSessionStorage();
  const fingerprint = JSON.stringify(['sensitive-user-id', 'alice@example.invalid', 'USDT', '25.50']);
  await getOrCreateSessionIdempotencyKey('pax:idem:v1:transfer', fingerprint);

  const stored = Array.from(values.values()).join('');
  assert.equal(stored.includes('alice@example.invalid'), false);
  assert.equal(stored.includes('sensitive-user-id'), false);
  assert.match(stored, /"fingerprintHash":"[a-f0-9]{64}"/);
  assert.match(stored, /"key":"[A-Za-z0-9._:-]{16,128}"/);
});

test('clearing an old successful request cannot erase a newer changed-intent key', async () => {
  installSessionStorage();
  const first = await getOrCreateSessionIdempotencyKey(
    'pax:idem:v1:transfer',
    JSON.stringify(['user-a', 'alice', 'USDT', '1']),
  );
  const second = await getOrCreateSessionIdempotencyKey(
    'pax:idem:v1:transfer',
    JSON.stringify(['user-a', 'bob', 'USDT', '1']),
  );

  clearSessionIdempotencyKey('pax:idem:v1:transfer', first);
  const retrySecond = await getOrCreateSessionIdempotencyKey(
    'pax:idem:v1:transfer',
    JSON.stringify(['user-a', 'bob', 'USDT', '1']),
  );
  assert.equal(retrySecond, second);
});

test('invalid namespaces and unavailable session storage fail closed', async () => {
  installSessionStorage();
  await assert.rejects(
    () => getOrCreateSessionIdempotencyKey('pax-transfer', 'request'),
    /Invalid idempotency storage namespace/,
  );

  delete (globalThis as { window?: unknown }).window;
  await assert.rejects(
    () => getOrCreateSessionIdempotencyKey('pax:idem:v1:transfer', 'request'),
    /retry-key storage is unavailable/,
  );
});

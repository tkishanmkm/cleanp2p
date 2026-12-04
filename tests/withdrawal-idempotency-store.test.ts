import assert from 'node:assert/strict';
import test from 'node:test';
import { clearPendingWithdrawalKey, getOrCreatePendingWithdrawalKey } from '../src/lib/withdrawal-idempotency-store';

class MemoryStorage {
  private values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
  keys() { return [...this.values.keys()]; }
}

function installBrowserStorage(options: { webLocks?: boolean } = {}) {
  const storage = new MemoryStorage();
  const lockQueues = new Map<string, Promise<void>>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: storage },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: options.webLocks === false
      ? {}
      : {
          locks: {
            request: async (name: string, callback: () => unknown) => {
              const previous = lockQueues.get(name) ?? Promise.resolve();
              let release!: () => void;
              const gate = new Promise<void>((resolve) => { release = resolve; });
              const queued = previous.then(() => gate);
              lockQueues.set(name, queued);
              await previous;
              try {
                return await callback();
              } finally {
                release();
                if (lockQueues.get(name) === queued) lockQueues.delete(name);
              }
            },
          },
        },
  });
  return storage;
}

test('same user and intent reuse the same persisted key across helper calls', async () => {
  installBrowserStorage();
  const first = await getOrCreatePendingWithdrawalKey('user-a', 'intent-a');
  const second = await getOrCreatePendingWithdrawalKey('user-a', 'intent-a');
  assert.equal(first, second);
});

test('concurrent same-user same-intent calls serialize to one shared retry key', async () => {
  installBrowserStorage();
  const [first, second, third] = await Promise.all([
    getOrCreatePendingWithdrawalKey('user-a', 'intent-a'),
    getOrCreatePendingWithdrawalKey('user-a', 'intent-a'),
    getOrCreatePendingWithdrawalKey('user-a', 'intent-a'),
  ]);
  assert.equal(first, second);
  assert.equal(second, third);
});

test('different users or changed intent get different keys', async () => {
  installBrowserStorage();
  const first = await getOrCreatePendingWithdrawalKey('user-a', 'intent-a');
  const otherUser = await getOrCreatePendingWithdrawalKey('user-b', 'intent-a');
  const changedIntent = await getOrCreatePendingWithdrawalKey('user-a', 'intent-b');
  assert.notEqual(first, otherUser);
  assert.notEqual(first, changedIntent);
});

test('storage key does not contain the raw intent or user identifier', async () => {
  const storage = installBrowserStorage();
  await getOrCreatePendingWithdrawalKey('private-user-id', 'sensitive-destination-and-amount');
  const keys = storage.keys();
  assert.equal(keys.length, 1);
  assert.doesNotMatch(keys[0], /private-user-id|sensitive-destination-and-amount/);
});

test('clear removes only the matching expected key', async () => {
  installBrowserStorage();
  const first = await getOrCreatePendingWithdrawalKey('user-a', 'intent-a');
  await clearPendingWithdrawalKey('user-a', 'intent-a', 'different-key-value');
  assert.equal(await getOrCreatePendingWithdrawalKey('user-a', 'intent-a'), first);
  await clearPendingWithdrawalKey('user-a', 'intent-a', first);
  assert.notEqual(await getOrCreatePendingWithdrawalKey('user-a', 'intent-a'), first);
});

test('missing Web Locks fails closed instead of creating a racy cross-tab retry key', async () => {
  installBrowserStorage({ webLocks: false });
  await assert.rejects(
    getOrCreatePendingWithdrawalKey('user-a', 'intent-a'),
    /cannot be safely coordinated across tabs.*No withdrawal was submitted/i,
  );
});

test('missing browser storage fails closed instead of generating an unpersisted key', async () => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: undefined });
  await assert.rejects(
    getOrCreatePendingWithdrawalKey('user-a', 'intent-a'),
    /unavailable outside the browser/,
  );
});

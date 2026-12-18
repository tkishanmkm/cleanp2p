import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const dedicated = [
  ['src/app/api/workers/withdrawals/route.ts', 'WITHDRAWAL_WORKER_SECRET'],
  ['src/app/api/workers/withdrawal-worker/route.ts', 'WITHDRAWAL_WORKER_SECRET'],
  ['src/app/api/cron/withdrawals/dispatch/route.ts', 'WITHDRAWAL_WORKER_SECRET'],
  ['src/app/api/internal/withdrawals/process/route.ts', 'WITHDRAWAL_WORKER_SECRET'],
  ['src/app/api/cron/sweeper/route.ts', 'DEPOSIT_SWEEPER_CRON_SECRET'],
  ['src/app/api/workers/deposit-sweep/route.ts', 'DEPOSIT_SWEEPER_CRON_SECRET'],
  ['src/app/api/cron/expire-trades/route.ts', 'WAYONES_P2P_EXPIRY_WORKER_SECRET'],
  ['src/app/api/cron/indexer/route.ts', 'DEPOSIT_WORKER_SECRET'],
  ['src/app/api/cron/update-prices/route.ts', 'MARKET_PRICE_CRON_SECRET'],
  ['src/app/api/cron/reconcile/route.ts', 'LEDGER_RECONCILIATION_SECRET'],
];

test('financial and market worker endpoints use only their dedicated secret domain', () => {
  for (const [path, secret] of dedicated) {
    const source = read(path);
    assert.match(source, /verifyWorkerAuth/, path + ': shared credential validator is missing');
    assert.ok(source.includes('process.env.' + secret), path + ': dedicated secret is missing');
    const secretArray = source.match(/allowedSecrets:\s*\[([\s\S]*?)\]/);
    assert.ok(secretArray, path + ': allowlist missing');
    assert.ok(secretArray[1].includes('process.env.' + secret), path + ': dedicated secret is missing');
    assert.doesNotMatch(secretArray[1], /process\.env\.WORKER_SECRET|process\.env\.CRON_SECRET(?:\]|,)/, path + ': generic cross-domain fallback remains');
    assert.doesNotMatch(source, /checkQueryParam:\s*true/, path + ': URL query secret acceptance is forbidden');
  }
});

test('sweeper no longer refreshes market rates under the sweep credential', () => {
  const sweeper = read('src/app/api/cron/sweeper/route.ts');
  const priceRoute = read('src/app/api/cron/update-prices/route.ts');
  assert.doesNotMatch(sweeper, /runMarketPriceUpdate/);
  assert.match(priceRoute, /MARKET_PRICE_CRON_SECRET/);
  assert.match(sweeper, /DEPOSIT_SWEEPER_CRON_SECRET/);
});

test('worker authenticator hashes both strings before fixed-size constant-time comparison', () => {
  const auth = read('src/lib/security/worker-auth.ts');
  assert.match(auth, /crypto\.createHash\('sha256'\)/);
  assert.match(auth, /crypto\.timingSafeEqual\(digestA, digestB\)/);
  assert.match(auth, /byteLength <= 4096/);
  assert.match(auth, /Buffer\.byteLength\(token, 'utf8'\) <= 4096/);
  assert.doesNotMatch(auth, /if \(bufA\.length !== bufB\.length\) return false/);
});

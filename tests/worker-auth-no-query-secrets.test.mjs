import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const protectedRoutes = [
  'src/app/api/workers/withdrawals/route.ts',
  'src/app/api/workers/deposit-sweep/route.ts',
  'src/app/api/cron/update-prices/route.ts',
  'src/app/api/cron/sweeper/route.ts',
  'src/app/api/cron/reconcile/route.ts',
  'src/app/api/cron/indexer/route.ts',
  'src/app/api/cron/expire-trades/route.ts',
];

test('first-party worker and cron endpoints never accept secrets from query strings', () => {
  for (const path of protectedRoutes) {
    const source = readFileSync(path, 'utf8');
    assert.match(source, /verifyWorkerAuth/, path + ' must use the shared fail-closed authenticator');
    assert.doesNotMatch(source, /checkQueryParam:\s*true/, path + ' must not accept URL query credentials');
  }
});

test('deposit confirmation dispatch is POST-only and validates its dedicated database-backed token', () => {
  const route = readFileSync('src/app/api/workers/confirmations/route.ts', 'utf8');
  assert.match(route, /x-wayones-deposit-confirmation-timestamp/);
  assert.match(route, /x-wayones-deposit-confirmation-request-id/);
  assert.match(route, /x-wayones-deposit-confirmation-signature/);
  assert.match(route, /verify_deposit_confirmation_worker_signature/);
  assert.match(route, /export async function GET\(\)[\s\S]*?status:\s*405/);
  assert.match(route, /export async function POST\(req: NextRequest\)[\s\S]*?isAuthorized\(req\)/);
  assert.doesNotMatch(route, /CRON_SECRET|DEPOSIT_WORKER_SECRET|verifyWorkerAuth|checkQueryParam|x-wayones-deposit-confirmation-token/);
  assert.doesNotMatch(route, /details:\s*result\.details/);
});

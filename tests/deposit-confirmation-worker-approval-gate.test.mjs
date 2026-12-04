import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const route = readFileSync('src/app/api/workers/confirmations/route.ts', 'utf8');
const worker = readFileSync('src/jobs/confirmationsWorker.ts', 'utf8');
const migration = readFileSync(
  'supabase/migrations/20261204180000_secure_deposit_confirmation_worker_dispatch.sql',
  'utf8',
);

test('HTTP route requires both deposit-confirmation approval flags before worker execution', () => {
  assert.match(route, /resolveWorkerFeatureFlags\(process\.env\)\.depositConfirmations/);
  assert.match(route, /DEPOSIT_CONFIRMATIONS_DISABLED/);
  assert.match(route, /status:\s*423/);
  assert.ok(
    route.indexOf('resolveWorkerFeatureFlags(process.env).depositConfirmations') <
    route.indexOf('await runConfirmationsWorker()'),
  );
});

test('confirmation worker independently fails closed before claiming deposits', () => {
  assert.match(worker, /resolveWorkerFeatureFlags\(process\.env\)\.depositConfirmations/);
  const approval = worker.indexOf('resolveWorkerFeatureFlags(process.env).depositConfirmations');
  const claim = worker.indexOf("'claim_pending_deposit_confirmations'");
  assert.ok(approval >= 0 && claim > approval);
  assert.match(worker.slice(approval, claim), /result\.failedCount = 1/);
});

test('Supabase Cron schedule is provisioned inactive and cannot auto-enable credits', () => {
  assert.match(migration, /active := FALSE/);
  assert.doesNotMatch(migration, /active := TRUE/);
});

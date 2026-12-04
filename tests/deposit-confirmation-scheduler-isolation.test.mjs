import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const runner = readFileSync('supabase/functions/wallet-cron-runner/index.ts', 'utf8');
const readonlySchedule = readFileSync('supabase/migrations/20261129195851_wayones_wallet_readonly_reconciliation_cron.sql', 'utf8');
const confirmationMigration = readFileSync('supabase/migrations/20261204180000_secure_deposit_confirmation_worker_dispatch.sql', 'utf8');
const confirmationRoute = readFileSync('src/app/api/workers/confirmations/route.ts', 'utf8');
const design = readFileSync('docs/deposit-confirmation-scheduler-isolation-design.md', 'utf8');
test('read-only wallet runner remains allowlisted and isolated from balance-credit dispatch', () => {
  assert.match(runner, /const ALLOWED_TASK = "read_only_reconciliation"/);
  assert.match(runner, /body\.task !== ALLOWED_TASK/);
  assert.doesNotMatch(runner, /runConfirmationsWorker|deposit_confirmation_worker_token/);
  assert.match(readonlySchedule, /wayones-wallet-readonly-reconciliation/);
  assert.match(readonlySchedule, /'read_only_reconciliation'/);
  assert.doesNotMatch(readonlySchedule, /wayones-deposit-confirmation-worker|api\/workers\/confirmations/);
});
test('confirmation Cron migration uses isolated Vault HMAC credentials and remains inactive', () => {
  assert.match(confirmationMigration, /wayones_deposit_confirmation_worker_token/);
  assert.match(confirmationMigration, /wayones_app_base_url/);
  assert.match(confirmationMigration, /extensions\.hmac\([\s\S]*?'sha256'/);
  assert.match(confirmationMigration, /x-wayones-deposit-confirmation-signature/);
  assert.match(confirmationMigration, /timeout_milliseconds := 55000/);
  assert.match(confirmationMigration, /wayones-deposit-confirmation-worker/);
  assert.match(confirmationMigration, /active := FALSE/);
});
test('confirmation route is signed POST-only and remains separately approval-gated', () => {
  const getHandler = routeBlock(confirmationRoute, 'GET');
  const postHandler = routeBlock(confirmationRoute, 'POST');
  assert.match(getHandler, /status:\s*405/);
  assert.doesNotMatch(getHandler, /runConfirmationsWorker/);
  assert.ok(postHandler.indexOf('await isAuthorized(req)') < postHandler.indexOf('resolveWorkerFeatureFlags(process.env).depositConfirmations'));
  assert.ok(postHandler.indexOf('resolveWorkerFeatureFlags(process.env).depositConfirmations') < postHandler.indexOf('runConfirmationsWorker()'));
});
test('design records the HMAC, replay, timeout, inactive-state, and isolated rollback contract', () => {
  assert.match(design, /wayones-deposit-confirmation-worker/);
  assert.match(design, /wayones_deposit_confirmation_worker_token/);
  assert.match(design, /HMAC-SHA256/);
  assert.match(design, /120-second/);
  assert.match(design, /consumes each request ID once/);
  assert.match(design, /55 seconds/);
  assert.match(design, /active = FALSE/);
  assert.match(design, /Deactivate or unschedule only/);
});
function routeBlock(source, method) {
  const start = source.indexOf(`export async function ${method}(`);
  assert.ok(start >= 0, `${method} handler must exist`);
  const next = source.indexOf('export async function ', start + 1);
  return source.slice(start, next < 0 ? source.length : next);
}
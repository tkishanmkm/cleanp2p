import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261204180000_secure_deposit_confirmation_worker_dispatch.sql',
  'utf8',
);

test('confirmation worker uses a dedicated Vault HMAC key and stores only its digest', () => {
  assert.match(migration, /wayones_deposit_confirmation_worker_token/);
  assert.match(migration, /extensions\.gen_random_bytes\(32\)/);
  assert.match(migration, /extensions\.digest\(pg_catalog\.convert_to\(v_token, 'UTF8'\), 'sha256'\)/);
  assert.match(migration, /token_hash BYTEA/);
  assert.match(migration, /extensions\.hmac/);
  assert.match(migration, /deposit_confirmation_worker_requests/);
  assert.match(migration, /ON CONFLICT \(request_id\) DO NOTHING/);
  assert.match(migration, /INTERVAL '1 day'/);
  assert.match(migration, /> 120/);
  assert.match(migration, /verify_deposit_confirmation_worker_signature/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.verify_deposit_confirmation_worker_signature/);
  assert.match(migration, /TO service_role, postgres/);
});

test('Supabase Cron sends a one-time HMAC signature, not the raw Vault credential', () => {
  assert.match(migration, /wayones_app_base_url/);
  assert.match(migration, /wayones-deposit-confirmation-worker/);
  assert.match(migration, /'\* \* \* \* \*'/);
  assert.match(migration, /net\.http_post/);
  assert.match(migration, /x-wayones-deposit-confirmation-timestamp/);
  assert.match(migration, /x-wayones-deposit-confirmation-request-id/);
  assert.match(migration, /x-wayones-deposit-confirmation-signature/);
  assert.match(migration, /v_timestamp \|\| '\.' \|\| v_request_id::TEXT \|\| '\.deposit_confirmation'/);
  assert.doesNotMatch(migration, /x-wayones-deposit-confirmation-token/);
  assert.match(migration, /\/api\/workers\/confirmations/);
  assert.match(migration, /timeout_milliseconds := 55000/);
  assert.match(migration, /active := FALSE/);
  assert.doesNotMatch(migration, /active := TRUE/);
  assert.doesNotMatch(migration, /service_role_key|sb_secret_/i);
});

test('custody readiness now treats a missing confirmation schedule as a blocker', () => {
  assert.match(migration, /get_wallet_custody_runtime_readiness/);
  assert.match(migration, /v_added_route TEXT := \$\$'\/api\/workers\/confirmations'\$\$/);
  assert.match(migration, /v_needle TEXT := \$\$'\/api\/workers\/withdrawal-worker'\$\$/);
  assert.match(migration, /refusing an ambiguous patch/);
});

test('signature validator consumes each request ID once and limits signature age', () => {
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.verify_deposit_confirmation_worker_signature(');
  const end = migration.indexOf('$function$;', start);
  assert.ok(start >= 0 && end > start);
  const validator = migration.slice(start, end);
  assert.match(validator, /EXTRACT\(epoch FROM pg_catalog\.clock_timestamp\(\)\)/);
  assert.match(validator, /> 120/);
  assert.match(validator, /extensions\.hmac\(/);
  assert.match(validator, /pg_catalog\.decode\(p_signature, 'hex'\)/);
  assert.match(validator, /INSERT INTO internal\.deposit_confirmation_worker_requests/);
  assert.match(validator, /ON CONFLICT \(request_id\) DO NOTHING/);
  assert.match(validator, /RETURN v_claimed_request_id IS NOT NULL/);
});

const route = readFileSync('src/app/api/workers/confirmations/route.ts', 'utf8');

test('confirmation route accepts only the exact signed task payload and disables caching on every response', () => {
  assert.match(route, /const TIMESTAMP_HEADER = 'x-wayones-deposit-confirmation-timestamp'/);
  assert.match(route, /const REQUEST_ID_HEADER = 'x-wayones-deposit-confirmation-request-id'/);
  assert.match(route, /const SIGNATURE_HEADER = 'x-wayones-deposit-confirmation-signature'/);
  assert.match(route, /\^\[0-9\]\{10\}\$/);
  assert.match(route, /\^\[0-9a-f\]\{8\}-\[0-9a-f\]\{4\}-\[1-8\]\[0-9a-f\]\{3\}-\[89ab\]\[0-9a-f\]\{3\}-\[0-9a-f\]\{12\}\$/i);
  assert.match(route, /payload\.task !== 'deposit_confirmation'/);
  assert.match(route, /payload\.request_id !== requestId/);
  assert.ok(route.includes("Object.keys(payload).sort().join(',') !== 'request_id,task'"));
  assert.match(route, /verify_deposit_confirmation_worker_signature/);
  assert.doesNotMatch(route, /CRON_SECRET|DEPOSIT_WORKER_SECRET|WORKER_SECRET/);
  assert.equal((route.match(/Cache-Control': 'no-store'/g) || []).length, 5);
});

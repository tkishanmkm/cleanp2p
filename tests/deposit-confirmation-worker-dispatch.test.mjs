import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261204180000_secure_deposit_confirmation_worker_dispatch.sql',
  'utf8',
);

test('confirmation worker uses a dedicated 256-bit Vault token and stores only its digest', () => {
  assert.match(migration, /wayones_deposit_confirmation_worker_token/);
  assert.match(migration, /extensions\.gen_random_bytes\(32\)/);
  assert.match(migration, /extensions\.digest\(pg_catalog\.convert_to\(v_token, 'UTF8'\), 'sha256'\)/);
  assert.match(migration, /token_hash BYTEA/);
  assert.match(migration, /validate_deposit_confirmation_worker_token/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.validate_deposit_confirmation_worker_token/);
  assert.match(migration, /TO service_role, postgres/);
});

test('Supabase Cron calls only the dedicated POST route using a Vault-held credential', () => {
  assert.match(migration, /wayones_app_base_url/);
  assert.match(migration, /wayones-deposit-confirmation-worker/);
  assert.match(migration, /'\* \* \* \* \*'/);
  assert.match(migration, /net\.http_post/);
  assert.match(migration, /x-wayones-deposit-confirmation-token/);
  assert.match(migration, /\/api\/workers\/confirmations/);
  assert.match(migration, /timeout_milliseconds := 55000/);
  assert.doesNotMatch(migration, /service_role_key|sb_secret_/i);
});

test('custody readiness now treats a missing confirmation schedule as a blocker', () => {
  assert.match(migration, /get_wallet_custody_runtime_readiness/);
  assert.match(migration, /v_added_route TEXT := \$\$'\/api\/workers\/confirmations'\$\$/);
  assert.match(migration, /v_needle TEXT := \$\$'\/api\/workers\/withdrawal-worker'\$\$/);
  assert.match(migration, /refusing an ambiguous patch/);
});

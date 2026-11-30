import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261130090606_wallet_readiness_require_financial_worker_coverage.sql',
  'utf8',
);

test('custody readiness blocks activation until Supabase workers are scheduled', () => {
  assert.match(migration, /MISSING_SUPABASE_FINANCIAL_WORKER_CRON_DISPATCH/);
  assert.match(migration, /\/api\/cron\/sweeper/);
  assert.match(migration, /\/api\/workers\/withdrawal-worker/);
  assert.match(migration, /scheduled\.active IS TRUE/);
});

test('custody readiness cannot claim BTC/LTC withdrawal readiness without a UTXO payout processor', () => {
  assert.match(migration, /BTC_LTC_ONCHAIN_WITHDRAWALS_NOT_IMPLEMENTED/);
  assert.match(migration, /persistence-before-broadcast/);
  assert.match(migration, /broadcast recovery/);
});

test('custody readiness remains service-role-only after function replacement', () => {
  assert.match(migration, /SECURITY DEFINER/);
  assert.match(migration, /SET search_path TO ''/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.get_wallet_custody_runtime_readiness\(\) FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.get_wallet_custody_runtime_readiness\(\) TO service_role/);
});

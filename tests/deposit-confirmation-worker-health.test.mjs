import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const route = readFileSync('src/app/api/workers/confirmations/route.ts', 'utf8');
const migration = readFileSync(
  'supabase/migrations/20261204190000_deposit_confirmation_worker_health.sql',
  'utf8',
);
const leaseMigration = readFileSync(
  'supabase/migrations/20261123153730_deposit_confirmation_contract.sql',
  'utf8',
);

test('confirmation dispatch reports aggregate health after the worker run', () => {
  assert.match(route, /get_deposit_confirmation_worker_health/);
  assert.match(route, /let monitoring:\s*\{\s*available:\s*boolean;\s*metrics\?:\s*unknown\s*\}\s*=\s*\{\s*available:\s*false\s*\}/);
  assert.match(route, /monitoring\s*=\s*\{\s*available:\s*true,\s*metrics:\s*data\s*\}/);
  assert.match(route, /errorCode:\s*safeErrorLabel\(error\)/);
  assert.doesNotMatch(route, /result\.details|depositId|txHash|to_address|from_address/);
});

test('health RPC is service-role-only and read-only', () => {
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.get_deposit_confirmation_worker_health()');
  const end = migration.indexOf('$function$;', start);
  assert.ok(start >= 0 && end > start);
  const fn = migration.slice(start, end);
  assert.match(fn, /SECURITY DEFINER/);
  assert.match(fn, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(fn, /FROM public\.onchain_deposits/);
  assert.doesNotMatch(fn, /\b(?:INSERT|UPDATE|DELETE|TRUNCATE)\s+(?:INTO\s+)?public\./i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.get_deposit_confirmation_worker_health\(\)/);
  assert.match(migration, /TO service_role, postgres/);
});

test('health telemetry exposes only counts and age buckets, not transaction/customer identifiers', () => {
  for (const key of [
    'pending_count',
    'unleased_pending_count',
    'active_lease_count',
    'expired_lease_count',
    'pending_over_15m_count',
    'pending_over_1h_count',
    'oldest_pending_age_seconds',
    'pending_by_network',
    'expired_leases_need_reclaim',
    'long_pending_deposits_need_review',
  ]) {
    assert.ok(migration.includes("'" + key + "'"), 'missing health metric ' + key);
  }
  assert.doesNotMatch(migration, /'deposit_id'|'tx_hash'|'wallet_address'|'user_id'|'amount'/i);
});

test('health preflight refuses an incomplete deposit lease schema', () => {
  assert.match(migration, /to_regclass\('public\.onchain_deposits'\)/);
  assert.match(migration, /confirmation_worker_id/);
  assert.match(migration, /confirmation_lease_expires_at/);
  assert.match(migration, /refusing to install a partial health contract/);
});

test('expired confirmation leases are reclaimable by the existing fenced claim procedure', () => {
  const start = leaseMigration.indexOf('CREATE OR REPLACE FUNCTION public.claim_pending_deposit_confirmations');
  const end = leaseMigration.indexOf('$function$;', start);
  assert.ok(start >= 0 && end > start);
  const claim = leaseMigration.slice(start, end);
  assert.match(claim, /confirmation_lease_expires_at IS NULL/);
  assert.match(claim, /confirmation_lease_expires_at <= pg_catalog\.clock_timestamp\(\)/);
  assert.match(claim, /FOR UPDATE SKIP LOCKED/);
  assert.match(claim, /confirmation_worker_id = p_owner_token/);
});

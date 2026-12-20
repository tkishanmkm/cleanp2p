import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261220220000_harden_withdrawal_approval_full_admin.sql',
  'utf8',
);

test('withdrawal approval migration preflights exact postgres-owned service-only contract', () => {
  assert.match(migration, /public\.approve_withdrawal\(uuid,uuid\)/);
  assert.match(migration, /pg_get_userbyid\(p\.proowner\) = 'postgres'/);
  assert.match(migration, /p\.prosecdef IS TRUE/);
  assert.match(migration, /search_path=""/);
  assert.match(migration, /has_function_privilege\('service_role', p\.oid, 'EXECUTE'\)/);
  assert.match(migration, /NOT has_function_privilege\('anon', p\.oid, 'EXECUTE'\)/);
  assert.match(migration, /NOT has_function_privilege\('authenticated', p\.oid, 'EXECUTE'\)/);
});

test('withdrawal approval replaces the legacy identity predicate and serializes support-admin changes', () => {
  assert.match(migration, /public\.is_active_full_admin_actor\(p_admin_id\)/);
  assert.match(migration, /public\.acquire_support_admin_actor_lock\(p_admin_id\)/);
  assert.match(migration, /public\.support_admin_grants/);
  assert.match(migration, /g\.is_enabled IS TRUE/);
  assert.match(migration, /v_occurrences <> 1/);
  assert.match(migration, /WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1/);
});

test('withdrawal approval preserves service-only ACL and function security after replacement', () => {
  assert.match(migration, /ALTER FUNCTION|CREATE OR REPLACE FUNCTION|EXECUTE v_updated/);
  assert.match(migration, /approve_withdrawal full-admin replacement or ACL postflight failed/);
  assert.match(migration, /NOT has_function_privilege\('authenticated', p\.oid, 'EXECUTE'\)/);
});

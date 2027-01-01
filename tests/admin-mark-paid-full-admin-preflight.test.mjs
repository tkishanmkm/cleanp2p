import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261108042000_restore_admin_mark_paid_authorized_rpc.sql',
  'utf8',
);
const preflight = readFileSync(
  'supabase/tests/admin_mark_paid_authorized_preflight.sql',
  'utf8',
);

test('historical migration retains its original dependency preflight and its wrapper enforces full-admin identity', () => {
  // Do not rewrite a versioned migration just to strengthen its dependency
  // preflight. Its wrapper body independently uses the current full-admin gate.
  assert.match(migration, /v_active_admin\s+regprocedure\s*:=\s*to_regprocedure\(\s*'public\.is_active_admin_identity\(uuid\)'/);
  assert.match(migration, /p\.oid\s*=\s*v_active_admin/);
  assert.match(migration, /public\.is_active_full_admin_actor\(p_actor_id\)/);

  // The current read-only operational preflight checks the stronger active
  // full-admin predicate and server-only ACLs against the deployed wrapper.
  assert.match(preflight, /public\.is_active_full_admin_actor\(uuid\)/);
  assert.match(preflight, /public\.is_active_full_admin_actor\(p_actor_id\)/);
  assert.doesNotMatch(preflight, /public\.is_active_admin_identity/);
});

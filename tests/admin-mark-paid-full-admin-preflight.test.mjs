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

test('admin mark-paid migration and preflight both require the full active-admin predicate', () => {
  assert.match(migration, /v_full_admin\s+regprocedure\s*:=\s*to_regprocedure\(\s*'public\.is_active_full_admin_actor\(uuid\)'/);
  assert.match(migration, /p\.oid\s*=\s*v_full_admin/);
  assert.match(migration, /public\.is_active_full_admin_actor\(p_actor_id\)/);
  assert.doesNotMatch(migration, /public\.is_active_admin_identity\(uuid\)/);

  assert.match(preflight, /public\.is_active_full_admin_actor\(uuid\)/);
  assert.match(preflight, /public\.is_active_full_admin_actor\(p_actor_id\)/);
  assert.doesNotMatch(preflight, /public\.is_active_admin_identity/);
});

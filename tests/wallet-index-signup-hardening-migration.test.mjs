import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationPath = path.join(
  root,
  'supabase',
  'migrations',
  '20261128182700_harden_signup_wallet_index_trigger.sql'
);
const migration = readFileSync(migrationPath, 'utf8');

test('signup wallet allocator hardening is pinned to the active shared-sequence trigger', () => {
  assert.match(migration, /DO \$signup_wallet_allocator_preflight\$/);
  assert.match(migration, /auth\.users/);
  assert.match(migration, /on_auth_user_created/);
  assert.match(migration, /public\.handle_new_user\(\)/);
  assert.match(migration, /pg_catalog\.regexp_replace\s*\(/);
  assert.match(migration, /pg_catalog\.lower\s*\(\s*pg_catalog\.pg_get_functiondef/);
  assert.match(migration, /pg_catalog\.str([\s\S]*?)\(v_definition,\s*'insertintopublic\.profiles'\)/);
  assert.match(migration, /nextval\('public\.user_wallet_index_seq'/);
  assert.match(migration, /pg_catalog\.substr\s*\(\s*v_definition,\s*v_profile_insert_position\s*\)/);
  assert.match(migration, /public\.generate_system_username\(\)/);
});

test('signup allocator hardening avoids changing wallet assignment behavior', () => {
  assert.match(migration, /ALTER FUNCTION public\.handle_new_user\(\) SET search_path = ''/);
  assert.match(migration, /ARRAY\['search_path=""'\]/);
  assert.match(migration, /REVOKE ALL PRIVILEGES ON FUNCTION public\.handle_new_user_wallets\(\) FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(migration, /intentionally detached and non-executable/);
  assert.match(migration, /Retired legacy signup helper/);
  assert.match(migration, /COMMIT;\s*$/);
  assert.doesNotMatch(migration, /CREATE OR REPLACE FUNCTION public\.handle_new_user\(/);
});

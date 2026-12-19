import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const earlierMigration = readFileSync('supabase/migrations/20261219180000_harden_mfa_security_definer_search_path.sql', 'utf8');
const migration = readFileSync('supabase/migrations/20261219210000_harden_aal2_totp_security_definer_paths.sql', 'utf8');

test('AAL2 and TOTP SECURITY DEFINER functions are moved to an empty search_path without widening or dropping grants', () => {
  assert.match(migration, /ALTER FUNCTION public\.assert_current_session_aal2\(boolean\) SET search_path TO ''/);
  assert.match(migration, /ALTER FUNCTION public\.user_has_verified_supabase_totp\(uuid\) SET search_path TO ''/);
  assert.match(migration, /search_path=public, auth, pg_temp/);
  assert.match(migration, /search_path=""/);
  assert.match(migration, /Expected postgres-owned SECURITY DEFINER MFA functions/);
  assert.match(migration, /Unexpected MFA function ACL/);
  assert.match(migration, /MFA SECURITY DEFINER empty search_path postcondition failed/);
  assert.match(migration, /has_function_privilege\('authenticated', v_totp, 'EXECUTE'\)/);
});

test('chronological MFA search_path migrations are idempotent and cannot conflict', () => {
  assert.match(earlierMigration, /BEGIN;/);
  assert.match(earlierMigration, /Expected postgres-owned SECURITY DEFINER MFA functions/);
  assert.match(earlierMigration, /search_path=public, auth, pg_temp/);
  assert.match(earlierMigration, /search_path=""/);
  assert.match(earlierMigration, /MFA SECURITY DEFINER empty search_path postcondition failed/);
  assert.match(earlierMigration, /has_function_privilege\('service_role', v_assert, 'EXECUTE'\)/);
  assert.match(earlierMigration, /has_function_privilege\('authenticated', v_totp, 'EXECUTE'\)/);
  assert.match(earlierMigration, /ALTER FUNCTION public\.assert_current_session_aal2\(boolean\) SET search_path TO ''/);
  assert.match(earlierMigration, /ALTER FUNCTION public\.user_has_verified_supabase_totp\(uuid\) SET search_path TO ''/);

  // The later migration must accept either the original path or the already
  // hardened path from 20261219180000 before repeating the same operation.
  assert.match(migration, /search_path=public, auth, pg_temp/);
  assert.match(migration, /search_path=""/);
  assert.match(migration, /COALESCE\(v_assert_config, ARRAY\[\]::text\[\]\) @> ARRAY\['search_path=""'\]/);
  assert.match(migration, /COALESCE\(v_totp_config, ARRAY\[\]::text\[\]\) @> ARRAY\['search_path=""'\]/);
});

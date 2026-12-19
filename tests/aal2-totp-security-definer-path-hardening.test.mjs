import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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

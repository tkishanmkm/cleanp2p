import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const earlierMigration = readFileSync('supabase/migrations/20261220074816_harden_mfa_security_definer_search_path.sql', 'utf8');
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

const aal2HelperRlsMigration = readFileSync(
  'supabase/migrations/20261219211000_use_aal2_session_helper_in_rls.sql',
  'utf8',
);

test('AAL2 restrictive RLS policies call the hardened session helper for all financial mutation tables', () => {
  assert.match(aal2HelperRlsMigration, /BEGIN;[\s\S]*COMMIT;/);
  assert.match(aal2HelperRlsMigration, /public\.withdrawal_requests/);
  assert.match(aal2HelperRlsMigration, /public\.internal_transfers/);
  assert.match(aal2HelperRlsMigration, /public\.trades/);
  assert.match(aal2HelperRlsMigration, /pg_catalog\.to_regclass\(v_table\)/);
  assert.equal((aal2HelperRlsMigration.match(/AS RESTRICTIVE FOR INSERT TO authenticated/g) || []).length, 1);
  assert.equal((aal2HelperRlsMigration.match(/AS RESTRICTIVE FOR UPDATE TO authenticated/g) || []).length, 1);
  assert.equal((aal2HelperRlsMigration.match(/AS RESTRICTIVE FOR DELETE TO authenticated/g) || []).length, 1);
  assert.equal((aal2HelperRlsMigration.match(/public\.assert_current_session_aal2\(false\)/g) || []).length, 4);
  assert.match(aal2HelperRlsMigration, /DROP POLICY IF EXISTS/);
  assert.doesNotMatch(aal2HelperRlsMigration, /user_has_verified_supabase_totp|auth\.jwt\(\)/);
});


const custodyApprovalSearchPathMigration = readFileSync(
  'supabase/migrations/20261220134610_harden_custody_approval_authenticated_search_path.sql',
  'utf8',
);

test('authenticated custody approval SECURITY DEFINER RPCs retain caller-bound grants and use an empty search_path', () => {
  assert.match(custodyApprovalSearchPathMigration, /record_authoritative_custody_approval_authenticated/);
  assert.match(custodyApprovalSearchPathMigration, /revoke_authoritative_custody_approval_authenticated/);
  assert.ok(custodyApprovalSearchPathMigration.includes("auth.uid()"));
  assert.ok(custodyApprovalSearchPathMigration.includes("auth.jwt()"));
  assert.ok(custodyApprovalSearchPathMigration.includes("public.is_active_admin_identity"));
  assert.match(custodyApprovalSearchPathMigration, /SET search_path = ''/);
  assert.match(custodyApprovalSearchPathMigration, /CUSTODY_APPROVAL_SEARCH_PATH_OWNER_OR_ACL_MISMATCH/);
  assert.match(custodyApprovalSearchPathMigration, /CUSTODY_APPROVAL_SEARCH_PATH_POSTFLIGHT_FAILED/);
  assert.doesNotMatch(custodyApprovalSearchPathMigration, /GRANT EXECUTE|REVOKE ALL ON FUNCTION/);
});

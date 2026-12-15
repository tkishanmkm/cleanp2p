import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const route = read('../src/app/api/admin/support-admins/grant-kyc-retries/route.ts');
const migration = read('../supabase/migrations/20261201055527_support_admin_kyc_retry_grant_audit.sql');
const sessionGuardMigration = read('../supabase/migrations/20261201122631_support_admin_kyc_retry_emergency_session_guard.sql');
const auth = read('../src/lib/server-admin-auth.ts');
const shell = read('../src/app/adminnarayan/admin-shell.tsx');
const enroll = read('../src/app/api/admin/security/2fa/enroll/route.ts');
const verifyEnable = read('../src/app/api/admin/security/2fa/verify-enable/route.ts');
const enableMigration = read('../supabase/migrations/20261201060004_audit_support_admin_2fa_enrollment.sql');
const sessionRetirementMigration = read('../supabase/migrations/20261201060253_detach_expired_didit_session_on_support_kyc_retry_grant.sql');
const activeTargetMigration = read('../supabase/migrations/20261201060529_require_active_target_for_support_kyc_retry_grant.sql');
const stateAuditMigration = read('../supabase/migrations/20261201060716_record_before_after_support_kyc_retry_grant_state.sql');
const webhook = read('../src/app/api/webhooks/didit/route.ts');

test('KYC retry grant endpoint is restricted to active Support Admins with signed 2FA', () => {
  assert.match(route, /verifyServerAdmin\(req, \{ allowSupportReadOnly: true, requireSupport2FA: true \}\)/);
  assert.match(route, /auth\.supportAdmin !== true/);
  assert.match(route, /auth\.supportReadOnly === true/);
  assert.match(route, /!auth\.emergencySessionId/);
  assert.match(route, /p_emergency_session_id: auth\.emergencySessionId/);
  assert.match(route, /auth\.user\.id/);
  assert.doesNotMatch(route, /body\.supportAdminId|body\.adminId/);
  assert.match(route, /reason\.length < 10 \|\| reason\.length > 2000/);
  assert.match(route, /requestId/);
  assert.match(auth, /options\.requireSupport2FA === true/);
  assert.match(auth, /SUPPORT_EMERGENCY_SESSION_REQUIRED/);
  assert.match(auth, /verifyAdmin2FASessionToken\(sessionCookie, user\.id, securityVersion\)/);
});

test('database grant RPC verifies support grant, prevents admin targets, and grants exactly three attempts', () => {
  assert.match(migration, /auth\.role\(\).*service_role/);
  assert.match(migration, /support_admin_grants/);
  assert.match(migration, /v_grant\.is_enabled/);
  assert.match(migration, /is_active_full_admin_actor\(p_target_user_id\)/);
  assert.match(migration, /granted_attempts integer NOT NULL DEFAULT 3 CHECK \(granted_attempts = 3\)/);
  assert.match(migration, /kyc_attempts = 0/);
  assert.match(migration, /kyc_retry_count = 0/);
  assert.match(migration, /is_kyc_locked = false/);
  assert.match(migration, /support_admin_activity/);
  assert.match(migration, /UNIQUE \(support_admin_id, request_id\)/);
  assert.match(sessionGuardMigration, /DROP FUNCTION public\.grant_support_admin_kyc_retries\(uuid, uuid, uuid, text\)/);
  assert.match(sessionGuardMigration, /CREATE FUNCTION public\.grant_support_admin_kyc_retries[\s\S]*p_emergency_session_id uuid/);
  assert.match(sessionGuardMigration, /support_admin_id = p_support_admin_id/);
  assert.match(sessionGuardMigration, /revoked_at IS NULL/);
  assert.match(sessionGuardMigration, /expires_at > v_now/);
  assert.match(sessionGuardMigration, /two_factor_verified_at IS NOT NULL/);
  assert.match(sessionGuardMigration, /emergency_session_id,\s*action,\s*target_type/);
  assert.match(sessionGuardMigration, /GRANT EXECUTE ON FUNCTION public\.grant_support_admin_kyc_retries[\s\S]*TO service_role, postgres/);
});

test('KYC retry grant audit is append-only and inaccessible to end users', () => {
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /REVOKE ALL ON TABLE public\.support_admin_kyc_retry_grants FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /BEFORE UPDATE OR DELETE ON public\.support_admin_kyc_retry_grants/);
  assert.match(migration, /KYC retry grant audit records are immutable/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.grant_support_admin_kyc_retries[\s\S]*FROM PUBLIC, anon, authenticated/);
});


test('Support Admins can enroll mandatory TOTP before using KYC retry grants', () => {
  assert.match(enroll, /allowSupportReadOnly: true, allowUnenrolled2FA: true/);
  assert.match(enroll, /SUPPORT_ADMIN_2FA_ENROLLMENT_STARTED/);
  assert.match(verifyEnable, /allowSupportReadOnly: true, allowUnenrolled2FA: true/);
  assert.match(verifyEnable, /supportGrant/);
  assert.match(enableMigration, /SUPPORT_ADMIN_2FA_ENABLED/);
  assert.match(enableMigration, /support_admin_activity/);
});




test('Immutable KYC grant audit captures before and after state', () => {
  assert.match(stateAuditMigration, /previous_kyc_status/);
  assert.match(stateAuditMigration, /previous_attempt_count/);
  assert.match(stateAuditMigration, /previous_is_kyc_locked/);
  assert.match(stateAuditMigration, /new_kyc_status/);
  assert.match(stateAuditMigration, /new_attempt_count/);
  assert.match(stateAuditMigration, /new_is_kyc_locked/);
  assert.match(stateAuditMigration, /'new_kyc_status', v_new_kyc_status/);
});

test('Support KYC retry grants reject inactive or blocked target accounts', () => {
  assert.match(activeTargetMigration, /v_target\.is_banned/);
  assert.match(activeTargetMigration, /v_target\.is_suspended/);
  assert.match(activeTargetMigration, /v_target\.is_emergency_frozen/);
  assert.match(activeTargetMigration, /lower\(coalesce\(v_target\.account_status, 'active'\)\) NOT IN \('active', 'verified'\)/);
});

test('retired Didit webhooks fail closed and support retry grants require a ready KYCAML provider', () => {
  assert.ok(webhook.includes('KYC_PROVIDER_RETIRED'));
  assert.ok(webhook.includes('status: 410'));
  assert.ok(webhook.includes('Cache-Control'));
  assert.ok(!webhook.includes('getSupabaseAdminClient'));
  assert.ok(!webhook.includes('.rpc('));
  assert.ok(route.includes('getKycamlProviderStatus()'));
  assert.ok(route.includes('if (!providerReadiness.ready)'));
  assert.ok(route.includes('KYC_PROVIDER_NOT_READY'));
  assert.ok(route.indexOf('getKycamlProviderStatus()') < route.indexOf('grant_support_admin_kyc_retries'));
});

test('Support Admin dashboard exposes the three-attempt grant control with a reason and unique request ID', () => {
  assert.match(shell, /handleSupportKycRetryGrant/);
  assert.match(shell, /grant-kyc-retries/);
  assert.match(shell, /Grant 3 KYC Attempts/);
  assert.match(shell, /requestId: crypto\.randomUUID\(\)/);
  assert.match(shell, /supportKycReason/);
  assert.match(shell, /minLength=\{10\}/);
  assert.match(shell, /maxLength=\{2000\}/);
});

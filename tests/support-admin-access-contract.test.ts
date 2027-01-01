import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (relativePath: string) => readFileSync(join(process.cwd(), relativePath), "utf8");
const auth = read("src/lib/server-admin-auth.ts");
const activate = read("src/app/api/admin/support-admins/emergency/activate/route.ts");
const configure = read("src/app/api/admin/support-admins/route.ts");
const restrict = read("src/app/api/admin/support-admins/restrict-user/route.ts");
const kycRetryGrant = read("src/app/api/admin/support-admins/grant-kyc-retries/route.ts");
const kycRetrySessionMigration = read("supabase/migrations/20261201122631_support_admin_kyc_retry_emergency_session_guard.sql");
const shell = read("src/app/adminnarayan/admin-shell.tsx");
const dashboardLayout = read("src/app/adminnarayan/dashboard/layout.tsx");
const supportTradeRoute = read("src/app/api/admin/trades/[tradeId]/route.ts");
const supportRestrictionMigration = read("supabase/migrations/20261201061516_support_admin_single_user_restriction.sql");
const adminStatusMigration = read("supabase/migrations/20261201061528_sync_admin_status_updates_with_restriction_flags.sql");
const targetAdminProtectionMigration = read("supabase/migrations/20261201061810_protect_app_metadata_admin_targets_from_support_restriction.sql");
const withdrawalsRoute = read("src/app/api/admin/support-admins/global-withdrawals/route.ts");
const withdrawalsMigration = read("supabase/migrations/20261201102326_support_admin_global_withdrawals_control.sql");
const superadminWithdrawalSyncMigration = read("supabase/migrations/20261201102739_sync_admin_global_withdrawals_control_rows.sql");
const withdrawalsLockOrderMigration = read("supabase/migrations/20261201102925_support_admin_withdrawal_control_lock_order.sql");
const withdrawals2FAMigration = read("supabase/migrations/20261201103012_support_admin_withdrawal_control_2fa_profile_flag.sql");
const withdrawalsActorEligibilityMigration = read("supabase/migrations/20261201103152_support_admin_withdrawal_actor_eligibility.sql");
const supportAdminActorLockMigration = read("supabase/migrations/20261201123948_serialize_support_admin_actor_mutations.sql");

assert.match(auth, /allowSupportReadOnly\?: boolean/);
assert.match(auth, /from\("support_admin_grants"\)/);
assert.match(auth, /from\("support_admin_emergency_sessions"\)/);
assert.match(auth, /if \(isSupportAdmin && supportEmergencySession/);
assert.match(auth, /verifyAdmin2FASessionToken\(sessionCookie, user\.id, securityVersion\)/);
assert.match(auth, /from\("support_admin_activity"\)/);
assert.match(auth, /Emergency action logging is unavailable; the request was blocked/);

assert.match(activate, /verifyAdminTOTPToken\(encryptedSecret, code\)/);
assert.match(activate, /adminDb\.rpc\(\s*['"]activate_support_admin_emergency['"]/);
assert.match(activate, /setAdmin2FACookie\(response, sessionToken\)/);
assert.match(activate, /emergency-mode eligibility could not be verified/i);

assert.match(configure, /auth\.supportAdmin/);
assert.match(configure, /configure_support_admin/);
assert.match(configure, /addEmergencyUses/);
assert.match(restrict, /requireSupport2FA: true/);
assert.match(restrict, /auth\.supportAdmin !== true/);
assert.match(restrict, /auth\.supportReadOnly === true/);
assert.match(restrict, /support_admin_restrict_user/);
assert.match(restrict, /auth\.emergencySessionId/);
assert.match(restrict, /support_admin_restrict_user/);
assert.match(restrict, /The user account is now restricted/);
assert.match(kycRetryGrant, /requireSupport2FA: true/);
assert.match(kycRetryGrant, /auth\.emergencySessionId/);
assert.match(kycRetryGrant, /p_emergency_session_id: auth\.emergencySessionId/);
assert.match(kycRetrySessionMigration, /p_emergency_session_id uuid/);
assert.match(kycRetrySessionMigration, /support_admin_id = p_support_admin_id/);
assert.match(kycRetrySessionMigration, /revoked_at IS NULL/);
assert.match(kycRetrySessionMigration, /expires_at > v_now/);
assert.match(kycRetrySessionMigration, /two_factor_verified_at IS NOT NULL/);
assert.match(kycRetrySessionMigration, /emergency_session_id,\s*action,\s*target_type/);
assert.match(kycRetrySessionMigration, /DROP FUNCTION public\.grant_support_admin_kyc_retries\(uuid, uuid, uuid, text\)/);
assert.match(restrict, /restricted: true/);
assert.match(supportRestrictionMigration, /support_admin_emergency_sessions/);
assert.match(supportRestrictionMigration, /two_factor_verified_at IS NOT NULL/);
assert.match(supportRestrictionMigration, /is_restricted = true/);
assert.match(supportRestrictionMigration, /SUPPORT_ADMIN_RESTRICT_USER/);
assert.match(supportRestrictionMigration, /admin_audit_logs/);
assert.match(targetAdminProtectionMigration, /raw_app_meta_data->>'role'/);
assert.match(targetAdminProtectionMigration, /raw_app_meta_data->>'is_admin'/);
assert.match(adminStatusMigration, /is_restricted = \(p_status = 'restricted'/);
assert.match(adminStatusMigration, /account_status = pg_catalog\.upper\(p_status::text\)/);

assert.doesNotMatch(restrict, /\.from\(["']profiles["']\)\s*\.update/);
assert.doesNotMatch(restrict, /\.from\(["']ads["']\)\s*\.update/);

assert.match(shell, /Support Admin .*View-only mode/);
assert.match(shell, /Restrict User/);
assert.match(shell, /View-only access is active/);
assert.match(shell, /supportMode === "emergency"[\s\S]*Restrict User/);
assert.match(shell, /View-only access is active/);
assert.match(shell, /handleEmergencyActivation/);
assert.match(shell, /support-admins\/emergency\/activate/);
assert.match(shell, /navItems\.filter\(\(item\) => supportMode === "none"/);
assert.match(dashboardLayout, /support_admin_grants/);
assert.match(supportTradeRoute, /supportVisibleMessages[\s\S]*moderator_only/);
assert.match(supportTradeRoute, /supportSafeDispute/);
assert.match(supportTradeRoute, /supportSafeProfile/);

for (const relativePath of [
  "src/app/api/admin/alerts/route.ts",
  "src/app/api/admin/audit-logs/route.ts",
  "src/app/api/admin/dashboard/overview/route.ts",
  "src/app/api/admin/metrics/route.ts",
  "src/app/api/admin/platform-settings/route.ts",
  "src/app/api/admin/search/route.ts",
  "src/app/api/admin/trades/[tradeId]/route.ts",
  "src/app/api/admin/user-blocks/route.ts",
  "src/app/api/admin/users/route.ts",
  "src/app/api/admin/users/[userId]/route.ts",
  "src/app/api/admin/wallets/route.ts",
]) {
  const source = read(relativePath);
  assert.match(source, /verifyServerAdmin\(req/, `missing canonical server admin authorization in ${relativePath}`);
}

// Emergency support sessions are scoped centrally to the trade-case routes;
// global admin/user/wallet routes are intentionally absent from this allow-list.
const supportScope = auth.slice(auth.indexOf('const allowedRead'), auth.indexOf('if (!allowedRead && !allowedWrite)'));
assert.match(supportScope, /isTradeIdPath/);
assert.match(supportScope, /isTradeMessagesPath/);
assert.match(supportScope, /isTradeSystemMessagePath/);
assert.match(supportScope, /isSupportStatusPath/);
assert.match(supportScope, /isSupportRestrictUserPath/);
assert.match(supportScope, /isSupportGlobalWithdrawalsPath/);
assert.match(supportScope, /method === "POST"[\s\S]*isSupportGlobalWithdrawalsPath/);
assert.match(supportScope, /method === "POST"[\s\S]*isTradeIdPath/);
const tradeModeratorRoute = read("src/app/api/admin/trades/[tradeId]/route.ts");
assert.match(tradeModeratorRoute, /allowSupportReadOnly: true, requireSupport2FA: true/);
assert.ok(tradeModeratorRoute.includes('!["join", "message"].includes(action)'));
assert.match(tradeModeratorRoute, /Support Admins may only join and send trade-chat guidance/);
assert.match(tradeModeratorRoute, /auth\.supportAdmin === true[\s\S]*mark trades as paid/);
assert.match(tradeModeratorRoute, /auth\.supportAdmin === true[\s\S]*intervene in escrow settlement/);
assert.doesNotMatch(supportScope, /users|wallets|metrics|audit-logs|platform-settings/);


assert.match(withdrawalsRoute, /requireSupport2FA: true/);
assert.match(withdrawalsRoute, /auth\.emergencySessionId/);
assert.match(withdrawalsRoute, /support_admin_set_global_withdrawals/);
assert.match(withdrawalsRoute, /prevent_withdrawals/);
assert.match(withdrawalsRoute, /global_kill_switch_active/);
assert.match(withdrawalsRoute, /readBoundedJsonObject\(req, 4096\)/);
assert.match(withdrawalsRoute, /if \(!parsedBody\.ok\)/);
assert.doesNotMatch(withdrawalsRoute, /rawBody\.length/);
assert.match(withdrawalsMigration, /support_admin_emergency_sessions/);
assert.match(withdrawalsMigration, /two_factor_verified_at IS NOT NULL/);
assert.match(withdrawals2FAMigration, /COALESCE\(p\.admin_2fa_enabled, false\) OR COALESCE\(p\.is_2fa_enabled, false\)/);
assert.match(withdrawalsActorEligibilityMigration, /account_status::text/);
assert.match(withdrawalsActorEligibilityMigration, /NOT COALESCE\(p\.is_admin, false\)/);
assert.match(withdrawalsActorEligibilityMigration, /NOT COALESCE\(p\.is_admin_account, false\)/);
assert.match(withdrawalsMigration, /support_admin_activity/);
assert.match(withdrawalsMigration, /admin_audit_logs/);
assert.match(withdrawalsMigration, /withdrawals_enabled = p_enabled/);
assert.match(withdrawalsMigration, /value = pg_catalog\.to_jsonb\(NOT p_enabled\)/);
assert.match(withdrawalsMigration, /FROM PUBLIC, anon, authenticated/);
assert.match(superadminWithdrawalSyncMigration, /withdrawals_enabled = NOT \(v_value #>>/);
assert.match(superadminWithdrawalSyncMigration, /Global withdrawal governance row is unavailable/);
assert.ok(
  withdrawalsLockOrderMigration.indexOf("WHERE s.key = 'emergency_mode' FOR SHARE") <
    withdrawalsLockOrderMigration.indexOf("WHERE s.key = 'prevent_withdrawals'"),
  "Support Admin withdrawal control must lock system settings in deterministic Superadmin order",
);
assert.match(shell, /handleSupportGlobalWithdrawals/);
assert.match(shell, /Turn Global Withdrawals Off/);
assert.match(shell, /Turn Global Withdrawals On/);
assert.match(supportAdminActorLockMigration, /CREATE OR REPLACE FUNCTION public\.acquire_support_admin_actor_lock/);
assert.match(supportAdminActorLockMigration, /pg_catalog\.pg_advisory_xact_lock/);
assert.match(supportAdminActorLockMigration, /pg_catalog\.hashtextextended/);
assert.match(supportAdminActorLockMigration, /REVOKE ALL ON FUNCTION public\.acquire_support_admin_actor_lock/);
assert.match(supportAdminActorLockMigration, /FROM PUBLIC, anon, authenticated/);
for (const supportRpc of [
  "activate_support_admin_emergency",
  "configure_support_admin",
  "grant_support_admin_kyc_retries",
  "revoke_support_admin_emergency",
  "support_admin_restrict_user",
  "support_admin_set_global_withdrawals",
  "support_admin_submit_dispute_recommendation",
]) {
  assert.ok(
    supportAdminActorLockMigration.includes(`public.${supportRpc}(`),
    `missing per-actor lock injection for ${supportRpc}`,
  );
}
assert.match(supportAdminActorLockMigration, /pg_catalog\.pg_get_functiondef/);
assert.match(supportAdminActorLockMigration, /v_rewritten = v_definition/);

assert.match(auth, /SUPPORT_EMERGENCY_SESSION_REQUIRED/);
assert.match(auth, /isSupportKycRetryGrantPath/);
assert.match(supportScope, /isSupportKycRetryGrantPath/);
assert.match(supportScope, /method === "POST"[\s\S]*isSupportKycRetryGrantPath/);
assert.ok(
  auth.indexOf("An active Support Admin emergency session is required for this action.") < auth.indexOf("// 3. Admin 2FA Enforcement Gate"),
  "a signed 2FA cookie cannot substitute for a database emergency session",
);

assert.match(read("src/app/api/admin/users/[userId]/route.ts"), /export async function POST[\s\S]*?verifyServerAdmin\(req\)/);
console.log("PASS: support-admin access, emergency activation, and restriction-route static contracts");
console.log("NOTE: these are source-contract tests; SQL must still be validated on a schema-matched disposable database.");

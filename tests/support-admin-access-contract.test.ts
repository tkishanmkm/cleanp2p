import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (relativePath: string) =>
  readFileSync(join(process.cwd(), relativePath), "utf8");

const auth = read("src/lib/server-admin-auth.ts");
const middleware = read("src/middleware.ts");
const rootLayout = read("src/app/adminnarayan/layout.tsx");
const dashboard = read("src/app/adminnarayan/dashboard/page.tsx");
const shell = read("src/app/adminnarayan/admin-shell.tsx");
const status = read("src/app/api/admin/support-admins/status/route.ts");
const reauth = read("src/app/api/admin/support-admins/reauth/route.ts");
const reauthPage = read("src/app/support-admin/reauth/page.tsx");
const securityPage = read("src/app/adminnarayan/support-security/page.tsx");
const securityClient = read("src/app/adminnarayan/support-security/support-security-client.tsx");
const enroll = read("src/app/api/admin/security/2fa/enroll/route.ts");
const verifyEnable = read("src/app/api/admin/security/2fa/verify-enable/route.ts");
const activate = read("src/app/api/admin/support-admins/emergency/activate/route.ts");
const restrict = read("src/app/api/admin/support-admins/restrict-user/route.ts");
const configure = read("src/app/api/admin/support-admins/route.ts");
const review = read("src/app/api/admin/support-admins/dispute-recommendations/route.ts");
const kycGrant = read("src/app/api/admin/support-admins/grant-kyc-retries/route.ts");
const globalWithdrawals = read("src/app/api/admin/support-admins/global-withdrawals/route.ts");

assert.match(auth, /allowSupportReadOnly\?: boolean/);
assert.match(auth, /supportReadOnly = true/);
assert.match(auth, /verifyAdmin2FASessionToken\(sessionCookie, user\.id, securityVersion\)/);
assert.match(auth, /SUPPORT_EMERGENCY_SESSION_REQUIRED/);
assert.match(auth, /isSupportStatusPath/);
assert.match(auth, /isSupportRestrictUserPath/);
const allowlist = auth.slice(auth.indexOf("const allowedRead"), auth.indexOf("if (!allowedRead && !allowedWrite)"));
assert.match(allowlist, /method === "GET" \|\| method === "HEAD"\)[\s\S]*isSupportStatusPath/);
assert.match(allowlist, /method === "POST" && isSupportRestrictUserPath/);
for (const denied of ["isTradeIdPath", "isTradeMessagesPath", "isTradeSystemMessagePath",
  "isSupportKycRetryGrantPath", "isSupportGlobalWithdrawalsPath", "isSupportDisputeRecommendationPath"]) {
  assert.doesNotMatch(allowlist, new RegExp(denied));
}

assert.match(middleware, /isSupportAdminScopedRoute/);
for (const allowed of [
  "'/adminnarayan'",
  "'/adminnarayan/dashboard'",
  "'/api/admin/support-admins/status'",
  "'/api/admin/support-admins/emergency/activate'",
  "'/api/admin/support-admins/restrict-user'",
  "'/api/admin/security/2fa/enroll'",
  "'/api/admin/security/2fa/verify-enable'",
  "'/adminnarayan/support-security'",
  "'/support-admin/reauth'",
  "'/api/admin/support-admins/reauth'",
]) assert.ok(middleware.includes(allowed), "missing support route: " + allowed);
assert.doesNotMatch(middleware, /'\/api\/admin\/support-admins\/grant-kyc-retries'/);
assert.doesNotMatch(middleware, /'\/api\/admin\/support-admins\/global-withdrawals'/);

assert.match(rootLayout, /verifyServerAdmin\(undefined, \{ allowSupportReadOnly: true, allowUnenrolled2FA: true \}\)/);
assert.match(rootLayout, /auth\.supportAdmin === true \|\| auth\.supportReadOnly === true/);
assert.match(rootLayout, /counts=\{\{\}\}/);
assert.match(rootLayout, /robots: \{ index: false, follow: false, noarchive: true \}/);

assert.match(dashboard, /verifyServerAdmin\(undefined, \{ allowSupportReadOnly: true \}\)/);
assert.match(dashboard, /Support Admin workspace/);
assert.ok(dashboard.indexOf("Support Admin workspace") < dashboard.indexOf("Parallel data fetching"),
  "support users must return before admin data queries");
assert.match(shell, /navItems\.filter\(\(item\) => supportMode === "none" \|\| item\.href === "\/adminnarayan\/dashboard"\)/);
assert.match(shell, /supportMode === "none" && <AdminGlobalSearch \/>/);
assert.match(shell, /Restrict User/);
assert.match(shell, /support2FAEnabled/);
assert.match(shell, /Set up authenticator/);
assert.doesNotMatch(shell, /handleSupportKycRetryGrant|Grant 3 KYC Attempts|Turn Global Withdrawals On|Turn Global Withdrawals Off/);
assert.doesNotMatch(shell, /handleSupportGlobalWithdrawals|supportKycTargetUserId|supportWithdrawalsState/);

assert.match(status, /allowSupportReadOnly: true,[\s\S]*allowUnenrolled2FA: true/);
assert.match(status, /twoFactorEnabled/);
assert.match(reauth, /verifyAdminTOTPToken\(encryptedSecret, code\)/);
assert.match(reauth, /SUPPORT_ADMIN_2FA_REAUTH_SUCCEEDED/);
assert.match(reauth, /createAdmin2FASessionToken\(adminId, securityVersion\)/);
assert.doesNotMatch(reauth, /activate_support_admin_emergency/);
assert.match(reauthPage, /support_admin_grants/);
assert.match(reauthPage, /profileActive/);
assert.match(securityPage, /allowSupportReadOnly: true,[\s\S]*allowUnenrolled2FA: true/);
assert.match(securityPage, /auth\.supportAdmin !== true/);
assert.match(securityClient, /QRCodeSVG/);
assert.match(securityClient, /api\/admin\/security\/2fa\/enroll/);
assert.match(securityClient, /api\/admin\/security\/2fa\/verify-enable/);
assert.match(securityClient, /recoveryPassword/);
assert.match(enroll, /allowSupportReadOnly: true, allowUnenrolled2FA: true/);
assert.match(verifyEnable, /allowSupportReadOnly: true, allowUnenrolled2FA: true/);

assert.match(activate, /verifyAdminTOTPToken\(encryptedSecret, code\)/);
assert.match(activate, /activate_support_admin_emergency/);
assert.match(restrict, /verifyServerAdmin\(req, \{ allowSupportReadOnly: true, requireSupport2FA: true \}\)/);
assert.match(restrict, /auth\.supportAdmin !== true/);
assert.match(restrict, /auth\.supportReadOnly === true/);
assert.match(restrict, /support_admin_restrict_user/);
assert.match(restrict, /p_emergency_session_id: auth\.emergencySessionId/);

assert.match(configure, /is_active_superadmin_identity/);
assert.match(configure, /Superadmin access is required for support-admin management/);
assert.match(review, /async function requireSuperadmin/);
assert.match(review, /is_active_superadmin_identity/);
assert.match(review, /auth\.supportAdmin === true/);
assert.doesNotMatch(auth, /isSupportKycRetryGrantPath|isSupportGlobalWithdrawalsPath|isSupportDisputeRecommendationPath/);
assert.ok(kycGrant.includes("grant_support_admin_kyc_retries"), "legacy KYC retry route remains explicitly implemented");
assert.ok(globalWithdrawals.includes("support_admin_set_global_withdrawals"), "legacy global switch route remains explicitly implemented");
console.log("PASS: Support Admin is limited to TOTP onboarding, own status, and one audited emergency restriction action.");

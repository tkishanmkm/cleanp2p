import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const route = read("../src/app/api/admin/support-admins/reauth/route.ts");
const page = read("../src/app/support-admin/reauth/page.tsx");
const client = read("../src/app/support-admin/reauth/support-admin-reauth-client.tsx");
const middleware = read("../src/middleware.ts");
const shell = read("../src/app/adminnarayan/admin-shell.tsx");
const robots = read("../src/app/robots.ts");

test("support reauthentication requires an authenticated active support grant and rejects full admins", () => {
  assert.match(route, /createClient\(\)/);
  assert.match(route, /supabase\.auth\.getUser\(\)/);
  assert.match(route, /from\("support_admin_grants"\)[\s\S]*eq\("is_enabled", true\)/);
  assert.match(route, /isActiveAdminProfile\(profile\)/);
  assert.match(route, /verify_admin_login/);
  assert.match(route, /adminVerification\?\.is_valid === true/);
  assert.match(route, /profile\.admin_2fa_enabled !== true && profile\.is_2fa_enabled !== true/);
  assert.match(route, /ensureAdminTOTPSecretEncrypted/);
});

test("reauthentication verifies current TOTP under persistent rate limiting and audits before issuing a cookie", () => {
  assert.match(route, /readAdmin2FABody\(req\)/);
  assert.match(route, /checkAdmin2FARateLimit\(adminId\)/);
  assert.match(route, /verifyAdminTOTPToken\(encryptedSecret, code\)/);
  assert.match(route, /resetAdmin2FAFailures\(adminId\)/);
  assert.match(route, /SUPPORT_ADMIN_2FA_REAUTH_FAILED/);
  assert.match(route, /SUPPORT_ADMIN_2FA_REAUTH_RATE_LIMITED/);
  assert.match(route, /SUPPORT_ADMIN_2FA_REAUTH_SUCCEEDED/);
  assert.match(route, /recordSupportReauthAudit/);
  assert.match(route, /createAdmin2FASessionToken\(adminId, securityVersion\)/);
  assert.match(route, /setAdmin2FACookie\(response, sessionToken\)/);
  assert.ok(route.indexOf("recordSupportReauthAudit(") < route.indexOf("setAdmin2FACookie(response, sessionToken)"));
  assert.doesNotMatch(route, /activate_support_admin_emergency|emergency_uses_remaining\s*=/);
  assert.doesNotMatch(route, /SUPPORT_ADMIN_EMERGENCY_ACTIVATED/);
});

test("reauth page is outside the full-admin layout and verifies support eligibility server-side", () => {
  assert.match(page, /verify_admin_login/);
  assert.match(page, /support_admin_grants/);
  assert.match(page, /eq\("is_enabled", true\)/);
  assert.match(page, /profileActive/);
  assert.match(page, /admin_2fa_enabled/);
  assert.doesNotMatch(page, /adminnarayan\/layout/);
});

test("reauth client accepts only a TOTP code and returns to the restricted support workspace", () => {
  assert.match(client, /support-admins\/reauth/);
  assert.match(client, /JSON\.stringify\(\{ code \}\)/);
  assert.match(client, /window\.location\.replace\("\/adminnarayan\/dashboard"\)/);
  assert.match(client, /does not activate emergency mode/);
  assert.doesNotMatch(client, /emergency\/activate|restrict-user|global-withdrawals/);
  assert.match(shell, /result\?\.code === "2FA_REQUIRED"[\s\S]*window\.location\.href = "\/support-admin\/reauth"/);
  assert.match(shell, /result\?\.code === "SUPPORT_EMERGENCY_SESSION_REQUIRED"[\s\S]*window\.location\.href = "\/adminnarayan\/dashboard"/);
  assert.match(robots, /'\/support-admin\/'/);
  assert.match(page, /robots: \{ index: false, follow: false, noarchive: true \}/);
});

test("middleware narrowly exempts only the support reauthentication page and API", () => {
  assert.match(middleware, /url\.pathname === '\/support-admin\/reauth'/);
  assert.match(middleware, /'\/support-admin\/reauth'/);
  assert.match(middleware, /'\/api\/admin\/support-admins\/reauth'/);
  assert.match(middleware, /url\.pathname === '\/api\/admin\/support-admins\/reauth'/);
  assert.match(middleware, /if \(!isVerifiedAdmin && isSupportAdminScopedRoute\)[\s\S]*url\.pathname = '\/support-admin\/reauth'/);
});

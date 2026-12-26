import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const callback = read('src/app/api/auth/callback/route.ts');
const authorize = read('src/app/api/auth/authorize-oauth/route.ts');
const forgot = read('src/app/api/auth/forgot-password/route.ts');
const reset = read('src/app/api/auth/reset-password/route.ts');
const middleware = read('src/middleware.ts');
const adminChallenge = read('src/app/api/admin/auth/2fa-challenge/route.ts');

test('OAuth callback uses configured HTTPS origin rather than request Host', () => {
  assert.match(callback, /function getCanonicalCallbackOrigin/);
  assert.match(callback, /new URL\(getURL\(\)\)/);
  assert.match(callback, /configuredUrl\.protocol !== 'https:'/);
  assert.match(callback, /canonicalOrigin\}\/api\/auth\/provision-wallets/);
  assert.match(callback, /JSON\.stringify\(canonicalOrigin\)/);
  assert.ok(callback.includes("new URL('/login', canonicalOrigin)"));
  assert.doesNotMatch(callback, /fetch\([^)]*requestUrl\.origin/);
  assert.doesNotMatch(callback, /JSON\.stringify\(requestUrl\.origin\)/);
});

test('OAuth callback fails closed if account 2FA state cannot be loaded and invalidates the session', () => {
  const profileCheck = callback.indexOf('user2FAProfileError || !user2FAProfile');
  const signOut = callback.indexOf('supabase.auth.signOut()', profileCheck);
  const issueHtml = callback.indexOf('const html =', profileCheck);
  assert.ok(profileCheck >= 0 && signOut > profileCheck);
  assert.ok(issueHtml > signOut);
  assert.match(callback, /throw new Error\('OAuth account 2FA state could not be verified\.'\)/);
});

test('OAuth callback HTML uses a nonce CSP and no-store security headers', () => {
  assert.match(callback, /randomBytes\(18\)\.toString\('base64'\)/);
  assert.match(callback, /<script nonce="\$\{scriptNonce\}">/);
  assert.match(callback, /Content-Security-Policy/);
  assert.match(callback, /script-src 'nonce-/);
  assert.match(callback, /frame-ancestors 'none'/);
  assert.match(callback, /Cache-Control.*no-store/);
  assert.match(callback, /Referrer-Policy.*no-referrer/);
  assert.match(callback, /X-Content-Type-Options.*nosniff/);
});

test('OAuth preauthorization bounds streaming body and checks hCaptcha against canonical host', () => {
  assert.match(authorize, /readBoundedJsonObject\(request, MAX_BODY_BYTES\)/);
  assert.match(authorize, /new URL\(getURL\(\)\)/);
  assert.match(authorize, /verifiedHostname !== requestHostname/);
  assert.doesNotMatch(authorize, /request\.nextUrl\.hostname/);
  assert.match(authorize, /issue_oauth_registration_permit/);
  assert.match(authorize, /captchaToken/);
});

test('password recovery keeps a generic account response and verified email as reset destination', () => {
  assert.match(forgot, /GENERIC_RESPONSE/);
  assert.match(forgot, /matchingProfiles\.length !== 1/);
  assert.match(forgot, /verifySecurityAnswer/);
  assert.match(forgot, /auth\.admin\.getUserById\(profile\.id\)/);
  assert.match(forgot, /authUser\.user\.email_confirmed_at/);
  assert.match(forgot, /getTrustedRecoveryOrigin/);
  assert.match(forgot, /captchaToken: captchaToken\.trim\(\)/);
  assert.match(forgot, /no-store/);
  assert.doesNotMatch(forgot, /request\.nextUrl\.origin|req\.nextUrl\.origin/);
});

test('password reset requires verified user and writes withdrawal hold before password change', () => {
  assert.match(reset, /admin\.auth\.getUser\(token\)/);
  assert.match(reset, /supabaseServer\.auth\.getUser\(\)/);
  assert.match(reset, /verifySecurityAnswer/);
  assert.match(reset, /password_changed_at: now/);
  assert.ok(reset.indexOf('password_changed_at: now') < reset.indexOf('admin.auth.admin.updateUserById'));
  assert.match(reset, /Recovery session missing or expired/);
  assert.match(reset, /checkPasswordWithPwnedPasswords\(password\)/);
  assert.ok(reset.indexOf('checkPasswordWithPwnedPasswords(password)') < reset.indexOf('password_changed_at: now'));
  assert.match(reset, /no-store/);
});

test('admin routes use canonical database identity and the 2FA session cookie when enabled', () => {
  assert.match(middleware, /rpc\('is_admin'\)/);
  assert.match(middleware, /verifyAdmin2FASessionTokenEdge/);
  assert.match(middleware, /ADMIN_2FA_COOKIE_NAME/);
  assert.match(adminChallenge, /rpc\(\s*'verify_admin_login'/);
  assert.match(adminChallenge, /checkAdmin2FARateLimit/);
  assert.match(adminChallenge, /rotate_admin_2fa_recovery_atomic/);
  assert.match(adminChallenge, /logAdminSecurityAudit/);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../src/middleware.ts', import.meta.url), 'utf8');

test('admin middleware fails closed when the persisted admin MFA profile cannot be loaded', () => {
  const adminLookup = source.indexOf('adminSecurityStateError || !adminProf');
  const adminApi = source.indexOf('ADMIN_SECURITY_STATE_UNAVAILABLE', adminLookup);
  const adminRedirect = source.indexOf('/adminnarayan/login', adminLookup);
  const admin2faDecision = source.indexOf('const is2FAActive =', adminLookup);
  assert.ok(adminLookup >= 0 && adminApi > adminLookup && adminRedirect > adminApi);
  assert.ok(admin2faDecision > adminRedirect);
  assert.match(source, /status: 503/);
  assert.match(source, /adminProf\.admin_2fa_enabled \|\| adminProf\.is_2fa_enabled/);
});

test('regular user middleware fails closed when the persisted MFA profile cannot be loaded', () => {
  const userLookup = source.indexOf('userSecurityStateError || !userProf');
  const userApi = source.indexOf('USER_SECURITY_STATE_UNAVAILABLE', userLookup);
  const userRedirect = source.indexOf("url.pathname = '/login'", userLookup);
  const user2faDecision = source.indexOf('const isUser2FAActive =', userLookup);
  assert.ok(userLookup >= 0 && userApi > userLookup && userRedirect > userApi);
  assert.ok(user2faDecision > userRedirect);
  assert.match(source, /userProf\.is_2fa_enabled/);
});

test('admin verification still checks the canonical DB admin identity before trusting the 2FA cookie', () => {
  const adminIdentity = source.indexOf("rpc('is_admin')");
  const mfaLookup = source.indexOf('adminSecurityStateError || !adminProf');
  const signedCookie = source.indexOf('verifyAdmin2FASessionTokenEdge', mfaLookup);
  assert.ok(adminIdentity >= 0 && mfaLookup > adminIdentity && signedCookie > mfaLookup);
  assert.match(source, /ADMIN_2FA_COOKIE_NAME/);
});

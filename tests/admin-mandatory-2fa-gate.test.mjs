import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const adminAuth = readFileSync('src/lib/server-admin-auth.ts', 'utf8');
const enroll = readFileSync('src/app/api/admin/security/2fa/enroll/route.ts', 'utf8');
const verifyEnable = readFileSync('src/app/api/admin/security/2fa/verify-enable/route.ts', 'utf8');
const disable = readFileSync('src/app/api/admin/security/2fa/disable/route.ts', 'utf8');
const challenge = readFileSync('src/app/api/admin/auth/2fa-challenge/route.ts', 'utf8');

test('privileged full-admin access fails closed until administrator 2FA is enrolled', () => {
  assert.match(adminAuth, /allowUnenrolled2FA\?: boolean/);
  assert.match(adminAuth, /if \(!is2FAEnabled && options\.allowUnenrolled2FA !== true\)/);
  assert.match(adminAuth, /ADMIN_2FA_ENROLLMENT_REQUIRED/);
  assert.match(adminAuth, /status: 403/);
  assert.match(adminAuth, /verifyAdmin2FASessionToken\(sessionCookie, user\.id, securityVersion\)/);
});

test('only first-time enrollment and enablement can bypass the not-yet-enrolled gate', () => {
  assert.match(enroll, /verifyServerAdmin\(req, \{ allowSupportReadOnly: true, allowUnenrolled2FA: true \}\)/);
  assert.match(verifyEnable, /verifyServerAdmin\(req, \{ allowSupportReadOnly: true, allowUnenrolled2FA: true \}\)/);
  assert.doesNotMatch(disable, /allowUnenrolled2FA/);
});

test('challenge still verifies canonical active-admin identity and disable still requires an enrolled 2FA session', () => {
  assert.match(challenge, /verify_admin_login/);
  assert.match(challenge, /if \(!is2FAEnabled\)/);
  assert.match(disable, /verifyServerAdmin\(req\)/);
  assert.match(disable, /verifyAdminTOTPToken/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const auth = read('../src/lib/server-admin-auth.ts');
const middleware = read('../src/middleware.ts');
const shell = read('../src/app/adminnarayan/admin-shell.tsx');
const route = read('../src/app/api/admin/support-admins/grant-kyc-retries/route.ts');

test('support KYC retry grant is no longer within the support-admin request allowlist', () => {
  assert.doesNotMatch(auth, /isSupportKycRetryGrantPath/);
  assert.doesNotMatch(auth.slice(auth.indexOf('const allowedRead'), auth.indexOf('if (!allowedRead && !allowedWrite)')), /grant-kyc-retries/);
  assert.doesNotMatch(middleware, /'\/api\/admin\/support-admins\/grant-kyc-retries'/);
  assert.doesNotMatch(shell, /handleSupportKycRetryGrant|Grant 3 KYC Attempts|grant-kyc-retries/);
});

test('legacy KYC retry endpoint remains 2FA and actor bound, but cannot be invoked by support role', () => {
  assert.match(route, /verifyServerAdmin\(req, \{ allowSupportReadOnly: true, requireSupport2FA: true \}\)/);
  assert.match(route, /auth\.supportAdmin !== true/);
  assert.match(route, /auth\.supportReadOnly === true/);
  assert.match(route, /auth\.emergencySessionId/);
  assert.doesNotMatch(auth.slice(auth.indexOf('const allowedRead'), auth.indexOf('if (!allowedRead && !allowedWrite)')), /grant-kyc-retries/);
});

test('Superadmin still owns support grants; KYC retries stay independently audited', () => {
  const configure = read('../src/app/api/admin/support-admins/route.ts');
  const migration = read('../supabase/migrations/20261201055527_support_admin_kyc_retry_grant_audit.sql');
  assert.match(configure, /is_active_superadmin_identity/);
  assert.match(migration, /support_admin_kyc_retry_grants/);
  assert.match(migration, /BEFORE UPDATE OR DELETE/);
});

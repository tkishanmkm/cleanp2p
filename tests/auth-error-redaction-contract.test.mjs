import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const routePaths = [
  'src/app/api/admin/auth/2fa-challenge/route.ts',
  'src/app/api/admin/security/2fa/enroll/route.ts',
  'src/app/api/admin/security/2fa/recover/route.ts',
  'src/app/api/admin/security/2fa/verify-enable/route.ts',
  'src/app/api/auth/2fa/login-verify/route.ts',
  'src/app/api/auth/2fa/verify/route.ts',
  'src/app/api/auth/validate-registration/route.ts',
];

test('admin/user 2FA and registration-validation handlers redact unexpected exceptions', () => {
  for (const path of routePaths) {
    const source = readFileSync(path, 'utf8');
    assert.match(source, /safeErrorLabel/, `${path} must classify exceptions safely`);
    assert.doesNotMatch(
      source,
      /console\.(?:error|warn|log)\([^\n]*,\s*(?:err|error)\s*\)/,
      `${path} must not log a raw exception object`,
    );
    assert.match(source, /catch \((?:err|error): unknown\)/, `${path} must treat caught exceptions as unknown`);
  }
});

test('hot-wallet reserve reconciliation results never expose raw provider exception messages', () => {
  const source = readFileSync('src/lib/security/reconciliation.ts', 'utf8');
  assert.match(source, /safeErrorLabel/);
  assert.equal((source.match(/error: safeErrorLabel\(err\)/g) || []).length, 2);
  assert.doesNotMatch(source, /error:\s*err\.message/);
});

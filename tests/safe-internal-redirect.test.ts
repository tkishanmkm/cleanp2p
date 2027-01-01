import assert from 'node:assert/strict';
import test from 'node:test';
import { safeInternalRedirectTarget } from '../src/lib/security/safe-internal-redirect';

test('allows same-origin app paths and preserves query and fragment', () => {
  assert.equal(safeInternalRedirectTarget('/settings'), '/settings');
  assert.equal(safeInternalRedirectTarget('/wallet/history?page=2#recent'), '/wallet/history?page=2#recent');
  assert.equal(safeInternalRedirectTarget('/marketplace?asset=USDT'), '/marketplace?asset=USDT');
});

test('rejects absolute, protocol-relative and slash-normalisation redirect targets', () => {
  for (const target of [
    'https://attacker.example/path',
    '//attacker.example/path',
    '///attacker.example/path',
    '/\\\\attacker.example/path',
    '/%2f%2fattacker.example/path',
    '/%2F%2fattacker.example/path',
    '/%252f%252fattacker.example/path',
    '/%5c%5cattacker.example/path',
    '/%255c%255cattacker.example/path',
    '/foo%2Fbar',
    '/foo%5cbar',
    '/foo%252fbar',
    '/auth%2f2fa',
    '/%0d%0aLocation:%20https://attacker.example',
    '/bad%escape',
  ]) {
    assert.equal(safeInternalRedirectTarget(target), '/dashboard', target);
  }
});

test('prevents auth and login redirect loops but permits similarly named application routes', () => {
  for (const target of ['/login', '/login/reset', '/auth', '/auth/2fa']) {
    assert.equal(safeInternalRedirectTarget(target), '/dashboard', target);
  }
  assert.equal(safeInternalRedirectTarget('/authentication-help'), '/authentication-help');
});

test('uses fallback for null, non-string and blank targets', () => {
  assert.equal(safeInternalRedirectTarget(null), '/dashboard');
  assert.equal(safeInternalRedirectTarget(12), '/dashboard');
  assert.equal(safeInternalRedirectTarget('  '), '/dashboard');
  assert.equal(safeInternalRedirectTarget('//evil.test', '/marketplace'), '/marketplace');
});

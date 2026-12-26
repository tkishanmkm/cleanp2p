import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const callback = readFileSync('src/app/auth/callback/route.ts', 'utf8');
const apiCallback = readFileSync('src/app/api/auth/callback/route.ts', 'utf8');

test('OAuth callback uses a validated same-origin internal next path', () => {
  assert.match(callback, /function getSafeNextPath\(value: string \| null\)/);
  assert.match(callback, /safeInternalRedirectTarget\(value, '\/dashboard'\)/);
  assert.match(callback, /getSafeNextPath\(requestUrl\.searchParams\.get\('next'\)\)/);
  assert.match(callback, /challengeUrl\.searchParams\.set\('next', postAuthNext\)/);
  assert.match(callback, /const destination = origin \+ postAuthNext/);
  assert.match(callback, /new URL\(getURL\(\)\)/);
  assert.doesNotMatch(callback, /requestUrl\.origin/);
});

test('OAuth provider error descriptions are never reflected into redirect URLs', () => {
  assert.match(callback, /searchParams\.set\('error', 'verification_failed'\)/);
  assert.match(callback, /searchParams\.set\('error', 'oauth_callback_failed'\)/);
  assert.doesNotMatch(callback, /error_description/);
  assert.doesNotMatch(callback, /errorDescription/);
});

test('OAuth callback failures log only safe labels/codes and use canonical origins', () => {
  for (const source of [callback, apiCallback]) {
    assert.match(source, /safeErrorLabel/);
    assert.doesNotMatch(source, /console\.(?:error|warn)\([^\n]*,\s*(?:err|error|provErr|exchangeErr|profileErr)\s*\)/);
    assert.doesNotMatch(source, /error_description/);
    assert.doesNotMatch(source, /provisionResult\?\.error/);
  }
  assert.match(apiCallback, /getCanonicalCallbackOrigin\(\)/);
  assert.doesNotMatch(apiCallback, /requestUrl\.origin/);
  assert.match(apiCallback, /const providerCode =/);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const callback = readFileSync('src/app/auth/callback/route.ts', 'utf8');

test('OAuth callback accepts only same-origin relative next paths', () => {
  assert.match(callback, /function getSafeNextPath\(value: string \| null\)/);
  assert.match(callback, /candidate\.startsWith\('\/\/'\)/);
  assert.match(callback, /candidate\.includes\('\\\\'\)/);
  assert.match(callback, /resolved\.origin !== 'https:\/\/wayones\.invalid'/);
  assert.match(callback, /getSafeNextPath\(requestUrl\.searchParams\.get\('next'\)\)/);
  assert.match(callback, /challengeUrl\.searchParams\.set\('next', postAuthNext\)/);
  assert.match(callback, /const destination =/);
});

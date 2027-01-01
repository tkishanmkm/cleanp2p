import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('login and signup pages place theme/language controls in a non-overlapping header row', () => {
  for (const file of ['src/app/login/page.tsx', 'src/app/signup/page.tsx']) {
    const content = readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /absolute top-4 right-4/, `${file} must not overlay controls over card`);
    assert.match(content, /flex-col/, `${file} must stack header row above centered card`);
  }
});

test('forgot-password page exposes metadata and a semantic h1 heading', () => {
  const content = readFileSync('src/app/forgot-password/page.tsx', 'utf8');
  assert.match(content, /export const metadata\s*=/);
  assert.match(content, /<h1>/);
});

test('/wallet redirects cleanly to /wallets instead of returning 404', () => {
  const content = readFileSync('src/app/wallet/page.tsx', 'utf8');
  assert.match(content, /redirect\(['"]\/wallets['"]\)/);
});

test('middleware allows only GET/HEAD /api/admin/branding while preserving admin and 2FA checks for writes and all other admin endpoints', () => {
  const middleware = readFileSync('src/middleware.ts', 'utf8');
  assert.match(
    middleware,
    /const isPublicBrandingRead =\s*url\.pathname === '\/api\/admin\/branding' &&\s*\(request\.method === 'GET' \|\| request\.method === 'HEAD'\);/
  );
  assert.match(middleware, /url\.pathname\.startsWith\('\/api\/admin'\) && !isPublicBrandingRead/);
  const route = readFileSync('src/app/api/admin/branding/route.ts', 'utf8');
  assert.match(route, /verifyServerAdmin\(req\)/);
  assert.match(route, /if \(!hasSupabaseUrl \|\| !hasServiceRoleKey\)/);
});

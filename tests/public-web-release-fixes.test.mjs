import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('login and signup pages place theme/language controls in a non-overlapping header row', () => {
  for (const file of ['src/app/login/page.tsx', 'src/app/signup/page.tsx']) {
    const content = readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /absolute top-4 right-4/, `${file} must not overlay absolute controls over centered card`);
    assert.match(content, /flex-col/, `${file} must stack header row above centered card`);
  }
});

test('forgot-password page exposes metadata and a semantic h1 heading', () => {
  const content = readFileSync('src/app/forgot-password/page.tsx', 'utf8');
  assert.match(content, /export const metadata\s*=/);
  assert.match(content, /<h1>/);
});

test('legacy /wallet route redirects cleanly to /wallets instead of 404ing', () => {
  const content = readFileSync('src/app/wallet/page.tsx', 'utf8');
  assert.match(content, /redirect\(['"]\/wallets['"]\)/);
});

test('middleware allows only public GET/HEAD reads of /api/admin/branding while keeping admin writes gated', () => {
  const middleware = readFileSync('src/middleware.ts', 'utf8');
  assert.match(
    middleware,
    /const isPublicBrandingRead =\s*url\.pathname === '\/api\/admin\/branding' &&\s*\(request\.method === 'GET' \|\| request\.method === 'HEAD'\);/
  );
  assert.match(
    middleware,
    /url\.pathname\.startsWith\('\/api\/admin'\) && !isPublicBrandingRead/
  );
});

test('public branding GET safely falls back to Wayones defaults when privileged Supabase env is absent', () => {
  const route = readFileSync('src/app/api/admin/branding/route.ts', 'utf8');
  assert.match(route, /if \(!hasSupabaseUrl \|\| !hasServiceRoleKey\)/);
  assert.match(route, /parseBranding\(null\)/);
});

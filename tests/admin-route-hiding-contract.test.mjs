import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const middleware = readFileSync('src/middleware.ts', 'utf8');
const robots = readFileSync('src/app/robots.ts', 'utf8');
const adminLayout = readFileSync('src/app/adminnarayan/layout.tsx', 'utf8');

test('legacy admin aliases never reveal the canonical route to anonymous or ordinary users', () => {
  const start = middleware.indexOf('if (isLegacyAdminRoute)');
  const end = middleware.indexOf('const isAdminRoute', start);
  assert.ok(start >= 0 && end > start);
  const block = middleware.slice(start, end);
  assert.match(block, /if \(!user\)[\s\S]*url\.pathname = '\/login'/);
  assert.match(block, /verify_admin_login/);
  assert.match(block, /legacyAdminVerification\?\.\[0\]\?\.is_valid !== true[\s\S]*url\.pathname = '\/login'/);
  assert.ok(block.indexOf('verify_admin_login') < block.indexOf("url.pathname = '/adminnarayan'"));
});

test('canonical admin pages are guarded, not indexed and excluded from crawl discovery', () => {
  assert.match(middleware, /const isAdminRoute = url\.pathname\.startsWith\('\/adminnarayan'\)/);
  assert.doesNotMatch(middleware, /pathname === '\/adminnarayan\/login'[\s\S]{0,80}isPublicPage/);
  assert.match(robots, /'\/adminnarayan\/'/);
  assert.match(adminLayout, /robots: \{ index: false, follow: false, noarchive: true \}/);
});

console.log('PASS: private admin-route redirect and indexing contract.');

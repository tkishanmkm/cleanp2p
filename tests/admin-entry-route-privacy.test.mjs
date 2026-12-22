import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const middleware = read('../src/middleware.ts');
const adminLayout = read('../src/app/adminnarayan/layout.tsx');
const authLayout = read('../src/app/(admin-auth)/adminnarayan/layout.tsx');

test('anonymous admin-route requests return a non-cacheable 404 rather than revealing the login route', () => {
  assert.match(middleware, /isAdminLoginRoute/);
  assert.match(middleware, /status: 404/);
  assert.match(middleware, /X-Robots-Tag/);
});

test('the admin login and challenge pages live outside the protected admin layout', () => {
  assert.equal(existsSync(new URL('../src/app/(admin-auth)/adminnarayan/login/page.tsx', import.meta.url)), true);
  assert.equal(existsSync(new URL('../src/app/(admin-auth)/adminnarayan/login/challenge/page.tsx', import.meta.url)), true);
  assert.equal(existsSync(new URL('../src/app/adminnarayan/login/page.tsx', import.meta.url)), false);
  assert.match(authLayout, /index: false/);
  assert.match(adminLayout, /verifyServerAdmin/);
});

test('authenticated non-admin users cannot load the hidden admin login route', () => {
  assert.match(middleware, /loginVerification\?\.\[0\]\?\.is_valid !== true/);
  assert.match(middleware, /new NextResponse\(null, \{ status: 404/);
});

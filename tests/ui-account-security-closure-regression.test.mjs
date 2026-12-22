import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');
const middleware = read('src/middleware.ts');
const bannedRoute = read('src/app/api/user/banned-withdrawal/route.ts');
const bannedPage = read('src/app/dashboard/banned/page.tsx');
const tradePage = read('src/app/(dashboard)/trades/page.tsx');
const profilePage = read('src/app/profile/page.tsx');
const settingsPage = read('src/app/settings/page.tsx');
const deleteRoute = read('src/app/api/user/delete-account/route.ts');

test('admin console paths are hidden from anonymous and unverified users', () => {
  assert.ok(middleware.includes("const isAdminLoginRoute = url.pathname === '/adminnarayan/login'"));
  assert.ok(middleware.includes("loginUrl.pathname = '/login'"));
  assert.ok(middleware.includes('verify_admin_login'));
  assert.ok(middleware.includes("status: 404, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }"));
  assert.ok(middleware.includes('if (isLegacyAdminRoute)'));
});

test('banned final-withdrawal exception is limited to its exact POST endpoint', () => {
  assert.ok(middleware.includes("url.pathname === '/api/user/banned-withdrawal' && request.method === 'POST'"));
  assert.ok(middleware.includes('!isBannedFinalWithdrawalApi'));
  assert.ok(bannedRoute.includes("scope: 'user:banned_final_withdrawal'"));
  assert.ok(bannedRoute.includes('maxRequests: 3'));
  assert.ok(bannedRoute.includes('FINAL_WITHDRAWAL_REVIEW_REQUEST'));
  assert.ok(bannedRoute.includes("from('support_tickets')"));
  assert.ok(bannedRoute.includes('verifyUserTotpForSensitiveAction'));
  assert.ok(bannedRoute.includes('No funds have been moved'));
  assert.ok(!bannedRoute.includes('executeCanonicalWithdrawal'));
  assert.ok(bannedRoute.includes("profileStatus = String(profile.status || '').toUpperCase()"));
});

test('banned page shows authoritative wallet-assets balances and TOTP when enabled', () => {
  assert.ok(bannedPage.includes("from('wallet_assets')"));
  assert.ok(bannedPage.includes('is_2fa_enabled, is_mfa_enabled, two_factor_enabled'));
  assert.ok(bannedPage.includes('Authenticator code'));
  assert.ok(bannedPage.includes('totpCode'));
  assert.ok(bannedPage.includes('superadmin/compliance review'));
  assert.ok(bannedPage.includes('No blockchain transaction is sent by submitting this request.'));
});

test('trades use responsive summary cards through tablet widths', () => {
  assert.ok(tradePage.includes('className="grid gap-3 lg:hidden"'));
  assert.ok(tradePage.includes('className="hidden w-full min-w-0 overflow-x-auto lg:block"'));
  assert.ok(tradePage.includes('focus-within:ring-2'));
});

test('long profile usernames remain single-line and truncate safely', () => {
  assert.ok(profilePage.includes('max-w-[65%] truncate text-right font-mono'));
  assert.ok(settingsPage.includes('max-w-full truncate whitespace-nowrap text-sm font-semibold'));
});

test('normal users have an explicit account-closure request and retention explanation', () => {
  assert.ok(settingsPage.includes('handleRequestAccountClosure'));
  assert.ok(settingsPage.includes('open={isAccountClosureModalOpen}'));
  assert.ok(settingsPage.includes('Trade history, feedback, blocks, disputes and required financial records are retained'));
});

test('account closure queues private media then immediately hides public personal information', () => {
  assert.ok(deleteRoute.includes("from('account_deletion_cleanup_queue')"));
  assert.ok(deleteRoute.includes('ignoreDuplicates: true'));
  assert.ok(deleteRoute.includes("account_status: 'DELETION_PENDING'"));
  assert.ok(deleteRoute.includes('full_name: null'));
  assert.ok(deleteRoute.includes("display_name: 'Closed Account'"));
  assert.ok(deleteRoute.includes('avatar_url: null'));
  assert.ok(deleteRoute.includes('photo_url: null'));
  assert.ok(deleteRoute.includes('email: null'));
});

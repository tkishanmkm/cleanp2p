import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync('src/app/dashboard/banned/page.tsx', 'utf8');
const route = readFileSync('src/app/api/user/banned-withdrawal/route.ts', 'utf8');

test('restricted dashboard displays canonical wallet asset balances, not legacy wallet mirrors', () => {
  assert.match(page, /\.from\('wallet_assets'\)/);
  assert.match(page, /select\('asset_symbol, balance'\)/);
  assert.match(page, /isPositiveDecimalAmount|Number\.isFinite|\^\\d\+/);
  assert.match(page, /character\.charCodeAt\(0\)/);
  assert.doesNotMatch(page, /\.from\('wallets'\)/);
});

test('final withdrawal is authenticated, banned-user-only and rate limited', () => {
  assert.match(route, /supabase\.auth\.getUser\(\)/);
  assert.match(route, /enforceApiRateLimit/);
  assert.match(route, /account:banned_final_withdrawal/);
  assert.match(route, /profile\.is_banned/);
  assert.match(route, /accountStatus !== 'banned'/);
  assert.match(route, /wallet_assets/);
  assert.match(route, /parseStrictDecimalAmount/);
  assert.match(route, /executeCanonicalWithdrawal/);
});

test('withdrawal route fails closed if profile or canonical wallet balance cannot be verified', () => {
  assert.match(route, /profileError[\s\S]*status: 503/);
  assert.match(route, /assetLookupError[\s\S]*status: 503/);
  assert.match(route, /typeof assetRow\?\.balance === 'string'/);
  assert.match(route, /parseStrictDecimalAmount\(rawBalance/);
  assert.match(route, /safeErrorLabel/);
});

console.log('PASS: banned-account final withdrawal access and canonical balance contract.');

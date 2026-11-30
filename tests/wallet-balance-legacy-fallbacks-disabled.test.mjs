import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const helper = readFileSync('src/lib/wallet.ts', 'utf8');
const oldWalletRoute = readFileSync('src/app/api/wallet/route.ts', 'utf8');
const myAdsPage = readFileSync('src/app/(dashboard)/my-ads/page.tsx', 'utf8');
const normalizer = readFileSync('src/lib/wallet-balance-normalization.ts', 'utf8');

test('client balance helper only falls back to canonical wallet_assets', () => {
  assert.ok(helper.includes('/api/wallet/balance?'));
  assert.match(helper, /\.from\('wallet_assets'\)/);
  assert.doesNotMatch(helper, /\.from\('user_wallets'\)/);
  assert.doesNotMatch(helper, /\.from\('balances'\)/);
  assert.doesNotMatch(helper, /getSupabaseUserWallets/);
  assert.match(helper, /Fail closed to the canonical wallet_assets result/);
});

test('older wallet endpoint never falls back to user_wallets or wallets', () => {
  assert.match(oldWalletRoute, /\.from\('wallet_assets'\)/);
  assert.match(oldWalletRoute, /Canonical wallet balance is temporarily unavailable/);
  assert.doesNotMatch(oldWalletRoute, /\.from\('user_wallets'\)/);
  assert.doesNotMatch(oldWalletRoute, /\.from\('wallets'\)/);
});

test('normalizer uses only the deployed spendable and liability columns', () => {
  assert.match(normalizer, /finiteNonNegative\(row\.balance\)/);
  assert.match(normalizer, /finiteNonNegative\(row\.in_escrow\)/);
  assert.match(normalizer, /finiteNonNegative\(row\.in_withdrawal\)/);
  assert.doesNotMatch(normalizer, /row\.locked_balance/);
  assert.doesNotMatch(normalizer, /row\.reserved_balance/);
  assert.doesNotMatch(normalizer, /row\.locked_escrow/);
});

test('My Ads balance display cannot resurrect legacy or ad-snapshot amounts', () => {
  assert.match(myAdsPage, /useWallet\(\)/);
  assert.match(myAdsPage, /walletContextBalances\[coin as CryptoCurrency\]/);
  assert.doesNotMatch(myAdsPage, /userCoinBalances/);
  assert.doesNotMatch(myAdsPage, /available_crypto\s*\?\?/);
  assert.doesNotMatch(myAdsPage, /available_amount\s*\?\?/);
  assert.doesNotMatch(myAdsPage, /\.from\('wallet_assets'\)/);
  assert.doesNotMatch(myAdsPage, /\.from\('user_wallets'\)/);
});

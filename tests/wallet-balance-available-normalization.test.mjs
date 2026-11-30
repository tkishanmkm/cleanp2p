import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePrimaryWalletAssetBalance } from '../src/lib/wallet-balance-normalization.ts';
import { readFileSync } from 'node:fs';

const balanceRoute = readFileSync('src/app/api/wallet/balance/route.ts', 'utf8');

test('wallet balance API uses the spendable-balance normalizer for the primary wallet_assets source', () => {
  assert.match(balanceRoute, /normalizePrimaryWalletAssetBalance\(row\)/);
  assert.match(balanceRoute, /import \{ normalizePrimaryWalletAssetBalance \}/);
  assert.doesNotMatch(
    balanceRoute,
    /balanceMap\[coin\]\.available = Math\.max\(0, balanceMap\[coin\]\.available - diff\)/,
    'active escrow fallback must not debit the spendable balance again',
  );
});

test('wallet_assets balance remains spendable after escrow and withdrawal reservations', () => {
  const result = normalizePrimaryWalletAssetBalance({
    balance: 90,
    locked_balance: 0,
    in_escrow: 10,
    in_withdrawal: 5,
  });

  assert.deepEqual(result, {
    available: 90,
    inEscrow: 10,
    inWithdrawal: 5,
    total: 105,
  });
});

test('canonical wallet_assets buckets ignore legacy aliases and do not synthesize escrow from trade rows', () => {
  const result = normalizePrimaryWalletAssetBalance({
    available: '72.5',
    balance: 100,
    locked_balance: 400,
    reserved_balance: 350,
    locked_escrow: 300,
    in_escrow: 25,
    locked_withdrawal: 200,
    in_withdrawal: 7,
  });

  assert.deepEqual(result, {
    available: 100,
    inEscrow: 25,
    inWithdrawal: 7,
    total: 132,
  });
});

test('malformed and negative wallet values fail closed to non-negative display values', () => {
  const result = normalizePrimaryWalletAssetBalance({
    balance: 'not-a-number',
    in_escrow: -20,
    in_withdrawal: Number.NaN,
  }, -1);

  assert.deepEqual(result, {
    available: 0,
    inEscrow: 0,
    inWithdrawal: 0,
    total: 0,
  });
});

console.log('PASS: primary wallet display preserves spendable balance and reconciles lock aliases without double subtraction.');

test('wallet balance API uses only wallet_assets and fails unavailable instead of fabricating zero balances on DB read error', () => {
  assert.match(balanceRoute, /\.from\('wallet_assets'\)/);
  assert.match(balanceRoute, /walletAssetsError/);
  assert.match(balanceRoute, /status: 503/);
  assert.match(balanceRoute, /normalizePrimaryWalletAssetBalance\(row\)/);
  assert.doesNotMatch(balanceRoute, /\.from\('trades'\)|\.from\('p2p_trades'\)|activeEscrowMap/);
});

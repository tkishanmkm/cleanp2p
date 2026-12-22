import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const service = readFileSync('src/lib/services/withdrawalService.ts', 'utf8');
const quote = readFileSync('src/lib/withdrawal-fee-quote.ts', 'utf8');
const worker = readFileSync('src/jobs/withdrawalWorker.ts', 'utf8');
const activeDialog = readFileSync('src/components/wallets/withdraw-dialog.tsx', 'utf8');

test('withdrawal quote uses the same EVM sender, recipient, calldata, live gas and chain check as dispatch', () => {
  assert.match(quote, /getEvmHotWalletSigner\(network\)/);
  assert.match(quote, /provider\.getNetwork\(\)/);
  assert.match(quote, /provider\.estimateGas\(\{ from: address, to: destination, value \}\)/);
  assert.match(quote, /provider\.estimateGas\(\{ from: address, to: contractAddress, data \}\)/);
  assert.match(worker, /provider\.estimateGas\(\{ from: address, to: destination, value: nativeValue \}\)/);
  assert.match(worker, /provider\.estimateGas\(\{ from: address, to: contractAddress, data \}\)/);
});

test('withdrawal quote uses live TRON transfer energy, transaction size and current chain fee parameters', () => {
  assert.match(quote, /triggerConstantContract/);
  assert.match(quote, /triggerSmartContract/);
  assert.match(quote, /getEnergyFee/);
  assert.match(quote, /getTransactionFee/);
  assert.match(quote, /estimate\.energy_used/);
  assert.match(quote, /raw_data_hex/);
  assert.match(quote, /TRON_WITHDRAWAL_FEE_LIMIT_SUN/);
});

test('withdrawal quote rejects stale caches, fixed gas fallbacks and stale USD market prices', () => {
  assert.match(quote, /cache: 'no-store'/);
  assert.match(quote, /AbortSignal\.timeout/);
  assert.match(quote, /withdrawal_fee_multiplier/);
  assert.doesNotMatch(quote, /getCachedGasFees|FIXED_WITHDRAWAL_FEES_USD|baseFeeGwei = isBsc/);
});

test('the exact server-calculated decimal fee is passed to the atomic reservation RPC', () => {
  assert.match(service, /resolveAuthoritativeWithdrawalFee\([\s\S]*?assetSymbol[\s\S]*?networkCode[\s\S]*?validDestination[\s\S]*?strictAmount\.decimal/);
  assert.match(service, /p_fee: feeInfo\.feeCryptoText/);
  assert.match(service, /p_amount: strictAmount\.decimal/);
  assert.match(service, /WITHDRAWAL_FEE_QUOTE_UNAVAILABLE/);
  assert.match(activeDialog, /const ENABLED_WITHDRAWAL_NETWORKS: Record<string, string\[]> = \{\s*\};/);
});

test('server fee quote rounds up to token precision using exact integer atomic units', () => {
  assert.ok(quote.includes('BigInt(whole + retained)'));
  assert.ok(quote.includes('+ 1n;'));
  assert.match(quote, /getWithdrawalAmountDecimals\(asset, network\)/);
});

test('USD withdrawal limits use exact multiplication and conservative cent rounding', () => {
  assert.match(quote, /multiplyPositiveDecimalStringsCeil\(amount, String\(price\), 2\)/);
  assert.match(quote, /Promise<string>/);
  assert.match(service, /p_usd_equivalent: usdEquivalentText/);
  assert.match(service, /BigInt\(usdEquivalentText\.replace\('.', ''\)\) < 500n/);
});

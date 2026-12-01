import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareExactDecimalStrings,
  evaluateWithdrawalAccountEligibility,
  getWithdrawalAmountDecimals,
  isSupportedWithdrawalPair,
  normalizeWithdrawalNetwork,
  validateWithdrawalDestination,
} from '../src/lib/withdrawal-validation';

const activeVerifiedProfile = {
  id: '00000000-0000-4000-8000-000000000001',
  status: 'active',
  account_status: 'ACTIVE',
  kyc_status: 'approved',
  is_banned: false,
  is_restricted: false,
  is_suspended: false,
  is_on_hold: false,
  is_withdrawal_locked: false,
  is_emergency_frozen: false,
  is_minor_restricted: false,
  withdrawals_disabled: false,
  is_kyc_locked: false,
};

test('network aliases normalize to their canonical chain identifiers', () => {
  assert.equal(normalizeWithdrawalNetwork('TRON'), 'TRC20');
  assert.equal(normalizeWithdrawalNetwork('ETH'), 'ERC20');
  assert.equal(normalizeWithdrawalNetwork('ethereum'), 'ERC20');
  assert.equal(normalizeWithdrawalNetwork('BSC'), 'BEP20');
  assert.equal(normalizeWithdrawalNetwork('BTC_MAINNET'), 'BTC');
  assert.equal(normalizeWithdrawalNetwork('LTC_MAINNET'), 'LTC');
});

test('only end-to-end enabled withdrawal asset/network combinations are supported', () => {
  assert.equal(isSupportedWithdrawalPair('USDT', 'TRC20'), true);
  assert.equal(isSupportedWithdrawalPair('USDT', 'ERC20'), true);
  assert.equal(isSupportedWithdrawalPair('USDT', 'BEP20'), true);
  assert.equal(isSupportedWithdrawalPair('ETH', 'ETH'), true);
  assert.equal(isSupportedWithdrawalPair('BTC', 'BTC'), true);
  assert.equal(isSupportedWithdrawalPair('LTC', 'LTC'), true);
  assert.equal(isSupportedWithdrawalPair('USDC', 'ERC20'), false);
  assert.equal(isSupportedWithdrawalPair('USDT', 'BTC'), false);
});

test('amount precision follows the actual token/network contract', () => {
  assert.equal(getWithdrawalAmountDecimals('USDT', 'TRC20'), 6);
  assert.equal(getWithdrawalAmountDecimals('USDT', 'ERC20'), 6);
  assert.equal(getWithdrawalAmountDecimals('USDT', 'BEP20'), 18);
  assert.equal(getWithdrawalAmountDecimals('ETH', 'ETH'), 18);
  assert.equal(getWithdrawalAmountDecimals('BTC', 'BTC'), 8);
  assert.equal(getWithdrawalAmountDecimals('LTC', 'LTC'), 8);
});

test('EVM destination is accepted and returned in checksummed form', () => {
  const result = validateWithdrawalDestination('0x0000000000000000000000000000000000000001', 'ETH');
  assert.equal(result.valid, true);
  assert.equal(result.formatted, '0x0000000000000000000000000000000000000001');
  assert.equal(validateWithdrawalDestination('0x1234', 'ERC20').valid, false);
});

test('TRON destination uses TRON address validation and network binding', () => {
  const knownTronAddress = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  assert.equal(validateWithdrawalDestination(knownTronAddress, 'TRC20').valid, true);
  assert.equal(validateWithdrawalDestination('0x0000000000000000000000000000000000000001', 'TRC20').valid, false);
});

test('account eligibility requires an active, unblocked, Tier-2 KYC profile', () => {
  assert.deepEqual(evaluateWithdrawalAccountEligibility(activeVerifiedProfile), { eligible: true });
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, is_banned: true }).code, 'ACCOUNT_RESTRICTED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, is_restricted: true }).code, 'ACCOUNT_RESTRICTED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, is_suspended: true }).code, 'ACCOUNT_RESTRICTED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, is_on_hold: true }).code, 'ACCOUNT_RESTRICTED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, is_minor_restricted: true }).code, 'ACCOUNT_RESTRICTED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, account_status: 'SUSPENDED' }).code, 'ACCOUNT_RESTRICTED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, status: 'pending' }).code, 'ACCOUNT_RESTRICTED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, is_withdrawal_locked: true }).code, 'ACCOUNT_RESTRICTED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, is_emergency_frozen: true }).code, 'ACCOUNT_RESTRICTED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, withdrawals_disabled: true }).code, 'ACCOUNT_RESTRICTED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, kyc_status: null }).code, 'KYC_REQUIRED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, kyc_status: 'pending' }).code, 'KYC_REQUIRED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, kyc_status: 'rejected' }).code, 'KYC_REQUIRED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, is_kyc_locked: true }).code, 'KYC_REQUIRED');
  assert.equal(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, kyc_status: 'verified' }).eligible, true);
});

test('missing account status fails closed instead of treating a blank status as active', () => {
  assert.deepEqual(evaluateWithdrawalAccountEligibility({ ...activeVerifiedProfile, status: '', account_status: '' }), {
    eligible: false,
    code: 'ACCOUNT_STATUS_UNAVAILABLE',
    statusCode: 503,
  });
  assert.deepEqual(evaluateWithdrawalAccountEligibility(null), {
    eligible: false,
    code: 'ACCOUNT_STATUS_UNAVAILABLE',
    statusCode: 503,
  });
});

test('network minimum comparison preserves decimal precision without Number coercion', () => {
  assert.equal(compareExactDecimalStrings('9.999999999999999999', '10', 18), -1);
  assert.equal(compareExactDecimalStrings('10.000000000000000000', '10', 18), 0);
  assert.equal(compareExactDecimalStrings('10.000000000000000001', '10', 18), 1);
  assert.equal(compareExactDecimalStrings('1e-8', '0.00000001', 18), null);
  assert.equal(compareExactDecimalStrings('0.0000000000000000001', '0', 18), null);
});

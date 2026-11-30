import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const policy = readFileSync('src/lib/withdrawal-validation.ts', 'utf8');
const service = readFileSync('src/lib/services/withdrawalService.ts', 'utf8');
const migration = readFileSync('supabase/migrations/20261102195301_repair_withdrawal_end_to_end_contract.sql', 'utf8');

const requestStart = migration.indexOf('CREATE OR REPLACE FUNCTION public.request_withdrawal(');
const requestEnd = migration.indexOf('CREATE OR REPLACE FUNCTION public.request_withdrawal_idempotent(', requestStart);
assert.ok(requestStart >= 0 && requestEnd > requestStart, 'canonical request_withdrawal definition must be present');
const reservation = migration.slice(requestStart, requestEnd);

test('Tier 1/no-KYC cannot withdraw; only approved or verified KYC receives Tier 2 access', () => {
  assert.match(policy, /kycStatus !== 'approved' && kycStatus !== 'verified'/);
  assert.match(reservation, /lower\(coalesce\(v_profile\.kyc_status, ''\)\) NOT IN \('approved', 'verified'\)/);
  assert.match(service, /Approved Tier 2 identity verification is required/);
  assert.match(service, /evaluateWithdrawalAccountEligibility\(userProfile/);
});

test('withdrawal request applies per-transaction and rolling 24-hour USD caps from platform governance', () => {
  assert.match(reservation, /p_usd_equivalent > v_settings\.max_single_withdrawal_usd/);
  assert.match(reservation, /v_daily_total \+ p_usd_equivalent > v_settings\.daily_withdrawal_limit_usd/);
  assert.match(reservation, /v_requires_approval := p_usd_equivalent >= v_settings\.withdrawal_approval_threshold_usd/);
  assert.match(reservation, /created_at >= pg_catalog\.now\(\) - interval '24 hours'/);
  assert.match(service, /calculateWithdrawalUsdEquivalent\(assetSymbol, strictAmount\.decimal\)/);
  assert.match(service, /p_usd_equivalent: usdEquivalent/);
});

test('the database rechecks withdrawal lock, KYC lock, restriction and minor flags under a profile row lock', () => {
  assert.match(reservation, /FROM public\.profiles[\s\S]*?FOR UPDATE/);
  for (const flag of [
    'is_banned',
    'is_on_hold',
    'is_withdrawal_locked',
    'is_emergency_frozen',
    'is_suspended',
    'is_restricted',
    'withdrawals_disabled',
    'is_kyc_locked',
    'is_minor_restricted',
  ]) {
    assert.ok(reservation.includes(flag), `canonical reservation must check ${flag}`);
  }
});

test('missing active withdrawal USD history fails closed rather than bypassing the daily cap', () => {
  assert.match(reservation, /w\.usd_equivalent IS NULL/);
  assert.match(reservation, /Withdrawal daily-limit history requires reconciliation/);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const service = readFileSync('src/lib/services/withdrawalService.ts', 'utf8');
const security = readFileSync('src/lib/withdrawal-security.ts', 'utf8');
const config = readFileSync('src/components/wallets/withdraw-dialog.tsx', 'utf8');

test('withdrawal server requires explicit asset and network and enforces the canonical pair matrix', () => {
  assert.match(service, /typeof input\.asset !== 'string' \|\| !input\.asset\.trim\(\)/);
  assert.match(service, /A withdrawal network is required/);
  assert.match(service, /isSupportedWithdrawalPair\(assetSymbol, networkCode\)/);
  assert.match(service, /getWithdrawalAmountDecimals\(assetSymbol, networkCode\)/);
});

test('withdrawal server checks authoritative asset and asset-network registry flags', () => {
  assert.match(service, /\.from\('assets'\)[\s\S]*?\.eq\('code', assetSymbol\)[\s\S]*?assetConfig\.is_enabled !== true/);
  assert.match(service, /\.from\('asset_networks'\)[\s\S]*?\.eq\('asset_code', assetSymbol\)[\s\S]*?\.eq\('network_code', networkCode\)[\s\S]*?networkConfig\.is_enabled !== true/);
  assert.match(service, /min_withdrawal/);
  assert.match(service, /compareExactDecimalStrings\(strictAmount\.decimal, minWithdrawalText, 18\)/);
  assert.match(service, /WITHDRAWAL_NETWORK_CONFIG_UNAVAILABLE/);
});

test('withdrawal account gate includes KYC lock and fails closed when profile fields are unavailable', () => {
  assert.match(service, /is_kyc_locked/);
  assert.match(service, /evaluateWithdrawalAccountEligibility\(userProfile/);
  assert.match(service, /statusCode: 503/);
  assert.match(service, /if \(!pwdHold\.isAvailable\)/);
  assert.match(security, /if \(profileRes\.error \|\| !profileRes\.data \|\| settingsRes\.error \|\| !settingsRes\.data\)/);
  assert.match(security, /isAvailable: false/);
});

test('the withdrawal UI remains disabled when no payout network has been certified', () => {
  assert.match(config, /const ENABLED_WITHDRAWAL_NETWORKS: Record<string, string\[]> = \{\s*\};/);
});

test('server continues using only the canonical idempotent reservation and replay RPCs', () => {
  assert.match(service, /'get_withdrawal_idempotency_replay'/);
  assert.match(service, /rpc\('request_withdrawal_idempotent'/);
  assert.doesNotMatch(service, /rpc\('request_withdrawal',/);
  assert.match(service, /process\.env\.ENABLE_WITHDRAWALS !== 'true'/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261129093044_enforce_internal_transfer_participant_eligibility.sql',
  'utf8',
);
const errorCodeMigration = readFileSync(
  'supabase/migrations/20261129093335_internal_transfer_asset_error_code.sql',
  'utf8',
);
const route = readFileSync('src/app/api/wallet/transfer/route.ts', 'utf8');
const accountGuard = readFileSync('src/lib/transfer-account-status.ts', 'utf8');

test('canonical transfer eligibility is checked inside the service-only RPC before new financial writes', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.validate_internal_transfer_participants/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.validate_internal_transfer_participants[\s\S]*TO service_role, postgres/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.validate_internal_transfer_participants[\s\S]*FROM PUBLIC, anon, authenticated/i);
  assert.match(migration, /v_participant_preflight := public\.validate_internal_transfer_participants/i);
  assert.match(migration, /SET search_path = ''/i);
});

test('self transfers, either-side blocks, suspended/held/restricted accounts are rejected', () => {
  assert.match(migration, /SELF_TRANSFER_BLOCKED/);
  assert.match(migration, /USER_BLOCKED_TRANSFER/);
  assert.match(migration, /v_sender\.blocked_users/);
  assert.match(migration, /v_recipient\.blocked_users/);
  for (const flag of ['is_banned', 'is_restricted', 'is_suspended', 'is_minor_restricted', 'is_emergency_frozen', 'is_on_hold']) {
    assert.match(migration, new RegExp('v_sender\\.' + flag));
    assert.match(migration, new RegExp('v_recipient\\.' + flag));
  }
  assert.match(migration, /account_status/);
  assert.match(migration, /status::TEXT/);
});

test('only enabled canonical assets in the internal-transfer allowlist can be transferred', () => {
  assert.match(migration, /v_asset_code NOT IN \('USDT', 'BTC', 'ETH', 'LTC'\)/);
  assert.match(migration, /FROM public\.assets[\s\S]*WHERE code = v_asset_code/i);
  assert.match(migration, /v_asset_enabled IS DISTINCT FROM TRUE/);
  assert.match(migration, /TRANSFER_ASSET_DISABLED/);
  assert.match(errorCodeMigration, /UNSUPPORTED_TRANSFER_ASSET/);
});

test('route loads both private block lists and rejects a block in either direction', () => {
  assert.match(route, /blocked_users, account_status, status/);
  assert.match(route, /senderBlocksRecipient/);
  assert.match(route, /recipientBlocksSender/);
  assert.match(route, /USER_BLOCKED_TRANSFER/);
  assert.match(route, /Object\.prototype\.hasOwnProperty\.call\(SAFE_TRANSFER_REJECTION_MESSAGES, candidateCode\)/);
  assert.match(route, /code: safeCode/);
  assert.doesNotMatch(route, /error:\s*transferData\?\.error/);
  assert.match(route, /is_on_hold/);
  assert.match(accountGuard, /profile\.is_on_hold/);
  assert.match(accountGuard, /'ON_HOLD'[\s\S]*'HOLD'/);
});

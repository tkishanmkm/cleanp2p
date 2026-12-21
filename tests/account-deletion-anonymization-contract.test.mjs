import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261221162457_anonymize_deleted_trade_display_snapshots.sql',
  'utf8',
);
const request = readFileSync('src/app/api/user/delete-account/route.ts', 'utf8');

test('account closure retains trade, feedback and chat ledgers but anonymizes public name snapshots', () => {
  assert.match(migration, /UPDATE public\.p2p_trades/);
  assert.match(migration, /buyer_display_name_snapshot = CASE/);
  assert.match(migration, /seller_display_name_snapshot = CASE/);
  assert.match(migration, /UPDATE public\.feedback AS f[\s\S]*from_username = 'Deleted Account'/);
  assert.match(migration, /UPDATE public\.trade_messages AS m[\s\S]*sender_username = 'Deleted Account'/);
  assert.match(migration, /UPDATE public\.trade_system_events AS e[\s\S]*sender_username = 'Deleted Account'/);
  assert.match(migration, /UPDATE public\.public_profiles AS pp[\s\S]*avatar_url = NULL[\s\S]*photo_url = NULL/);
  assert.doesNotMatch(migration, /DELETE FROM public\.(p2p_trades|trades|feedback|trade_messages|trade_system_events|blocked_users|user_blocks)/i);
});

test('account deletion keeps the grace period and blocks deletion with active/disputed trades', () => {
  assert.match(request, /ACCOUNT_DELETION_GRACE_PERIOD_DAYS = 20/);
  assert.match(request, /ACTIVE_TRADES_BLOCK_ACCOUNT_DELETION/);
  assert.match(request, /TERMINAL_TRADE_STATUSES/);
  assert.match(request, /ban_duration: '876000h'/);
  assert.match(request, /DELETION_PENDING/);
});

test('identity metadata removal remains internal and does not delete the Auth row', () => {
  assert.match(migration, /UPDATE auth\.users AS u/);
  assert.match(migration, /raw_user_meta_data = COALESCE/);
  assert.doesNotMatch(migration, /DELETE FROM auth\.users/);
  assert.match(migration, /'email'/);
});

console.log('PASS: account-deletion public anonymisation contract.');

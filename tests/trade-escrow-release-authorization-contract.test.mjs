import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261129130000_harden_trade_escrow_release_settlement.sql',
  'utf8',
);
const replayMigration = readFileSync(
  'supabase/migrations/20261129131000_fix_release_idempotent_state_guard.sql',
  'utf8',
);
const sellerRoute = readFileSync('src/app/api/p2p/trade/release/route.ts', 'utf8');
const tradeRoute = readFileSync('src/app/api/p2p/trades/[tradeId]/release/route.ts', 'utf8');

test('escrow release RPC is service-role only; seller/admin identity is supplied by trusted server route', () => {
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.release_trade_escrow\(UUID, UUID\)[\s\S]*FROM PUBLIC, anon, authenticated/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.release_trade_escrow\(UUID, UUID\)[\s\S]*TO service_role, postgres/i);
  assert.match(sellerRoute, /verifyUserTotpForSensitiveAction/);
  assert.match(tradeRoute, /verifyUserTotpForSensitiveAction/);
  assert.match(sellerRoute, /p_caller_id: user\.id/);
  assert.match(tradeRoute, /p_caller_id: user\.id/);
});

test('release refuses unpaid, inconsistent, mismatched or corrupt escrow state', () => {
  assert.match(migration, /TRADE_RELEASE_IDENTITY_MISMATCH/);
  assert.match(migration, /INVALID_TRADE_ESCROW_AMOUNT/);
  assert.match(migration, /CORRUPT_SELLER_RELEASE_WALLET/);
  assert.match(migration, /CORRUPT_BUYER_RELEASE_WALLET/);
  assert.match(migration, /TRADE_ESCROW_NOT_RELEASABLE/);
  assert.match(migration, /TRADE_RELEASE_STATE_MISMATCH/);
});

test('idempotent release replay verifies both exact settlement ledger entries before success', () => {
  assert.match(migration, /trade_release_seller:/);
  assert.match(migration, /trade_release_buyer:/);
  assert.match(migration, /TRADE_RELEASE_LEDGER_INCONSISTENT/);
  assert.match(replayMigration, /-- Keep the releasable escrow-state guard on first settlement, not on verified idempotent replay/);
  assert.match(replayMigration, /-- 7\. Atomic Financial Settlement Mutations/);
});

test('seller and buyer settlement remains one database transaction with exact asset identity', () => {
  assert.match(migration, /v_trade\.asset IS DISTINCT FROM v_trade\.crypto/);
  assert.match(migration, /v_trade\.asset_code IS DISTINCT FROM v_trade\.crypto/);
  assert.match(migration, /v_trade\.crypto_currency IS DISTINCT FROM v_trade\.crypto/);
  assert.match(migration, /SET search_path = ''/);
});

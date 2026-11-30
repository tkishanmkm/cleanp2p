import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const grants = readFileSync('supabase/migrations/20261129160000_harden_financial_table_grants_and_policies.sql', 'utf8');
const chatSender = readFileSync('supabase/migrations/20261129161000_bind_trade_message_sender_to_auth_identity.sql', 'utf8');

test('financial wallet and ledger tables are client read-only with no anonymous privileges', () => {
  assert.match(grants, /REVOKE ALL ON TABLE[\s\S]*public\.ledger_entries[\s\S]*FROM PUBLIC, anon/);
  assert.match(grants, /REVOKE INSERT, UPDATE, DELETE ON TABLE[\s\S]*public\.wallet_assets[\s\S]*FROM authenticated/);
  assert.match(grants, /GRANT SELECT ON TABLE[\s\S]*public\.wallet_assets[\s\S]*TO authenticated/);
  assert.match(grants, /REVOKE ALL ON TABLE[\s\S]*public\.hot_wallet_config[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(grants, /REVOKE ALL ON TABLE[\s\S]*public\.platform_ledger_entries[\s\S]*FROM PUBLIC, anon, authenticated/);
});

test('deposits, withdrawals and wallet snapshots expose only owner rows plus explicit admin read access', () => {
  for (const table of ['deposits', 'withdrawals', 'wallet_assets', 'wallet_transactions', 'wallets', 'wallet_balances', 'user_wallets', 'ledger_entries', 'onchain_deposits']) {
    assert.match(grants, new RegExp(`CREATE POLICY ${table === 'deposits' ? 'deposits_owner_select' : table + '_admin_select'}`));
  }
  assert.match(grants, /CREATE POLICY deposits_owner_select[\s\S]*user_id = \(SELECT auth\.uid\(\)\)/);
  assert.match(grants, /CREATE POLICY deposits_admin_select[\s\S]*public\.is_admin\(\)/);
  assert.match(grants, /CREATE POLICY withdrawals_admin_select[\s\S]*public\.is_admin\(\)/);
});

test('canonical and legacy trade state tables are read-only to authenticated participants', () => {
  assert.match(grants, /REVOKE INSERT, UPDATE, DELETE ON TABLE public\.trades, public\.p2p_trades FROM authenticated/);
  assert.match(grants, /DROP POLICY IF EXISTS trades_update_policy/);
  assert.match(grants, /DROP POLICY IF EXISTS "Users can update their own trades"/);
  assert.match(grants, /DROP POLICY IF EXISTS "Trade chat participants can send messages"/);
  assert.match(grants, /REVOKE INSERT, UPDATE, DELETE ON TABLE public\.trade_chat_messages FROM authenticated/);
  assert.match(grants, /REVOKE UPDATE, DELETE ON TABLE public\.trade_messages FROM authenticated/);
});

test('legacy attachments/disputes/reports are server-only; authenticated moderator writes remain RLS-admin-gated', () => {
  assert.match(grants, /public\.trade_attachments,[\s\S]*public\.trade_disputes,[\s\S]*public\.trade_files,[\s\S]*public\.trade_reports[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(grants, /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.trade_moderator_participations TO authenticated/);
});

test('trade chat sender identity is always the authenticated principal, including moderators', () => {
  assert.match(chatSender, /sender_id = \(\(SELECT auth\.uid\(\)\)\)::text/);
  assert.match(chatSender, /public\.is_admin\(\)/);
  assert.match(chatSender, /COALESCE\(is_moderator, false\) = false/);
  assert.match(chatSender, /FROM public\.trades t/);
});

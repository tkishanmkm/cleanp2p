import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261129023643_retire_legacy_financial_mutation_rpcs.sql',
  'utf8',
);
const tableMigration = readFileSync(
  'supabase/migrations/20261129023946_revoke_legacy_p2p_orders_dml.sql',
  'utf8',
);
const adminMigration = readFileSync(
  'supabase/migrations/20261129024207_retire_legacy_admin_balance_overloads.sql',
  'utf8',
);

const retired = [
  'auto_cancel_expired_p2p_trades(integer)',
  'cancel_expired_trades()',
  'expire_unpaid_p2p_trades(integer)',
  'refund_p2p_escrow(uuid,uuid,numeric,text)',
  'complete_trade(uuid)',
  'complete_trade_atomic(uuid)',
  'credit_user_balance(uuid,text,text,numeric)',
  'refund_trade_escrow_to_seller(uuid,uuid,text)',
  'release_escrow_to_buyer(uuid)',
];

test('legacy p2p_orders and superseded ledger writers are revoked from app roles', () => {
  for (const signature of retired) {
    const revokeStart = migration.indexOf('REVOKE EXECUTE ON FUNCTION public.' + signature);
    assert.ok(revokeStart >= 0, 'missing app-role revoke for ' + signature);
    const revokeBlock = migration.slice(revokeStart, revokeStart + 240);
    assert.ok(
      revokeBlock.includes('FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin'),
      'missing complete role revoke for ' + signature,
    );

    const grantText = 'GRANT EXECUTE ON FUNCTION public.' + signature + ' TO postgres';
    assert.ok(migration.includes(grantText), 'missing PostgreSQL-owner maintenance grant for ' + signature);
  }
});

test('retirement is non-destructive and records an explicit reason', () => {
  assert.equal(migration.includes('DROP FUNCTION'), false);
  assert.equal(migration.includes('DROP TABLE'), false);
  assert.equal(migration.includes('TRUNCATE'), false);
  assert.equal(migration.includes('DELETE FROM'), false);
  assert.ok(migration.includes('RETIRED: legacy p2p_orders'));
  assert.ok(migration.includes('RETIRED: superseded trade settlement writer'));
  assert.ok(migration.includes('RETIRED: superseded direct wallet credit writer'));
});

test('legacy admin balance adjustment overloads are retired while the audited wallet_assets RPC is retained', () => {
  const overloads = [
    'admin_adjust_balance(varchar,uuid,varchar,varchar,numeric,text)',
    'admin_adjust_balance(text,uuid,varchar,varchar,numeric)',
    'admin_adjust_balance(text,uuid,text,text,numeric)',
    'admin_adjust_balance(uuid,uuid,text,text,numeric,text)',
  ];
  for (const signature of overloads) {
    const start = adminMigration.indexOf('REVOKE EXECUTE ON FUNCTION public.' + signature);
    assert.ok(start >= 0, 'missing admin legacy revoke for ' + signature);
    assert.ok(
      adminMigration.slice(start, start + 240).includes('FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin'),
      'legacy admin overload remains executable by service role: ' + signature,
    );
    assert.ok(adminMigration.includes('GRANT EXECUTE ON FUNCTION public.' + signature + ' TO postgres'));
  }
  assert.doesNotMatch(adminMigration, /REVOKE EXECUTE ON FUNCTION public\.admin_adjust_wallet_asset_balance/);
});

test('retired p2p_orders table is read-only for service role', () => {
  assert.match(tableMigration, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER[\s\S]*FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(tableMigration, /GRANT SELECT ON TABLE public\.p2p_orders TO service_role/);
  assert.doesNotMatch(tableMigration, /DROP TABLE|DELETE FROM public\.p2p_orders|TRUNCATE public\.p2p_orders/);
});

test('the current canonical financial RPCs are not revoked by this migration', () => {
  for (const current of [
    'process_deposit_atomic',
    'execute_internal_transfer',
    'initiate_trade_with_escrow',
    'release_trade_escrow',
    'cancel_p2p_trade',
    'expire_p2p_trade',
    'request_withdrawal_idempotent',
    'complete_onchain_withdrawal',
    'process_failed_withdrawal',
    'admin_adjust_wallet_asset_balance',
  ]) {
    assert.equal(
      migration.includes('REVOKE EXECUTE ON FUNCTION public.' + current + '('),
      false,
      'canonical RPC unexpectedly revoked: ' + current,
    );
  }
});

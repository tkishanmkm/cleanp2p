import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const auditMigration = readFileSync(
  'supabase/migrations/20261129023237_step50_financial_ledger_audit_context.sql',
  'utf8',
);
test('shared ledger audit metadata validates actor, reason, reference and idempotency fields', () => {
  assert.match(auditMigration, /CREATE OR REPLACE FUNCTION public\.attach_ledger_audit_context/);
  for (const field of ['actor_type', 'actor_id', 'reason_code', 'reason', 'reference_type', 'reference_id', 'idempotency_key']) {
    assert.ok(auditMigration.includes("'" + field + "'"), 'missing audit field ' + field);
  }
  assert.match(auditMigration, /p_actor_type NOT IN \('user', 'admin', 'system', 'blockchain_provider'\)/);
  assert.match(auditMigration, /p_idempotency_key !~ '\^\[A-Za-z0-9\._:-\]\{8,180\}\$'/);
  assert.match(auditMigration, /REVOKE ALL ON FUNCTION public\.attach_ledger_audit_context/);
});

test('platform ledger entries receive a standard system actor and immutable audit replay check', () => {
  assert.match(auditMigration, /v_metadata := public\.attach_ledger_audit_context/);
  assert.match(auditMigration, /v_existing\.metadata->>'actor_type' IS DISTINCT FROM v_metadata->>'actor_type'/);
  assert.match(auditMigration, /v_existing\.metadata->>'reason_code' IS DISTINCT FROM v_metadata->>'reason_code'/);
  assert.match(auditMigration, /v_existing\.metadata->>'reference_id' IS DISTINCT FROM v_metadata->>'reference_id'/);
  assert.match(auditMigration, /v_existing\.metadata->>'idempotency_key' IS DISTINCT FROM v_metadata->>'idempotency_key'/);
  assert.match(auditMigration, /CREATE TRIGGER enforce_platform_ledger_audit_context/);
});

test('deposit and transfer ledger legs carry event idempotency and source actor', () => {
  assert.match(auditMigration, /public\.process_deposit_atomic[\s\S]*?blockchain_provider|public\.process_deposit_atomic[\s\S]*?deposit_ingest_service/);
  assert.match(auditMigration, /deposit_credit:' \|\| v_deposit_id::text/);
  assert.match(auditMigration, /internal_transfer_sent/);
  assert.match(auditMigration, /internal_transfer_received/);
  assert.match(auditMigration, /transfer_sent:' \|\| v_transfer_id::text/);
  assert.match(auditMigration, /transfer_received:' \|\| v_transfer_id::text/);
  assert.match(auditMigration, /internal_transfer_fee_collected/);
});

test('P2P lock, release, cancel and expiry records identify the caller or system actor', () => {
  assert.match(auditMigration, /p2p_trade_escrow_locked/);
  assert.match(auditMigration, /p2p_trade_escrow_released/);
  assert.match(auditMigration, /p2p_trade_escrow_refunded/);
  assert.match(auditMigration, /p2p_trade_expired/);
  assert.match(auditMigration, /CASE WHEN v_is_admin THEN 'admin' ELSE 'user' END/);
  assert.match(auditMigration, /CASE WHEN v_is_service_role THEN 'system' ELSE 'admin' END/);
  assert.match(auditMigration, /trade_release_seller:' \|\| p_trade_id::text/);
  assert.match(auditMigration, /trade_release_buyer:' \|\| p_trade_id::text/);
});

test('withdrawal reservation, completion, refund and admin rejection identify their actors', () => {
  assert.match(auditMigration, /user_withdrawal_requested/);
  assert.match(auditMigration, /withdrawal_confirmed_onchain/);
  assert.match(auditMigration, /withdrawal_failure_refund/);
  assert.match(auditMigration, /admin_withdrawal_rejected/);
  assert.match(auditMigration, /withdrawal_confirmation_worker/);
  assert.match(auditMigration, /withdrawal_recovery_worker/);
  assert.match(auditMigration, /'actor_id', p_admin_id::text/);
});

test('admin wallet adjustment preserves admin identity, reason and wallet reference', () => {
  assert.match(auditMigration, /admin_wallet_balance_adjustment/);
  assert.match(auditMigration, /'actor_id', p_admin_id::text/);
  assert.match(auditMigration, /'reference_type', 'wallet_assets'/);
  assert.match(auditMigration, /'reference_id', v_reference/);
});

test('withdrawal_reserved positive gross ledger amount reconciles using negative available_delta', () => {
  assert.match(auditMigration, /withdrawal_reserved[\s\S]*?available_delta/);
  assert.match(auditMigration, /-le\.amount/);
  assert.match(auditMigration, /withdrawal_reserved[\s\S]*?available_delta/);
  assert.match(auditMigration, /withdrawal_pending[\s\S]*?available_delta/);
});

test('all live active canonical financial RPCs are included in the forward patch map', () => {
  for (const functionName of [
    'record_platform_ledger_entry',
    'process_deposit_atomic',
    'execute_internal_transfer',
    'initiate_trade_with_escrow',
    'release_trade_escrow',
    'cancel_p2p_trade',
    'expire_p2p_trade',
    'request_withdrawal',
    'complete_onchain_withdrawal',
    'process_failed_withdrawal',
    'reject_withdrawal_pending_approval',
    'admin_adjust_wallet_asset_balance',
  ]) {
    assert.ok(auditMigration.includes('public.' + functionName + '('), 'missing RPC patch: ' + functionName);
  }
});

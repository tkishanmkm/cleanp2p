import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261129150000_add_trade_escrow_ledger_reconciliation.sql',
  'utf8',
);
const initiate = readFileSync(
  'supabase/migrations/20261129023237_step50_financial_ledger_audit_context.sql',
  'utf8',
);
const release = readFileSync(
  'supabase/migrations/20261129130000_harden_trade_escrow_release_settlement.sql',
  'utf8',
);
const cancelExpiry = readFileSync(
  'supabase/migrations/20261129140000_harden_trade_cancel_expiry_replay.sql',
  'utf8',
);
const expiryKey = readFileSync(
  'supabase/migrations/20261129142000_fix_expiry_replay_idempotency_key.sql',
  'utf8',
);

test('read-only reconciliation is a service-role-only postgres-owned security definer with empty search path', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.reconcile_trade_escrow_ledger\(p_trade_id uuid\)/);
  assert.match(migration, /SECURITY DEFINER[\s\S]*SET search_path = ''/);
  assert.match(migration, /ALTER FUNCTION public\.reconcile_trade_escrow_ledger\(UUID\) OWNER TO postgres/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.reconcile_trade_escrow_ledger\(UUID\)[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.reconcile_trade_escrow_ledger\(UUID\)[\s\S]*TO service_role, postgres/);
});

test('reconciliation verifies exact lock, paired release, cancellation and expiry ledger identity', () => {
  assert.match(migration, /trade_escrow_lock:/);
  assert.match(migration, /trade_release_seller:/);
  assert.match(migration, /trade_release_buyer:/);
  assert.match(migration, /trade_cancel_refund:/);
  assert.match(migration, /trade_expire:/);
  assert.match(migration, /TRADE_AND_ESCROW_STATES_INCONSISTENT/);
  assert.match(migration, /CONFLICTING_TERMINAL_LEDGER_EXISTS/);
});

test('reconciliation distinguishes active, disputed, released, cancelled and expired state pairs', () => {
  assert.match(migration, /v_state IN \('created', 'pending', 'active', 'escrow_locked', 'payment_sent', 'paid', 'buyer_marked_paid'\)/);
  assert.match(migration, /v_state IN \('disputed', 'dispute'\)/);
  assert.match(migration, /v_state IN \('completed', 'released'\)/);
  assert.match(migration, /v_state = 'cancelled'/);
  assert.match(migration, /v_state = 'expired'/);
});

test('financial mutation routines write the lock/release/refund ledger events reconciled by the RPC', () => {
  assert.match(initiate, /trade_escrow_lock:/);
  assert.match(release, /trade_release_seller:/);
  assert.match(release, /trade_release_buyer:/);
  assert.match(cancelExpiry, /trade_cancel_refund:/);
  assert.match(expiryKey, /trade_expire:/);
});

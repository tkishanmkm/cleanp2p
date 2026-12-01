import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261129100016_add_trade_escrow_ledger_reconciliation.sql',
  'utf8',
);
const financialAudit = readFileSync(
  'supabase/migrations/20261129023237_step50_financial_ledger_audit_context.sql',
  'utf8',
);

function sectionBetween(startMarker, endMarker) {
  const start = financialAudit.indexOf(startMarker);
  assert.ok(start >= 0, `Missing financial ledger patch section: ${startMarker}`);
  const end = financialAudit.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `Missing next financial ledger patch section: ${endMarker}`);
  return financialAudit.slice(start, end);
}

const initiatePatch = sectionBetween(
  '-- P2P escrow initiation: the authenticated/trusted caller is the actor.',
  '-- P2P escrow release: user/admin actor is the actual authenticated caller.',
);
const releasePatch = sectionBetween(
  '-- P2P escrow release: user/admin actor is the actual authenticated caller.',
  '-- P2P cancellation refund: preserve the supplied reason and actual caller.',
);
const cancelPatch = sectionBetween(
  '-- P2P cancellation refund: preserve the supplied reason and actual caller.',
  '-- Explicit single-trade expiry route:',
);
const expiryPatch = sectionBetween(
  '-- Explicit single-trade expiry route:',
  '-- Withdrawal reservation:',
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

test('financial audit migration attaches immutable idempotency keys to each escrow lifecycle mutation', () => {
  assert.match(initiatePatch, /public\.initiate_trade_with_escrow/);
  assert.match(initiatePatch, /trade_escrow_lock:/);

  assert.match(releasePatch, /public\.release_trade_escrow\(uuid,uuid\)/);
  assert.match(releasePatch, /trade_release_seller:/);
  assert.match(releasePatch, /trade_release_buyer:/);

  assert.match(cancelPatch, /public\.cancel_p2p_trade\(uuid,uuid,text\)/);
  assert.match(cancelPatch, /trade_cancel_refund:/);

  assert.match(expiryPatch, /public\.expire_p2p_trade\(uuid\)/);
  assert.match(expiryPatch, /trade_expire:/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const cancelExpiry = readFileSync('supabase/migrations/20261129140000_harden_trade_cancel_expiry_replay.sql', 'utf8');
const identityCast = readFileSync('supabase/migrations/20261129141000_fix_trade_refund_ledger_identity_cast.sql', 'utf8');
const expiryKey = readFileSync('supabase/migrations/20261129142000_fix_expiry_replay_idempotency_key.sql', 'utf8');
const disputeReplay = readFileSync('supabase/migrations/20261129143000_verify_dispute_settlement_on_replay.sql', 'utf8');
const retireLegacy = readFileSync('supabase/migrations/20261129144000_retire_legacy_trade_cancel_rpc.sql', 'utf8');

test('participant cancellation is identity-bound and paid refunds require an active dispute and admin', () => {
  assert.match(cancelExpiry, /TRADE_REFUND_IDENTITY_MISMATCH/);
  assert.match(cancelExpiry, /v_is_paid AND NOT \(v_is_admin AND v_is_disputed\)/);
  assert.match(cancelExpiry, /TRADE_REFUND_LEDGER_MISSING/);
  assert.match(cancelExpiry, /trade_cancel_refund:/);
});

test('expiry replay requires its exact seller refund and distinguishes cancelled from expired', () => {
  assert.match(cancelExpiry, /TRADE_EXPIRY_LEDGER_MISSING/);
  assert.match(cancelExpiry, /TRADE_CANCELLATION_LEDGER_MISSING/);
  assert.match(identityCast, /le\.user_id::text = v_trade\.seller_id::text/);
  assert.match(expiryKey, /trade_expire:/);
});

test('resolved dispute replay verifies the matching winner settlement and admin audit record', () => {
  assert.match(disputeReplay, /DISPUTE_BUYER_SETTLEMENT_MISSING/);
  assert.match(disputeReplay, /DISPUTE_SELLER_SETTLEMENT_MISSING/);
  assert.match(disputeReplay, /DISPUTE_RESOLUTION_AUDIT_MISSING/);
  assert.match(disputeReplay, /trade_release_buyer:/);
  assert.match(disputeReplay, /trade_cancel_refund:/);
  assert.match(disputeReplay, /RESOLVE_TRADE_DISPUTE/);
});

test('legacy escrow mutation RPCs are unavailable to API and worker roles', () => {
  assert.match(cancelExpiry, /REVOKE ALL ON FUNCTION public\.admin_resolve_dispute[\s\S]*FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(retireLegacy, /REVOKE ALL ON FUNCTION public\.cancel_trade_and_release_escrow[\s\S]*FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(retireLegacy, /TO postgres/);
});

test('all modified security-definer routines retain an empty search path', () => {
  assert.match(cancelExpiry, /ALTER FUNCTION public\.cancel_p2p_trade\(UUID, UUID, TEXT\) SET search_path = ''/);
  assert.match(cancelExpiry, /ALTER FUNCTION public\.expire_p2p_trade\(UUID\) SET search_path = ''/);
  assert.match(disputeReplay, /ALTER FUNCTION public\.resolve_trade_dispute\(UUID, TEXT, UUID, UUID\) SET search_path = ''/);
});

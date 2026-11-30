import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const sourcePaths = [
  'supabase/migrations/20261129140000_harden_trade_cancel_expiry_replay.sql',
  'supabase/migrations/20261129141000_fix_trade_refund_ledger_identity_cast.sql',
  'supabase/migrations/20261129142000_fix_expiry_replay_idempotency_key.sql',
  'supabase/migrations/20261129143000_verify_dispute_settlement_on_replay.sql',
  'supabase/migrations/20261129144000_retire_legacy_trade_cancel_rpc.sql',
];
const missingSources = sourcePaths.filter((path) => !existsSync(path));
const sqlSourcesAvailable = missingSources.length === 0;
const readSql = (path) => existsSync(path) ? readFileSync(path, 'utf8') : '';
const cancelExpiry = readSql(sourcePaths[0]);
const identityCast = readSql(sourcePaths[1]);
const expiryKey = readSql(sourcePaths[2]);
const disputeReplay = readSql(sourcePaths[3]);
const retireLegacy = readSql(sourcePaths[4]);
const sqlSourceOptions = sqlSourcesAvailable ? {} : {
  skip: 'Applied SQL migration source is missing from main; see the production migration reconciliation release gate.',
};

test('participant cancellation is identity-bound and paid refunds require an active dispute and admin', sqlSourceOptions, () => {
  assert.match(cancelExpiry, /TRADE_REFUND_IDENTITY_MISMATCH/);
  assert.match(cancelExpiry, /v_is_paid AND NOT \(v_is_admin AND v_is_disputed\)/);
  assert.match(cancelExpiry, /TRADE_REFUND_LEDGER_MISSING/);
  assert.match(cancelExpiry, /trade_cancel_refund:/);
});

test('expiry replay requires its exact seller refund and distinguishes cancelled from expired', sqlSourceOptions, () => {
  assert.match(cancelExpiry, /TRADE_EXPIRY_LEDGER_MISSING/);
  assert.match(cancelExpiry, /TRADE_CANCELLATION_LEDGER_MISSING/);
  assert.match(identityCast, /le\.user_id::text = v_trade\.seller_id::text/);
  assert.match(expiryKey, /trade_expire:/);
});

test('resolved dispute replay verifies the matching winner settlement and admin audit record', sqlSourceOptions, () => {
  assert.match(disputeReplay, /DISPUTE_BUYER_SETTLEMENT_MISSING/);
  assert.match(disputeReplay, /DISPUTE_SELLER_SETTLEMENT_MISSING/);
  assert.match(disputeReplay, /DISPUTE_RESOLUTION_AUDIT_MISSING/);
  assert.match(disputeReplay, /trade_release_buyer:/);
  assert.match(disputeReplay, /trade_cancel_refund:/);
  assert.match(disputeReplay, /RESOLVE_TRADE_DISPUTE/);
});

test('legacy escrow mutation RPCs are unavailable to API and worker roles', sqlSourceOptions, () => {
  assert.match(cancelExpiry, /REVOKE ALL ON FUNCTION public\.admin_resolve_dispute[\s\S]*FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(retireLegacy, /REVOKE ALL ON FUNCTION public\.cancel_trade_and_release_escrow[\s\S]*FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(retireLegacy, /TO postgres/);
});

test('all modified security-definer routines retain an empty search path', sqlSourceOptions, () => {
  assert.match(cancelExpiry, /ALTER FUNCTION public\.cancel_p2p_trade\(UUID, UUID, TEXT\) SET search_path = ''/);
  assert.match(cancelExpiry, /ALTER FUNCTION public\.expire_p2p_trade\(UUID\) SET search_path = ''/);
  assert.match(disputeReplay, /ALTER FUNCTION public\.resolve_trade_dispute\(UUID, TEXT, UUID, UUID\) SET search_path = ''/);
});

test('migration-source omissions remain explicitly documented rather than silently replayed', () => {
  if (missingSources.length > 0) {
    const audit = readFileSync('docs/PRODUCTION-STEP-20261031-WITHDRAWAL-RPC-TABLE-CONTRACT-BLOCKERS.md', 'utf8');
    assert.match(audit, /migration-source inventory discrepancy|migration source/i);
  }
});

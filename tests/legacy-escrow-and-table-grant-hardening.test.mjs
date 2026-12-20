import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const legacyEscrow = readFileSync(
  new URL('../supabase/migrations/20261220280000_retire_legacy_admin_escrow_service_rpc.sql', import.meta.url),
  'utf8',
);
const grantTightening = readFileSync(
  new URL('../supabase/migrations/20261220281000_tighten_feedback_and_utxo_table_grants.sql', import.meta.url),
  'utf8',
);

test('legacy admin escrow RPCs cannot be called by API/browser roles', () => {
  for (const statement of [
    'REVOKE ALL ON FUNCTION public.admin_refund_escrow(character varying,uuid,text)',
    'REVOKE ALL ON FUNCTION public.admin_release_escrow(character varying,uuid,text)',
    'REVOKE ALL ON FUNCTION public.admin_resolve_dispute(uuid,uuid,text,text)',
  ]) assert.ok(legacyEscrow.includes(statement), statement);
  assert.ok(legacyEscrow.includes('FROM PUBLIC, anon, authenticated, service_role'));
  assert.ok(legacyEscrow.includes('Legacy administrator escrow RPC remains executable by an application role'));
});

test('canonical escrow release remains service-role-only', () => {
  assert.ok(legacyEscrow.includes("has_function_privilege('service_role', 'public.release_trade_escrow(uuid,uuid)', 'EXECUTE')"));
  assert.ok(legacyEscrow.includes("has_function_privilege('anon', 'public.release_trade_escrow(uuid,uuid)', 'EXECUTE')"));
  assert.ok(legacyEscrow.includes("has_function_privilege('authenticated', 'public.release_trade_escrow(uuid,uuid)', 'EXECUTE')"));
});

test('unnecessary anon feedback insert and browser UTXO reads are revoked with RLS preflight', () => {
  assert.ok(grantTightening.includes('REVOKE INSERT ON TABLE public.feedbacks FROM anon'));
  assert.ok(grantTightening.includes('REVOKE SELECT ON TABLE public.utxo_reservations FROM anon, authenticated'));
  assert.ok(grantTightening.includes("cmd IN ('INSERT', 'ALL')"));
  assert.ok(grantTightening.includes('RLS must remain enabled'));
  assert.ok(grantTightening.includes("has_table_privilege('service_role', 'public.utxo_reservations', 'SELECT')"));
});

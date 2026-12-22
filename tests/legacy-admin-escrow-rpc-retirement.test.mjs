import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../supabase/migrations/20261220280000_retire_legacy_admin_escrow_service_rpc.sql', import.meta.url),
  'utf8',
);

test('legacy administrator escrow RPCs are revoked from all application roles', () => {
  assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.admin_refund_escrow(character varying,uuid,text)'));
  assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.admin_release_escrow(character varying,uuid,text)'));
  assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.admin_resolve_dispute(uuid,uuid,text,text)'));
  assert.ok(migration.includes('FROM PUBLIC, anon, authenticated, service_role'));
  assert.ok(migration.includes("has_function_privilege('service_role', v_signature, 'EXECUTE')"));
  assert.ok(migration.includes('public.release_trade_escrow(uuid,uuid)'));
});

test('canonical escrow settlement access is preserved and legacy access is verified absent', () => {
  assert.ok(migration.includes("has_function_privilege('service_role', 'public.release_trade_escrow(uuid,uuid)', 'EXECUTE')"));
  assert.ok(migration.includes("has_function_privilege('anon', 'public.release_trade_escrow(uuid,uuid)', 'EXECUTE')"));
  assert.ok(migration.includes("has_function_privilege('authenticated', 'public.release_trade_escrow(uuid,uuid)', 'EXECUTE')"));
  assert.ok(migration.includes('Legacy administrator escrow RPC remains executable by an application role'));
});

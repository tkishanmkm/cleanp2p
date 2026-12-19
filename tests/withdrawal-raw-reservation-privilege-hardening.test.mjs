import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync('supabase/migrations/20261219135042_restrict_raw_withdrawal_reservation_rpc.sql', 'utf8');
const service = readFileSync('src/lib/services/withdrawalService.ts', 'utf8');

test('raw withdrawal reservation privilege is restricted while idempotent wrapper remains service-role callable', () => {
  assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'));
  assert.ok(migration.includes('FROM PUBLIC, anon, authenticated, service_role'));
  assert.ok(migration.includes('GRANT EXECUTE ON FUNCTION public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'));
  assert.ok(migration.includes('TO postgres'));
  assert.ok(migration.includes('request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text)'));
  assert.ok(migration.includes("has_function_privilege('service_role', v_wrapper, 'EXECUTE')"));
  assert.ok(!migration.includes('REVOKE ALL ON FUNCTION public.request_withdrawal_idempotent'));
  assert.ok(service.includes("rpc('request_withdrawal_idempotent'"));
  assert.ok(!service.includes("rpc('request_withdrawal',"));
});

test('migration validates postgres ownership, SECURITY DEFINER mode, empty search paths, and one wrapper call', () => {
  assert.ok(migration.includes('WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_RAW_OWNER_SECURITY_MODE_OR_SEARCH_PATH_INVALID'));
  assert.ok(migration.includes('WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_WRAPPER_OWNER_SECURITY_MODE_OR_SEARCH_PATH_INVALID'));
  assert.ok(migration.includes("ARRAY['search_path=" + String.fromCharCode(34, 34) + "']"));
  assert.ok(migration.includes('regexp_count(v_wrapper_definition'));
  assert.ok(migration.includes('v_result := public[.]request_withdrawal[(]'));
});

test('migration rejects unreviewed database callers, views, and rules', () => {
  assert.ok(migration.includes('WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_UNREVIEWED_DATABASE_CALLERS'));
  assert.ok(migration.includes('WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_VIEW_OR_RULE_REFERENCE_FOUND'));
  assert.ok(migration.includes("p.prosrc ILIKE '%public.request_withdrawal(%'"));
});

test('migration is transaction-wrapped and checks postconditions after revocation', () => {
  assert.ok(migration.includes('BEGIN;'));
  assert.ok(migration.includes('COMMIT;'));
  assert.ok(migration.includes('WITHDRAWAL_RAW_RPC_ACL_POSTCONDITION_FAILED'));
  assert.ok(migration.includes("has_function_privilege('postgres', v_raw, 'EXECUTE')"));
});

test('later JWT hardening migration preserves postgres-only raw RPC and service-role idempotent wrapper', () => {
  const later = readFileSync('supabase/migrations/20261219204000_harden_withdrawal_reservation_service_role_jwt.sql', 'utf8');
  assert.ok(later.includes("public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)"));
  assert.ok(later.includes('Unexpected owner-only execute ACL on raw withdrawal reservation RPC'));
  assert.ok(later.includes('Raw withdrawal reservation RPC privilege changed during JWT hardening'));
  assert.ok(later.includes("has_function_privilege('postgres', v_signature, 'EXECUTE')"));
  assert.ok(later.includes("has_function_privilege('service_role', v_signature, 'EXECUTE')"));
  assert.ok(later.includes("ELSIF NOT pg_catalog.has_function_privilege('service_role', v_signature, 'EXECUTE')"));
  assert.ok(later.includes('ELSIF NOT pg_catalog.has_function_privilege'));
  assert.ok(later.includes('20261219135042 migration deliberately makes the raw'));
  assert.ok(later.includes("has_function_privilege('service_role', v_wrapper, 'EXECUTE')") || later.includes('service_role'));
});

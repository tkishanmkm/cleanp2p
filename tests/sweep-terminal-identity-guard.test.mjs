import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261129053742_harden_sweep_status_and_tron_cleanup_rpcs.sql',
  'utf8',
);

function functionBlock(name, marker) {
  const start = migration.indexOf(name);
  assert.ok(start >= 0, 'missing ' + name);
  const end = migration.indexOf(marker, start);
  assert.ok(end > start, 'missing end marker for ' + name);
  return migration.slice(start, end);
}

test('sweep hardening requires the ordered gas-funding nonce and identity prerequisite', () => {
  assert.match(migration, /20261104170000 first/i);
  assert.match(migration, /funding_wallet_address/);
  assert.match(migration, /signed_tx_hex/);
  assert.match(migration, /to_regprocedure\('public\.allocate_gas_funding_nonce\(uuid,text,text,text,bigint\)'\) IS NULL/);
  assert.match(migration, /READY_TO_BROADCAST status repair before this sweep RPC hardening/i);
});

test('sweep status RPC is a service-only empty-search-path state machine with a live lease', () => {
  const rpc = functionBlock(
    'CREATE OR REPLACE FUNCTION public.update_sweep_operation_status',
    '$function$;',
  );
  assert.match(rpc, /SECURITY DEFINER/);
  assert.match(rpc, /SET search_path = ''/);
  assert.match(rpc, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(rpc, /current_setting\('role', true\) IS DISTINCT FROM 'service_role'/);
  assert.match(rpc, /v_sweep\.worker_id IS DISTINCT FROM p_worker_id/);
  assert.match(rpc, /v_sweep\.lease_expires_at <= v_now/);
  assert.match(rpc, /ACTIVE_LEASE_REQUIRED/);
  assert.match(rpc, /FOR UPDATE/);
  assert.match(rpc, /AND lease_expires_at > v_now/);
});

test('FAILED is blocked for any sweep nonce, signed payload or deterministic hash on every chain', () => {
  const rpc = functionBlock(
    'CREATE OR REPLACE FUNCTION public.update_sweep_operation_status',
    '$function$;',
  );
  assert.match(rpc, /v_new_status = 'FAILED'[\s\S]*?v_sweep\.nonce IS NOT NULL/);
  assert.match(rpc, /v_sweep\.signed_tx_hex/);
  assert.match(rpc, /v_effective_hash IS NOT NULL/);
  assert.match(rpc, /SWEEP_TRANSACTION_IDENTITY_EXISTS/);
  assert.doesNotMatch(
    rpc,
    /upper\(coalesce\(v_sweep\.network, ''\)\) IN \('ERC20', 'ETHEREUM', 'ETH', 'BEP20', 'BSC', 'BINANCE'\)[\s\S]{0,180}signed_tx_hex/,
  );
});

test('FAILED is blocked while child gas funding has unresolved nonce or transaction evidence', () => {
  const rpc = functionBlock(
    'CREATE OR REPLACE FUNCTION public.update_sweep_operation_status',
    '$function$;',
  );
  assert.match(rpc, /FROM public\.gas_funding_operations child/);
  assert.match(rpc, /child\.sweep_id = p_sweep_id/);
  assert.match(rpc, /upper\(coalesce\(child\.status, ''\)\) <> 'CONFIRMED'/);
  assert.match(rpc, /child\.nonce IS NOT NULL/);
  assert.match(rpc, /child\.funding_wallet_address/);
  assert.match(rpc, /child\.signed_tx_hex/);
  assert.match(rpc, /child\.tx_hash/);
  assert.match(rpc, /CHILD_GAS_FUNDING_TRANSACTION_UNRESOLVED/);
});

test('confirmed child gas funding remains compatible with a safe pre-broadcast parent failure', () => {
  const rpc = functionBlock(
    'CREATE OR REPLACE FUNCTION public.update_sweep_operation_status',
    '$function$;',
  );
  assert.match(rpc, /child\.status, ''\)\) <> 'CONFIRMED'/);
  assert.match(rpc, /A CONFIRMED child is safe/);
  assert.match(rpc, /ELSIF v_new_status = 'FAILED' THEN[\s\S]*?UPDATE public\.utxo_reservations[\s\S]*?status = 'RELEASED'/);
});

test('CONFIRMED sweep requires amount and atomically updates exactly one canonical deposit row', () => {
  const rpc = functionBlock(
    'CREATE OR REPLACE FUNCTION public.update_sweep_operation_status',
    '$function$;',
  );
  assert.match(rpc, /v_new_status = 'CONFIRMED' AND p_amount_swept IS NULL/);
  assert.match(rpc, /UPDATE public\.onchain_deposits/);
  assert.match(rpc, /SET is_swept = true/);
  assert.match(rpc, /GET DIAGNOSTICS v_rows = ROW_COUNT/);
  assert.match(rpc, /Confirmed sweep does not have exactly one canonical deposit row/);
});

test('TRON undelegation cleanup requires a live lease and an unsigned pre-broadcast sweep identity', () => {
  const cleanup = functionBlock(
    'CREATE OR REPLACE FUNCTION public.verify_and_lock_pre_broadcast_cleanup',
    '$function$;',
  );
  assert.match(cleanup, /SECURITY DEFINER/);
  assert.match(cleanup, /SET search_path = ''/);
  assert.match(cleanup, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(cleanup, /v_sweep\.lease_expires_at <= v_now/);
  assert.match(cleanup, /upper\(coalesce\(v_sweep\.network, ''\)\) NOT IN \('TRC20', 'TRON'\)/);
  assert.match(cleanup, /v_sweep\.nonce IS NOT NULL/);
  assert.match(cleanup, /v_sweep\.signed_tx_hex/);
  assert.match(cleanup, /v_sweep\.sweep_tx_hash/);
  assert.match(cleanup, /SWEEP_TRANSACTION_IDENTITY_EXISTS/);
  assert.match(cleanup, /signed_undelegation_hex/);
  assert.match(cleanup, /undelegation_tx_hash/);
});

test('both sweep RPCs remain server-only and the legacy delegation initializer stays owner-only', () => {
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.update_sweep_operation_status\(uuid,text,text,text,text,numeric,text,integer\)[\s\S]*?FROM PUBLIC, anon, authenticated, supabase_auth_admin/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.update_sweep_operation_status\(uuid,text,text,text,text,numeric,text,integer\)[\s\S]*?TO service_role, postgres/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.verify_and_lock_pre_broadcast_cleanup\(uuid,text\)[\s\S]*?FROM PUBLIC, anon, authenticated, supabase_auth_admin/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.verify_and_lock_pre_broadcast_cleanup\(uuid,text\)[\s\S]*?TO service_role, postgres/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.initialize_resource_delegation\(uuid,text,text,text,bigint,bigint\)[\s\S]*?FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin/i);
});

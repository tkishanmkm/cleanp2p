import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const fundingMigration = readFileSync(
  'supabase/migrations/20261129053425_bind_hot_wallet_nonces_to_funding_operations.sql',
  'utf8',
);
const sharedNonceMigration = readFileSync(
  'supabase/migrations/20261129053441_serialize_shared_evm_hot_wallet_nonce_stream.sql',
  'utf8',
);
const worker = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');

test('gas-funding table trigger prevents FAILED after nonce or wallet reservation', () => {
  const start = fundingMigration.indexOf('CREATE OR REPLACE FUNCTION public.guard_gas_funding_signed_material()');
  const end = fundingMigration.indexOf('$gas_guard$;', start);
  const guard = fundingMigration.slice(start, end);

  assert.ok(start >= 0 && end > start);
  assert.match(guard, /v_old_has_nonce := OLD\.nonce IS NOT NULL/);
  assert.match(guard, /v_old_has_wallet := nullif\(pg_catalog\.btrim\(coalesce\(OLD\.funding_wallet_address, ''\)\), ''\) IS NOT NULL/);
  assert.match(guard, /NEW\.nonce IS NOT NULL/);
  assert.match(guard, /NEW\.funding_wallet_address/);
  assert.match(guard, /Allocated gas-funding nonce is immutable/);
  assert.match(guard, /Gas-funding hot-wallet identity is immutable/);
  assert.match(guard, /cannot be FAILED; use RECOVERY_REQUIRED/);
});

test('gas-funding status RPC rejects FAILED when any nonce or signed transaction evidence exists', () => {
  const start = fundingMigration.indexOf('CREATE OR REPLACE FUNCTION public.update_gas_funding_operation_status(');
  const end = fundingMigration.indexOf('$gas_status$;', start);
  const rpc = fundingMigration.slice(start, end);

  assert.ok(start >= 0 && end > start);
  assert.match(rpc, /v_new_status = 'FAILED'/);
  assert.match(rpc, /v_gas\.nonce IS NOT NULL/);
  assert.match(rpc, /v_gas\.funding_wallet_address/);
  assert.match(rpc, /v_gas\.signed_tx_hex/);
  assert.match(rpc, /v_gas\.tx_hash/);
  assert.match(rpc, /FAILED is prohibited, retain RECOVERY_REQUIRED/);
  assert.match(rpc, /FOR UPDATE/);
});

test('worker keeps a prior nonce reservation in RECOVERY_REQUIRED after a policy rejection', () => {
  const query = worker.indexOf(".select('status, tx_hash, signed_tx_hex, signed_tx_sha256, funding_intent_hash, amount_allocated, nonce, funding_wallet_address')");
  const rejection = worker.indexOf('const targetStatus =', query);
  const update = worker.indexOf('await updateGasFundingStatus(sweepId, workerId, targetStatus', rejection);
  assert.ok(query >= 0 && rejection > query && update > rejection);

  const section = worker.slice(query, update);
  assert.match(section, /const hasPriorNonceReservation/);
  assert.match(section, /priorGasFunding\?\.nonce !== undefined/);
  assert.match(section, /hasPriorNonceReservation\s*\?\s*'RECOVERY_REQUIRED'/);
  assert.match(section, /: 'FAILED'/);
});

test('shared nonce preflight blocks legacy FAILED gas rows that retain nonce or signed identity', () => {
  assert.match(sharedNonceMigration, /A legacy FAILED gas-funding row retains nonce or transaction evidence/);
  assert.match(sharedNonceMigration, /legacy\.status, ''\)\) = 'FAILED'/);
  assert.match(sharedNonceMigration, /legacy\.nonce IS NOT NULL/);
  assert.match(sharedNonceMigration, /legacy\.funding_wallet_address/);
  assert.match(sharedNonceMigration, /legacy\.signed_tx_hex/);
  assert.match(sharedNonceMigration, /legacy\.tx_hash/);
});

test('FAILED nonce-bearing gas-funding rows remain unresolved in both nonce allocation directions', () => {
  const gasRetryGuardStart = sharedNonceMigration.indexOf('$new$        IF EXISTS (');
  const gasRetryGuardEnd = sharedNonceMigration.indexOf('RETURN v_gas.nonce;$new$', gasRetryGuardStart);
  const gasRetryGuard = sharedNonceMigration.slice(gasRetryGuardStart, gasRetryGuardEnd);
  assert.ok(gasRetryGuardStart >= 0 && gasRetryGuardEnd > gasRetryGuardStart);
  assert.match(gasRetryGuard, /gas_funding_operations AS prior/);
  assert.match(gasRetryGuard, /prior\.nonce < v_gas\.nonce/);
  assert.match(gasRetryGuard, /NOT IN \('CONFIRMED'\)/);

  const withdrawalAllocatorStart = sharedNonceMigration.indexOf('CREATE OR REPLACE FUNCTION public.allocate_onchain_withdrawal_nonce');
  const withdrawalAllocatorEnd = sharedNonceMigration.indexOf('-- Retire direct hot-wallet counter allocation', withdrawalAllocatorStart);
  const withdrawalAllocator = sharedNonceMigration.slice(withdrawalAllocatorStart, withdrawalAllocatorEnd);
  assert.match(withdrawalAllocator, /gas_funding_operations AS prior/);
  assert.match(withdrawalAllocator, /prior\.nonce IS NOT NULL/);
  assert.match(withdrawalAllocator, /NOT IN \('CONFIRMED'\)/);
});

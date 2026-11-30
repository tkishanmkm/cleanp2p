import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const binding = readFileSync(
  'supabase/migrations/20261129053425_bind_hot_wallet_nonces_to_funding_operations.sql',
  'utf8',
);
const preserve = readFileSync(
  'supabase/migrations/20261129053433_preserve_reserved_withdrawal_nonces.sql',
  'utf8',
);
const shared = readFileSync(
  'supabase/migrations/20261129053441_serialize_shared_evm_hot_wallet_nonce_stream.sql',
  'utf8',
);
const staleClaim = readFileSync(
  'supabase/migrations/20261129053449_gate_stale_withdrawal_claims_on_nonce_state.sql',
  'utf8',
);
const staleNonceIdentity = readFileSync(
  'supabase/migrations/20261129061544_require_exact_reserved_nonce_for_stale_processing_claims.sql',
  'utf8',
);

test('gas-funding operation binding migration creates the required wallet identity and allocator first', () => {
  assert.match(binding, /ADD COLUMN IF NOT EXISTS funding_wallet_address TEXT/i);
  assert.match(binding, /CREATE OR REPLACE FUNCTION public\.allocate_gas_funding_nonce\(/i);
  assert.match(binding, /Active GAS_FUNDING sweep lease is required/);
  assert.match(binding, /This check is deliberately performed AFTER locking the chain nonce row/);
  assert.match(binding, /funding_wallet_address = v_wallet/);
  assert.match(binding, /GRANT EXECUTE ON FUNCTION public\.allocate_gas_funding_nonce/i);
});

test('withdrawal nonce preservation rejects signed-state reuse and consumed nonces', () => {
  assert.match(preserve, /CREATE OR REPLACE FUNCTION public\.allocate_onchain_withdrawal_nonce\(/i);
  assert.match(preserve, /Nonce reservation is no longer unsigned; exact durable transaction recovery is required/);
  assert.match(preserve, /A durable broadcast record already exists; replacement signing is prohibited/);
  assert.match(preserve, /Reserved nonce is already consumed on-chain; automatic re-signing is prohibited/);
  assert.match(preserve, /Unsigned EVM nonce reservation still exists; withdrawal cannot be terminalized or refunded/);
  assert.match(shared, /REVOKE ALL ON FUNCTION public\.allocate_hot_wallet_nonce/i);
  assert.match(shared, /TO postgres/);
});

test('shared EVM nonce migration explicitly requires both earlier allocator migrations', () => {
  assert.match(shared, /apply 20261129053425_bind_hot_wallet_nonces_to_funding_operations\.sql first/i);
  assert.match(shared, /apply 20261129053433_preserve_reserved_withdrawal_nonces\.sql first/i);
  assert.match(shared, /funding_wallet_address is missing/i);
  assert.match(shared, /allocate_gas_funding_nonce is missing/i);
  assert.match(shared, /allocate_onchain_withdrawal_nonce is missing/i);
  assert.match(shared, /AFTER locking the chain nonce row/);
});

test('gas funding and withdrawal allocators serialize through one chain lock and block unresolved prior nonces', () => {
  const gasStart = binding.indexOf('CREATE OR REPLACE FUNCTION public.allocate_gas_funding_nonce');
  const gasEnd = binding.indexOf('CREATE OR REPLACE FUNCTION public.claim_gas_funding_operation', gasStart);
  const gasAllocator = binding.slice(gasStart, gasEnd);
  const withdrawalStart = shared.indexOf('CREATE OR REPLACE FUNCTION public.allocate_onchain_withdrawal_nonce');
  const withdrawalEnd = shared.indexOf('-- Retire direct hot-wallet counter allocation', withdrawalStart);
  const withdrawalAllocator = shared.slice(withdrawalStart, withdrawalEnd);

  assert.ok(gasStart >= 0 && gasEnd > gasStart);
  assert.ok(withdrawalStart >= 0 && withdrawalEnd > withdrawalStart);
  assert.match(gasAllocator, /FROM public\.hot_wallet_nonces[\s\S]*?FOR UPDATE/);
  assert.match(gasAllocator, /earlier gas-funding nonce for this hot wallet is unresolved/);
  assert.match(shared, /v_insert text := \$insert\$[\s\S]*?onchain_withdrawal_nonce_reservations[\s\S]*?earlier withdrawal nonce for this hot wallet is unresolved/);
  assert.match(withdrawalAllocator, /FROM public\.hot_wallet_nonces[\s\S]*?FOR UPDATE/);
  assert.match(withdrawalAllocator, /gas_funding_operations[\s\S]*?earlier gas-funding nonce for this hot wallet is unresolved/);
  assert.match(withdrawalAllocator, /onchain_withdrawal_nonce_reservations[\s\S]*?earlier withdrawal nonce for this hot wallet is unresolved/);
  assert.match(withdrawalAllocator, /A durable broadcast record already exists; replacement signing is prohibited/);
});

test('stale PROCESSING claims cannot restart signing for a non-RESERVED nonce', () => {
  assert.match(staleClaim, /Shared nonce allocator hardening is missing; apply/i);
  assert.match(staleClaim, /WITHDRAWAL_STALE_PROCESSING_NONCE_STATE_GATE/);
  assert.match(staleClaim, /upper\(coalesce\(r\.status, ''\)\) <> 'RESERVED'/);
  assert.match(staleClaim, /public\.onchain_withdrawal_nonce_reservations/);
  assert.match(staleClaim, /public\.onchain_withdrawal_broadcasts/);
});

test('stale PROCESSING claims and nonce allocator require the exact RESERVED nonce identity', () => {
  assert.match(staleNonceIdentity, /WITHDRAWAL_STALE_PROCESSING_NONCE_IDENTITY_GATE/);
  assert.match(staleNonceIdentity, /w\.nonce IS NULL/);
  assert.match(staleNonceIdentity, /r\.nonce IS DISTINCT FROM w\.nonce/);
  assert.match(staleNonceIdentity, /Canonical withdrawal nonce does not match its reservation/);
  assert.match(staleNonceIdentity, /Canonical withdrawal nonce has no matching reservation/);
  assert.match(staleNonceIdentity, /allocate_onchain_withdrawal_nonce\(uuid,text,text,text,bigint\)/);
  assert.match(staleNonceIdentity, /claim_pending_withdrawals\(integer,text\)/);
});

test('shared nonce release order is explicit and chronological', () => {
  const versions = [
    '20261129053425',
    '20261129053433',
    '20261129053441',
    '20261129053449',
  ];
  assert.deepEqual([...versions].sort(), versions);
  assert.match(shared, /same chain-level[\s\S]*?serialization point/);
  assert.match(staleClaim, /Only a never-signed RESERVED nonce can be retried/);
});

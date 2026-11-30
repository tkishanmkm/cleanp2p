import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const shared = readFileSync('supabase/migrations/20261129053441_serialize_shared_evm_hot_wallet_nonce_stream.sql', 'utf8');
const gasBinding = readFileSync('supabase/migrations/20261129053425_bind_hot_wallet_nonces_to_funding_operations.sql', 'utf8');
const withdrawalWorker = readFileSync('src/jobs/withdrawalWorker.ts', 'utf8');
const sweeper = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');
const depositAllocator = readFileSync('supabase/migrations/20261129053416_restore_deposit_sweep_nonce_allocator.sql', 'utf8');

test('hot-wallet gas funding and withdrawals share one per-chain row lock', () => {
  assert.match(shared, /INSERT INTO public\.hot_wallet_nonces[\s\S]*?ON CONFLICT \(chain_id\) DO NOTHING[\s\S]*?FROM public\.hot_wallet_nonces[\s\S]*?WHERE chain_id = v_chain_id[\s\S]*?FOR UPDATE/);
  assert.match(shared, /Cross-stream gate: gas funding and withdrawals consume the same EVM[\s\S]*?gas_funding_operations AS prior[\s\S]*?earlier gas-funding nonce for this hot wallet is unresolved[\s\S]*?onchain_withdrawal_nonce_reservations AS prior[\s\S]*?earlier withdrawal nonce for this hot wallet is unresolved/);
  assert.match(shared, /same chain-level[\s\S]*?serialization point/);
});

test('gas funding allocation blocks unresolved withdrawals after acquiring the shared row lock', () => {
  const injectedGate = shared.slice(shared.indexOf('v_insert text := $insert$'), shared.indexOf('$insert$;', shared.indexOf('v_insert text := $insert$')));
  assert.match(injectedGate, /FROM public\.onchain_withdrawal_nonce_reservations AS prior/);
  assert.match(injectedGate, /upper\(coalesce\(prior\.status, ''\)\) NOT IN \('CONFIRMED', 'FAILED', 'RELEASED'\)/);
  assert.match(gasBinding, /FROM public\.hot_wallet_nonces[\s\S]*?FOR UPDATE/);
  assert.match(gasBinding, /This check is deliberately performed AFTER locking the chain nonce row/);
});

test('operation-bound retry paths reuse the exact nonce and prohibit fresh signing over durable transaction state', () => {
  const gasRetryStart = shared.indexOf('$new$        IF EXISTS (');
  const gasRetryEnd = shared.indexOf('RETURN v_gas.nonce;$new$', gasRetryStart);
  const gasRetry = shared.slice(gasRetryStart, gasRetryEnd);
  assert.ok(gasRetryStart >= 0 && gasRetryEnd > gasRetryStart);
  assert.match(gasRetry, /Persisted gas-funding transaction must use exact-byte recovery/);
  assert.match(gasRetry, /Reserved gas-funding nonce is already consumed on-chain/);
  assert.match(shared, /RETURN v_gas\.nonce;\$new\$/);

  const withdrawalStart = shared.indexOf('CREATE OR REPLACE FUNCTION public.allocate_onchain_withdrawal_nonce');
  const withdrawalEnd = shared.indexOf('-- Retire direct hot-wallet counter allocation', withdrawalStart);
  const withdrawal = shared.slice(withdrawalStart, withdrawalEnd);
  assert.match(withdrawal, /Nonce reservation is no longer unsigned; exact durable transaction recovery is required/);
  assert.match(withdrawal, /A durable broadcast record already exists; replacement signing is prohibited/);
  assert.match(withdrawal, /Reserved nonce is already consumed on-chain; automatic re-signing is prohibited/);
  assert.match(withdrawal, /RETURN v_reservation\.nonce/);
});

test('withdrawal worker verifies chain pending nonce against the operation-bound database reservation', () => {
  const allocatorStart = withdrawalWorker.indexOf('export async function allocateEvmNonce');
  const allocatorEnd = withdrawalWorker.indexOf('\n}', allocatorStart);
  const allocator = withdrawalWorker.slice(allocatorStart, allocatorEnd);
  assert.match(allocator, /getTransactionCount\(walletAddress, 'pending'\)/);
  assert.match(allocator, /rpc\('allocate_onchain_withdrawal_nonce'/);
  assert.match(allocator, /nonce < onchainPending/);
});

test('hot-wallet gas funding requires a leased operation and rejects stale allocator results', () => {
  const start = sweeper.indexOf('export async function fundGasForAddress');
  const end = sweeper.indexOf('\n}', start);
  const functionText = sweeper.slice(start, end);
  assert.match(functionText, /if \(!sweepId \|\| !workerId\)/);
  assert.match(functionText, /rpc\('allocate_gas_funding_nonce'/);
  assert.match(functionText, /nonceNumber < onchainPending/);
  assert.match(functionText, /assertPreBroadcastOwnership/);
});

test('deposit-address EVM sweeps have no RPC-only nonce fallback', () => {
  const start = sweeper.indexOf('export async function sweepUserDepositAddress');
  const end = sweeper.indexOf('async function collectConfirmedUtxoConflictProofs', start);
  const sweep = sweeper.slice(start, end);
  assert.match(sweep, /if \(!sweepId \|\| !workerId\)/);
  assert.match(sweep, /rpc\('allocate_deposit_address_nonce'/);
  assert.match(sweep, /parsedNonce < onchainNonce/);
  assert.doesNotMatch(sweep, /return provider\.getTransactionCount\(depositAddress, 'pending'\)/);
  assert.match(depositAllocator, /UNIQUE[\s\S]*deposit_address[\s\S]*network_code|ON CONFLICT \(deposit_address, network_code\) DO NOTHING/);
  assert.match(depositAllocator, /Active sweep worker lease is required for nonce allocation/);
});

test('generic legacy hot-wallet allocator has no application-level caller', () => {
  assert.doesNotMatch(withdrawalWorker, /rpc\('allocate_hot_wallet_nonce'/);
  assert.doesNotMatch(sweeper, /rpc\('allocate_hot_wallet_nonce'/);
  assert.match(shared, /REVOKE ALL ON FUNCTION public\.allocate_hot_wallet_nonce/);
  assert.match(shared, /TO postgres/);
});

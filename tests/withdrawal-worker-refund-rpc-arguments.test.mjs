import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const worker = readFileSync('src/jobs/withdrawalWorker.ts', 'utf8');
const route = readFileSync('src/app/api/withdraw/refund/route.ts', 'utf8');
const deployedContractMigration = readFileSync(
  'supabase/migrations/20261102195301_repair_withdrawal_end_to_end_contract.sql',
  'utf8',
);
const retiredSixArgumentMigration = readFileSync(
  'supabase/migrations/20261024100000_withdrawal_refund_rpc_forward_hardening.sql',
  'utf8',
);
const retiredGuardMigration = readFileSync(
  'supabase/migrations/20261026141000_fail_closed_withdrawal_refunds.sql',
  'utf8',
);
const tronReceiptMigration = readFileSync(
  'supabase/migrations/20261129053613_persist_tron_withdrawal_receipt_proofs.sql',
  'utf8',
);

test('worker refund callers use lease-bound wrappers over the deployed internal refund contract', () => {
  assert.match(deployedContractMigration, /CREATE OR REPLACE FUNCTION public\.process_failed_withdrawal\([\s\S]*?p_is_verified_unbroadcast boolean DEFAULT false/i);
  assert.equal((worker.match(/p_is_verified_unbroadcast:\s*true/g) || []).length, 3);
  assert.match(worker, /rpc\('process_failed_withdrawal_with_dispatch_lease'/);
  assert.equal((worker.match(/process_failed_withdrawal_with_confirmation_lease/g) || []).length, 2);
  assert.equal((worker.match(/p_confirmation_worker_id: (?:confirmationWorkerId|params\.confirmationWorkerId)/g) || []).length, 12);
  assert.doesNotMatch(worker, /p_is_verified_revert\s*:/);
});

test('pre-broadcast worker refund follows nonce safety checks and requests zero-gas path', () => {
  const preBroadcast = worker.indexOf('Pre-broadcast validation failure: refunding withdrawal');
  const nonceGuard = worker.indexOf('nonceNeedsManualReconciliation');
  const preBroadcastFlag = worker.indexOf('p_is_verified_unbroadcast: true');
  assert.ok(nonceGuard >= 0 && nonceGuard < preBroadcast);
  assert.ok(preBroadcast >= 0 && preBroadcast < preBroadcastFlag);
  assert.match(worker.slice(preBroadcast, preBroadcastFlag), /p_actual_gas_amount:\s*0/);
  assert.match(worker.slice(preBroadcast, preBroadcastFlag), /p_gas_asset:\s*null/);
  assert.match(worker.slice(preBroadcast, preBroadcastFlag), /p_worker_id:\s*workerId/);
});

test('TRON proof invalidates stale evidence and persists success/failure proof before RPC settlement', () => {
  const tronBranch = worker.indexOf("if (normNet === 'TRC20')");
  const evmBranch = worker.indexOf("} else if (SUPPORTED_EVM_CHAINS[normNet])", tronBranch);
  const tron = worker.slice(tronBranch, evmBranch);
  assert.ok(tronBranch >= 0 && evmBranch > tronBranch);
  assert.ok(tron.indexOf('invalidateTronWithdrawalReceiptProof') < tron.indexOf('getTronTransactionConfirmations'));
  const successProof = tron.indexOf('persistTronWithdrawalReceiptProof');
  const completeRpc = tron.indexOf("rpc('complete_onchain_withdrawal_with_confirmation_lease'");
  const failureBranch = tron.indexOf('success === false && confirmations >= TRON_CONFIG.requiredConfirmations');
  const failureProof = tron.indexOf('persistTronWithdrawalReceiptProof', successProof + 1);
  const refundRpc = tron.indexOf("rpc('process_failed_withdrawal_with_confirmation_lease'");
  assert.ok(successProof >= 0 && successProof < completeRpc);
  assert.ok(failureBranch >= 0 && failureBranch < failureProof && failureProof < refundRpc);
  assert.match(tronReceiptMigration, /WITHDRAWAL_TRON_RECEIPT_SUCCESS_PROOF_GUARD/);
  assert.match(tronReceiptMigration, /WITHDRAWAL_TRON_RECEIPT_PROOF_FIRST_WRITE_GUARD/);
  assert.match(tronReceiptMigration, /WITHDRAWAL_TRON_RECEIPT_PROOF_REPLAY_GUARD/);
});

test('EVM verified revert persists its receipt proof before the refund call', () => {
  const evmFailure = worker.indexOf('} else if (status === 0 && confirmations >= chain.requiredConfirmations)');
  const evmRefund = worker.indexOf("rpc('process_failed_withdrawal_with_confirmation_lease'", evmFailure);
  assert.ok(evmFailure >= 0 && evmRefund > evmFailure);
  assert.match(worker.slice(evmFailure, evmRefund), /persistEvmWithdrawalReceiptProof/);
});

test('worker-secret manual refund route does not self-assert an unbroadcast state', () => {
  assert.match(route, /verifyWorkerAuth/);
  assert.match(route, /LEGACY_WITHDRAWAL_REFUND_DISABLED/);
  assert.match(route, /status:\s*410/);
  assert.doesNotMatch(route, /supabaseAdmin\.rpc/);
  assert.doesNotMatch(route, /p_is_verified_unbroadcast\s*:/);
  assert.doesNotMatch(route, /p_is_verified_revert\s*:/);
});

test('forward hardening installs the six-argument refund RPC and the guard rejects the legacy five-argument overload', () => {
  assert.match(retiredSixArgumentMigration, /DROP FUNCTION IF EXISTS public\.process_failed_withdrawal\(UUID, TEXT, NUMERIC, TEXT, BOOLEAN\)/i);
  assert.match(retiredSixArgumentMigration, /CREATE FUNCTION public\.process_failed_withdrawal\([\s\S]*?p_is_verified_unbroadcast BOOLEAN DEFAULT FALSE/i);
  assert.match(retiredSixArgumentMigration, /SET search_path = ''/i);

  const executableGuard = retiredGuardMigration.split('/* DISABLED unsafe historical implementation')[0];
  assert.match(executableGuard, /to_regprocedure\('public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean,boolean\)'\)/i);
  assert.match(executableGuard, /to_regprocedure\('public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean\)'\)/i);
  assert.match(executableGuard, /Legacy five-argument process_failed_withdrawal overload still exists/i);
  assert.doesNotMatch(executableGuard, /DROP FUNCTION|CREATE FUNCTION|CREATE OR REPLACE FUNCTION/i);
});
test('EVM revalidation invalidates prior receipt proof before provider access and fails closed if invalidation fails', () => {
  const evmBranch = worker.indexOf('} else if (SUPPORTED_EVM_CHAINS[normNet])');
  const btcBranch = worker.indexOf("} else if (normNet === 'BTC' || normNet === 'LTC')", evmBranch);
  const evm = worker.slice(evmBranch, btcBranch);
  const initialInvalidation = evm.indexOf('await invalidateEvmWithdrawalReceiptProof(');
  const providerAccess = evm.indexOf('const provider = getEvmProvider(normNet)');
  const receiptLookup = evm.indexOf('getTransactionConfirmations(provider, w.tx_hash)');
  assert.ok(evmBranch >= 0 && btcBranch > evmBranch);
  assert.ok(initialInvalidation >= 0 && initialInvalidation < providerAccess);
  assert.ok(providerAccess < receiptLookup);
  const invalidationGuard = evm.slice(initialInvalidation, providerAccess);
  assert.match(invalidationGuard, /catch\s*\(invalidationError\)/);
  assert.match(invalidationGuard, /continue;/);
});

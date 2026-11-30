import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const withdrawalWorker = readFileSync('src/jobs/withdrawalWorker.ts', 'utf8');
const workerConfig = readFileSync('src/jobs/worker-config.ts', 'utf8');
const workerEntry = readFileSync('src/worker.ts', 'utf8');

test('withdrawal dispatcher uses row-scoped worker-id claims, not a process-wide lease', () => {
  assert.match(withdrawalWorker, /rpc\('claim_pending_withdrawals',\s*\{\s*p_limit:\s*1,\s*p_worker_id:\s*workerId/s);
  assert.match(withdrawalWorker, /processWithdrawalQueue\(workerId:\s*string\s*=\s*randomUUID\(\)\)/);
  assert.doesNotMatch(withdrawalWorker, /acquire_withdrawal_worker_lease|renew_withdrawal_worker_lease|release_withdrawal_worker_lease/);
});

test('fresh signed withdrawal bytes are persisted with the row lease before broadcast state is recorded', () => {
  const persistAt = withdrawalWorker.indexOf("rpc('persist_signed_onchain_withdrawal'");
  const broadcastAt = withdrawalWorker.indexOf("rpc('record_onchain_withdrawal_broadcast'", persistAt);
  assert.ok(persistAt > 0, 'durable signed-payload RPC must exist');
  assert.ok(broadcastAt > persistAt, 'fresh payload broadcast recording must follow durable persistence');
  assert.match(withdrawalWorker.slice(persistAt, persistAt + 700), /p_worker_id:\s*workerId/);
  assert.match(withdrawalWorker.slice(broadcastAt, broadcastAt + 500), /p_worker_id:\s*workerId/);
});

test('ambiguous broadcasts retain reservations and use the per-row worker fence', () => {
  assert.match(withdrawalWorker, /rpc\('mark_withdrawal_ambiguous_broadcast',\s*\{[\s\S]{0,300}p_worker_id:\s*workerId/);
  assert.match(withdrawalWorker, /Never automatically refund; preserve the reservation for exact-byte recovery/);
  assert.match(withdrawalWorker, /process_failed_withdrawal_with_dispatch_lease/);
});

test('financial worker flags default off and require explicit withdrawal approvals', () => {
  assert.match(workerConfig, /withdrawal:\s*explicitlyEnabled\(env, 'WAYONES_WORKER_ENABLE_WITHDRAWAL'\)[\s\S]*?WAYONES_WORKER_WITHDRAWAL_BROADCAST_APPROVED[\s\S]*?WAYONES_WORKER_WITHDRAWAL_SETTLEMENT_APPROVED/);
  assert.match(workerConfig, /depositSweeper:[\s\S]*?WAYONES_WORKER_SWEEP_BROADCAST_APPROVED/);
  assert.match(workerConfig, /confirmedSweepMonitor:\s*explicitlyEnabled\(env, 'WAYONES_WORKER_ENABLE_CONFIRMED_SWEEP_MONITOR'\)/);
});

test('withdrawal worker has no legacy singleton lease helper import or schedule', () => {
  assert.doesNotMatch(workerEntry, /withdrawalWorkerLease|acquire_withdrawal_worker_lease|renew_withdrawal_worker_lease|release_withdrawal_worker_lease/);
});
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';

const script = resolve('scripts/audit-withdrawal-rpc-call-graph.mjs');
const root = resolve('.');

function report() {
  const result = spawnSync(process.execPath, [script, root], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('call graph explicitly states deployed database state is not proven', () => {
  assert.match(report().limitation, /does not establish deployed PostgreSQL signatures/i);
});

test('inventory identifies admin approval and review RPC arguments', () => {
  const r = report();
  assert.ok(r.calls.some((c) => c.rpc === 'approve_withdrawal' && c.argumentKeys.includes('p_withdrawal_id') && c.argumentKeys.includes('p_admin_id')));
  assert.ok(r.calls.some((c) => c.rpc === 'reject_withdrawal_pending_approval' && c.argumentKeys.includes('p_reason')));
});

test('worker refunds use dispatch/confirmation lease wrappers, never the unleased refund primitive', () => {
  const r = report();
  const dispatch = r.calls.find((c) => c.rpc === 'process_failed_withdrawal_with_dispatch_lease');
  const confirmation = r.calls.find((c) => c.rpc === 'process_failed_withdrawal_with_confirmation_lease');
  assert.ok(dispatch, 'pre-broadcast failures must call the row-dispatch-lease refund wrapper');
  assert.ok(dispatch.argumentKeys.includes('p_withdrawal_id'));
  assert.ok(dispatch.argumentKeys.includes('p_worker_id'));
  assert.ok(dispatch.argumentKeys.includes('p_error_reason'));
  assert.ok(confirmation, 'chain-revert refunds must call the confirmation-lease refund wrapper');
  assert.ok(confirmation.argumentKeys.includes('p_withdrawal_id'));
  assert.ok(confirmation.argumentKeys.includes('p_confirmation_worker_id'));
  assert.ok(confirmation.argumentKeys.includes('p_tx_hash'));
  assert.ok(r.missingCallSites.includes('process_failed_withdrawal'), 'worker must not call the raw refund primitive directly');
});

test('application never invokes retired unleased withdrawal RPC entrypoints directly', () => {
  const r = report();
  const forbidden = [
    'request_withdrawal',
    'request_withdrawal_v2',
    'process_withdrawal_request',
    'complete_onchain_withdrawal',
    'process_failed_withdrawal',
    'lock_funds_for_withdrawal',
    'allocate_hot_wallet_nonce',
  ];
  for (const rpc of forbidden) {
    assert.equal(
      r.calls.some((call) => call.rpc === rpc),
      false,
      `retired unleased RPC must not be called directly by app code: ${rpc}`,
    );
  }
  assert.ok(r.calls.some((call) => call.rpc === 'request_withdrawal_idempotent'));
  assert.ok(r.calls.some((call) => call.rpc === 'process_failed_withdrawal_with_dispatch_lease'));
  assert.ok(r.calls.some((call) => call.rpc === 'process_failed_withdrawal_with_confirmation_lease'));
  assert.ok(r.calls.some((call) => call.rpc === 'complete_onchain_withdrawal_with_confirmation_lease'));
});

test('inventory captures worker-ID-fenced claim and durable broadcast calls', () => {
  const r = report();
  assert.ok(r.calls.some((c) => c.rpc === 'claim_pending_withdrawals' && c.argumentKeys.includes('p_worker_id')), 'claim RPC must forward the worker ID');
  assert.ok(r.calls.some((c) => c.rpc === 'record_onchain_withdrawal_broadcast' && c.argumentKeys.includes('p_worker_id')), 'broadcast RPC must forward the worker ID');
  assert.ok(r.calls.some((c) => c.rpc === 'mark_withdrawal_ambiguous_broadcast' && c.argumentKeys.includes('p_worker_id')), 'ambiguous recovery must forward the worker ID');
});

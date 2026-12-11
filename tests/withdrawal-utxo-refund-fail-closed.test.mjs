import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261129073430_block_utxo_broadcast_refunds_without_revert_proof.sql',
  'utf8',
);
const worker = readFileSync('src/jobs/withdrawalWorker.ts', 'utf8').replace(/\r\n/g, '\n');
const confirmationLeaseMigration = readFileSync(
  'supabase/migrations/20261129054712_fence_withdrawal_confirmation_worker_leases.sql',
  'utf8',
);

test('broadcast BTC/LTC refund is prohibited before both failed-state replay and first-write paths', () => {
  const guard = migration.indexOf('WITHDRAWAL_UTXO_BROADCAST_REFUND_FAIL_CLOSED');
  const failedReplay = migration.lastIndexOf("IF v_status = 'failed' THEN");
  assert.ok(guard >= 0 && failedReplay > guard);
  assert.match(migration, /IF v_hash IS NOT NULL[\s\S]*?IN \('BTC', 'LTC'\)/);
  assert.match(migration, /UTXO_BROADCAST_REFUND_REQUIRES_MANUAL_RECONCILIATION/);
  assert.match(migration, /no provider 404, mempool[\s\S]*?can establish a safe refund/);
});

test('only a no-hash, verified pre-broadcast UTXO failure can reach the existing refund path', () => {
  assert.match(migration, /IF v_hash IS NOT NULL[\s\S]*?RAISE EXCEPTION[\s\S]*?UTXO_BROADCAST_REFUND_REQUIRES_MANUAL_RECONCILIATION/);
  assert.match(worker, /Durable signed payload state is unverified[\s\S]*?No automatic refund/);
  assert.match(worker, /DURABLE_SIGNED_PAYLOAD_MISSING|Durable signed payload state is unverified/);
});

test('TRON and EVM refund RPC callers provide the exact tx hash required by the lease wrapper', () => {
  const calls = [...worker.matchAll(/rpc\('process_failed_withdrawal_with_confirmation_lease',\s*\{([\s\S]*?)\}\)/g)];
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.match(call[1], /p_withdrawal_id:\s*w\.id/);
    assert.match(call[1], /p_tx_hash:\s*w\.tx_hash/);
    assert.match(call[1], /p_confirmation_worker_id:\s*confirmationWorkerId/);
  }
  const wrapperStart = confirmationLeaseMigration.indexOf(
    'CREATE OR REPLACE FUNCTION public.process_failed_withdrawal_with_confirmation_lease',
  );
  const wrapperEnd = confirmationLeaseMigration.indexOf('$function$;', wrapperStart);
  const wrapper = confirmationLeaseMigration.slice(wrapperStart, wrapperEnd);
  assert.match(wrapper, /p_tx_hash text/);
  assert.match(wrapper, /lower\(coalesce\(v_withdrawal\.tx_hash, ''\)\) <> lower\(pg_catalog\.btrim\(coalesce\(p_tx_hash, ''\)\)\)/);
});

test('UTXO confirmation worker never converts unknown, noncanonical or unavailable evidence into a refund', () => {
  const start = worker.indexOf("} else if (normNet === 'BTC' || normNet === 'LTC')");
  const end = worker.indexOf('    }\n  } catch (err)', start);
  const branch = worker.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(branch, /if \(!txResponse\.ok \|\| !rawTransactionResponse\.ok\) \{[\s\S]*?continue;/);
  assert.match(branch, /if \(!canonicalProof\.verified\) \{[\s\S]*?continue;/);
  assert.match(branch, /record_utxo_withdrawal_receipt_proof_lease/);
  assert.doesNotMatch(branch, /process_failed_withdrawal/);
});

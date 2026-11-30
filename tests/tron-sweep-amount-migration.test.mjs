import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261129195108_persist_tron_sweep_amount_with_signed_payload.sql',
  'utf8',
);

test('TRON sweep amount wrapper is service-only and uses an empty search path', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.persist_signed_tron_sweep_transaction_with_amount/);
  assert.match(migration, /SECURITY DEFINER/);
  assert.match(migration, /SET search_path = ''/);
  assert.match(migration, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(migration, /FROM PUBLIC, anon, authenticated, supabase_auth_admin/);
  assert.match(migration, /TO service_role/);
});

test('TRON amount is finite, positive, and limited to six token decimals', () => {
  assert.match(migration, /p_amount_swept::TEXT IN \('NaN', 'Infinity', '-Infinity'\)/);
  assert.match(migration, /p_amount_swept <= 0/);
  assert.match(migration, /p_amount_swept <> round\(p_amount_swept, 6\)/);
});

test('TRON signed payload is persisted first and amount is bound under the same worker/hash lease', () => {
  assert.match(migration, /v_result := public\.persist_signed_tron_sweep_transaction\(/);
  assert.match(migration, /v_result->>'success'/);
  assert.match(migration, /UPDATE public\.sweep_operations[\s\S]*?SET amount_swept = p_amount_swept/);
  assert.match(migration, /worker_id = p_worker_id/);
  assert.match(migration, /status = 'READY_TO_BROADCAST'/);
  assert.match(migration, /lower\(sweep_tx_hash\) = pg_catalog\.lower\(pg_catalog\.btrim\(p_sweep_tx_hash\)\)/);
  assert.match(migration, /amount_swept IS NULL OR amount_swept = 0 OR amount_swept = p_amount_swept/);
  assert.match(migration, /TRON sweep amount conflicts with the durable signed operation/);
});

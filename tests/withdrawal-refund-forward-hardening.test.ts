import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const retirement = readFileSync(
  'supabase/migrations/20261205120000_retire_legacy_six_argument_withdrawal_refund_overload.sql',
  'utf8',
);
const deployedContract = readFileSync(
  'supabase/migrations/20261102195301_repair_withdrawal_end_to_end_contract.sql',
  'utf8',
);
const receiptProof = readFileSync(
  'supabase/migrations/20261129053233_require_persisted_evm_withdrawal_receipts.sql',
  'utf8',
);
const durableFence = readFileSync(
  'supabase/migrations/20261129053605_prevent_refund_with_durable_withdrawal_state.sql',
  'utf8',
);

test('obsolete six-argument refund overload is removed while the canonical five-argument RPC is preserved', () => {
  assert.match(retirement, /to_regprocedure\([\s\S]*?'public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean\)'/i);
  assert.match(retirement, /REVOKE ALL ON FUNCTION public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean,boolean\)/i);
  assert.match(retirement, /DROP FUNCTION public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean,boolean\)/i);
  assert.match(retirement, /Obsolete six-argument process_failed_withdrawal overload remains after cleanup/i);
  assert.doesNotMatch(retirement, /DROP FUNCTION[^;]*CASCADE/i);
});
test('deployed refund RPC remains a five-argument trusted backend contract with gas accounting', () => {
  assert.match(deployedContract, /CREATE OR REPLACE FUNCTION public\.process_failed_withdrawal\([\s\S]*?p_is_verified_unbroadcast BOOLEAN DEFAULT FALSE/i);
  assert.match(deployedContract, /record_platform_ledger_entry\([\s\S]*?network_gas_expense/i);
  assert.match(deployedContract, /actual_gas_amount[\s\S]*?gas_asset/i);
  assert.match(deployedContract, /v_locked < v_total[\s\S]*?RAISE EXCEPTION/i);
  assert.match(deployedContract, /'wrefund_' \|\| p_withdrawal_id::text/);
});

test('forward receipt and durable-state gates preserve the five-argument RPC signature', () => {
  assert.match(receiptProof, /'public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean\)'::regprocedure/i);
  assert.match(receiptProof, /proof\.receipt_status = 0[\s\S]*?proof\.actual_gas_amount = p_actual_gas_amount/i);
  assert.match(durableFence, /public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean\)/i);
  assert.match(durableFence, /WITHDRAWAL_DURABLE_PAYLOAD_REFUND_GUARD/);
});

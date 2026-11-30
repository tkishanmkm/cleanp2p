import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const retiredForward = readFileSync('supabase/migrations/20261024100000_withdrawal_refund_rpc_forward_hardening.sql', 'utf8');
const retiredGuard = readFileSync('supabase/migrations/20261026141000_fail_closed_withdrawal_refunds.sql', 'utf8');
const deployedContract = readFileSync('supabase/migrations/20261102195301_repair_withdrawal_end_to_end_contract.sql', 'utf8');
const receiptProof = readFileSync('supabase/migrations/20261129053233_require_persisted_evm_withdrawal_receipts.sql', 'utf8');
const paired = readFileSync('supabase/migrations/20261129053557_harden_paired_withdrawal_settlement.sql', 'utf8');
const durableFence = readFileSync('supabase/migrations/20261129053605_prevent_refund_with_durable_withdrawal_state.sql', 'utf8');
const tronProof = readFileSync('supabase/migrations/20261129053613_persist_tron_withdrawal_receipt_proofs.sql', 'utf8');

test('obsolete six-argument migrations are inert five-argument contract preflights', () => {
  for (const migration of [retiredForward, retiredGuard]) {
    assert.match(migration, /public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean\)/i);
    assert.match(migration, /public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean,boolean\)/i);
    assert.doesNotMatch(migration, /DROP FUNCTION|CREATE FUNCTION|CREATE OR REPLACE FUNCTION/i);
  }
});

test('all pending withdrawal settlement/evidence migrations target the same five-argument signature', () => {
  for (const migration of [deployedContract, receiptProof, paired, durableFence, tronProof]) {
    assert.match(migration, /public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean\)/i);
    assert.doesNotMatch(migration, /process_failed_withdrawal\(uuid,text,numeric,text,boolean,boolean\)/i);
  }
});

test('EVM, paired, durable and TRON proof migrations are explicitly sequenced', () => {
  assert.match(receiptProof, /CREATE TABLE IF NOT EXISTS public\.onchain_withdrawal_receipt_proofs/);
  assert.match(receiptProof, /receipt_status = 0/);
  assert.match(paired, /v_mirror public\.withdrawals%ROWTYPE;/);
  assert.match(durableFence, /must run after 20261129053557_harden_paired_withdrawal_settlement\.sql/i);
  assert.match(durableFence, /public\.onchain_withdrawal_broadcasts[\s\S]*?public\.onchain_withdrawal_nonce_reservations/);
  assert.match(tronProof, /CREATE TABLE public\.onchain_tron_withdrawal_receipt_proofs/);
  assert.match(tronProof, /CREATE FUNCTION public\.record_tron_withdrawal_receipt_proof/);
  assert.match(tronProof, /WITHDRAWAL_TRON_RECEIPT_SUCCESS_PROOF_GUARD/);
  assert.match(tronProof, /WITHDRAWAL_TRON_RECEIPT_PROOF_FIRST_WRITE_GUARD/);
  assert.match(tronProof, /WITHDRAWAL_TRON_RECEIPT_PROOF_REPLAY_GUARD/);
});

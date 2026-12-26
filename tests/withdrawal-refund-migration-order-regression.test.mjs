import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const initialForward = readFileSync('supabase/migrations/20261024100000_withdrawal_refund_rpc_forward_hardening.sql', 'utf8');
const failClosedGuard = readFileSync('supabase/migrations/20261026141000_fail_closed_withdrawal_refunds.sql', 'utf8');
const deployedContract = readFileSync('supabase/migrations/20261102195301_repair_withdrawal_end_to_end_contract.sql', 'utf8');
const receiptProof = readFileSync('supabase/migrations/20261129053233_require_persisted_evm_withdrawal_receipts.sql', 'utf8');
const paired = readFileSync('supabase/migrations/20261129053557_harden_paired_withdrawal_settlement.sql', 'utf8');
const durableFence = readFileSync('supabase/migrations/20261129053605_prevent_refund_with_durable_withdrawal_state.sql', 'utf8');
const tronProof = readFileSync('supabase/migrations/20261129053613_persist_tron_withdrawal_receipt_proofs.sql', 'utf8');
const overloadRetirement = readFileSync('supabase/migrations/20261211171845_retire_legacy_six_argument_withdrawal_refund_overload.sql', 'utf8');

test('initial forward migration creates the fenced six-argument refund primitive after removing ambiguous overloads', () => {
  assert.match(initialForward, /DROP FUNCTION IF EXISTS public\.process_failed_withdrawal\(UUID, TEXT\)/i);
  assert.match(initialForward, /DROP FUNCTION IF EXISTS public\.process_failed_withdrawal\(UUID, TEXT, NUMERIC, TEXT, BOOLEAN, BOOLEAN\)/i);
  assert.match(initialForward, /CREATE FUNCTION public\.process_failed_withdrawal\(/i);
  assert.match(initialForward, /p_is_verified_unbroadcast BOOLEAN/);
  assert.match(initialForward, /p_is_verified_revert BOOLEAN/);
  assert.match(initialForward, /REVOKE ALL ON FUNCTION public\.process_failed_withdrawal\(UUID, TEXT, NUMERIC, TEXT, BOOLEAN, BOOLEAN\)/i);
});

test('fail-closed migration refuses signature downgrade and disables the unsafe historical implementation', () => {
  assert.match(failClosedGuard, /v_hardened_signature regprocedure := to_regprocedure\('public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean,boolean\)'\)/i);
  assert.match(failClosedGuard, /v_legacy_signature regprocedure := to_regprocedure\('public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean\)'\)/i);
  assert.match(failClosedGuard, /Hardened six-argument process_failed_withdrawal RPC is missing/);
  assert.match(failClosedGuard, /Legacy five-argument process_failed_withdrawal overload still exists/);
  assert.match(failClosedGuard, /DISABLED unsafe historical implementation/);
});

test('later settlement and evidence migrations target the reviewed five-argument refund signature', () => {
  for (const migration of [deployedContract, receiptProof, paired, durableFence, tronProof]) {
    assert.match(migration, /public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean\)/i);
  }
  assert.match(deployedContract, /CREATE OR REPLACE FUNCTION public\.process_failed_withdrawal/);
  assert.match(deployedContract, /'withdrawal_refunded'/);
  assert.match(deployedContract, /'withdrawal_admin_rejected'/);
  assert.match(deployedContract, /CREATE OR REPLACE FUNCTION public\.request_withdrawal/);
  assert.match(deployedContract, /withdrawals_enabled IS DISTINCT FROM TRUE/);
  assert.match(deployedContract, /global_kill_switch_active IS DISTINCT FROM FALSE/);
  assert.match(deployedContract, /Tier 2 identity verification is required for withdrawals/);
  assert.match(receiptProof, /onchain_withdrawal_receipt_proofs/);
  assert.match(paired, /v_mirror public\.withdrawals%ROWTYPE/);
  assert.match(durableFence, /must run after 20261129053557_harden_paired_withdrawal_settlement\.sql/i);
  assert.match(durableFence, /public\.onchain_withdrawal_broadcasts[\s\S]*?public\.onchain_withdrawal_nonce_reservations/);
  assert.match(tronProof, /CREATE TABLE public\.onchain_tron_withdrawal_receipt_proofs/);
  assert.match(tronProof, /CREATE FUNCTION public\.record_tron_withdrawal_receipt_proof/);
});

test('final overload retirement preserves the canonical five-argument function and drops the obsolete six-argument overload', () => {
  assert.match(overloadRetirement, /public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean\)/i);
  assert.match(overloadRetirement, /public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean,boolean\)/i);
  assert.match(overloadRetirement, /DROP FUNCTION public\.process_failed_withdrawal\(uuid,text,numeric,text,boolean,boolean\)/i);
  assert.match(overloadRetirement, /Canonical five-argument process_failed_withdrawal RPC is missing/);
  assert.match(overloadRetirement, /Obsolete six-argument process_failed_withdrawal overload remains after cleanup/);
});

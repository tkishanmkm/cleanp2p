import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const deployedContract = readFileSync('supabase/migrations/20261102195301_repair_withdrawal_end_to_end_contract.sql', 'utf8');
const receiptProof = readFileSync('supabase/migrations/20261129053233_require_persisted_evm_withdrawal_receipts.sql', 'utf8');
const paired = readFileSync('supabase/migrations/20261129053557_harden_paired_withdrawal_settlement.sql', 'utf8');
const durableFence = readFileSync('supabase/migrations/20261129053605_prevent_refund_with_durable_withdrawal_state.sql', 'utf8');
const tronProof = readFileSync('supabase/migrations/20261129053613_persist_tron_withdrawal_receipt_proofs.sql', 'utf8');
const adminReview = readFileSync('src/app/api/admin/withdrawals/review/route.ts', 'utf8');
const manualRefund = readFileSync('src/app/api/withdraw/refund/route.ts', 'utf8');
const worker = readFileSync('src/jobs/withdrawalWorker.ts', 'utf8');

assert.match(deployedContract, /CREATE OR REPLACE FUNCTION public\.process_failed_withdrawal\([\s\S]*?p_is_verified_unbroadcast BOOLEAN DEFAULT FALSE/i);
assert.match(deployedContract, /record_platform_ledger_entry\([\s\S]*?network_gas_expense/i);
assert.match(deployedContract, /AND coalesce\(in_withdrawal, 0\) >= v_total/i);
assert.match(deployedContract, /'wrefund_' \|\| p_withdrawal_id::text/i);

assert.match(paired, /SELECT \*[\s\S]*?INTO v_mirror[\s\S]*?FROM public\.withdrawals[\s\S]*?FOR UPDATE/i);
assert.match(paired, /PAIRED_WITHDRAWAL_IDENTITY_MISMATCH/);
assert.match(paired, /PAIRED_WITHDRAWAL_HASH_MISMATCH/);
assert.match(paired, /WITHDRAWAL_REFUND_LEDGER_REPLAY_GUARD/);
assert.match(paired, /WITHDRAWAL_REFUND_LEDGER_MISMATCH/);

assert.match(receiptProof, /CREATE TABLE IF NOT EXISTS public\.onchain_withdrawal_receipt_proofs/);
assert.match(receiptProof, /proof\.receipt_status = 0[\s\S]*?proof\.is_current_canonical IS TRUE[\s\S]*?proof\.actual_gas_amount = p_actual_gas_amount/i);
assert.match(receiptProof, /EVM revert refund requires a persisted canonical failed receipt proof/i);

assert.match(durableFence, /WITHDRAWAL_DURABLE_PAYLOAD_REFUND_GUARD/);
assert.match(durableFence, /public\.onchain_withdrawal_broadcasts/);
assert.match(durableFence, /public\.onchain_withdrawal_nonce_reservations/);
assert.match(durableFence, /r\.status <> 'RELEASED'/i);

assert.match(tronProof, /CREATE TABLE public\.onchain_tron_withdrawal_receipt_proofs/);
assert.match(tronProof, /receipt_result = 'SUCCESS'[\s\S]*?payout_call_data/);
assert.match(tronProof, /extensions\.digest\(pg_catalog\.decode\(v_raw_data_hex, 'hex'\), 'sha256'\)/);
assert.match(tronProof, /WITHDRAWAL_TRON_RECEIPT_SUCCESS_PROOF_GUARD/);
assert.match(tronProof, /WITHDRAWAL_TRON_RECEIPT_PROOF_FIRST_WRITE_GUARD/);
assert.match(tronProof, /WITHDRAWAL_TRON_RECEIPT_PROOF_REPLAY_GUARD/);
assert.match(tronProof, /guard_tron_withdrawal_terminal_receipt_proof/);
assert.match(tronProof, /TRON revert refund requires a persisted canonical failed receipt proof/i);
assert.match(tronProof, /TRON completion requires its current persisted canonical successful Transfer-event proof/i);
assert.match(tronProof, /v_status IN \('COMPLETED', 'CONFIRMED', 'FAILED', 'CANCELLED', 'CANCELED', 'REJECTED'\)/);

assert.doesNotMatch(adminReview, /p_is_verified_unbroadcast:\s*true/);
assert.doesNotMatch(manualRefund, /p_is_verified_unbroadcast:\s*true/);
assert.match(worker, /invalidateTronWithdrawalReceiptProof\([\s\S]*?getTronTransactionConfirmations/);
assert.match(worker, /persistTronWithdrawalReceiptProof\([\s\S]*?complete_onchain_withdrawal/);
assert.match(worker, /persistTronWithdrawalReceiptProof\([\s\S]*?process_failed_withdrawal/);
assert.match(worker, /success === false && confirmations >= TRON_CONFIG\.requiredConfirmations[\s\S]*?p_is_verified_unbroadcast:\s*true/i);
assert.match(worker, /status === 0 && confirmations >= chain\.requiredConfirmations[\s\S]*?persistEvmWithdrawalReceiptProof[\s\S]*?p_is_verified_unbroadcast:\s*true/i);
assert.match(worker, /function isValidTronGasAmount\(value: string\)/);
assert.doesNotMatch(worker, /p_is_verified_revert\s*:/);

console.log('Withdrawal refund and TRON/EVM receipt-proof broadcast-safety checks passed.');
console.log('TRON success settlement and failed-receipt refunds require persisted database proof and SHA-256-bound durable payloads.');

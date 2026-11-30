import { readFileSync } from 'node:fs';

const deployedContract = readFileSync('supabase/migrations/20261102195301_repair_withdrawal_end_to_end_contract.sql', 'utf8');
const receiptProof = readFileSync('supabase/migrations/20261129053233_require_persisted_evm_withdrawal_receipts.sql', 'utf8');
const paired = readFileSync('supabase/migrations/20261129053557_harden_paired_withdrawal_settlement.sql', 'utf8');
const durableFence = readFileSync('supabase/migrations/20261129053605_prevent_refund_with_durable_withdrawal_state.sql', 'utf8');
const tronProof = readFileSync('supabase/migrations/20261129053613_persist_tron_withdrawal_receipt_proofs.sql', 'utf8');
const adminReview = readFileSync('src/app/api/admin/withdrawals/review/route.ts', 'utf8');
const manualRefund = readFileSync('src/app/api/withdraw/refund/route.ts', 'utf8');
const worker = readFileSync('src/jobs/withdrawalWorker.ts', 'utf8');

const checks: Array<[string, boolean]> = [
  ['canonical five-argument refund signature remains live contract', /CREATE OR REPLACE FUNCTION public\.process_failed_withdrawal\([\s\S]*?p_is_verified_unbroadcast BOOLEAN DEFAULT FALSE/i.test(deployedContract)],
  ['measured network gas remains recorded', /record_platform_ledger_entry\([\s\S]*?network_gas_expense/i.test(deployedContract)],
  ['refund requires exact reserved liability', /AND coalesce\(in_withdrawal, 0\) >= v_total/i.test(deployedContract)],
  ['paired withdrawal row is locked before refund checks', /INTO v_mirror[\s\S]*?FROM public\.withdrawals[\s\S]*?FOR UPDATE/i.test(paired)],
  ['paired identity/hash mismatch is fail-closed', /PAIRED_WITHDRAWAL_IDENTITY_MISMATCH/.test(paired) && /PAIRED_WITHDRAWAL_HASH_MISMATCH/.test(paired)],
  ['refund ledger replay binds the exact financial event', /WITHDRAWAL_REFUND_LEDGER_REPLAY_GUARD/.test(paired) && /WITHDRAWAL_REFUND_LEDGER_MISMATCH/.test(paired)],
  ['EVM revert requires persisted failed receipt proof', /receipt_status = 0[\s\S]*?actual_gas_amount = p_actual_gas_amount/i.test(receiptProof)],
  ['unhashed refunds are blocked by durable payload existence', /WITHDRAWAL_DURABLE_PAYLOAD_REFUND_GUARD/.test(durableFence) && /public\.onchain_withdrawal_broadcasts/.test(durableFence)],
  ['unhashed refunds are blocked by unreleased nonce state', /public\.onchain_withdrawal_nonce_reservations[\s\S]*?r\.status <> 'RELEASED'/i.test(durableFence)],
  ['TRON proof table holds both success Transfer and failed-receipt evidence', /receipt_result = 'SUCCESS'[\s\S]*?payout_event_index[\s\S]*?FAILED[\s\S]*?BANDWIDTH_ERROR/i.test(tronProof)],
  ['TRON success completion requires exact persisted Transfer-event proof', /WITHDRAWAL_TRON_RECEIPT_SUCCESS_PROOF_GUARD/.test(tronProof) && /payout_amount_units = pg_catalog\.trunc\(v_w\.amount \* 1000000\)/.test(tronProof)],
  ['TRON failed refund first-write and replay require persisted proof', /WITHDRAWAL_TRON_RECEIPT_PROOF_FIRST_WRITE_GUARD/.test(tronProof) && /WITHDRAWAL_TRON_RECEIPT_PROOF_REPLAY_GUARD/.test(tronProof)],
  ['TRON raw signed bytes are SHA-256 checked against transaction ID', /extensions\.digest\(pg_catalog\.decode\(v_raw_data_hex, 'hex'\), 'sha256'\)/.test(tronProof) && /TRON_DURABLE_RAW_DATA_HASH_MISMATCH/.test(tronProof)],
  ['TRON terminal trigger blocks completed/failed/cancelled/rejected bypasses', /CREATE TRIGGER trg_guard_tron_withdrawal_terminal_receipt_proof/.test(tronProof) && /'CANCELLED', 'CANCELED', 'REJECTED'/.test(tronProof)],
  ['worker invalidates old TRON proof before fresh confirmation query', /invalidateTronWithdrawalReceiptProof\([\s\S]*?getTronTransactionConfirmations/.test(worker)],
  ['worker persists TRON success proof before completion RPC', /persistTronWithdrawalReceiptProof\([\s\S]*?complete_onchain_withdrawal/.test(worker)],
  ['worker persists TRON failed receipt proof before refund RPC', /persistTronWithdrawalReceiptProof\([\s\S]*?process_failed_withdrawal/.test(worker)],
  ['admin and manual routes do not self-assert pre-broadcast state', !/p_is_verified_unbroadcast:\s*true/.test(adminReview) && !/p_is_verified_unbroadcast:\s*true/.test(manualRefund)],
];

for (const [label, passed] of checks) console.log(`${passed ? 'PASS' : 'FAIL'} ${label}`);
const passed = checks.filter(([, ok]) => ok).length;
const failed = checks.length - passed;
console.log(`\nWithdrawal refund safety audit: ${passed}/${checks.length} source-contract checks passed; ${failed} failed.`);
if (failed > 0) process.exitCode = 1;

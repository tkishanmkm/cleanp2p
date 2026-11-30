import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261129053613_persist_tron_withdrawal_receipt_proofs.sql',
  'utf8',
);
const worker = readFileSync('src/jobs/withdrawalWorker.ts', 'utf8');
const verifier = readFileSync('src/lib/blockchain/verify-tron-withdrawal.ts', 'utf8');

test('TRON proof table binds finality, receipt outcome, gas and optional exact payout event', () => {
  assert.match(migration, /network TEXT NOT NULL CHECK \(network = 'TRC20'\)/);
  assert.match(migration, /confirmations INTEGER NOT NULL CHECK \(confirmations >= 19\)/);
  assert.match(migration, /receipt_result TEXT NOT NULL CHECK \(receipt_result IN \([\s\S]*?'SUCCESS'[\s\S]*?'FAILED'[\s\S]*?\)\)/);
  assert.match(migration, /gas_asset TEXT NOT NULL CHECK \(gas_asset = 'TRX'\)/);
  assert.match(migration, /ck_tron_receipt_payout_event_matches_outcome/);
  assert.match(migration, /payout_event_index INTEGER/);
  assert.match(migration, /payout_token_contract_hex TEXT/);
  assert.match(migration, /payout_from_hex TEXT/);
  assert.match(migration, /payout_to_address TEXT/);
  assert.match(migration, /payout_amount_units NUMERIC/);
  assert.match(migration, /payout_call_data TEXT/);
  assert.match(migration, /CREATE TABLE public\.onchain_tron_withdrawal_receipt_proofs/);
});

test('record proof RPC is service-role-only and locks canonical, pair and durable payload identities', () => {
  assert.match(migration, /CREATE FUNCTION public\.record_tron_withdrawal_receipt_proof\(/);
  assert.match(migration, /Service role required to record TRON withdrawal receipt proofs/);
  assert.match(migration, /FROM public\.onchain_withdrawals[\s\S]*?FOR UPDATE[\s\S]*?FROM public\.withdrawals[\s\S]*?FOR UPDATE[\s\S]*?FROM public\.onchain_withdrawal_broadcasts[\s\S]*?FOR UPDATE/);
  assert.match(migration, /signed_tx::jsonb/);
  assert.match(migration, /raw_data_hex/);
  assert.match(migration, /CREATE FUNCTION public\.invalidate_tron_withdrawal_receipt_proof\(/);
  assert.match(migration, /is_current_canonical = FALSE/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.record_tron_withdrawal_receipt_proof/);
  assert.match(migration, /FROM PUBLIC, anon, authenticated, supabase_auth_admin/);
  assert.match(migration, /TO service_role, postgres/);
});

test('success proof binds the unique confirmed Transfer event to durable USDT transfer calldata', () => {
  assert.match(verifier, /matches\.length !== 1/);
  assert.match(verifier, /event\.event_name !== 'Transfer'/);
  assert.match(verifier, /event\.contract_address !== tokenContract/);
  assert.match(migration, /p_payout_amount_units IS DISTINCT FROM pg_catalog\.trunc\(v_withdrawal\.amount \* 1000000\)/);
  assert.match(migration, /p_payout_to_address IS DISTINCT FROM v_withdrawal\.to_address/);
  assert.match(migration, /v_signed_call_data IS DISTINCT FROM lower\(p_payout_call_data\)/);
  assert.match(migration, /pg_catalog\.substr\(v_signed_call_data, 1, 8\) IS DISTINCT FROM 'a9059cbb'/);
  assert.match(migration, /pg_catalog\.substr\(v_signed_call_data, 9, 64\)[\s\S]*?pg_catalog\.substr\(v_signed_call_data, 73, 64\)/);
  assert.match(migration, /WITHDRAWAL_TRON_RECEIPT_SUCCESS_PROOF_GUARD/);
  assert.match(migration, /TRON completion requires its current persisted canonical successful Transfer-event proof/);
});

test('database recomputes SHA-256 of durable raw_data_hex before accepting a TRON receipt proof', () => {
  assert.match(migration, /to_regprocedure\('extensions\.digest\(bytea,text\)'\) IS NULL/);
  assert.match(migration, /extensions\.digest\(pg_catalog\.decode\(v_raw_data_hex, 'hex'\), 'sha256'\)/);
  assert.match(migration, /TRON raw transaction bytes do not hash to the canonical transaction ID/);
  assert.match(migration, /TRON_DURABLE_RAW_DATA_HASH_MISMATCH/);
});

test('failed proof gates both first refund and idempotent replay with canonical receipt and measured TRX burn', () => {
  assert.match(migration, /WITHDRAWAL_TRON_RECEIPT_PROOF_FIRST_WRITE_GUARD/);
  assert.match(migration, /WITHDRAWAL_TRON_RECEIPT_PROOF_REPLAY_GUARD/);
  assert.match(migration, /proof\.receipt_result IN \([\s\S]*?'FAILED'[\s\S]*?'BANDWIDTH_ERROR'/);
  assert.match(migration, /proof\.confirmations >= 19/);
  assert.match(migration, /proof\.actual_gas_amount = p_actual_gas_amount/);
  assert.match(migration, /proof\.gas_asset = 'TRX'/);
  assert.match(migration, /proof\.raw_data_hex/);
  assert.match(migration, /TRON revert refund requires a persisted canonical failed receipt proof with matching measured TRX burn/);
});

test('terminal-state trigger prevents bypassing TRON success, failure, cancellation and rejection proof guards', () => {
  assert.match(migration, /CREATE TRIGGER trg_guard_tron_withdrawal_terminal_receipt_proof/);
  assert.match(migration, /BEFORE UPDATE OF status ON public\.onchain_withdrawals/);
  assert.match(migration, /guard_tron_withdrawal_terminal_receipt_proof/);
  assert.match(migration, /v_status IN \('COMPLETED', 'CONFIRMED', 'FAILED', 'CANCELLED', 'CANCELED', 'REJECTED'\)/);
  assert.match(migration, /TRON withdrawal cannot be completed without its current successful receipt proof/);
  assert.match(migration, /TRON withdrawal cannot be failed, cancelled or rejected after broadcast without its current failed receipt proof/);
  assert.match(migration, /extensions\.digest\(pg_catalog\.decode\(proof\.raw_data_hex, 'hex'\), 'sha256'\)/);
});

test('worker invalidates stale proof and stores success/failure proof before financial RPCs', () => {
  const tronBranch = worker.indexOf("if (normNet === 'TRC20')");
  const evmBranch = worker.indexOf("} else if (SUPPORTED_EVM_CHAINS[normNet])", tronBranch);
  const tron = worker.slice(tronBranch, evmBranch);
  assert.ok(tron.indexOf('invalidateTronWithdrawalReceiptProof') < tron.indexOf('getTronTransactionConfirmations'));
  const successProof = tron.indexOf('persistTronWithdrawalReceiptProof');
  const completeRpc = tron.indexOf("rpc('complete_onchain_withdrawal_with_confirmation_lease'");
  const failedBranch = tron.indexOf('success === false && confirmations >= TRON_CONFIG.requiredConfirmations');
  const failedProof = tron.indexOf('persistTronWithdrawalReceiptProof', successProof + 1);
  const refundRpc = tron.indexOf("rpc('process_failed_withdrawal_with_confirmation_lease'");
  assert.ok(successProof >= 0 && successProof < completeRpc);
  assert.ok(failedBranch >= 0 && failedBranch < failedProof && failedProof < refundRpc);
  assert.match(tron.slice(0, successProof), /receiptResult !== 'SUCCESS'/);
  assert.match(tron.slice(failedBranch, failedProof), /verifyDurableTronWithdrawalPayload/);
  assert.match(tron.slice(failedProof, refundRpc), /actualGasAmount: measuredTrxText/);
  assert.ok(worker.includes('function isValidTronGasAmount(value: string)'));
  assert.ok(tron.includes('isValidTronGasAmount(measuredTrxText)'));
});

test('TRON refund patch uses the exact EVM failed-receipt block as its unique insertion anchor', () => {
  const evmReceiptMigration = readFileSync(
    'supabase/migrations/20261129053233_require_persisted_evm_withdrawal_receipts.sql',
    'utf8',
  );
  const evmFailedRefundNew = evmReceiptMigration
    .split('v_new := $new$')
    .find((part) => part.includes('EVM revert refund requires a persisted canonical failed receipt proof'));
  assert.ok(evmFailedRefundNew, 'prerequisite EVM failed-refund proof insertion must exist');
  const start = evmFailedRefundNew.indexOf("    IF upper(v_w.network) IN ('ERC20', 'BEP20') THEN");
  const tail = "    v_gas_asset := upper(pg_catalog.btrim(coalesce(p_gas_asset, '')));";
  const end = evmFailedRefundNew.indexOf(tail, start);
  assert.ok(start >= 0 && end > start, 'exact EVM proof block and following gas-asset line must be present');
  const expectedAnchor = evmFailedRefundNew.slice(start, end + tail.length);
  const oldStart = migration.indexOf('v_old := $failed_first_write_old$');
  const oldClose = migration.indexOf('$failed_first_write_old$;', oldStart);
  assert.ok(oldStart >= 0 && oldClose > oldStart, 'TRON migration old anchor must be present');
  const actualAnchor = migration.slice(oldStart + 'v_old := $failed_first_write_old$'.length, oldClose);
  const normalize = (value) => value.replace(/\s+/g, ' ').trim();
  assert.equal(normalize(actualAnchor), normalize(expectedAnchor));
  assert.match(migration, /TRON first-write receipt-proof insertion anchor drifted or is ambiguous/);
  assert.match(migration, /pg_catalog\.substr\(v_definition, pg_catalog\.strpos\(v_definition, v_old\) \+ pg_catalog\.length\(v_old\)\)/);
});

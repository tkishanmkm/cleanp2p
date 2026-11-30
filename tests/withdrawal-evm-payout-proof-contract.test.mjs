import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const worker = readFileSync(join(root, 'src/jobs/withdrawalWorker.ts'), 'utf8');
const providers = readFileSync(join(root, 'src/lib/blockchain/providers.ts'), 'utf8');
const migration = readFileSync(
  join(root, 'supabase/migrations/20261129064947_require_evm_payout_event_evidence.sql'),
  'utf8',
);

test('EVM receipt proof stores exact payout sender, recipient, amount, token contract and event index', () => {
  for (const column of [
    'payout_kind',
    'payout_from_address',
    'payout_to_address',
    'payout_amount_units',
    'payout_token_contract_address',
    'payout_event_index',
  ]) {
    assert.match(migration, new RegExp(`ADD COLUMN IF NOT EXISTS ${column}\\b`));
  }
  assert.match(migration, /payout_kind IN \('native', 'erc20_transfer'\)/);
  assert.match(migration, /payout_event_index >= 0/);
  assert.match(migration, /receipt_status = 0/);
});

test('database receipt recorder requires the current worker lease and validates exact payout network, asset and units', () => {
  const name = 'record_evm_withdrawal_receipt_proof_with_confirmation_lease';
  const start = migration.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
  const end = migration.indexOf('$function$;', start);
  assert.ok(start >= 0 && end > start);
  const fn = migration.slice(start, end);
  assert.match(fn, /confirmation_worker_id IS DISTINCT FROM p_confirmation_worker_id/);
  assert.match(fn, /confirmation_lease_expires_at <= pg_catalog\.clock_timestamp\(\)/);
  assert.match(fn, /v_payout_from <> v_signer/);
  assert.match(fn, /v_payout_to <> lower\(coalesce\(v_withdrawal\.to_address/);
  assert.match(fn, /v_network = 'ERC20' AND v_asset = 'ETH'/);
  assert.match(fn, /v_network = 'BEP20' AND v_asset = 'BNB'/);
  assert.match(fn, /v_network = 'ERC20' AND v_asset = 'USDT'/);
  assert.match(fn, /v_network = 'BEP20' AND v_asset = 'USDT'/);
  assert.match(fn, /p_payout_amount_units IS DISTINCT FROM v_expected_units/);
  assert.match(fn, /public\.record_evm_withdrawal_receipt_proof\(/);
  assert.match(fn, /UPDATE public\.onchain_withdrawal_receipt_proofs/);
});

test('legacy lease wrapper without payout event arguments is removed and only extended wrapper is service-role executable', () => {
  assert.match(migration, /DROP FUNCTION public\.record_evm_withdrawal_receipt_proof_with_confirmation_lease\([\s\S]*?numeric,numeric,text\s*\);/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.record_evm_withdrawal_receipt_proof_with_confirmation_lease\([\s\S]*?text,text,text,numeric,text,integer\s*\) TO service_role, postgres/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.record_evm_withdrawal_receipt_proof_with_confirmation_lease/);
});

test('both idempotent and first-time EVM settlement guards require matching payout event evidence', () => {
  assert.match(migration, /Expected exactly two EVM success-proof gas guards/);
  assert.match(migration, /proof\.payout_from_address = lower\(proof\.signer_address\)/);
  assert.match(migration, /proof\.payout_to_address = lower\(v_w\.to_address\)/);
  assert.match(migration, /proof\.payout_amount_units = v_w\.amount \* CASE/);
  assert.match(migration, /proof\.payout_token_contract_address = '0xdac17f958d2ee523a2206206994597c13d831ec7'/);
  assert.match(migration, /proof\.payout_token_contract_address = '0x55d398326f99059ff775485246999027b3197955'/);
  assert.match(migration, /proof\.payout_event_index >= 0/);
});

test('confirmation worker passes the exact verified payout evidence into the receipt proof RPC', () => {
  const start = worker.indexOf('async function persistEvmWithdrawalReceiptProof');
  const end = worker.indexOf('async function recordEvmWithdrawalNonceIncident', start);
  const fn = worker.slice(start, end);
  assert.ok(start >= 0 && end > start);
  for (const key of [
    'p_payout_kind',
    'p_payout_from_address',
    'p_payout_to_address',
    'p_payout_amount_units',
    'p_payout_token_contract_address',
    'p_payout_event_index',
  ]) assert.ok(fn.includes(key), `worker must send ${key}`);
  assert.match(worker, /persistEvmWithdrawalReceiptProof\(w, receiptProof, confirmationWorkerId, evidence\)/);
  assert.match(worker, /persistEvmWithdrawalReceiptProof\(w, receiptProof, confirmationWorkerId, null\)/);
});

test('EVM payout event verification binds transaction and receipt to the same exact block before returning event coordinates', () => {
  const start = providers.indexOf('export async function verifyEvmWithdrawalEvidence');
  const end = providers.indexOf('Dynamically resolves token decimals', start);
  const fn = providers.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fn, /tx\.blockNumber !== receipt\.blockNumber/);
  assert.match(fn, /String\(tx\.blockHash \|\| ''\)\.toLowerCase\(\) !== receiptBlockHash/);
  assert.match(fn, /log\.transactionHash/);
  assert.match(fn, /log\.blockHash/);
  assert.match(fn, /exactTransfers\.length !== 1/);
  assert.match(fn, /eventIndex: exactTransfer\.eventIndex/);
  assert.match(fn, /blockHash: receiptBlockHash/);
});

test('finalized receipt proof also verifies transaction and receipt block identity before canonical block lookup', () => {
  const start = providers.indexOf('export async function getFinalizedEvmWithdrawalReceiptProof');
  const end = providers.indexOf('Calculates confirmations', start);
  const fn = providers.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fn, /tx\.blockNumber !== receipt\.blockNumber/);
  assert.match(fn, /String\(tx\.blockHash \|\| ''\)\.toLowerCase\(\) !== receiptBlockHash/);
  assert.match(fn, /canonicalBlock\.hash\.toLowerCase\(\) !== receipt\.blockHash\.toLowerCase\(\)/);
  assert.match(fn, /confirmations < chain\.requiredConfirmations/);
});

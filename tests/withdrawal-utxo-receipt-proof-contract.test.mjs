import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const worker = readFileSync(join(root, 'src/jobs/withdrawalWorker.ts'), 'utf8');
const utxoValidation = readFileSync(join(root, 'src/lib/blockchain/utxo-withdrawal-validation.ts'), 'utf8');
const migration = readFileSync(
  join(root, 'supabase/migrations/20261129065646_require_utxo_withdrawal_receipt_proofs.sql'),
  'utf8',
);
const merkleMigration = readFileSync(
  join(root, 'supabase/migrations/20261129070734_persist_utxo_merkle_inclusion_proofs.sql'),
  'utf8',
);

test('BTC/LTC confirmation revalidates and invalidates prior proof under the current worker lease', () => {
  const start = worker.indexOf("} else if (normNet === 'BTC' || normNet === 'LTC')");
  const end = worker.indexOf('\n      }\n    }\n  } catch (err)', start);
  const branch = worker.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(branch, /invalidate_utxo_withdrawal_receipt_proof_lease/);
  assert.match(branch, /p_confirmation_worker_id: confirmationWorkerId/);
  assert.ok(branch.indexOf('invalidate_utxo_withdrawal_receipt_proof_lease') < branch.indexOf('fetch(apiBase'));
  assert.match(branch, /verifyBitcoinLikePayoutEvidence/);
  assert.match(branch, /rawTransactionResponse/);
  assert.match(branch, /\/tx\/.*\/hex/);
  assert.match(branch, /rawTransactionHex/);
  assert.match(branch, /verifyBitcoinLikePayoutEvidence\([\s\S]*?rawTransactionHex[\s\S]*?utxoNetwork/);
  assert.match(branch, /verifyBitcoinLikePayoutEvidence\(\s*rawTransactionHex,\s*w\.tx_hash,\s*w\.to_address,\s*w\.amount,\s*utxoNetwork\s*\)/);
});

test('canonical UTXO finality checks the block-at-height hash, best-chain status, tx status and Electrum Merkle proof', () => {
  const start = worker.indexOf('async function verifyCanonicalUtxoWithdrawalConfirmation');
  const end = worker.indexOf('Checks previously BROADCASTED', start);
  const fn = worker.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fn, /\/blocks\/tip\/height/);
  assert.match(fn, /\/block-height\//);
  assert.match(fn, /\/block\/\$\{encodedHash\}\/status/);
  assert.match(fn, /\/tx\/\$\{encodedTxHash\}\/status/);
  assert.match(fn, /\/tx\/\$\{encodedTxHash\}\/merkle-proof/);
  assert.match(fn, /\/block\/\$\{encodedHash\}\/header/);
  assert.match(fn, /canonicalHeightHash !== blockHash/);
  assert.match(fn, /blockStatus\.in_best_chain !== true/);
  assert.match(fn, /transactionStatus\.block_hash/);
  assert.match(fn, /verifyUtxoMerkleInclusionProof/);
  assert.match(fn, /hasRequiredConfirmations/);
});

test('exact payout destination and amount are decoded from the raw transaction whose txid is Merkle-proven', () => {
  assert.match(utxoValidation, /BitcoinTransaction\.fromHex\(rawTransactionHex\)/);
  assert.match(utxoValidation, /tx\.toHex\(\)\.toLowerCase\(\) !== rawTransactionHex\.toLowerCase\(\)/);
  assert.match(utxoValidation, /tx\.getId\(\)\.toLowerCase\(\) !== expectedTxHash\.toLowerCase\(\)/);
  assert.match(utxoValidation, /bitcoinAddress\.toOutputScript\(destination, selectedNetwork\)/);
  assert.match(utxoValidation, /output\.script\.equals\(expectedScript\)/);
  assert.match(utxoValidation, /matches\.length !== 1/);
  assert.match(utxoValidation, /network === 'BTC' \? bitcoinNetworks\.bitcoin : LITECOIN_MAINNET/);
  assert.doesNotMatch(utxoValidation, /txData\.vout|scriptpubkey_address/);
});

test('worker persists one exact output index, amount and measured fee before calling completion', () => {
  const start = worker.indexOf("} else if (normNet === 'BTC' || normNet === 'LTC')");
  const end = worker.indexOf('\n      }\n    }\n  } catch (err)', start);
  const branch = worker.slice(start, end);
  assert.match(branch, /p_output_index: payoutEvidence\.outputIndex/);
  assert.match(branch, /p_amount_units: payoutEvidence\.amountUnits/);
  assert.match(branch, /p_fee_units: canonicalProof\.feeUnits/);
  assert.match(branch, /p_block_header_hex: canonicalProof\.blockHeaderHex/);
  assert.match(branch, /p_merkle_root: canonicalProof\.merkleRoot/);
  assert.match(branch, /p_merkle_branch: canonicalProof\.merkleBranch/);
  assert.match(branch, /p_merkle_position: canonicalProof\.merklePosition/);
  assert.match(branch, /record_utxo_withdrawal_receipt_proof_lease/);
  assert.match(branch, /complete_onchain_withdrawal_with_confirmation_lease/);
  assert.ok(branch.indexOf('record_utxo_withdrawal_receipt_proof_lease') < branch.indexOf('complete_onchain_withdrawal_with_confirmation_lease'));
  assert.match(branch, /Math\.max\(minimumConfirmations, configuredConfirmations\)/);
  assert.match(branch, /utxoNetwork === 'BTC' \? 3 : 6/);
});

test('database stores UTXO receipt, exact output and fee under private ACLs', () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.onchain_utxo_withdrawal_receipt_proofs/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /REVOKE ALL PRIVILEGES ON TABLE public\.onchain_utxo_withdrawal_receipt_proofs/);
  assert.match(migration, /output_index integer NOT NULL CHECK \(output_index >= 0\)/);
  assert.match(migration, /amount_units numeric\(78,0\)/);
  assert.match(migration, /fee_units numeric\(78,0\)/);
  assert.match(migration, /actual_fee_amount = fee_units \/ 100000000::numeric/);
});

test('recording UTXO proof requires active confirmation lease, exact asset/network, hash, destination and amount', () => {
  const name = 'record_utxo_withdrawal_receipt_proof_lease';
  const start = migration.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
  const end = migration.indexOf('$function$;', start);
  assert.ok(start >= 0 && end > start);
  const fn = migration.slice(start, end);
  assert.match(fn, /confirmation_worker_id IS DISTINCT FROM p_confirmation_worker_id/);
  assert.match(fn, /confirmation_lease_expires_at <= pg_catalog\.clock_timestamp\(\)/);
  assert.match(fn, /v_withdrawal\.to_address IS DISTINCT FROM p_destination_address/);
  assert.match(fn, /upper\(coalesce\(v_withdrawal\.asset_symbol, ''\)\) <> v_network/);
  assert.match(fn, /v_withdrawal\.amount \* 100000000::numeric/);
  assert.match(fn, /p_amount_units IS DISTINCT FROM v_expected_units/);
  assert.match(fn, /BTC' THEN 3 ELSE 6/);
});

test('settlement and direct terminal updates fail closed without current canonical UTXO proof', () => {
  assert.match(migration, /UTXO_WITHDRAWAL_SUCCESS_RECEIPT_PROOF_REQUIRED/);
  assert.match(migration, /proof\.is_current_canonical IS TRUE/);
  assert.match(migration, /proof\.actual_fee_amount = coalesce\(p_actual_gas_amount, 0\)/);
  assert.match(migration, /guard_utxo_withdrawal_terminal_receipt_proof/);
  assert.match(migration, /CREATE TRIGGER trg_guard_utxo_withdrawal_terminal_receipt_proof/);
  assert.match(migration, /BEFORE UPDATE OF status ON public\.onchain_withdrawals/);
});

test('UTXO proof mutation RPCs are service-role only while the trigger function is postgres-only', () => {
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.invalidate_utxo_withdrawal_receipt_proof_lease[\s\S]*?TO service_role, postgres/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.record_utxo_withdrawal_receipt_proof_lease[\s\S]*?TO service_role, postgres/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.guard_utxo_withdrawal_terminal_receipt_proof\(\)[\s\S]*?FROM PUBLIC, anon, authenticated, service_role/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.guard_utxo_withdrawal_terminal_receipt_proof\(\)[\s\S]*?TO postgres/i);
});

test('worker sends the complete SPV proof to the lease-bound database recorder', () => {
  const start = worker.indexOf("record_utxo_withdrawal_receipt_proof_lease");
  const end = worker.indexOf('if (proofError', start);
  const call = worker.slice(start, end);
  assert.ok(start >= 0 && end > start);
  for (const key of [
    'p_block_header_hex',
    'p_merkle_root',
    'p_merkle_branch',
    'p_merkle_position',
    'p_confirmation_worker_id',
  ]) assert.ok(call.includes(key), 'worker must persist ' + key);
});

test('database independently validates raw header ID, Merkle branch and tx position', () => {
  const name = 'verify_utxo_merkle_inclusion_proof';
  const start = merkleMigration.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
  const end = merkleMigration.indexOf('$function$;', start);
  const fn = merkleMigration.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fn, /extensions\.digest\(v_header, 'sha256'\)/);
  assert.match(fn, /extensions\.digest\(v_current_hash \|\| v_sibling_hash, 'sha256'\)/);
  assert.match(fn, /extensions\.digest\(v_sibling_hash \|\| v_current_hash, 'sha256'\)/);
  assert.match(fn, /v_header_hash IS DISTINCT FROM p_block_hash/);
  assert.match(fn, /v_header_merkle_root IS DISTINCT FROM p_merkle_root/);
  assert.match(fn, /v_computed_root = p_merkle_root/);
  assert.match(fn, /v_position <> 0/);
  assert.match(merkleMigration, /merkle_branch = EXCLUDED\.merkle_branch/);
});

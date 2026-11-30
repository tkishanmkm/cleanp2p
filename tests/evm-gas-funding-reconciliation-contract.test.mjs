import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync('src/jobs/sweeperWorker.ts', 'utf8');
const receiptMigration = fs.readFileSync('supabase/migrations/20261129053222_record_evm_gas_funding_receipts.sql', 'utf8');
const incidentMigration = fs.readFileSync('supabase/migrations/20261129053249_record_unresolved_evm_gas_funding_nonce_incidents.sql', 'utf8');
const recoveryMigration = fs.readFileSync('supabase/migrations/20261129053505_fence_shared_evm_nonce_recovery_claims.sql', 'utf8');

function between(source, start, end) {
  const a = source.indexOf(start);
  assert.notEqual(a, -1, `missing start marker: ${start}`);
  const b = source.indexOf(end, a + start.length);
  assert.notEqual(b, -1, `missing end marker: ${end}`);
  return source.slice(a, b);
}

test('gas-funding receipt finality binds the requested hash to a canonical block and chain depth', () => {
  const helper = between(worker, 'async function getEvmSweepReceiptFinality(', 'type SweepSigningNetwork');
  assert.match(helper, /receiptTxHash !== expectedTxHash/);
  assert.match(helper, /canonicalBlockHash !== receiptBlockHash/);
  assert.match(helper, /latestBlock - receiptBlockNumber \+ 1/);
  assert.match(helper, /BEP20.*15/);
  assert.match(helper, /receipt\.status === 1 \? 'CONFIRMED' : 'REVERTED'/);
});

test('gas-funding receipt persistence re-reads canonical inclusion and records actual gas fields', () => {
  const writer = between(worker, 'async function recordEvmGasFundingReceipt(', 'export async function fundGasForAddress');
  assert.match(writer, /getEvmSweepReceiptFinality\(provider, expectedTxHash, normalizedNetwork\)/);
  assert.match(writer, /provider\.getTransactionReceipt\(expectedTxHash\)/);
  assert.match(writer, /provider\.getBlock\(receipt\.blockNumber\)/);
  assert.match(writer, /canonicalBlockHash !== blockHash/);
  assert.match(writer, /p_gas_used: gasUsed\.toString\(\)/);
  assert.match(writer, /p_effective_gas_price: effectiveGasPrice\.toString\(\)/);
});

test('receipt RPC computes actual fee and keeps reverted funding in manual recovery', () => {
  assert.match(receiptMigration, /v_actual_fee := \(p_gas_used \* p_effective_gas_price\) \/ 1000000000000000000/);
  assert.match(receiptMigration, /CASE WHEN p_receipt_status = 1 THEN 'CONFIRMED' ELSE 'RECOVERY_REQUIRED' END/);
  assert.match(receiptMigration, /actual_funding_tx_gas_used = p_gas_used/);
  assert.match(receiptMigration, /actual_funding_tx_effective_gas_price = p_effective_gas_price/);
  assert.match(receiptMigration, /funding_receipt_block_hash = v_block_hash/);
});

test('recovery re-locks a previously confirmed receipt after canonicality loss', () => {
  const recovery = between(worker, "if (status === 'GAS_FUNDING' || status === 'GAS_FUNDED')", '// Resume the normal sweep pipeline');
  assert.match(recovery, /fundingFinality !== 'CONFIRMED' && childStatus === 'CONFIRMED'/);
  assert.match(recovery, /mark_evm_gas_funding_receipt_recovery_required/);
  assert.match(recovery, /Missing, shallow, or reorged receipt remains locked/);
  assert.match(recovery, /return false/);
});

test('missing transaction plus advanced hot-wallet nonce records an incident without releasing the reservation', () => {
  const recovery = between(worker, "if (fundingFinality === 'PENDING')", '// Missing, shallow, or reorged receipt remains locked');
  assert.match(recovery, /provider\.getTransaction\(childHash\)/);
  assert.match(recovery, /provider\.getTransactionReceipt\(childHash\)/);
  assert.match(recovery, /getTransactionCount\(walletAddress, 'latest'\)/);
  assert.match(recovery, /getTransactionCount\(walletAddress, 'pending'\)/);
  assert.match(recovery, /recordEvmGasFundingNonceIncident\(/);
  assert.match(recovery, /reservations remain locked/);
  assert.match(incidentMigration, /Observation only\. Funds, parent sweep, signed transaction, and nonce stay locked/);
});

test('recovery rebroadcasts only the exact persisted signed bytes and does not allocate a replacement nonce', () => {
  const recovery = between(worker, '// RECOVERY PATH: If signed raw tx already exists', '// FRESH FUNDING PIPELINE');
  assert.match(recovery, /broadcastTransaction\(existingSignedTx\)/);
  assert.match(recovery, /parsedSignedHash\.toLowerCase\(\) !== existingTxHash\.toLowerCase\(\)/);
  assert.match(recovery, /nonce too low/);
  assert.doesNotMatch(recovery, /allocate_gas_funding_nonce/);
});

test('nonce incident resolution requires a receipt-derived proof, not a missing-receipt guess', () => {
  assert.match(recoveryMigration, /resolve_evm_gas_funding_nonce_incident_from_receipt/);
  assert.match(recoveryMigration, /actual_funding_tx_gas_used IS NULL/);
  assert.match(recoveryMigration, /actual_funding_tx_effective_gas_price IS NULL/);
});

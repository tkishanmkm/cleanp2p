import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const worker = readFileSync(join(root, 'src/jobs/withdrawalWorker.ts'), 'utf8');
const migration = readFileSync(
  join(root, 'supabase/migrations/20261129060714_bind_signed_withdrawal_bytes_to_payout_intent.sql'),
  'utf8',
);

test('durable broadcast rows store exact signed-byte and paired payout-intent SHA-256 hashes', () => {
  assert.match(migration, /ADD COLUMN IF NOT EXISTS signed_tx_sha256 text/i);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS payout_intent_hash text/i);
  assert.match(migration, /signed_tx_sha256 SET NOT NULL/i);
  assert.match(migration, /payout_intent_hash SET NOT NULL/i);
  assert.match(migration, /signed_tx_sha256 ~ '\^\[0-9a-f\]\{64\}\$'/i);
  assert.match(migration, /payout_intent_hash ~ '\^\[0-9a-f\]\{64\}\$'/i);
});

test('payout intent hash is derived from and cross-checks both immutable paired withdrawal records', () => {
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.compute_withdrawal_payout_intent_hash');
  const end = migration.indexOf('$function$;', start);
  const fn = migration.slice(start, end);
  assert.ok(start >= 0 && end > start);
  for (const field of [
    'v_paired.user_id',
    'v_paired.chain',
    'v_paired.network',
    'v_paired.network_code',
    'v_paired.token_symbol',
    'v_paired.asset_code',
    'v_paired.asset_symbol',
    'v_paired.asset',
    'v_paired.to_address',
    'v_paired.destination_address',
    'v_paired.amount',
    'v_paired.fee',
    'v_paired.network_fee',
    'v_paired.total_deducted',
    'v_paired.idempotency_key',
    'v_paired.usd_equivalent',
  ]) assert.ok(fn.includes(field), `payout intent hash must bind ${field}`);
  assert.match(fn, /extensions\.digest\(pg_catalog\.convert_to\(v_intent::text, 'UTF8'\), 'sha256'\)/);
});

test('broadcast trigger verifies TRON txID from raw_data_hex and persists exact signed bytes hash', () => {
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.guard_onchain_withdrawal_broadcast_record');
  const end = migration.indexOf('$function$;', start);
  const fn = migration.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fn, /extensions\.digest\(pg_catalog\.decode\(v_raw_data_hex, 'hex'\), 'sha256'\)/);
  assert.match(fn, /extensions\.digest\(pg_catalog\.convert_to\(NEW\.signed_tx, 'UTF8'\), 'sha256'\)/);
  assert.match(fn, /extensions\.digest\(pg_catalog\.decode\(pg_catalog\.substr\(NEW\.signed_tx, 3\), 'hex'\), 'sha256'\)/);
  assert.match(fn, /NEW\.payout_intent_hash := v_payout_intent_hash/);
  assert.match(fn, /NEW\.signed_tx_sha256 := v_signed_tx_sha256/);
  assert.match(fn, /v_withdrawal\.worker_id IS DISTINCT FROM NEW\.worker_id/);
  assert.match(fn, /v_withdrawal\.lease_expires_at <= pg_catalog\.clock_timestamp\(\)/);
});

test('canonical on-chain and paired withdrawal payout identity fields are immutable', () => {
  assert.match(migration, /CREATE TRIGGER trg_guard_onchain_withdrawal_payout_intent_immutable/);
  assert.match(migration, /CREATE TRIGGER trg_guard_withdrawal_payout_intent_immutable/);
  assert.match(migration, /Canonical on-chain withdrawal payout intent is immutable/);
  assert.match(migration, /Paired customer withdrawal payout intent is immutable/);
});

test('new TRON signed payload is verified against the exact durable JSON and payout before broadcast', () => {
  const start = worker.indexOf("rpc('persist_signed_onchain_withdrawal'");
  const verify = worker.indexOf('verifyDurableTronWithdrawalPayload(withdrawal, undefined, prepared.signedTransaction)', start);
  const broadcast = worker.indexOf('broadcastSignedTrc20Transfer(prepared.signedTransaction)', start);
  assert.ok(start >= 0 && verify > start && broadcast > verify);
  assert.match(worker.slice(start, broadcast), /signed payload was not durably confirmed/);
  assert.match(worker.slice(start, broadcast), /payout-intent verification/);
  assert.match(worker, /JSON\.stringify\(signedTransaction\) !== durableSignedText/);
});

test('new EVM signed payload is read back byte-for-byte and fully decoded before broadcast', () => {
  const start = worker.indexOf("rpc('persist_signed_onchain_withdrawal'", worker.indexOf('// BRANCH B: EVM Networks'));
  const durableRead = worker.indexOf(".from('onchain_withdrawal_broadcasts')", start);
  const verify = worker.indexOf('verifyPersistedEvmWithdrawalPayload({', durableRead);
  const broadcast = worker.indexOf('provider.broadcastTransaction(String(durableEvmPayload.signed_tx))', verify);
  assert.ok(start >= 0 && durableRead > start && verify > durableRead && broadcast > verify);
  const source = worker.slice(start, broadcast);
  assert.match(source, /String\(durableEvmPayload\.signed_tx \|\| ''\) !== signedTransaction/);
  assert.match(source, /signedTxSha256: durableEvmPayload\.signed_tx_sha256/);
  assert.match(source, /payoutIntentHash: durableEvmPayload\.payout_intent_hash/);
  assert.match(source, /Newly persisted EVM payload failed payout-intent verification/);
});

test('EVM verifier checks signed bytes digest, keccak hash, signer, chain, nonce, destination and amount', () => {
  const start = worker.indexOf('function verifyPersistedEvmWithdrawalPayload');
  const end = worker.indexOf('/**', start + 10);
  const fn = worker.slice(start, end);
  assert.match(fn, /createHash\('sha256'\)/);
  assert.match(fn, /ethers\.keccak256\(signedBytes\)/);
  assert.match(fn, /signed\.from\?\.toLowerCase\(\) !== expectedSender\.toLowerCase\(\)/);
  assert.match(fn, /signed\.chainId !== BigInt\(chain\.chainId\)/);
  assert.match(fn, /signed\.nonce !== expectedNonce/);
  assert.match(fn, /PERSISTED_EVM_NATIVE_PAYOUT_MISMATCH/);
  assert.match(fn, /PERSISTED_EVM_TOKEN_PAYOUT_MISMATCH/);
});

test('recovery reads durable integrity hashes and re-verifies before any rebroadcast', () => {
  const start = worker.indexOf("const { data: existingBroadcast");
  const end = worker.indexOf('const sent = await provider.broadcastTransaction', start);
  const source = worker.slice(start, end);
  assert.match(source, /signed_tx_sha256, payout_intent_hash/);
  assert.match(source, /signedTxSha256: existingBroadcast\.signed_tx_sha256/);
  assert.match(source, /payoutIntentHash: existingBroadcast\.payout_intent_hash/);
  assert.match(source, /verifyPersistedEvmWithdrawalPayload/);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync('supabase/migrations/20261129080000_bind_evm_gas_funding_payload_to_intent.sql', 'utf8');
const worker = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');

test('EVM gas-funding rows persist independent signed-byte and operation-intent fingerprints', () => {
  assert.match(migration, /ADD COLUMN IF NOT EXISTS signed_tx_sha256 text/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS funding_intent_hash text/);
  assert.match(migration, /extensions\.digest\(pg_catalog\.convert_to\(NEW\.signed_tx_hex, 'UTF8'\), 'sha256'\)/);
  assert.match(migration, /'sweep_id', NEW\.sweep_id/);
  assert.match(migration, /'deposit_address', pg_catalog\.lower\(NEW\.deposit_address\)/);
  assert.match(migration, /'network', pg_catalog\.upper\(NEW\.network\)/);
  assert.match(migration, /'amount_allocated', NEW\.amount_allocated::text/);
  assert.match(migration, /'funding_wallet_address', pg_catalog\.lower\(NEW\.funding_wallet_address\)/);
  assert.match(migration, /'nonce', NEW\.nonce/);
});

test('signed bytes, signed-byte digest and funding-intent fingerprint are immutable', () => {
  assert.match(migration, /Persisted gas-funding signed bytes are immutable/);
  assert.match(migration, /Persisted gas-funding signed-byte digest is immutable/);
  assert.match(migration, /Persisted gas-funding intent fingerprint is immutable/);
  assert.match(migration, /Gas-funding signed-byte digest does not match the persisted payload/);
  assert.match(migration, /Gas-funding intent fingerprint does not match the operation identity/);
  assert.match(migration, /Signed EVM gas-funding states require payload and intent fingerprints/);
});

test('fresh EVM gas-funding signature is decoded and checked against intent before persistence', () => {
  const start = worker.indexOf('const decodedSignedFunding = ethers.Transaction.from(signedTxHex)');
  const end = worker.indexOf('// Step 9: Persist signed raw transaction', start);
  assert.ok(start >= 0 && end > start);
  const block = worker.slice(start, end);
  assert.match(block, /decodedSignedFunding\.from\?\.toLowerCase\(\) === hotWalletAddress\.toLowerCase\(\)/);
  assert.match(block, /decodedSignedFunding\.to\?\.toLowerCase\(\) === targetAddress\.toLowerCase\(\)/);
  assert.match(block, /decodedSignedFunding\.value === fundingAmount/);
  assert.match(block, /decodedSignedFunding\.chainId === BigInt\(chainId\)/);
  assert.match(block, /decodedSignedFunding\.nonce === nonceNumber/);
  assert.match(block, /refusing persistence and broadcast/);
});

test('recovery checks persisted SHA-256, intent fingerprint, signer, recipient, value, chain and nonce', () => {
  assert.match(worker, /signed_tx_sha256, funding_intent_hash/);
  assert.match(worker, /createHash\('sha256'\)\.update\(existingSignedTx, 'utf8'\)\.digest\('hex'\)/);
  assert.match(worker, /priorGasFunding\?\.funding_intent_hash/);
  assert.match(worker, /priorGasFunding\?\.funding_wallet_address/);
  assert.match(worker, /parsedFundingTx\.from\?\.toLowerCase\(\) !== hotWalletAddress\.toLowerCase\(\)/);
  assert.match(worker, /parsedFundingTx\.to\?\.toLowerCase\(\) !== targetAddress\.toLowerCase\(\)/);
  assert.match(worker, /parsedFundingTx\.value !== expectedFundingValue/);
  assert.match(worker, /parsedFundingTx\.chainId !== BigInt\(chainId\)/);
  assert.match(worker, /parsedFundingTx\.nonce !== claimedNonce/);
});

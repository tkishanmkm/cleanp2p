import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('supabase/functions/wallet-cron-runner/index.ts', 'utf8');

test('confirmed sweep observer only claims already-confirmed sweeps with a separate monitor lease', () => {
  assert.match(source, /claim_confirmed_sweep_finality_check/);
  assert.match(source, /record_confirmed_sweep_finality_observation/);
  assert.match(source, /p_lease_seconds: 120/);
  assert.match(source, /runConfirmedSweepFinalityMonitor/);
  assert.doesNotMatch(source, /request_custodial_withdrawal|persist_signed_onchain_withdrawal|broadcastSigned|sendTransaction/);
});

test('EVM finality observer requires two providers and detects canonical block identity changes', () => {
  assert.match(source, /eth_getTransactionReceipt/);
  assert.match(source, /eth_getBlockByNumber/);
  assert.match(source, /eth_blockNumber/);
  assert.match(source, /FINALITY_INDEPENDENT_RPC_UNAVAILABLE/);
  assert.match(source, /first\.canonicalBlockHash !== first\.blockHash/);
  assert.match(source, /BLOCK_HASH_MISMATCH/);
  assert.match(source, /EXECUTION_STATUS_CHANGED/);
});

test('UTXO finality observer compares canonical transaction block identity across independent providers', () => {
  assert.match(source, /mempool\.space/);
  assert.match(source, /api\.blockcypher\.com/);
  assert.match(source, /UTXO_PROVIDER_BLOCK_MISMATCH/);
  assert.match(source, /const required = isBtc \? 6 : 12/);
});

test('TRON finality observer requires its API key and 19 confirmations', () => {
  assert.match(source, /TRON-PRO-API-KEY/);
  assert.match(source, /TRON_API_KEY_OR_PROVIDER_UNAVAILABLE/);
  assert.match(source, /confirmations < 19/);
});

test('observation persistence is explicitly financial-state preserving', () => {
  assert.match(source, /recorded\.financial_state_changed !== false/);
  assert.match(source, /financial_mutations: 0/);
  assert.match(source, /broadcasts: 0/);
});

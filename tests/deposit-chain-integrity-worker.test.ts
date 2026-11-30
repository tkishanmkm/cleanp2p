import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

const worker = read('src/jobs/depositIntegrityWorker.ts');
const migration = read('supabase/migrations/20261123153824_deposit_chain_integrity_monitor.sql');
const config = read('src/jobs/worker-config.ts');
const scheduler = read('src/worker.ts');

test('deposit integrity monitor requires two independent HTTPS provider origins', () => {
  assert.match(worker, /url\.protocol !== 'https:'/);
  assert.match(worker, /origins\.has\(url\.origin\)/);
  assert.match(worker, /urls\.length < 2/);
  assert.match(worker, /providers\.length >= 2/);
  assert.match(worker, /independent_provider_quorum_unavailable_or_disagreeing/);
});

test('integrity monitor supports canonical EVM, UTXO and TRON block identity checks', () => {
  assert.match(worker, /normalizeNetworkCode\(network\)/);
  assert.match(worker, /inspectEvmBlock\(normalizedNetwork, height, row\.block_hash\)/);
  assert.match(worker, /inspectUtxoBlock\(normalizedNetwork, height, row\.block_hash\)/);
  assert.match(worker, /inspectTronBlock\(height, row\.block_hash\)/);
  assert.match(worker, /network_not_supported_by_integrity_monitor/);
  assert.match(migration, /network IN \('ETH', 'ERC20', 'BEP20', 'TRC20', 'TRON', 'BTC', 'LTC'\)/);
});

test('a confirmed-deposit block mismatch opens a deduplicated critical alert without reversing balances', () => {
  assert.match(migration, /event_type text NOT NULL DEFAULT 'CANONICAL_BLOCK_MISMATCH'/);
  assert.match(migration, /uq_deposit_chain_integrity_observation/);
  assert.match(migration, /'DEPOSIT_CHAIN_INTEGRITY'/);
  assert.match(migration, /'CRITICAL'/);
  assert.match(migration, /'automatic_balance_reversal', false/);
  assert.match(worker, /manual review required/);
  assert.doesNotMatch(migration, /UPDATE public\.(wallet_assets|user_balances|wallets)/);
});

test('integrity monitor is opt-in and scheduled every five minutes when enabled', () => {
  assert.match(config, /depositIntegrityMonitor: explicitlyEnabled\(env, 'WAYONES_WORKER_ENABLE_DEPOSIT_INTEGRITY'\)/);
  assert.match(scheduler, /scheduleJob\(features\.depositIntegrityMonitor, 'Deposit chain integrity monitor', '\*\/5 \* \* \* \*'/);
});

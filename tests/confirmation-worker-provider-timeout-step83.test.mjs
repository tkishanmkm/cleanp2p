import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { withProviderTimeout } from '../src/lib/blockchain/provider-timeout.mjs';

const worker = readFileSync('src/jobs/confirmationsWorker.ts', 'utf8');
const helper = readFileSync('src/lib/blockchain/provider-timeout.mjs', 'utf8');
const evmStart = worker.indexOf('// Handle EVM networks (ERC20, BEP20, ETH).');
const evmEnd = worker.indexOf('\n}\n\n/**\n * Main worker logic', evmStart);
const evm = worker.slice(evmStart, evmEnd);

test('provider timeout helper rejects stalled RPC operations and clears its timer', async () => {
  await assert.rejects(withProviderTimeout(new Promise(() => {}), 10), /EVM provider request timed out/);
  assert.equal(await withProviderTimeout(Promise.resolve('ok'), 100), 'ok');
  assert.match(helper, /Promise\.race\(/);
  assert.match(helper, /clearTimeout\(timer\)/);
});

test('worker imports the shared timeout helper and bounds both EVM RPC phases', () => {
  assert.match(worker, /withProviderTimeout.*provider-timeout\.mjs/);
  assert.match(evm, /withProviderTimeout\([\s\S]*?provider\.getTransactionReceipt\(txHash\)[\s\S]*?provider\.getNetwork\(\)[\s\S]*?\),\s*20000\s*,/);
  assert.match(evm, /withProviderTimeout\(provider\.getBlock\(receipt\.blockNumber\),\s*10000\)/);
});

test('EVM transport is destroyed on success, invalid evidence, and timeout', () => {
  assert.match(evm, /finally\s*\{\s*provider\.destroy\(\);\s*\}/);
});

test('timeout or invalid provider evidence cannot reach credit RPC and unconsumed lease is released', () => {
  const noEvidence = worker.indexOf('if (!onChainData)');
  const credit = worker.indexOf("supabaseAdmin.rpc('process_deposit_atomic_with_lease'");
  assert.ok(noEvidence >= 0 && credit > noEvidence);
  assert.match(worker.slice(noEvidence, credit), /no credit attempted[\s\S]*?continue;/);
  assert.match(worker, /finally\s*\{\s*await releaseDepositClaim\(deposit\.id\);/);
});

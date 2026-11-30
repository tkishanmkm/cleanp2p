import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');
const start = source.indexOf('async function getEvmSweepReceiptFinality(');
const end = source.indexOf('\ntype SweepSigningNetwork', start);
assert.ok(start >= 0 && end > start, 'EVM receipt finality helper must exist');
const helper = source.slice(start, end);

test('EVM sweep receipt lookup validates tx hash and supported chain identity', () => {
  assert.match(helper, /expectedTxHash = String\(txHash \|\| ''\)\.trim\(\)\.toLowerCase\(\)/);
  assert.match(helper, /\^0x\[a-f0-9\]\{64\}\$/);
  assert.match(helper, /supportedNetworks\.includes\(normalizedNetwork\)/);
  assert.match(helper, /getTransactionReceipt\(expectedTxHash\)/);
});

test('EVM receipt must report the exact requested transaction hash', () => {
  assert.match(helper, /receiptTxHash = String\(receipt\.hash \|\| ''\)\.toLowerCase\(\)/);
  assert.match(helper, /receiptTxHash !== expectedTxHash/);
});

test('EVM receipt must provide a valid inclusion block and execution status', () => {
  assert.match(helper, /receiptBlockHash = String\(receipt\.blockHash \|\| ''\)\.toLowerCase\(\)/);
  assert.match(helper, /receiptBlockNumber = Number\(receipt\.blockNumber\)/);
  assert.match(helper, /Number\.isSafeInteger\(receiptBlockNumber\)/);
  assert.match(helper, /receiptBlockNumber < 0/);
  assert.match(helper, /receipt\.status !== 0 && receipt\.status !== 1/);
});

test('EVM receipt block must match the canonical block hash', () => {
  assert.match(helper, /getBlock\(receiptBlockNumber\)/);
  assert.match(helper, /canonicalBlockHash !== receiptBlockHash/);
  assert.match(helper, /\^0x\[a-f0-9\]\{64\}\$/);
});

test('EVM finality refuses an invalid or lagging latest block and retains chain depths', () => {
  assert.match(helper, /getBlockNumber\(\)/);
  assert.match(helper, /Number\.isSafeInteger\(latestBlock\)/);
  assert.match(helper, /latestBlock < receiptBlockNumber/);
  assert.match(helper, /requiredConfirmations = \['BEP20', 'BSC', 'BINANCE'\]\.includes\(normalizedNetwork\) \? 15 : 12/);
  assert.match(helper, /receipt\.status === 1 \? 'CONFIRMED' : 'REVERTED'/);
});

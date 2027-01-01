import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const worker = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');

test('sweep and gas-funding recovery messages are bounded and use safe error labels', () => {
  assert.match(worker, /function safeSweepErrorMessage\(context: string, error: unknown\)/);
  assert.match(worker, /CUSTODY_SIGNER_\[A-Z0-9_\]/);
  assert.match(worker, /ENVELOPE_\[A-Z0-9_\]/);
  assert.match(worker, /slice\(0, 240\)/);
  assert.match(worker, /safeSweepErrorMessage\('EVM gas broadcast ambiguous or receipt not final', broadcastErr\)/);
  assert.match(worker, /safeSweepErrorMessage\('TRON gas-funding rebroadcast outcome is ambiguous', broadcastError\)/);
});

test('database sweep error columns do not persist raw provider or Postgres exception messages', () => {
  assert.doesNotMatch(worker, /p_error_message:\s*[^,\n]*(?:\?\.message|\.message|String\()/);
  assert.doesNotMatch(worker, /errorMessage:\s*(?:err|error|broadcastErr|receiptErr|rebroadcastErr)\?\.message/);
  assert.doesNotMatch(worker, /errorMessage:\s*[^,\n]*String\((?:err|error|broadcastErr)/);
  assert.match(worker, /p_error_message:\s*safeSweepErrorMessage\(/);
  assert.match(worker, /errorMessage:\s*safeSweepErrorMessage\(/);
});

test('sweeper return errors do not expose raw exception messages', () => {
  assert.doesNotMatch(worker, /error:\s*(?:err|error)\?\.message/);
  assert.doesNotMatch(worker, /error:\s*String\((?:err|error)/);
  assert.match(worker, /error:\s*safeSweepErrorMessage\(/);
});

test('recovery and lease failures log codes/types rather than raw exception objects', () => {
  assert.match(worker, /leaseFailure = safeErrorLabel\(err\)/);
  assert.match(worker, /errorType: broadcastErr instanceof Error \? broadcastErr\.name : 'UnknownError'/);
  assert.doesNotMatch(worker, /console\.(?:error|warn)\([^\n]*,\s*(?:err|error|broadcastErr|receiptErr)\s*\)/);
});

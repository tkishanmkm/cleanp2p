import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const ingestion = readFileSync('src/jobs/depositIngestion.ts', 'utf8');
const listener = readFileSync('src/app/api/workers/deposit-listener/route.ts', 'utf8');
const worker = readFileSync('src/app/api/workers/deposit-worker/route.ts', 'utf8');
const indexer = readFileSync('src/app/api/cron/indexer/route.ts', 'utf8');

for (const [name, source] of [
  ['deposit-listener', listener],
  ['deposit-worker', worker],
  ['cron-indexer', indexer],
]) {
  test(`${name} reports candidate registration, never balance credit`, () => {
    assert.match(source, /runDepositIngestion\(\)/);
    assert.match(source, /creditedCount:\s*0/);
    assert.match(source, /credited:\s*false/);
    assert.match(source, /pendingCandidatesRegistered/);
    assert.match(source, /no-store/);
    assert.doesNotMatch(source, /process_deposit_atomic\s*\(/);
    assert.doesNotMatch(source, /process_deposit_atomic_with_lease/);
  });
}

test('shared ingestion module calls only the pending-registration RPC, not a credit RPC', () => {
  assert.match(ingestion, /rpc\('register_pending_deposit'/);
  assert.doesNotMatch(ingestion, /rpc\(['"]process_deposit_atomic(?:_with_lease)?['"]/);
});

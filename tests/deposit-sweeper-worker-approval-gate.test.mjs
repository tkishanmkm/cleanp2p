import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const route = readFileSync('src/app/api/cron/sweeper/route.ts', 'utf8');
const worker = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');
const config = readFileSync('src/jobs/worker-config.ts', 'utf8');

const workerStart = worker.indexOf('export async function runAutomatedSweeperJob');
const workerBody = worker.slice(workerStart);

test('HTTP sweeper route uses a dedicated credential and requires both explicit approvals before work', () => {
  assert.match(route, /process\.env\.DEPOSIT_SWEEPER_CRON_SECRET/);
  assert.match(route, /resolveWorkerFeatureFlags\(process\.env\)\.depositSweeper/);
  assert.match(route, /DEPOSIT_SWEEPER_NOT_APPROVED/);
  assert.match(route, /status:\s*423/);

  const approval = route.indexOf('resolveWorkerFeatureFlags(process.env).depositSweeper');
  const sweep = route.indexOf('await runDepositSweeper()');
  assert.ok(approval >= 0 && sweep > approval, 'approval must precede the only financial operation');
  assert.doesNotMatch(route, /runMarketPriceUpdate/, 'sweep credentials must not modify marketplace price inputs');
});

test('shared sweeper worker fails closed before recovery or deposit queue claims', () => {
  assert.match(worker, /resolveWorkerFeatureFlags\(process\.env\)\.depositSweeper/);
  const approval = workerBody.indexOf('resolveWorkerFeatureFlags(process.env).depositSweeper');
  const recoveryClaim = workerBody.indexOf("'claim_next_sweep_reconciliation'");
  const depositClaim = workerBody.indexOf("'claim_next_deposit_sweep'");
  assert.ok(approval >= 0 && recoveryClaim > approval && depositClaim > approval);
  assert.match(workerBody.slice(approval, recoveryClaim), /return \[\]/);
});

test('sweeping requires a distinct enable flag and broadcast approval flag', () => {
  const featureResolverStart = config.indexOf('export function resolveWorkerFeatureFlags');
  const featureStart = config.indexOf('depositSweeper:', featureResolverStart);
  const featureEnd = config.indexOf('marketPrices:', featureStart);
  const featureBlock = config.slice(featureStart, featureEnd);
  assert.match(featureBlock, /WAYONES_WORKER_ENABLE_DEPOSIT_SWEEPER/);
  assert.match(featureBlock, /WAYONES_WORKER_SWEEP_BROADCAST_APPROVED/);
  assert.equal((featureBlock.match(/explicitlyEnabled\(env,/g) || []).length, 2);
});

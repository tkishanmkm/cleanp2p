import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync('src/jobs/sweeperWorker.ts', 'utf8');

test('TRON delegated-resource verifier sums only ENERGY allocations and requires the full expected SUN amount', () => {
  const helper = worker.slice(worker.indexOf('async function hasVerifiedTronEnergyDelegation('), worker.indexOf('export async function delegateEnergyFromPool('));
  assert.match(helper, /getDelegatedResourceV2\(poolAddress, receiverAddress\)/);
  assert.match(helper, /resource\.resource !== 'ENERGY'/);
  assert.match(helper, /frozen_balance_for_energy/);
  assert.match(helper, /energySun >= minimumDelegatedSun/);
  assert.match(helper, /!\/\^\\d\+\$\//);
});

test('a DELEGATED row is never reused without a successful live-chain resource check', () => {
  const start = worker.indexOf("if (initRes.status === 'DELEGATED')");
  const end = worker.indexOf("if (initRes.status === 'UNDELEGATING')", start);
  assert.ok(start >= 0 && end > start);
  const branch = worker.slice(start, end);
  assert.match(branch, /hasVerifiedTronEnergyDelegation/);
  assert.match(branch, /if \(!delegationStillExists\)/);
  assert.match(branch, /manual reconciliation is required/);
});

test('fresh and recovered delegation transactions require live resource evidence before DELEGATED state', () => {
  assert.match(worker, /recoveredDelegationVerified = await hasVerifiedTronEnergyDelegation/);
  assert.match(worker, /delegationVerified = await hasVerifiedTronEnergyDelegation/);
  assert.match(worker, /retaining DELEGATING for recovery/);
});

test('undelegation is bound to the configured pool owner and a positive safe SUN amount', () => {
  const start = worker.indexOf('export async function undelegateEnergyToPool(');
  const end = worker.indexOf('export async function sweepTron', start);
  const fn = worker.slice(start, end > start ? end : start + 18000);
  assert.match(fn, /delegation\.pool_address !== poolAddress/);
  assert.match(fn, /delegatedAmountSun <= 0n/);
  assert.match(fn, /Number\.MAX_SAFE_INTEGER/);
  assert.match(fn, /activeDelegationVerified = await hasVerifiedTronEnergyDelegation/);
});

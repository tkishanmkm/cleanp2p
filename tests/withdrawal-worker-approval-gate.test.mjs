import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const worker = readFileSync('src/jobs/withdrawalWorker.ts', 'utf8');
const config = readFileSync('src/jobs/worker-config.ts', 'utf8');

const dispatchStart = worker.indexOf('export async function processWithdrawalQueue');
const settlementStart = worker.indexOf('export async function checkSubmittedWithdrawals');
const nextExportAfterSettlement = worker.indexOf('export async function processAllPendingWithdrawals', settlementStart);
const dispatchBody = worker.slice(dispatchStart, settlementStart);
const settlementBody = worker.slice(settlementStart, nextExportAfterSettlement);

test('withdrawal dispatch requires enable, broadcast approval and settlement approval before any queue claim', () => {
  assert.match(worker, /resolveWorkerFeatureFlags\(process\.env\)\.withdrawal/);
  assert.match(config, /WAYONES_WORKER_ENABLE_WITHDRAWAL/);
  assert.match(config, /WAYONES_WORKER_WITHDRAWAL_BROADCAST_APPROVED/);
  assert.match(config, /WAYONES_WORKER_WITHDRAWAL_SETTLEMENT_APPROVED/);
  const approval = dispatchBody.indexOf('resolveWorkerFeatureFlags(process.env).withdrawal');
  const circuit = dispatchBody.indexOf('checkCircuitBreakers()');
  const claim = dispatchBody.indexOf("'claim_pending_withdrawals'");
  assert.ok(approval >= 0 && circuit > approval && claim > approval);
  assert.match(dispatchBody.slice(approval, circuit), /WITHDRAWAL_WORKER_NOT_APPROVED/);
});

test('withdrawal receipt confirmation and settlement have the same approval gate before claiming', () => {
  const approval = settlementBody.indexOf('resolveWorkerFeatureFlags(process.env).withdrawal');
  const claim = settlementBody.indexOf("'claim_pending_withdrawal_confirmations'");
  assert.ok(approval >= 0 && claim > approval);
  assert.match(settlementBody.slice(approval, claim), /return \{ checked: 0, confirmed: 0 \}/);
});

test('the shared worker gate applies to all route entry points through the common processor', () => {
  const routes = [
    'src/app/api/cron/withdrawals/dispatch/route.ts',
    'src/app/api/workers/withdrawals/route.ts',
    'src/app/api/workers/withdrawal-worker/route.ts',
  ];
  for (const path of routes) {
    const source = readFileSync(path, 'utf8');
    assert.match(source, /process(?:AllPendingWithdrawals|PendingWithdrawals)/, path);
  }
});

test('generic standalone worker enablement cannot satisfy withdrawal approval', () => {
  const featureConfigStart = config.indexOf('export function resolveWorkerFeatureFlags');
  const withdrawalStart = config.indexOf('withdrawal:', featureConfigStart);
  const hotWalletMonitorStart = config.indexOf('hotWalletMonitor:', withdrawalStart);
  const withdrawalBlock = config.slice(withdrawalStart, hotWalletMonitorStart);
  assert.match(withdrawalBlock, /WAYONES_WORKER_ENABLE_WITHDRAWAL/);
  assert.match(withdrawalBlock, /WAYONES_WORKER_WITHDRAWAL_BROADCAST_APPROVED/);
  assert.match(withdrawalBlock, /WAYONES_WORKER_WITHDRAWAL_SETTLEMENT_APPROVED/);
  assert.equal((withdrawalBlock.match(/explicitlyEnabled\(env,/g) || []).length, 3);
});


test('pre-signing KYT is bound to the exact withdrawal and newest decision, including adverse outcomes', () => {
  const resolverStart = worker.indexOf('const resolveApprovedWithdrawalKytId');
  const resolverEnd = worker.indexOf('// Stale or missing pre-signing KYT', resolverStart);
  const resolver = worker.slice(resolverStart, resolverEnd);
  assert.match(resolver, /\.eq\('operation_id', withdrawal\.id\)/);
  assert.match(resolver, /\.eq\('user_id', withdrawal\.user_id\)/);
  assert.match(resolver, /\.order\('evaluated_at', \{ ascending: false \}\)\s*\.limit\(1\)/);
  assert.doesNotMatch(resolver, /\.eq\('decision', 'APPROVED'\)/);
  assert.match(resolver, /match\.decision === 'APPROVED'/);
  assert.match(resolver, /match\.canonical_outcome === 'APPROVED'/);
  assert.match(resolver, /transaction_decision === 'allow'/);
});

test('every withdrawal broadcast and rebroadcast revalidates the newest persisted KYT approval', () => {
  const guardStart = worker.indexOf('async function assertLatestApprovedWithdrawalKyt');
  const guardEnd = worker.indexOf('WITHDRAWAL_KYT_LATEST_APPROVAL_NOT_CURRENT', guardStart);
  const guard = worker.slice(guardStart, guardEnd);
  assert.ok(guardStart >= 0);
  assert.match(guard, /\.eq\('operation_id', withdrawal\.id\)/);
  assert.match(guard, /\.eq\('user_id', userId\)/);
  assert.match(guard, /\.order\('evaluated_at', \{ ascending: false \}\)/);
  assert.match(guard, /\.order\('id', \{ ascending: false \}\)/);
  assert.match(guard, /row\.decision !== 'APPROVED'/);
  assert.match(guard, /row\.canonical_outcome !== 'APPROVED'/);
  assert.match(guard, /row\.transaction_decision === 'allow'/);
  assert.match(worker, /WITHDRAWAL_KYT_LATEST_APPROVAL_NOT_CURRENT/);

  const broadcastPatterns = [
    'broadcastSignedTrc20Transfer(signedTron)',
    'broadcastSignedUtxoWithdrawal({',
    'provider.broadcastTransaction(persistedBytes)',
    'broadcastSignedTrc20Transfer(prepared.signedTransaction)',
    'broadcastSignedUtxoWithdrawal({',
    'provider.broadcastTransaction(String(durableEvmPayload.signed_tx))',
  ];
  const broadcastOffsets = broadcastPatterns.map((pattern) => dispatchBody.indexOf(pattern));
  assert.ok(broadcastOffsets.every((offset) => offset >= 0));
  assert.equal((dispatchBody.match(/await assertLatestApprovedWithdrawalKyt\(/g) || []).length, 6);
  for (const offset of broadcastOffsets) {
    const guardOffset = dispatchBody.lastIndexOf('await assertLatestApprovedWithdrawalKyt(', offset);
    const previousBroadcast = Math.max(-1, ...broadcastOffsets.filter((candidate) => candidate < offset));
    assert.ok(guardOffset > previousBroadcast, 'each broadcast must have its own preceding latest-KYT guard');
  }
});

test('pre-signing KYT rejects missing provider evidence, expired records, and mismatched destination focus', () => {
  const resolverStart = worker.indexOf('const resolveApprovedWithdrawalKytId');
  const resolverEnd = worker.indexOf('// Stale or missing pre-signing KYT', resolverStart);
  const resolver = worker.slice(resolverStart, resolverEnd);
  assert.match(resolver, /transaction_screening_reference/);
  assert.match(resolver, /raw_response_sha256/);
  assert.match(resolver, /risk_path_status === 'complete'/);
  assert.match(resolver, /transaction_focus_address/);
  assert.match(resolver, /Number\.isFinite\(expiresMs\)/);
  assert.match(resolver, /warnings\.length === 0/);
  assert.match(resolver, /participant_addresses/);
});

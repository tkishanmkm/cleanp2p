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
  assert.ok(approval >= 0 && sweep > approval);
  assert.doesNotMatch(route, /runMarketPriceUpdate\(/);
});

test('shared sweeper worker fails closed before recovery or deposit queue claims', () => {
  assert.match(worker, /resolveWorkerFeatureFlags\(process\.env\)\.depositSweeper/);
  const approval = workerBody.indexOf('resolveWorkerFeatureFlags(process.env).depositSweeper');
  const recoveryClaim = workerBody.indexOf("'claim_next_sweep_reconciliation'");
  const depositClaim = workerBody.indexOf("'claim_next_deposit_sweep'");
  assert.ok(approval >= 0 && recoveryClaim > approval && depositClaim > approval);
  assert.match(workerBody.slice(approval, recoveryClaim), /return \[\]/);
});

test('sweep requires a matching canonical deposit transaction proof before a fresh address-only re-screen', () => {
  assert.match(worker, /\.select\([^\n]*sanitized_evidence/);
  assert.match(worker, /\.select\([^\n]*transaction_screening_reference/);
  assert.match(worker, /previousKyt\?\.canonical_outcome === 'APPROVED'/);
  assert.match(worker, /previousKyt\?\.transaction_decision === 'allow'/);
  assert.match(worker, /previousKyt\?\.transaction_block_number/);
  assert.match(worker, /previousKyt\?\.transaction_focus_address/);
  assert.match(worker, /transactionEvidenceMode === 'CHAIN_VERIFIED_PARTICIPANT_V2_ENRICH'/);
  assert.match(worker, /transactionEvidenceParticipantsComplete === true/);
  assert.match(worker, /transactionParticipantCount\) === priorParticipantAddresses\.length/);
  assert.match(worker, /previousKyt\?\.partial_evidence === false/);
  assert.match(worker, /previousKyt\?\.deprecated_endpoint_detected === false/);
  assert.match(worker, /transactionVerificationMethod === expectedVerificationMethod/);
  assert.match(worker, /KYT_TRANSACTION_CHAIN_EVIDENCE_VERIFIED/);
  assert.match(worker, /KYT_TRANSACTION_PARTICIPANTS_SCORED/);

  const screenStart = worker.indexOf('const sweepKytResult = await screenOnchainOperation({');
  const screenEnd = worker.indexOf('\n    });', screenStart);
  assert.ok(screenStart >= 0 && screenEnd > screenStart);
  const screenCall = worker.slice(screenStart, screenEnd);
  assert.match(screenCall, /addresses: priorParticipantAddresses/);
  assert.doesNotMatch(screenCall, /txHash:|blockNumber:|blockHash:|transactionFocusAddress:|verifiedTransactionEvidence:/);

  assert.match(worker, /transaction_screening_reference: previousKyt\.transaction_screening_reference/);
  assert.match(worker, /transaction_decision: previousKyt\.transaction_decision/);
  assert.match(worker, /transactionEvidenceDigest: priorSanitizedEvidence\.transactionEvidenceDigest/);
  assert.match(worker, /sweepAddressRiskRefresh: true/);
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


test('remote signer sweep KYT metadata is resolved only from the latest persisted, exact-deposit approval', () => {
  const resolverStart = worker.indexOf('async function resolveSweepKytMetadata(');
  const resolverEnd = worker.indexOf('async function signSweeperIntent(', resolverStart);
  assert.ok(resolverStart >= 0 && resolverEnd > resolverStart);
  const resolver = worker.slice(resolverStart, resolverEnd);

  assert.match(resolver, /\.from\('sweep_operations'\)/);
  assert.match(resolver, /\.from\('onchain_deposits'\)/);
  assert.match(resolver, /\.from\('onchain_kyt_screenings'\)/);
  assert.match(resolver, /\.order\('evaluated_at',\s*\{\s*ascending:\s*false\s*\}\)/);
  assert.doesNotMatch(resolver, /\.eq\('decision',\s*'APPROVED'\)/);
  assert.match(resolver, /screening\.decision !== 'APPROVED'/);
  assert.match(resolver, /screening\.canonical_outcome !== 'APPROVED'/);
  assert.match(resolver, /screening\?\.partial_evidence === false/);
  assert.match(resolver, /screening\?\.deprecated_endpoint_detected === false/);
  assert.match(resolver, /screening\?\.transaction_decision === 'allow'/);
  assert.match(resolver, /screening\?\.transaction_screening_reference/);
  assert.match(resolver, /screening\?\.raw_response_sha256/);
  assert.match(resolver, /evidence\.sweepAddressRiskRefresh === true/);
  assert.match(resolver, /evidence\.transactionEvidenceParticipantsComplete === true/);
  assert.match(resolver, /rawDepositNetwork === 'ETHEREUM'/);
  assert.match(resolver, /evidence\.transactionEvidenceDigest/);
  assert.match(resolver, /screening\?\.expires_at/);
  assert.match(resolver, /screening\?\.block_hash/);
  assert.match(resolver, /screening\?\.transaction_block_number/);
  assert.match(resolver, /screening\?\.transaction_focus_address/);
  assert.doesNotMatch(resolver, /explicitKytScreeningId|new Date\(\)\.toISOString\(\)/);
  assert.doesNotMatch(worker, /kytScreeningId:\s*sweepKytResult\.screeningId.*\|\|\s*depositId/);
  assert.doesNotMatch(worker, /options\?\.kytScreeningId/);
});

test('sweep cannot proceed without a provider screening reference, response hash and expiry', () => {
  assert.match(worker, /sweepKytResult\.outcome !== 'APPROVED'/);
  assert.match(worker, /!sweepKytResult\.screeningId\?\.trim\(\)/);
  assert.match(worker, /!sweepKytResult\.rawResponseSha256/);
  assert.match(worker, /!sweepKytResult\.expiresAtIso/);
});

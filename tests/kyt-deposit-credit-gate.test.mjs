import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const confirmations = readFileSync('src/jobs/confirmationsWorker.ts', 'utf8');
const sweeper = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');
const withdrawal = readFileSync('src/lib/services/withdrawalService.ts', 'utf8');
const migration = readFileSync(
  'supabase/migrations/20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql',
  'utf8',
);

test('deposit source wallets are screened and audit is persisted before the canonical credit RPC', () => {
  const screenAt = confirmations.indexOf('screenOnchainOperation({');
  const auditAt = confirmations.indexOf("from('onchain_kyt_screenings').insert({", screenAt);
  const creditAt = confirmations.indexOf("rpc('process_deposit_atomic_with_lease'", screenAt);
  assert.ok(screenAt >= 0, 'deposit KYT call missing');
  assert.ok(auditAt > screenAt, 'deposit KYT audit must follow screening');
  assert.ok(creditAt > auditAt, 'deposit credit must follow persisted KYT audit');
  assert.match(confirmations, /if \(kytResult\.decision !== 'APPROVED'\)/);
  assert.match(confirmations, /transactionFocusAddress: destinationAddress/);
  assert.match(confirmations, /blockNumber: typeof blockNumber === 'number'/);
  assert.match(confirmations, /transaction_screening_reference: kytResult\.transactionScreeningReference/);
  assert.match(confirmations, /sameTransactionScreening/);
  assert.match(confirmations, /previousKyt\.transaction_decision === 'allow'/);
  assert.match(confirmations, /Number\(previousKyt\.transaction_block_number\) === blockNumber/);
  assert.match(confirmations, /previousKyt\.transaction_focus_address/);
  assert.match(confirmations, /no credit attempted/);
});

test('sweeper re-screens the complete previously chain-verified participant set using current address risk before signing/broadcasting', () => {
  const screenAt = sweeper.indexOf('const sweepKytResult = await screenOnchainOperation({');
  const screenEnd = sweeper.indexOf('});', screenAt) + 3;
  const screeningCall = sweeper.slice(screenAt, screenEnd);
  const auditFromAt = sweeper.indexOf("from('onchain_kyt_screenings')", screenAt);
  const auditInsertAt = sweeper.indexOf('.insert({', auditFromAt);
  const auditAt = auditInsertAt;
  const sweepAt = sweeper.indexOf('sweepUserDepositAddress(', screenAt);
  assert.ok(screenAt >= 0, 'pre-sweep KYT call missing');
  assert.ok(screenEnd > screenAt, 'pre-sweep KYT call boundary missing');
  assert.ok(auditAt > screenAt, 'pre-sweep audit write missing');
  assert.ok(sweepAt > auditAt, 'sweep must follow a persisted screening result');
  assert.match(sweeper, /\.select\('id, tx_hash, block_hash,/);
  assert.match(sweeper, /sanitized_evidence, evaluated_at'\)/);
  assert.match(sweeper, /previousKyt\?\.canonical_outcome === 'APPROVED'/);
  assert.match(sweeper, /previousKyt\?\.transaction_decision === 'allow'/);
  assert.match(sweeper, /transactionEvidenceParticipantsComplete === true/);
  assert.match(sweeper, /transactionVerificationMethod === expectedVerificationMethod/);
  assert.match(sweeper, /previousKyt\?\.partial_evidence === false/);
  assert.match(sweeper, /previousKyt\?\.deprecated_endpoint_detected === false/);
  assert.match(sweeper, /priorParticipantAddresses/);
  assert.match(sweeper, /completePriorParticipantSet/);
  assert.match(screeningCall, /address: priorParticipantAddresses\[0\]/);
  assert.match(screeningCall, /addresses: priorParticipantAddresses/);
  assert.doesNotMatch(screeningCall, /txHash:|transactionFocusAddress:|blockNumber:|verifiedTransactionEvidence:/);
  assert.match(sweeper, /participant_addresses: sweepKytResult\.participantAddresses \?\? priorParticipantAddresses/);
  assert.match(sweeper, /sweepKytResult\.decision !== 'APPROVED'/);
});

test('withdrawal KYT audit is persisted before the idempotent balance reservation RPC', () => {
  const screenAt = withdrawal.indexOf('const kytResult = await screenOnchainOperation({');
  const auditAt = withdrawal.indexOf("from('onchain_kyt_screenings')", screenAt);
  const reserveAt = withdrawal.indexOf("rpc('request_withdrawal_idempotent'", screenAt);
  assert.ok(screenAt >= 0);
  assert.ok(auditAt > screenAt);
  assert.ok(reserveAt > auditAt);
  assert.match(withdrawal, /WITHDRAWAL_KYT_AUDIT_UNAVAILABLE/);
});

test('database trigger requires fresh matching PublicAML approval for a deposit credit', () => {
  assert.match(migration, /guard_onchain_deposit_credit_requires_kyt/);
  assert.match(migration, /screening\.decision = 'APPROVED'/);
  assert.match(migration, /screening\.provider_name = 'publicaml'/);
  assert.match(migration, /screening\.tx_hash/);
  assert.match(migration, /screening\.transaction_screening_reference IS NOT NULL/);
  assert.match(migration, /pg_catalog\.btrim\(screening\.transaction_screening_reference\) <> ''/);
  assert.match(migration, /screening\.transaction_risk_score IS NOT NULL/);
  assert.match(migration, /screening\.transaction_decision = 'allow'/);
  assert.match(migration, /screening\.transaction_block_number = NEW\.block_number/);
  assert.match(migration, /screening\.transaction_focus_address/);
  assert.match(migration, /FROM public\.deposits AS credited_deposit/);
  assert.match(migration, /credited_deposit\.from_address/);
  assert.match(migration, /credited_deposit\.amount = NEW\.amount/);
  assert.match(migration, /credited_deposit\.asset\) = upper\(NEW\.asset\)/);
  assert.match(migration, /credited_deposit\.token_symbol\) = upper\(NEW\.asset_symbol\)/);
  assert.match(migration, /credited_deposit\.to_address/);
  assert.match(migration, /upper\(NEW\.network\) IN \('BTC', 'LTC'\)/);
  assert.doesNotMatch(migration, /NEW\.from_address/);
  assert.match(migration, /INTERVAL '15 minutes'/);
  assert.match(migration, /BEFORE INSERT OR UPDATE OF status/);
  assert.match(migration, /REVOKE ALL ON TABLE public\.onchain_kyt_screenings FROM PUBLIC, anon, authenticated/);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const confirmations = readFileSync('src/jobs/confirmationsWorker.ts', 'utf8');
const sweeper = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');
const withdrawal = readFileSync('src/lib/services/withdrawalService.ts', 'utf8');
const withdrawalWorker = readFileSync('src/jobs/withdrawalWorker.ts', 'utf8');
const migration = readFileSync(
  'supabase/migrations/20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql',
  'utf8',
);
const hardenedKytMigration = readFileSync(
  'supabase/migrations/20261221140000_harden_kyt_sql_evidence_quality_gates.sql',
  'utf8',
);

test('deposit source wallets are screened and audit is persisted before the canonical credit RPC', () => {
  const screenAt = confirmations.indexOf('screenOnchainOperation({');
  const auditAt = confirmations.indexOf("from('onchain_kyt_screenings').insert({", screenAt);
  const blockBindAt = confirmations.indexOf("'bind_pending_deposit_block_identity'", auditAt);
  const creditAt = confirmations.indexOf("rpc('process_deposit_atomic_with_lease'", screenAt);
  assert.ok(screenAt >= 0, 'deposit KYT call missing');
  assert.ok(auditAt > screenAt, 'deposit KYT audit must follow screening');
  assert.ok(blockBindAt > auditAt, 'verified block identity must be bound after the persisted KYT audit');
  assert.ok(creditAt > blockBindAt, 'deposit credit must follow persisted KYT evidence and block identity binding');
  assert.match(confirmations, /sameBlockHash = Boolean\([\s\S]*previousBlockHash &&[\s\S]*verifiedBlockHash &&[\s\S]*previousBlockHash === verifiedBlockHash/);
  assert.match(confirmations, /previousKyt\.partial_evidence === false/);
  assert.match(confirmations, /previousKyt\.deprecated_endpoint_detected === false/);
  assert.match(confirmations, /previousWarnings\.length === 0/);
  assert.match(confirmations, /previousKyt\.raw_response_sha256/);
  assert.match(confirmations, /previousKyt\.provider_contract_version/);
  assert.match(confirmations, /previousKyt\.user_id/);
  assert.match(confirmations, /previousKyt\.token_contract/);
  assert.match(confirmations, /\.eq\('direction', 'deposit'\)/);
  assert.match(confirmations, /Number\.isFinite\(previousExpiryMs\)/);
  assert.match(confirmations, /kytResult\.outcome === 'APPROVED'/);
  assert.match(confirmations, /kytResult\.providerContractVersion/);
  assert.match(confirmations, /\['allow', 'APPROVED'\]\.includes\(String\(kytResult\.transactionDecision\)\)/);
  assert.match(confirmations, /normalizeVerifiedBlockHash\(kytResult\.blockHash\) === verifiedBlockHash/);
  assert.match(confirmations, /KYT_EVIDENCE_INCOMPLETE/);
  assert.match(confirmations, /previousAgeMs >= -2 \* 60 \* 1000/);
  assert.match(confirmations, /BLOCK_IDENTITY_BINDING_FAILED/);
  assert.match(confirmations, /if \(kytResult\.decision !== 'APPROVED'\)/);
  assert.match(confirmations, /transactionFocusAddress: destinationAddress/);
  assert.match(confirmations, /blockNumber: typeof blockNumber === 'number'/);
  assert.match(confirmations, /transaction_screening_reference: kytResult\.transactionScreeningReference/);
  assert.match(confirmations, /sameTransactionScreening/);
  assert.match(confirmations, /\['allow', 'APPROVED'\]\.includes\(String\(previousKyt\.transaction_decision\)\)/);
  assert.match(confirmations, /Number\(previousKyt\.transaction_block_number\) === blockNumber/);
  assert.match(confirmations, /previousKyt\.transaction_focus_address/);
  assert.match(confirmations, /no credit attempted/);
});

test('sweeper re-screens source wallets and records its decision before signing/broadcasting', () => {
  const screenAt = sweeper.indexOf('const sweepKytResult = await screenOnchainOperation({');
  const auditFromAt = sweeper.indexOf("from('onchain_kyt_screenings')", screenAt);
  const auditInsertAt = sweeper.indexOf('.insert({', auditFromAt);
  const auditAt = auditInsertAt;
  const sweepAt = sweeper.indexOf('sweepUserDepositAddress(', screenAt);
  assert.ok(screenAt >= 0, 'pre-sweep KYT call missing');
  assert.ok(auditAt > screenAt, 'pre-sweep audit write missing');
  assert.ok(sweepAt > auditAt, 'sweep must follow a persisted screening result');
  assert.match(sweeper, /transactionFocusAddress: String\(depositForKyt\.to_address\)/);
  assert.match(sweeper, /blockNumber: Number\(depositForKyt\.block_number\)/);
  assert.match(sweeper, /block_hash, to_address/);
  assert.match(sweeper, /participant_addresses, tx_hash, network_code, asset_code, token_contract, block_hash/);
  assert.match(sweeper, /verifiedTransactionEvidence:/);
  assert.match(sweeper, /participantCoverageComplete: true/);
  assert.ok(sweeper.includes('blockHash: String(depositForKyt.block_hash)'));
  assert.ok(sweeper.includes('priorParticipantAddresses.length < 2'));
  assert.ok(sweeper.includes('normalizeKytNetwork(previousKyt?.network_code) !== kytSweepNetwork'));
  assert.ok(sweeper.includes('block_hash: sweepKytResult.blockHash'));
  assert.match(sweeper, /transaction_screening_reference: sweepKytResult\.transactionScreeningReference/);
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

test('withdrawal signer requires strict, complete, fresh persisted KYT evidence', () => {
  assert.match(withdrawalWorker, /row\.operation_id\.trim\(\)\.toLowerCase\(\) === String\(withdrawal\.id\)/);
  assert.match(withdrawalWorker, /const canonicalOk = row\.canonical_outcome === 'APPROVED'/);
  assert.match(withdrawalWorker, /raw_response_sha256/);
  assert.match(withdrawalWorker, /row\.partial_evidence === false/);
  assert.match(withdrawalWorker, /row\.deprecated_endpoint_detected === false/);
  assert.match(withdrawalWorker, /Number\.isFinite\(evalMs\)/);
  assert.match(withdrawalWorker, /Number\.isFinite\(expiryMs\)/);
  assert.match(withdrawalWorker, /freshResult\.outcome === 'APPROVED'/);
  assert.match(withdrawalWorker, /freshResult\.partialEvidence === false/);
  assert.match(withdrawalWorker, /insertedAudit\?\.id/);
  assert.doesNotMatch(withdrawalWorker, /insertedAudit\?\.id \|\| freshResult\.screeningId/);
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

test('database hardened KYT gates require complete, warning-free, fresh evidence and the exact verified block hash', () => {
  assert.match(hardenedKytMigration, /screening\.partial_evidence IS FALSE/);
  assert.match(hardenedKytMigration, /screening\.deprecated_endpoint_detected IS FALSE/);
  assert.match(hardenedKytMigration, /COALESCE\(pg_catalog\.cardinality\(screening\.warnings\), 0\) = 0/);
  assert.match(hardenedKytMigration, /screening\.raw_response_sha256/);
  assert.match(hardenedKytMigration, /screening\.policy_version/);
  assert.match(hardenedKytMigration, /screening\.provider_contract_version/);
  assert.match(hardenedKytMigration, /screening\.expires_at IS NOT NULL/);
  assert.match(hardenedKytMigration, /screening\.evaluated_at <= v_now \+ INTERVAL '2 minutes'/);
  assert.match(hardenedKytMigration, /screening\.block_hash IS NOT NULL/);
  assert.match(hardenedKytMigration, /screening\.transaction_block_number = NEW\.block_number/);
  assert.match(hardenedKytMigration, /bind_pending_deposit_block_identity/);
  assert.match(hardenedKytMigration, /DEPOSIT_BLOCK_IDENTITY_CONFLICT/);
  assert.match(hardenedKytMigration, /s\.user_id = NEW\.user_id/);
  assert.match(hardenedKytMigration, /s\.operation_id::text = NEW\.operation_id/);
  assert.match(hardenedKytMigration, /s\.operation_type = 'withdrawal'/);
  assert.match(hardenedKytMigration, /so\.deposit_id::text = s\.operation_id/);
  assert.match(hardenedKytMigration, /so\.lease_expires_at > v_now/);
  assert.match(hardenedKytMigration, /NEW\.operation_type = 'SWEEP'/);
  assert.match(hardenedKytMigration, /public\.gas_funding_operations AS gas/);
  assert.match(hardenedKytMigration, /bind_tron_gas_funding_wallet_identity/);
  assert.match(hardenedKytMigration, /v_sweep\.lease_expires_at <= v_now/);
  assert.match(hardenedKytMigration, /v_gas\.worker_id IS DISTINCT FROM p_worker_id/);
  assert.match(hardenedKytMigration, /TRON gas-funding wallet identity is already bound to a different address/);
  assert.match(hardenedKytMigration, /GRANT EXECUTE ON FUNCTION public\.bind_tron_gas_funding_wallet_identity[\s\S]*TO service_role/);
  assert.match(hardenedKytMigration, /REVOKE ALL ON FUNCTION public\.bind_tron_gas_funding_wallet_identity[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(hardenedKytMigration, /gas\.funding_wallet_address/);
  assert.match(hardenedKytMigration, /gas\.amount_allocated/);
  assert.match(hardenedKytMigration, /public\.resource_delegation_operations AS resource/);
  assert.match(hardenedKytMigration, /resource\.delegated_amount_sun::numeric = NEW\.amount_base_units::numeric/);
  assert.match(hardenedKytMigration, /resource\.pool_address = NEW\.source_address/);
  assert.match(hardenedKytMigration, /resource\.receiver_address = NEW\.destination_address/);
  assert.match(hardenedKytMigration, /resource\.status = 'DELEGATED'/);
  assert.match(hardenedKytMigration, /NEW\.operation_type = 'RESOURCE_UNDELEGATION'[\s\S]*READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED'/);
  assert.match(hardenedKytMigration, /CUSTODY_SIGNER_KYT_GATE_FAILED/);
  assert.match(hardenedKytMigration, /GRANT EXECUTE ON FUNCTION public\.bind_pending_deposit_block_identity[\s\S]*TO service_role/);
  assert.match(hardenedKytMigration, /REVOKE ALL ON FUNCTION public\.bind_pending_deposit_block_identity[\s\S]*FROM PUBLIC, anon, authenticated/);
});


test('TRON gas funding binds its validated public hot-wallet address under the active sweep lease before signing', () => {
  const validationAt = sweeper.indexOf('hotWalletAddress !== configuredTronHotWalletAddress');
  const bindingAt = sweeper.indexOf("'bind_tron_gas_funding_wallet_identity'", validationAt);
  const solvencyAt = sweeper.indexOf('const hotBalanceSun = await tronWeb.trx.getBalance(hotWalletAddress)', validationAt);
  const signingAt = sweeper.indexOf('signSweeperIntent(remoteSigner, intent', validationAt);
  assert.ok(validationAt >= 0);
  assert.ok(bindingAt > validationAt, 'validated hot-wallet address must be bound before signer request');
  assert.ok(solvencyAt > bindingAt, 'wallet binding precedes further processing');
  assert.ok(signingAt > bindingAt, 'wallet binding precedes remote signing');
  assert.match(sweeper, /p_sweep_id: sweepId,[\s\S]*p_worker_id: workerId,[\s\S]*p_deposit_address: targetAddress,[\s\S]*p_funding_wallet_address: hotWalletAddress/);
  assert.match(sweeper, /walletBindingResult[\s\S]*success !== true/);
});


test('TRON gas-funding recovery safely resumes a pre-signing bound-wallet row without changing wallet or amount', () => {
  const claimStart = hardenedKytMigration.indexOf('CREATE OR REPLACE FUNCTION public.claim_gas_funding_operation(');
  const claimEnd = hardenedKytMigration.indexOf('REVOKE ALL ON FUNCTION public.claim_gas_funding_operation', claimStart);
  assert.ok(claimStart >= 0, 'canonical gas-funding claim RPC must be replaced in the migration');
  assert.ok(claimEnd > claimStart, 'claim RPC privileges must be reasserted');
  const claim = hardenedKytMigration.slice(claimStart, claimEnd);
  assert.match(claim, /ELSIF v_network = 'TRC20'[\s\S]*v_gas\.nonce IS NULL[\s\S]*funding_wallet_address/);
  assert.match(claim, /TRON gas-funding amount is immutable after wallet binding/);
  assert.match(claim, /AND funding_wallet_address IS NOT NULL[\s\S]*AND amount_allocated = p_amount_allocated/);
  assert.match(claim, /WHEN nonce IS NULL[\s\S]*NOT \(v_network = 'TRC20'[\s\S]*funding_wallet_address/);
  assert.match(hardenedKytMigration, /REVOKE ALL ON FUNCTION public\.claim_gas_funding_operation[\s\S]*FROM PUBLIC, anon, authenticated, supabase_auth_admin/);
  assert.match(hardenedKytMigration, /GRANT EXECUTE ON FUNCTION public\.claim_gas_funding_operation[\s\S]*TO service_role, postgres/);
});

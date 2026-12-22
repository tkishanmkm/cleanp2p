import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync('supabase/migrations/20261222100000_litecoin_didit_kyt_deposit_credit_gate.sql', 'utf8');
const worker = readFileSync('src/jobs/confirmationsWorker.ts', 'utf8');
const adapter = readFileSync('src/lib/compliance/onchain-kyt-screening.ts', 'utf8');
const release = readFileSync('src/lib/security/production-funds-readiness.ts', 'utf8');

test('migration preflights the exact current deposit guards, evidence columns and all three triggers', () => {
  assert.match(migration, /LTC_DIDIT_KYT_PREFLIGHT_MISSING_AUDIT_TABLE/);
  assert.match(migration, /LTC_DIDIT_KYT_PREFLIGHT_MISSING_EVIDENCE_COLUMNS/);
  assert.match(migration, /LTC_DIDIT_KYT_PREFLIGHT_BASE_GUARD_MISMATCH/);
  assert.match(migration, /LTC_DIDIT_KYT_PREFLIGHT_STAGE6_GUARD_MISMATCH/);
  assert.match(migration, /LTC_DIDIT_KYT_PREFLIGHT_EXPECTED_TRIGGERS_MISSING/);
  assert.match(migration, /trg_onchain_deposit_credit_requires_kyt/);
  assert.match(migration, /trg_guard_onchain_deposit_credit_stage6_reorg/);
  assert.match(migration, /trg_guard_deposits_credit_stage6_reorg/);
});

test('database provider selector allows Didit only for LTC/LTC with the pinned contract and complete unexpired evidence', () => {
  assert.match(migration, /upper\(btrim\(coalesce\(p_network_code, ''\)\)\) = 'LTC'/);
  assert.match(migration, /upper\(btrim\(coalesce\(p_asset_code, ''\)\)\) = 'LTC'/);
  assert.match(migration, /lower\(btrim\(coalesce\(p_provider_name, ''\)\)\) = 'didit'/);
  assert.match(migration, /didit-kyt-2026-12-21/);
  assert.match(migration, /didit-transaction-monitoring-v3/);
  assert.match(adapter, /DIDIT_KYT_POLICY_VERSION = 'didit-kyt-2026-12-21'/);
  assert.match(adapter, /DIDIT_KYT_CONTRACT_VERSION = 'didit-transaction-monitoring-v3'/);
  assert.match(migration, /p_canonical_outcome = 'APPROVED'/);
  assert.match(migration, /p_raw_response_sha256 ~ '\^\[0-9a-fA-F\]\{64\}\$'/);
  assert.match(migration, /p_expires_at >= pg_catalog.clock_timestamp\(\)/);
  assert.match(migration, /ELSE lower\(btrim\(coalesce\(p_provider_name, ''\)\)\) = 'publicaml'/);
});

test('both database credit triggers call the network-specific provider selector and preserve transaction binding', () => {
  assert.equal((migration.match(/onchain_kyt_provider_allowed_for_network\(/g) || []).length, 6);
  assert.match(migration, /WAYONES_DEPOSIT_RUNTIME_CONTROLS_V1/);
  assert.match(migration, /deposit_credit_runtime_controls_allow\(NEW\.asset_symbol, NEW\.network\)/);
  assert.match(migration, /screening\.transaction_screening_reference IS NOT NULL/);
  assert.match(migration, /screening\.transaction_decision = 'allow'/);
  assert.match(migration, /screening\.transaction_block_number = NEW\.block_number/);
  assert.match(migration, /screening\.transaction_focus_address/);
  assert.match(migration, /screening\.block_hash IS NOT NULL AND NEW\.block_hash IS NOT NULL/);
  assert.match(migration, /s\.block_hash IS NOT NULL AND v_block_hash IS NOT NULL/);
  assert.match(migration, /s\.partial_evidence IS FALSE/);
  assert.match(migration, /s\.deprecated_endpoint_detected IS FALSE/);
  assert.match(migration, /pg_catalog\.cardinality\(s\.warnings\) = 0/);
  assert.match(migration, /pg_catalog\.cardinality\(s\.participant_addresses\) > 0/);

  assert.match(migration, /s\.block_hash IS NULL OR v_block_hash IS NULL/);
  assert.match(migration, /s\.expires_at IS NULL OR s\.expires_at >= pg_catalog\.now\(\)/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.onchain_kyt_provider_allowed_for_network/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.guard_onchain_deposit_credit_requires_kyt/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.guard_onchain_deposit_credit_stage6_reorg_and_expiry/);
});

test('Litecoin UTXO evidence uses the UTXO verification method and Didit validates the exact evidence envelope', () => {
  assert.match(worker, /verificationMethod: normNet === 'BTC' \|\| normNet === 'LTC'[\s\S]*?'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT'/);
  assert.match(adapter, /evidence\.verificationMethod === 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT'/);
  assert.match(adapter, /normalizeTransactionHash\(evidence\.txHash\) === normalizeTransactionHash\(request\.txHash\)/);
  assert.match(adapter, /evidence\.blockNumber === request\.blockNumber/);
  assert.match(adapter, /evidence\.focusAddress === request\.transactionFocusAddress/);
  assert.match(adapter, /requestedParticipants\.every/);
  assert.match(adapter, /DIDIT_KYT_VERIFIED_UTXO_EVIDENCE_MISMATCH/);
});

test('migration does not enable LTC or override the source-controlled mainnet release locks', () => {
  assert.doesNotMatch(migration, /UPDATE public\.asset_networks/);
  assert.doesNotMatch(migration, /UPDATE public\.assets/);
  assert.match(release, /nonExportableSigner: false/);
  assert.match(release, /onchainScreening: false/);
});

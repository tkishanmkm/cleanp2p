import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('supabase/functions/wallet-cron-runner/index.ts', 'utf8');

test('wallet Cron runner accepts only the fixed read-only reconciliation task', () => {
  assert.match(source, /const ALLOWED_TASK = "read_only_reconciliation"/);
  assert.match(source, /body\.task !== ALLOWED_TASK/);
  assert.match(source, /financial_mutations: 0/);
  assert.match(source, /broadcasts: 0/);
});

test('provider probe configuration is fetched separately from custody readiness', () => {
  assert.match(source, /get_wallet_provider_probe_configuration/);
  assert.ok(source.includes("const providerEndpoints = probeConfiguration?.provider_endpoints"));
  assert.equal(source.includes("custodyReadiness.provider_endpoints"), false);
});

test('worker invocation validates a timestamped, one-time HMAC before claiming the lease', () => {
  assert.match(source, /x-wayones-cron-timestamp/);
  assert.match(source, /x-wayones-cron-request-id/);
  assert.match(source, /x-wayones-cron-signature/);
  assert.match(source, /verify_wallet_cron_signature/);
  assert.doesNotMatch(source, /x-wayones-cron-token|validate_wallet_cron_token/);
  assert.ok(source.indexOf('verify_wallet_cron_signature') < source.indexOf('claim_wallet_cron_lease'));
  assert.match(source, /claim_wallet_cron_lease/);
  assert.match(source, /release_wallet_cron_lease/);
});

test('worker calls only read-only ledger, withdrawal totals and finality incident RPCs', () => {
  assert.match(source, /get_wallet_ledger_reconciliation/);
  assert.match(source, /get_withdrawal_reconciliation_totals/);
  assert.match(source, /list_open_confirmed_sweep_finality_incidents/);
  assert.doesNotMatch(source, /['"](?:request_custodial_withdrawal|persist_signed_onchain_withdrawal|process_deposit_atomic_with_lease|persist_signed_tron_sweep_transaction_with_amount)['"]/);
});

test('new Supabase secret keys are sent only in apikey, legacy JWT keys use Authorization', () => {
  assert.match(source, /if \(key\.legacyJwt\) headers\.authorization =/);
  assert.match(source, /apikey: key\.key/);
  assert.match(source, /SUPABASE_SECRET_KEYS/);
});

test('logs and persisted summaries exclude raw user, address, balance and transaction data', () => {
  assert.match(source, /ledger_rows_scanned/);
  assert.match(source, /ledger_anomalies/);
  assert.doesNotMatch(source, /console\.log\([^)]*(user_id|wallet_balance|tx_hash|deposit_address)/i);
});

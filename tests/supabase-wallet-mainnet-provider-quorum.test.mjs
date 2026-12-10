import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('supabase/functions/wallet-cron-runner/index.ts', 'utf8');
const utxoQuorum = readFileSync('supabase/functions/_shared/utxo-provider-quorum.mjs', 'utf8');
const providerMigration = readFileSync('supabase/migrations/20261129201342_wallet_mainnet_public_provider_endpoints.sql', 'utf8');
const tronKeyMigration = readFileSync('supabase/migrations/20261129201411_wallet_provider_secret_access.sql', 'utf8');
const btcMigration = readFileSync('supabase/migrations/20261129201920_update_btc_secondary_public_provider.sql', 'utf8');

test('mainnet provider URLs are Vault-backed and use known public mainnet hosts', () => {
  for (const name of ['wayones_eth_rpc_url','wayones_eth_rpc_secondary_url','wayones_bsc_rpc_url','wayones_bsc_rpc_secondary_url','wayones_tron_rpc_url','wayones_btc_primary_api','wayones_btc_secondary_api','wayones_ltc_primary_api','wayones_ltc_secondary_api']) {
    assert.ok(providerMigration.includes(name));
  }
  assert.match(providerMigration, /ethereum-rpc\.publicnode\.com/);
  assert.match(providerMigration, /eth\.drpc\.org/);
  assert.match(providerMigration, /bsc-dataseed\.bnbchain\.org/);
  assert.match(providerMigration, /api\.trongrid\.io/);
  assert.match(providerMigration, /mempool\.space/);
  assert.match(providerMigration, /litecoinspace\.org/);
});

test('edge probes read RPC endpoints from Vault readiness and restrict each to an expected HTTPS host', () => {
  assert.match(source, /get_wallet_custody_runtime_readiness/);
  assert.match(source, /allowedHttpsUrl/);
  assert.match(source, /ethereum-rpc\.publicnode\.com/);
  assert.match(source, /eth\.drpc\.org/);
  assert.match(source, /bsc-dataseed\.bnbchain\.org/);
  assert.match(source, /api\.trongrid\.io/);
  assert.match(source, /mempool\.space/);
  assert.match(source, /api\.blockcypher\.com/);
  assert.match(source, /litecoinspace\.org/);
});

test('Ethereum and BSC require two responses on the correct mainnet chain ID and close block heights', () => {
  assert.match(source, /probeEvmQuorum\("0x1"/);
  assert.match(source, /probeEvmQuorum\("0x38"/);
  assert.match(source, /providers_responded/);
  assert.match(source, /delta <= 3 \? "provider_quorum"/);
});

test('BTC and LTC compare independent sources at a common buried block height', () => {
  assert.match(source, /source: "mempool"/);
  assert.match(source, /source: "blockcypher"/);
  assert.match(source, /source: "litecoinspace"/);
  assert.match(source, /probeUtxoProviderQuorum/);
  assert.match(source, /finalityDepth: 10, maxTipHeightDelta: 3/);
  assert.match(source, /block-height/);
  assert.match(source, /searchParams\.set\("txstart", "1"\)/);
  assert.match(utxoQuorum, /common_height_hashes_match/);
  assert.doesNotMatch(source, /tip_hashes_match: matched/);
});

test('TRON is never reported as quorum without independent providers and a key is not logged', () => {
  assert.match(source, /solidified_single_source_unkeyed/);
  assert.match(source, /TRON-PRO-API-KEY/);
  assert.match(tronKeyMigration, /REVOKE ALL ON FUNCTION public\.get_wallet_tron_provider_api_key/);
  assert.match(tronKeyMigration, /GRANT EXECUTE ON FUNCTION public\.get_wallet_tron_provider_api_key\(\)\s+TO service_role/);
  assert.doesNotMatch(source, /console\.log\([^)]*tronApiKey/i);
});

test('the BTC secondary Vault endpoint is updated to the tested BlockCypher BTC-main URL', () => {
  assert.match(btcMigration, /https:\/\/api\.blockcypher\.com\/v1\/btc\/main/);
  assert.match(btcMigration, /wayones_btc_secondary_api/);
});

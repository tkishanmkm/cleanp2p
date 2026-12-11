import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261210210802_make_hot_wallet_config_chain_aware.sql',
  'utf8',
);
const monitor = readFileSync('src/jobs/hotWalletMonitor.ts', 'utf8');
const worker = readFileSync('src/worker.ts', 'utf8');
const legacyScheduler = readFileSync('src/jobs/scheduler.ts', 'utf8');

test('chain-aware config permits the same asset symbol on distinct supported networks', () => {
  assert.match(migration, /UNIQUE \(network, asset_symbol\)/);
  assert.match(migration, /network = 'ERC20' AND asset_symbol IN \('ETH', 'USDT'\)/);
  assert.match(migration, /network = 'BEP20' AND asset_symbol IN \('BNB', 'USDT'\)/);
  assert.match(migration, /network = 'TRC20' AND asset_symbol IN \('TRX', 'USDT'\)/);
  assert.match(migration, /network = 'BTC' AND asset_symbol = 'BTC'/);
  assert.match(migration, /network = 'LTC' AND asset_symbol = 'LTC'/);
  assert.match(migration, /hot_wallet_config_asset_symbol_key/);
});

test('migration preserves existing active values, defaults new rows inactive, and never seeds rows', () => {
  assert.match(migration, /ALTER COLUMN is_active SET DEFAULT FALSE/);
  assert.match(migration, /Existing is_active values are preserved exactly/);
  assert.doesNotMatch(migration, /UPDATE public\.hot_wallet_config/i);
  assert.doesNotMatch(migration, /INSERT INTO public\.hot_wallet_config/i);
  assert.match(migration, /manual review is required/i);
});

test('monitor has a chain-specific allowlist and address/provider path for all five networks', () => {
  assert.match(monitor, /ERC20: \['ETH', 'USDT'\]/);
  assert.match(monitor, /BEP20: \['BNB', 'USDT'\]/);
  assert.match(monitor, /TRC20: \['TRX', 'USDT'\]/);
  assert.match(monitor, /BTC: \['BTC'\]/);
  assert.match(monitor, /LTC: \['LTC'\]/);
  assert.match(monitor, /getEvmProvider\(network\)/);
  assert.match(monitor, /getTronWeb\(false\)/);
  assert.match(monitor, /getUtxoHotWalletAddress\(network\)/);
  assert.match(monitor, /provider\.getNetwork\(\)/);
});

test('monitor validates mainnet token precision and UTXO explorer hosts', () => {
  assert.match(monitor, /getTokenDecimals\(network, assetSymbol\)/);
  assert.match(monitor, /TRON_CONFIG\.usdtDecimals/);
  assert.match(monitor, /HOT_WALLET_MONITOR_TRON_TESTNET_DISABLED/);
  assert.match(monitor, /mempool\.space/);
  assert.match(monitor, /litecoinspace\.org/);
  assert.match(monitor, /HOT_WALLET_MONITOR_EXPLORER_HOST_NOT_ALLOWED/);
});

test('monitor is observation-only and does not load signers or broadcast transactions', () => {
  assert.doesNotMatch(monitor, /getEvmHotWalletSigner|getEvmHotWalletCredentials|getTronHotWalletCredentials|getUtxoHotWalletCredentials/);
  assert.doesNotMatch(monitor, /sendTransaction|broadcastTransaction|sendRawTransaction|signTransaction|privateKey/i);
  assert.match(monitor, /runHotWalletMonitor/);
  assert.match(monitor, /No active chain\/asset configurations/);
});

test('canonical and deprecated schedulers invoke the all-config read-only monitor', () => {
  assert.match(worker, /import \{ runHotWalletMonitor \} from '\.\/jobs\/hotWalletMonitor'/);
  assert.match(worker, /scheduleJob\(features\.hotWalletMonitor[\s\S]*?await runHotWalletMonitor\(\)/);
  assert.match(legacyScheduler, /import \{ runHotWalletMonitor \} from '\.\/hotWalletMonitor'/);
  assert.match(legacyScheduler, /await runHotWalletMonitor\(\)/);
});

test('migration preflights the exact legacy column, constraint, RLS and browser-grant contract', () => {
  assert.match(migration, /Verify the complete seven-column contract/);
  assert.match(migration, /format_type\(a\.atttypid, a\.atttypmod\)/);
  assert.match(migration, /numeric\(28,8\)/);
  assert.match(migration, /timestamp with time zone/);
  assert.match(migration, /count\(\*\) - 7/);
  assert.match(migration, /hot_wallet_config_pkey/);
  assert.match(migration, /hot_wallet_config_asset_symbol_key/);
  assert.match(migration, /relrowsecurity/);
  assert.match(migration, /No public access/);
  assert.match(migration, /grantee IN \('anon', 'authenticated', 'PUBLIC'\)/);
});

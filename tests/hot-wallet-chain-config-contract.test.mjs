import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const providers = readFileSync('src/lib/blockchain/providers.ts', 'utf8');
const custody = readFileSync('src/lib/security/custody-vault.ts', 'utf8');
const tron = readFileSync('src/lib/blockchain/tron.ts', 'utf8');
const sweeper = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');
const reconciliation = readFileSync('src/jobs/reconciliationWorker.ts', 'utf8');
const securityReconciliation = readFileSync('src/lib/security/reconciliation.ts', 'utf8');
const systemEnvConfig = readFileSync('src/lib/config/env.ts', 'utf8');
const constants = readFileSync('src/lib/constants.ts', 'utf8');

test('EVM signer, sweeper and reconciliation use Vault-backed custody identity', () => {
  assert.match(providers, /getEvmHotWalletCredentials/);
  assert.match(providers, /const \{ address, privateKey \} = await getEvmHotWalletCredentials\(\)/);
  assert.match(providers, /signer\.address\.toLowerCase\(\) !== address\.toLowerCase\(\)/);
  assert.match(sweeper, /getEvmHotWalletCredentials/);
  assert.match(sweeper, /getEvmHotWalletAddress/);
  assert.match(reconciliation, /getEvmHotWalletAddress/);
  assert.doesNotMatch(providers, /process\.env\.(?:EVM_HOT_WALLET_PRIVATE_KEY|HOT_WALLET_PRIVATE_KEY|EVM_HOT_WALLET_ADDRESS|HOT_WALLET_PUBLIC_ADDRESS)/);
  assert.doesNotMatch(reconciliation, /process\.env\.(?:EVM_HOT_WALLET_PRIVATE_KEY|HOT_WALLET_PRIVATE_KEY|EVM_HOT_WALLET_ADDRESS|HOT_WALLET_PUBLIC_ADDRESS)/);
  assert.doesNotMatch(securityReconciliation, /process\.env\.(?:HOT_WALLET_ADDRESS|EVM_HOT_WALLET_ADDRESS)/);
  assert.doesNotMatch(systemEnvConfig, /privateKey:\s*getEnv|mnemonic:\s*getEnv/);
  assert.match(custody, /wayones_evm_hot_wallet_private_key/);
  assert.match(custody, /EVM_HOT_WALLET_KEY_ADDRESS_MISMATCH/);
});

test('TRON signer and sweeper use the dedicated Vault key/address binding and reject testnet signing', () => {
  assert.match(tron, /getTronHotWalletCredentials/);
  assert.match(tron, /getTronHotWalletAddress/);
  assert.match(tron, /getTronProviderApiKey/);
  assert.match(tron, /signerAddress !== configuredAddress/);
  assert.match(tron, /testnet\|nile\|shasta/);
  assert.match(sweeper, /getTronHotWalletCredentials/);
  assert.match(sweeper, /getTronHotWalletAddress/);
  assert.doesNotMatch(tron, /process\.env\.(?:HOT_WALLET_PRIVATE_KEY|TRON_HOT_WALLET_PRIVATE_KEY|HOT_WALLET_TRON_PRIVATE_KEY|TRON_HOT_WALLET_ADDRESS|HOT_WALLET_TRON_ADDRESS)/);
  assert.match(custody, /wayones_tron_hot_wallet_private_key/);
  assert.match(custody, /TRON_HOT_WALLET_KEY_ADDRESS_MISMATCH/);
});

test('BTC/LTC hot-wallet addresses and WIF keys are validated through Vault helpers', () => {
  assert.match(sweeper, /getUtxoHotWalletAddress\('BTC'\)/);
  assert.match(sweeper, /getUtxoHotWalletAddress\('LTC'\)/);
  assert.match(custody, /wayones_btc_hot_wallet_address/);
  assert.match(custody, /wayones_ltc_hot_wallet_address/);
  assert.match(custody, /getUtxoHotWalletCredentials/);
  assert.match(custody, /payment\.address !== address/);
  assert.match(custody, /expectedPrefix = network === 'BTC' \? 'bc1' : 'ltc1'/);
});

test('USDT reconciliation uses fixed mainnet contracts, not environment overrides', () => {
  assert.doesNotMatch(constants, /process\.env\.USDT_CONTRACT_(?:ERC20|BEP20|TRC20)/);
  assert.match(constants, /0xdAC17F958D2ee523a2206206994597C13D831ec7/);
  assert.match(constants, /0x55d398326f99059fF775485246999027B3197955/);
  assert.match(constants, /TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t/);
});

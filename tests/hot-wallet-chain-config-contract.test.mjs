import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const providers = readFileSync('src/lib/blockchain/providers.ts', 'utf8');
const tron = readFileSync('src/lib/blockchain/tron.ts', 'utf8');
const sweeper = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');
const reconciliation = readFileSync('src/jobs/reconciliationWorker.ts', 'utf8');
const securityReconciliation = readFileSync('src/lib/security/reconciliation.ts', 'utf8');
const systemEnvConfig = readFileSync('src/lib/config/env.ts', 'utf8');
const constants = readFileSync('src/lib/constants.ts', 'utf8');
const envExample = readFileSync('.env.example', 'utf8');
const tronVerifier = readFileSync('scripts/verify-tron-wallet.ts', 'utf8');

test('EVM signer, sweeper and reconciliation require dedicated EVM custody identity', () => {
  assert.match(providers, /const rawKey = process\.env\.EVM_HOT_WALLET_PRIVATE_KEY/);
  assert.doesNotMatch(providers, /process\.env\.HOT_WALLET_PRIVATE_KEY/);
  assert.match(providers, /const configuredAddress = \(process\.env\.EVM_HOT_WALLET_ADDRESS \|\| ''\)/);
  assert.match(providers, /signer\.address\.toLowerCase\(\)\s*!==\s*ethers\.getAddress\(configuredAddress\)\.toLowerCase\(\)/);
  assert.match(sweeper, /const EVM_HOT_WALLET_PRIVATE_KEY = process\.env\.EVM_HOT_WALLET_PRIVATE_KEY \|\| ''/);
  assert.match(sweeper, /const HOT_WALLET_ADDRESS = \(process\.env\.EVM_HOT_WALLET_ADDRESS \|\| ''\)/);
  assert.match(sweeper, /masterWallet\.address\.toLowerCase\(\)\s*!==\s*configuredHotWalletAddress\.toLowerCase\(\)/);
  assert.match(reconciliation, /process\.env\.EVM_HOT_WALLET_ADDRESS/);
  assert.doesNotMatch(reconciliation, /HOT_WALLET_PRIVATE_KEY|HOT_WALLET_PUBLIC_ADDRESS|process\.env\.HOT_WALLET_ADDRESS/);
  assert.doesNotMatch(envExample, /^HOT_WALLET_PRIVATE_KEY=/m);
  assert.doesNotMatch(envExample, /^HOT_WALLET_PUBLIC_ADDRESS=/m);
  assert.doesNotMatch(systemEnvConfig, /getEnv\('HOT_WALLET_PUBLIC_ADDRESS'/);
  assert.doesNotMatch(securityReconciliation, /process\.env\.HOT_WALLET_ADDRESS/);
});

test('TRON signing requires only the dedicated TRON key and explicit TRON address', () => {
  assert.match(tron, /process\.env\.TRON_HOT_WALLET_PRIVATE_KEY/);
  assert.doesNotMatch(tron, /process\.env\.HOT_WALLET_PRIVATE_KEY|process\.env\.HOT_WALLET_TRON_PRIVATE_KEY/);
  assert.match(tron, /process\.env\.TRON_HOT_WALLET_ADDRESS/);
  assert.doesNotMatch(tron, /process\.env\.HOT_WALLET_TRON_ADDRESS/);
  assert.doesNotMatch(sweeper, /process\.env\.HOT_WALLET_TRON_ADDRESS/);
  assert.match(sweeper, /return process\.env\.TRON_HOT_WALLET_PRIVATE_KEY \|\| ''/);
  assert.doesNotMatch(sweeper, /process\.env\.HOT_WALLET_PRIVATE_KEY|process\.env\.HOT_WALLET_TRON_PRIVATE_KEY/);
  assert.match(tron, /signerAddress !== configuredAddress/);
  assert.match(tron, /testnet\|nile\|shasta/);
  assert.match(sweeper, /hotWalletAddress !== configuredTronHotWalletAddress/);
  assert.doesNotMatch(tronVerifier, /process\.env\.(?:HOT_WALLET_PRIVATE_KEY|EVM_HOT_WALLET_PRIVATE_KEY)/);
  assert.match(tronVerifier, /TRON_HOT_WALLET_ADDRESS must be configured explicitly/);
});

test('BTC/LTC hot-wallet destination names in the documented env file are consumed by the sweeper', () => {
  assert.match(sweeper, /process\.env\.BTC_HOT_WALLET_ADDRESS[\s\S]*?process\.env\.HOT_WALLET_BTC_ADDRESS/);
  assert.match(sweeper, /process\.env\.LTC_HOT_WALLET_ADDRESS[\s\S]*?process\.env\.HOT_WALLET_LTC_ADDRESS/);
  assert.match(envExample, /BTC_HOT_WALLET_ADDRESS=/);
  assert.match(envExample, /LTC_HOT_WALLET_ADDRESS=/);
});

test('USDT reconciliation uses fixed mainnet contracts, not local testnet env overrides', () => {
  assert.doesNotMatch(constants, /process\.env\.USDT_CONTRACT_(?:ERC20|BEP20|TRC20)/);
  assert.match(constants, /0xdAC17F958D2ee523a2206206994597C13D831ec7/);
  assert.match(constants, /0x55d398326f99059fF775485246999027B3197955/);
  assert.match(constants, /TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t/);
});

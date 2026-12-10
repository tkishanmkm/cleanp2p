import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { Wallet } from 'ethers';
import { TronWeb } from 'tronweb';

const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return origLoad.call(this, request, parent, isMain);
};

const evmKeyDedicated = '0x' + '1'.padStart(64, '0');
const evmKeyLegacy = '0x' + '2'.padStart(64, '0');
const evmAddressDedicated = new Wallet(evmKeyDedicated).address;
const evmAddressLegacy = new Wallet(evmKeyLegacy).address;
const tronPrivateKey = '1'.padStart(64, '0');
const tronLegacyPrivateKey = '2'.padStart(64, '0');
const tronAddress = TronWeb.address.fromPrivateKey(tronPrivateKey);

const envKeys = [
  'EVM_HOT_WALLET_PRIVATE_KEY',
  'HOT_WALLET_PRIVATE_KEY',
  'EVM_HOT_WALLET_ADDRESS',
  'HOT_WALLET_PUBLIC_ADDRESS',
  'TRON_HOT_WALLET_PRIVATE_KEY',
  'HOT_WALLET_TRON_PRIVATE_KEY',
  'TRON_HOT_WALLET_ADDRESS',
  'HOT_WALLET_TRON_ADDRESS',
  'TRON_RPC_URL',
];

function snapshotEnv(): Record<string, string | undefined> {
  return Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
}

function restoreEnv(snapshot: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('EVM signer requires its dedicated key and explicit EVM address binding', async () => {
  const original = snapshotEnv();
  try {
    process.env.EVM_HOT_WALLET_PRIVATE_KEY = evmKeyDedicated;
    process.env.HOT_WALLET_PRIVATE_KEY = evmKeyLegacy;
    process.env.EVM_HOT_WALLET_ADDRESS = evmAddressDedicated;
    const { getEvmHotWalletSigner } = await import('../src/lib/blockchain/providers');

    const matching = await getEvmHotWalletSigner('ERC20');
    assert.equal(matching.address, evmAddressDedicated);
    assert.ok(matching.signer);

    process.env.EVM_HOT_WALLET_ADDRESS = evmAddressLegacy;
    const mismatched = await getEvmHotWalletSigner('ERC20');
    assert.equal(mismatched.signer, null);
    assert.equal(mismatched.address, null);

    delete process.env.EVM_HOT_WALLET_PRIVATE_KEY;
    process.env.EVM_HOT_WALLET_ADDRESS = evmAddressLegacy;
    const genericFallback = await getEvmHotWalletSigner('ERC20');
    assert.equal(genericFallback.signer, null);
    assert.equal(genericFallback.address, null);

    process.env.EVM_HOT_WALLET_PRIVATE_KEY = evmKeyDedicated;
    delete process.env.EVM_HOT_WALLET_ADDRESS;
    process.env.HOT_WALLET_PUBLIC_ADDRESS = evmAddressDedicated;
    const genericAddressFallback = await getEvmHotWalletSigner('ERC20');
    assert.equal(genericAddressFallback.signer, null);
    assert.equal(genericAddressFallback.address, null);
  } finally {
    restoreEnv(original);
  }
});

test('TRON signer requires its dedicated key and explicit matching address, and rejects testnet RPCs', async () => {
  const original = snapshotEnv();
  try {
    process.env.TRON_HOT_WALLET_PRIVATE_KEY = tronPrivateKey;
    process.env.HOT_WALLET_PRIVATE_KEY = tronLegacyPrivateKey;
    process.env.TRON_HOT_WALLET_ADDRESS = tronAddress;
    process.env.TRON_RPC_URL = 'https://api.trongrid.io';
    const { TRON_CONFIG, getTronWeb } = await import('../src/lib/blockchain/tron');

    const matching = await getTronWeb(true);
    assert.equal(matching.defaultAddress?.base58, tronAddress);

    process.env.TRON_HOT_WALLET_ADDRESS = TronWeb.address.fromPrivateKey('2'.padStart(64, '0'));
    await assert.rejects(() => getTronWeb(true), /does not match|TRON_HOT_WALLET_KEY_ADDRESS_MISMATCH/);

    delete process.env.TRON_HOT_WALLET_PRIVATE_KEY;
    process.env.HOT_WALLET_PRIVATE_KEY = tronLegacyPrivateKey;
    process.env.TRON_HOT_WALLET_ADDRESS = TronWeb.address.fromPrivateKey(tronLegacyPrivateKey);
    await assert.rejects(() => getTronWeb(true), /wayones_tron_hot_wallet_private_key/);

    process.env.TRON_HOT_WALLET_PRIVATE_KEY = tronPrivateKey;
    process.env.TRON_HOT_WALLET_ADDRESS = tronAddress;
    TRON_CONFIG.fullHost = 'https://tron-testnet.example.invalid';
    await assert.rejects(() => getTronWeb(true), /disabled on a testnet RPC/);
  } finally {
    restoreEnv(original);
  }
});

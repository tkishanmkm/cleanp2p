import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module from 'node:module';
import test from 'node:test';
import * as bip39 from '@scure/bip39';
import { wordlist as englishWordlist } from '@scure/bip39/wordlists/english.js';
import * as bitcoin from 'bitcoinjs-lib';
import { ECPairFactory } from 'ecpair';
import { Wallet } from 'ethers';
import * as ecc from 'tiny-secp256k1';
import { TronWeb } from 'tronweb';

const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return origLoad.call(this, request, parent, isMain);
};

bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);

const TEST_MNEMONIC = bip39.generateMnemonic(englishWordlist, 128);
const TEST_EVM_KEY = '0x' + '11'.repeat(32);
const TEST_EVM_ADDRESS = new Wallet(TEST_EVM_KEY).address;
const TEST_EVM_OTHER_ADDRESS = new Wallet('0x' + '22'.repeat(32)).address;

const TEST_TRON_KEY = '33'.repeat(32);
const TEST_TRON_ADDRESS = String(TronWeb.address.fromPrivateKey(TEST_TRON_KEY));
const TEST_TRON_OTHER_ADDRESS = String(TronWeb.address.fromPrivateKey('44'.repeat(32)));

const LITECOIN_MAINNET: bitcoin.Network = {
  messagePrefix: '\x19Litecoin Signed Message:\n',
  bech32: 'ltc',
  bip32: { public: 0x019da462, private: 0x019d9cfe },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
};

function makeP2wpkhFixture(network: bitcoin.Network, fillByte: number) {
  const pair = ECPair.fromPrivateKey(Buffer.alloc(32, fillByte), { network, compressed: true });
  const wif = pair.toWIF();
  const address = bitcoin.payments.p2wpkh({
    pubkey: Buffer.from(pair.publicKey),
    network,
  }).address!;
  pair.privateKey?.fill(0);
  return { wif, address };
}

const TEST_BTC = makeP2wpkhFixture(bitcoin.networks.bitcoin, 0x15);
const TEST_BTC_OTHER = makeP2wpkhFixture(bitcoin.networks.bitcoin, 0x16);
const TEST_LTC = makeP2wpkhFixture(LITECOIN_MAINNET, 0x25);
const TEST_LTC_OTHER = makeP2wpkhFixture(LITECOIN_MAINNET, 0x26);
const TEST_BTC_TESTNET = makeP2wpkhFixture(bitcoin.networks.testnet, 0x35);
const TEST_TRON_API_KEY = 'test-only-tron-api-key-fixture-9f8e7d6c';

function createVaultRpcMock(secrets: Record<string, string | null>, options?: { rpcErrorCode?: string }) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const client = {
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      calls.push({ fn, args });
      if (options?.rpcErrorCode) {
        return { data: null, error: { code: options.rpcErrorCode, message: 'RPC rejected' } };
      }
      if (fn !== 'get_wallet_custody_vault_secret') {
        return { data: null, error: { code: '42883', message: 'unknown function' } };
      }
      const name = String(args.p_secret_name || '');
      if (!(name in secrets)) {
        return { data: null, error: { code: '42501', message: 'Secret name is not on the wallet custody allowlist' } };
      }
      return { data: secrets[name], error: null };
    },
  };
  return { client, calls };
}

test('Vault custody SQL migration locks allowlisted single-secret reads to service_role', () => {
  const migration = readFileSync(
    'supabase/migrations/20261210171249_wallet_custody_vault_secret_access.sql',
    'utf8',
  );
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.get_wallet_custody_vault_secret/i);
  assert.match(migration, /SECURITY DEFINER/i);
  assert.match(migration, /SET search_path = ''/i);
  assert.match(migration, /auth\.role\(\) IS DISTINCT FROM 'service_role'/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.get_wallet_custody_vault_secret\(TEXT\)\s+FROM PUBLIC, anon, authenticated/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.get_wallet_custody_vault_secret\(TEXT\)\s+TO service_role/i);
  for (const name of [
    'wayones_deposit_hd_mnemonic',
    'wayones_evm_hot_wallet_private_key',
    'wayones_tron_hot_wallet_private_key',
    'wayones_btc_hot_wallet_private_key',
    'wayones_ltc_hot_wallet_private_key',
    'wayones_evm_hot_wallet_address',
    'wayones_tron_hot_wallet_address',
    'wayones_btc_hot_wallet_address',
    'wayones_ltc_hot_wallet_address',
    'wayones_tron_api_key',
  ]) {
    assert.ok(migration.includes("'" + name + "'"), `Expected allowlist entry ${name}`);
  }
});

test('allowlist rejects non-allowlisted secret names before invoking any RPC', async () => {
  const { requireCustodyVaultSecret, getOptionalCustodyVaultSecret } = await import('../src/lib/security/custody-vault');
  const { client, calls } = createVaultRpcMock({});
  for (const badName of [
    'wayones_wallet_cron_token',
    'service_role_key',
    'wayones_eth_rpc_url',
    '',
    '../secret',
  ]) {
    await assert.rejects(
      () => requireCustodyVaultSecret(badName as any, { client }),
      /CUSTODY_VAULT_ALLOWLIST_DENIED/,
    );
    await assert.rejects(
      () => getOptionalCustodyVaultSecret(badName as any, { client }),
      /CUSTODY_VAULT_ALLOWLIST_DENIED/,
    );
  }
  assert.equal(calls.length, 0);
});

test('authorized Vault retrieval validates independent EVM, TRON, BTC, LTC credentials and TRON API key', async () => {
  const custody = await import('../src/lib/security/custody-vault');
  const { client } = createVaultRpcMock({
    wayones_deposit_hd_mnemonic: TEST_MNEMONIC,
    wayones_evm_hot_wallet_private_key: TEST_EVM_KEY,
    wayones_evm_hot_wallet_address: TEST_EVM_ADDRESS,
    wayones_tron_hot_wallet_private_key: TEST_TRON_KEY,
    wayones_tron_hot_wallet_address: TEST_TRON_ADDRESS,
    wayones_btc_hot_wallet_private_key: TEST_BTC.wif,
    wayones_btc_hot_wallet_address: TEST_BTC.address,
    wayones_ltc_hot_wallet_private_key: TEST_LTC.wif,
    wayones_ltc_hot_wallet_address: TEST_LTC.address,
    wayones_tron_api_key: TEST_TRON_API_KEY,
  });

  assert.equal(await custody.getDepositHdMnemonic({ client }), TEST_MNEMONIC);
  const evm = await custody.getEvmHotWalletCredentials({ client });
  assert.equal(evm.address, TEST_EVM_ADDRESS);
  assert.equal(evm.privateKey, TEST_EVM_KEY);

  const tron = await custody.getTronHotWalletCredentials({ client });
  assert.equal(tron.address, TEST_TRON_ADDRESS);
  assert.equal(tron.privateKey, TEST_TRON_KEY);

  const btc = await custody.getUtxoHotWalletCredentials('BTC', { client });
  assert.equal(btc.address, TEST_BTC.address);
  assert.equal(btc.wif, TEST_BTC.wif);

  const ltc = await custody.getUtxoHotWalletCredentials('LTC', { client });
  assert.equal(ltc.address, TEST_LTC.address);
  assert.equal(ltc.wif, TEST_LTC.wif);

  assert.equal(await custody.getTronProviderApiKey({ client }), TEST_TRON_API_KEY);
});

test('wayones_tron_api_key falls back only to deployed get_wallet_tron_provider_api_key on PGRST202', async () => {
  const { getTronProviderApiKey } = await import('../src/lib/security/custody-vault');
  const calls: string[] = [];
  const client = {
    async rpc(fn: string) {
      calls.push(fn);
      if (fn === 'get_wallet_custody_vault_secret') {
        return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.get_wallet_custody_vault_secret' } };
      }
      if (fn === 'get_wallet_tron_provider_api_key') {
        return { data: TEST_TRON_API_KEY, error: null };
      }
      return { data: null, error: { code: '42501', message: 'denied' } };
    },
  };
  assert.equal(await getTronProviderApiKey({ client }), TEST_TRON_API_KEY);
  assert.deepEqual(calls, ['get_wallet_custody_vault_secret', 'get_wallet_tron_provider_api_key']);

  const unauthorizedClient = createVaultRpcMock({}, { rpcErrorCode: '42501' }).client;
  await assert.rejects(
    () => getTronProviderApiKey({ client: unauthorizedClient }),
    /CUSTODY_VAULT_RPC_ERROR:wayones_tron_api_key:42501/,
  );
});

test('missing, malformed, and mismatched chain secrets fail closed without leaking credential text', async () => {
  const custody = await import('../src/lib/security/custody-vault');

  const missingClient = createVaultRpcMock({
    wayones_deposit_hd_mnemonic: null,
    wayones_evm_hot_wallet_private_key: null,
    wayones_evm_hot_wallet_address: null,
    wayones_tron_hot_wallet_private_key: null,
    wayones_tron_hot_wallet_address: null,
    wayones_btc_hot_wallet_private_key: null,
    wayones_btc_hot_wallet_address: null,
    wayones_ltc_hot_wallet_private_key: null,
    wayones_ltc_hot_wallet_address: null,
    wayones_tron_api_key: null,
  }).client;

  await assert.rejects(() => custody.getDepositHdMnemonic({ client: missingClient }), /CUSTODY_VAULT_SECRET_MISSING:wayones_deposit_hd_mnemonic/);
  await assert.rejects(() => custody.getEvmHotWalletCredentials({ client: missingClient }), /CUSTODY_VAULT_SECRET_MISSING:wayones_evm_hot_wallet_address/);
  await assert.rejects(() => custody.getTronHotWalletCredentials({ client: missingClient }), /CUSTODY_VAULT_SECRET_MISSING:wayones_tron_hot_wallet_address/);
  await assert.rejects(() => custody.getUtxoHotWalletCredentials('BTC', { client: missingClient }), /CUSTODY_VAULT_SECRET_MISSING:wayones_btc_hot_wallet_address/);
  await assert.rejects(() => custody.getUtxoHotWalletCredentials('LTC', { client: missingClient }), /CUSTODY_VAULT_SECRET_MISSING:wayones_ltc_hot_wallet_address/);
  assert.equal(await custody.getTronProviderApiKey({ client: missingClient }), undefined);

  const badMnemonic = 'abandon '.repeat(11) + 'abandon';
  const badTronKey = 'zz'.repeat(32);
  const badApiKey = 'bad\nkey';
  const malformedClient = createVaultRpcMock({
    wayones_deposit_hd_mnemonic: badMnemonic,
    wayones_evm_hot_wallet_private_key: '0x1234',
    wayones_evm_hot_wallet_address: TEST_EVM_ADDRESS,
    wayones_tron_hot_wallet_private_key: badTronKey,
    wayones_tron_hot_wallet_address: TEST_TRON_ADDRESS,
    wayones_btc_hot_wallet_private_key: TEST_BTC_TESTNET.wif,
    wayones_btc_hot_wallet_address: TEST_BTC_TESTNET.address,
    wayones_ltc_hot_wallet_private_key: TEST_BTC.wif,
    wayones_ltc_hot_wallet_address: TEST_LTC.address,
    wayones_tron_api_key: badApiKey,
  }).client;

  await assert.rejects(
    () => custody.getDepositHdMnemonic({ client: malformedClient }),
    (err: Error) => {
      assert.match(err.message, /CUSTODY_VAULT_SECRET_INVALID:wayones_deposit_hd_mnemonic/);
      assert.doesNotMatch(err.message, /abandon/);
      return true;
    },
  );
  await assert.rejects(() => custody.getEvmHotWalletCredentials({ client: malformedClient }), /CUSTODY_VAULT_SECRET_INVALID:wayones_evm_hot_wallet_private_key/);
  await assert.rejects(
    () => custody.getTronHotWalletCredentials({ client: malformedClient }),
    (err: Error) => {
      assert.match(err.message, /CUSTODY_VAULT_SECRET_INVALID:wayones_tron_hot_wallet_private_key/);
      assert.doesNotMatch(err.message, /zz/);
      return true;
    },
  );
  await assert.rejects(() => custody.getUtxoHotWalletCredentials('BTC', { client: malformedClient }), /CUSTODY_VAULT_SECRET_INVALID:wayones_btc_hot_wallet_address/);
  await assert.rejects(() => custody.getUtxoHotWalletCredentials('LTC', { client: malformedClient }), /CUSTODY_VAULT_SECRET_INVALID:wayones_ltc_hot_wallet_private_key/);
  await assert.rejects(() => custody.getTronProviderApiKey({ client: malformedClient }), /CUSTODY_VAULT_SECRET_INVALID:wayones_tron_api_key/);

  const mismatchedClient = createVaultRpcMock({
    wayones_evm_hot_wallet_private_key: TEST_EVM_KEY,
    wayones_evm_hot_wallet_address: TEST_EVM_OTHER_ADDRESS,
    wayones_tron_hot_wallet_private_key: TEST_TRON_KEY,
    wayones_tron_hot_wallet_address: TEST_TRON_OTHER_ADDRESS,
    wayones_btc_hot_wallet_private_key: TEST_BTC.wif,
    wayones_btc_hot_wallet_address: TEST_BTC_OTHER.address,
    wayones_ltc_hot_wallet_private_key: TEST_LTC.wif,
    wayones_ltc_hot_wallet_address: TEST_LTC_OTHER.address,
  }).client;

  await assert.rejects(() => custody.getEvmHotWalletCredentials({ client: mismatchedClient }), /EVM_HOT_WALLET_KEY_ADDRESS_MISMATCH/);
  await assert.rejects(() => custody.getTronHotWalletCredentials({ client: mismatchedClient }), /TRON_HOT_WALLET_KEY_ADDRESS_MISMATCH/);
  await assert.rejects(() => custody.getUtxoHotWalletCredentials('BTC', { client: mismatchedClient }), /BTC_HOT_WALLET_KEY_ADDRESS_MISMATCH/);
  await assert.rejects(() => custody.getUtxoHotWalletCredentials('LTC', { client: mismatchedClient }), /LTC_HOT_WALLET_KEY_ADDRESS_MISMATCH/);
});

test('read-only address helpers and non-signing workers never request private keys or mnemonics', async () => {
  const custody = await import('../src/lib/security/custody-vault');
  const { client, calls } = createVaultRpcMock({
    wayones_evm_hot_wallet_address: TEST_EVM_ADDRESS,
    wayones_tron_hot_wallet_address: TEST_TRON_ADDRESS,
    wayones_btc_hot_wallet_address: TEST_BTC.address,
    wayones_ltc_hot_wallet_address: TEST_LTC.address,
  });

  assert.equal(await custody.getEvmHotWalletAddress({ client }), TEST_EVM_ADDRESS);
  assert.equal(await custody.getTronHotWalletAddress({ client }), TEST_TRON_ADDRESS);
  assert.equal(await custody.getUtxoHotWalletAddress('BTC', { client }), TEST_BTC.address);
  assert.equal(await custody.getUtxoHotWalletAddress('LTC', { client }), TEST_LTC.address);
  assert.deepEqual(
    calls.map((c) => c.args.p_secret_name),
    [
      'wayones_evm_hot_wallet_address',
      'wayones_tron_hot_wallet_address',
      'wayones_btc_hot_wallet_address',
      'wayones_ltc_hot_wallet_address',
    ],
  );

  for (const readOnlyWorker of [
    'src/jobs/depositIngestion.ts',
    'src/jobs/confirmationsWorker.ts',
    'src/jobs/depositIntegrityWorker.ts',
    'src/jobs/reconciliationWorker.ts',
    'src/jobs/hotWalletMonitor.ts',
  ]) {
    const src = readFileSync(readOnlyWorker, 'utf8');
    assert.doesNotMatch(src, /getDepositHdMnemonic|getEvmHotWalletCredentials|getTronHotWalletCredentials|getUtxoHotWalletCredentials|DEPOSIT_HD_MNEMONIC|HOT_WALLET_PRIVATE_KEY/);
  }
});

test('production runtime blocks exportable seed retrieval until remote signing is integrated', async () => {
  const custody = await import('../src/lib/security/custody-vault');
  const prevNodeEnv = process.env.NODE_ENV;
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevMnemonic = process.env.DEPOSIT_HD_MNEMONIC;
  try {
    (process.env as any).NODE_ENV = 'production';
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.DEPOSIT_HD_MNEMONIC = TEST_MNEMONIC;
    await assert.rejects(
      () => custody.getDepositHdMnemonic(),
      /CUSTODY_REMOTE_SIGNER_REQUIRED:wayones_deposit_hd_mnemonic:NON_EXPORTABLE_SIGNER_NOT_CONFIGURED/,
    );
  } finally {
    (process.env as any).NODE_ENV = prevNodeEnv;
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
    if (prevMnemonic === undefined) delete process.env.DEPOSIT_HD_MNEMONIC; else process.env.DEPOSIT_HD_MNEMONIC = prevMnemonic;
  }
});

test('obsolete conflicting env fallbacks are not retained in sweeperWorker, tron, providers, or ingestion', () => {
  for (const file of [
    'src/jobs/sweeperWorker.ts',
    'src/jobs/withdrawalWorker.ts',
    'src/jobs/depositIngestion.ts',
    'src/jobs/confirmationsWorker.ts',
    'src/jobs/depositIntegrityWorker.ts',
    'src/lib/blockchain/tron.ts',
    'src/lib/blockchain/providers.ts',
    'src/lib/blockchain/utxo-withdrawal.ts',
  ]) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /HOT_WALLET_BTC_ADDRESS|HOT_WALLET_LTC_ADDRESS|HOT_WALLET_PRIVATE_KEY|HOT_WALLET_PUBLIC_ADDRESS|TRONGRID_API_KEY|process\.env\.DEPOSIT_HD_MNEMONIC|process\.env\.EVM_HOT_WALLET_PRIVATE_KEY|process\.env\.TRON_HOT_WALLET_PRIVATE_KEY/);
  }
});

test('workers, signers, and xpub isolation fail closed when custody credentials are unavailable', async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevMnemonic = process.env.DEPOSIT_HD_MNEMONIC;
  const prevEvmKey = process.env.EVM_HOT_WALLET_PRIVATE_KEY;
  const prevEvmAddr = process.env.EVM_HOT_WALLET_ADDRESS;
  const prevTronKey = process.env.TRON_HOT_WALLET_PRIVATE_KEY;
  const prevTronAddr = process.env.TRON_HOT_WALLET_ADDRESS;
  const prevBtcAddr = process.env.BTC_HOT_WALLET_ADDRESS;
  const prevBtcKey = process.env.BTC_HOT_WALLET_PRIVATE_KEY;
  const prevXpubFlag = process.env.PUBLIC_XPUB_DERIVATION_ENABLED;

  try {
    (process.env as any).NODE_ENV = 'test';
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.DEPOSIT_HD_MNEMONIC;
    delete process.env.EVM_HOT_WALLET_PRIVATE_KEY;
    delete process.env.EVM_HOT_WALLET_ADDRESS;
    delete process.env.TRON_HOT_WALLET_PRIVATE_KEY;
    delete process.env.TRON_HOT_WALLET_ADDRESS;
    delete process.env.BTC_HOT_WALLET_ADDRESS;
    delete process.env.BTC_HOT_WALLET_PRIVATE_KEY;

    const { getEvmHotWalletSigner, getEvmHotWalletProviderAndAddress, getEvmProvider } = await import('../src/lib/blockchain/providers');
    const { getTronWeb, prepareSignedTrc20Transfer } = await import('../src/lib/blockchain/tron');
    const { getUtxoWithdrawalHotWalletAddress, prepareUtxoWithdrawalPlan } = await import('../src/lib/blockchain/utxo-withdrawal');
    const { getDerivedEVMWallet } = await import('../src/jobs/sweeperWorker');
    const { deriveAllAddresses } = await import('../src/lib/hd-derivation-engine');

    const evmSigner = await getEvmHotWalletSigner('ERC20');
    assert.equal(evmSigner.signer, null);
    assert.equal(evmSigner.address, null);

    const evmAddrOnly = await getEvmHotWalletProviderAndAddress('ERC20');
    assert.equal(evmAddrOnly.address, null);

    await assert.rejects(() => getTronWeb(true), /CUSTODY_VAULT_SECRET_MISSING:wayones_tron_hot_wallet_address/);
    await assert.rejects(
      () => prepareSignedTrc20Transfer({ toAddress: TEST_TRON_ADDRESS, amount: '10' }),
      /CUSTODY_VAULT_SECRET_MISSING:wayones_tron_hot_wallet_address/,
    );
    await assert.rejects(() => getUtxoWithdrawalHotWalletAddress('BTC'), /CUSTODY_VAULT_SECRET_MISSING:wayones_btc_hot_wallet_address/);
    await assert.rejects(
      () =>
        prepareUtxoWithdrawalPlan({
          network: 'BTC',
          destinationAddress: TEST_BTC.address,
          amount: '0.001',
          maximumFee: '0.0005',
        }),
      /CUSTODY_VAULT_SECRET_MISSING:wayones_btc_hot_wallet_address/,
    );
    await assert.rejects(
      () => getDerivedEVMWallet(1, getEvmProvider('ERC20')),
      /CUSTODY_VAULT_SECRET_MISSING:wayones_deposit_hd_mnemonic/,
    );

    // Public xpub mode strictly blocks master mnemonic derivation even if mnemonic is configured.
    process.env.DEPOSIT_HD_MNEMONIC = TEST_MNEMONIC;
    process.env.PUBLIC_XPUB_DERIVATION_ENABLED = 'true';
    await assert.rejects(() => deriveAllAddresses(1), /xpub/i);
  } finally {
    (process.env as any).NODE_ENV = prevNodeEnv;
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
    if (prevMnemonic === undefined) delete process.env.DEPOSIT_HD_MNEMONIC; else process.env.DEPOSIT_HD_MNEMONIC = prevMnemonic;
    if (prevEvmKey === undefined) delete process.env.EVM_HOT_WALLET_PRIVATE_KEY; else process.env.EVM_HOT_WALLET_PRIVATE_KEY = prevEvmKey;
    if (prevEvmAddr === undefined) delete process.env.EVM_HOT_WALLET_ADDRESS; else process.env.EVM_HOT_WALLET_ADDRESS = prevEvmAddr;
    if (prevTronKey === undefined) delete process.env.TRON_HOT_WALLET_PRIVATE_KEY; else process.env.TRON_HOT_WALLET_PRIVATE_KEY = prevTronKey;
    if (prevTronAddr === undefined) delete process.env.TRON_HOT_WALLET_ADDRESS; else process.env.TRON_HOT_WALLET_ADDRESS = prevTronAddr;
    if (prevBtcAddr === undefined) delete process.env.BTC_HOT_WALLET_ADDRESS; else process.env.BTC_HOT_WALLET_ADDRESS = prevBtcAddr;
    if (prevBtcKey === undefined) delete process.env.BTC_HOT_WALLET_PRIVATE_KEY; else process.env.BTC_HOT_WALLET_PRIVATE_KEY = prevBtcKey;
    if (prevXpubFlag === undefined) delete process.env.PUBLIC_XPUB_DERIVATION_ENABLED; else process.env.PUBLIC_XPUB_DERIVATION_ENABLED = prevXpubFlag;
  }
});


test('production refuses to retrieve exportable mnemonic and private signing keys from Vault', async () => {
  const custody = await import('../src/lib/security/custody-vault');
  const prevNodeEnv = process.env.NODE_ENV;
  try {
    (process.env as any).NODE_ENV = 'production';
    const { client, calls } = createVaultRpcMock({
      wayones_deposit_hd_mnemonic: TEST_MNEMONIC,
      wayones_evm_hot_wallet_private_key: TEST_EVM_KEY,
      wayones_tron_hot_wallet_private_key: TEST_TRON_KEY,
      wayones_btc_hot_wallet_private_key: TEST_BTC.wif,
      wayones_ltc_hot_wallet_private_key: TEST_LTC.wif,
    });

    for (const secretName of [
      'wayones_deposit_hd_mnemonic',
      'wayones_evm_hot_wallet_private_key',
      'wayones_tron_hot_wallet_private_key',
      'wayones_btc_hot_wallet_private_key',
      'wayones_ltc_hot_wallet_private_key',
    ]) {
      await assert.rejects(
        () => custody.getOptionalCustodyVaultSecret(secretName as any, { client }),
        new RegExp('CUSTODY_REMOTE_SIGNER_REQUIRED:' + secretName + ':NON_EXPORTABLE_SIGNER_NOT_CONFIGURED'),
      );
    }
    assert.equal(calls.length, 0, 'production guard must reject before any Vault RPC is issued');
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else (process.env as any).NODE_ENV = prevNodeEnv;
  }
});

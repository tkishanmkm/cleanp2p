import test from 'node:test';
import assert from 'node:assert/strict';
import { HDKey } from '@scure/bip32';
import { isWalletDepositXpubConfigurationReady, inspectWalletDepositXpubConfiguration } from '../src/lib/health/readiness';

function buildValidAccountXpubEnvironment(): Record<string, string> {
  const seed = new Uint8Array(32);
  for (let index = 0; index < seed.length; index++) seed[index] = index + 1;
  const root = HDKey.fromMasterSeed(seed);
  seed.fill(0);

  const result: Record<string, string> = {
    NODE_ENV: 'production',
    PUBLIC_XPUB_DERIVATION_ENABLED: 'true',
  };
  const paths = {
    EVM_XPUB: "m/44'/60'/0'",
    BTC_XPUB: "m/84'/0'/0'",
    TRON_XPUB: "m/44'/195'/0'",
    LTC_XPUB: "m/84'/2'/0'",
  } as const;

  try {
    for (const [name, path] of Object.entries(paths)) {
      const account = root.derive(path);
      try {
        result[name] = account.publicExtendedKey;
      } finally {
        account.wipePrivateData();
      }
    }
    return result;
  } finally {
    root.wipePrivateData();
  }
}

test('production wallet readiness requires explicit public-xpub mode', () => {
  const valid = buildValidAccountXpubEnvironment();
  assert.equal(isWalletDepositXpubConfigurationReady({
    ...valid,
    PUBLIC_XPUB_DERIVATION_ENABLED: 'false',
  }), false);
  assert.equal(isWalletDepositXpubConfigurationReady({
    ...valid,
    PUBLIC_XPUB_DERIVATION_ENABLED: undefined,
  }), false);
  assert.equal(isWalletDepositXpubConfigurationReady({
    ...valid,
    NODE_ENV: 'development',
    PUBLIC_XPUB_DERIVATION_ENABLED: 'false',
  }), true);
});

test('production wallet readiness requires all four structurally valid account-level public keys', () => {
  const valid = buildValidAccountXpubEnvironment();
  assert.equal(isWalletDepositXpubConfigurationReady(valid), true);
  for (const key of ['EVM_XPUB', 'BTC_XPUB', 'TRON_XPUB', 'LTC_XPUB']) {
    const missing = { ...valid, [key]: '' };
    assert.equal(isWalletDepositXpubConfigurationReady(missing), false, key + ' is required');
  }
  assert.equal(isWalletDepositXpubConfigurationReady({
    ...valid,
    TRON_XPUB: 'not-an-extended-public-key',
  }), false);
});

test('production wallet readiness rejects private extended keys and non-account-level keys', () => {
  const valid = buildValidAccountXpubEnvironment();
  const seed = new Uint8Array(32).fill(9);
  const root = HDKey.fromMasterSeed(seed);
  seed.fill(0);
  try {
    const account = root.derive("m/44'/195'/0'");
    const wrongDepth = root.derive("m/44'/195'");
    try {
      assert.equal(isWalletDepositXpubConfigurationReady({
        ...valid,
        TRON_XPUB: account.privateExtendedKey!,
      }), false);
      assert.equal(isWalletDepositXpubConfigurationReady({
        ...valid,
        TRON_XPUB: wrongDepth.publicExtendedKey,
      }), false);
    } finally {
      account.wipePrivateData();
      wrongDepth.wipePrivateData();
    }
  } finally {
    root.wipePrivateData();
  }
});


test('wallet xpub diagnostics report exact missing or invalid names without exposing key material', () => {
  const valid = buildValidAccountXpubEnvironment();
  const missing = inspectWalletDepositXpubConfiguration({
    NODE_ENV: 'production',
    PUBLIC_XPUB_DERIVATION_ENABLED: 'true',
  });
  assert.equal(missing.ready, false);
  assert.deepEqual(missing.missingVariables, ['EVM_XPUB', 'BTC_XPUB', 'TRON_XPUB', 'LTC_XPUB']);
  assert.deepEqual(missing.invalidVariables, []);

  const invalid = inspectWalletDepositXpubConfiguration({
    ...valid,
    TRON_XPUB: 'not-an-extended-public-key',
  });
  assert.equal(invalid.ready, false);
  assert.deepEqual(invalid.invalidVariables, ['TRON_XPUB']);
  assert.doesNotMatch(JSON.stringify({ missing, invalid }), /xpub/);
});

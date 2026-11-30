import { HDKey } from '@scure/bip32';
import * as bip39 from '@scure/bip39';
import { wordlist as englishWordlist } from '@scure/bip39/wordlists/english.js';
import {
  deriveAllDepositAddressesFromXpubs,
  type DepositAccountXpubs,
} from '../src/lib/crypto/hd-derivation';

const DERIVATION_PATHS = {
  evm: "m/44'/60'/0'",
  btc: "m/84'/0'/0'",
  tron: "m/44'/195'/0'",
  ltc: "m/84'/2'/0'",
} as const;
const VERIFICATION_INDICES = [1, 7, 316, 327] as const;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + ' is required for offline xpub ceremony verification');
  return value;
}

async function main(): Promise<void> {
  const mnemonic = requiredEnv('DEPOSIT_HD_MNEMONIC');
  if (!bip39.validateMnemonic(mnemonic, englishWordlist)) {
    throw new Error('DEPOSIT_HD_MNEMONIC failed BIP-39 checksum validation');
  }

  const configured: DepositAccountXpubs = {
    evm: requiredEnv('EVM_XPUB'),
    btc: requiredEnv('BTC_XPUB'),
    tron: requiredEnv('TRON_XPUB'),
    ltc: requiredEnv('LTC_XPUB'),
  };

  const seed = await bip39.mnemonicToSeed(mnemonic);
  const root = HDKey.fromMasterSeed(seed);
  seed.fill(0);

  const expected: DepositAccountXpubs = {
    evm: '',
    btc: '',
    tron: '',
    ltc: '',
  };

  try {
    for (const chain of Object.keys(DERIVATION_PATHS) as Array<keyof typeof DERIVATION_PATHS>) {
      const account = root.derive(DERIVATION_PATHS[chain]);
      expected[chain] = account.publicExtendedKey;
      account.wipePrivateData();
    }
  } finally {
    root.wipePrivateData();
  }

  const xpubMatches = Object.fromEntries(
    (Object.keys(DERIVATION_PATHS) as Array<keyof typeof DERIVATION_PATHS>)
      .map((chain) => [chain, expected[chain] === configured[chain]]),
  ) as Record<keyof typeof DERIVATION_PATHS, boolean>;

  const addressMatches = Object.fromEntries(
    (Object.keys(DERIVATION_PATHS) as Array<keyof typeof DERIVATION_PATHS>)
      .map((chain) => [chain, 0]),
  ) as Record<keyof typeof DERIVATION_PATHS, number>;

  for (const index of VERIFICATION_INDICES) {
    const expectedAddresses = deriveAllDepositAddressesFromXpubs(expected, index);
    const configuredAddresses = deriveAllDepositAddressesFromXpubs(configured, index);

    if (expectedAddresses.ETH === configuredAddresses.ETH) addressMatches.evm += 1;
    if (expectedAddresses.BTC === configuredAddresses.BTC) addressMatches.btc += 1;
    if (expectedAddresses.USDT_TRC20 === configuredAddresses.USDT_TRC20) addressMatches.tron += 1;
    if (expectedAddresses.LTC === configuredAddresses.LTC) addressMatches.ltc += 1;
  }

  let failed = false;
  for (const chain of Object.keys(DERIVATION_PATHS) as Array<keyof typeof DERIVATION_PATHS>) {
    const addressesPassed = addressMatches[chain] === VERIFICATION_INDICES.length;
    const passed = xpubMatches[chain] && addressesPassed;
    console.log(
      chain.toUpperCase() + ': ' + (passed ? 'PASS' : 'FAIL') +
      ' (account-xpub=' + (xpubMatches[chain] ? 'match' : 'mismatch') +
      ', address-fixtures=' + addressMatches[chain] + '/' + VERIFICATION_INDICES.length + ')',
    );
    failed ||= !passed;
  }

  console.log('SECRET_VALUES_OR_ADDRESSES_PRINTED=NO');
  if (failed) {
    throw new Error('Deposit xpub ceremony verification failed; do not enable public xpub derivation or provision deposits.');
  }
  console.log('DEPOSIT_XPUB_CEREMONY=PASS');
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'unknown verification failure';
  console.error('DEPOSIT_XPUB_CEREMONY=FAIL: ' + message);
  process.exitCode = 1;
});

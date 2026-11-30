import { HDKey } from '@scure/bip32';
import * as bip39 from '@scure/bip39';
import { wordlist as englishWordlist } from '@scure/bip39/wordlists/english.js';

async function main(): Promise<void> {
  const mnemonic = process.env.DEPOSIT_HD_MNEMONIC?.trim();
  const configuredXpub = process.env.TRON_XPUB?.trim();
  if (!mnemonic || !configuredXpub) throw new Error('Deposit mnemonic and TRON account public key are required.');
  if (!bip39.validateMnemonic(mnemonic, englishWordlist)) throw new Error('Deposit mnemonic checksum validation failed.');

  const candidates = [
    "m/44'/195'/0'",
    "m/44'/195'/0'/0",
    "m/44'/195'/0'/1",
    "m/44'/195'/1'",
    "m/44'/195'/0'/0/0",
    "m/44'/195'/0'/1/0",
  ] as const;
  const indices = [1, 7, 316, 327] as const;
  const seed = await bip39.mnemonicToSeed(mnemonic);
  const root = HDKey.fromMasterSeed(seed);
  seed.fill(0);
  let matches: string[] = [];
  try {
    for (const path of candidates) {
      const candidate = root.derive(path);
      try {
        if (candidate.publicExtendedKey === configuredXpub) matches.push(path);
      } finally {
        candidate.wipePrivateData();
      }
    }

    let configured: HDKey | null = null;
    try {
      configured = HDKey.fromExtendedKey(configuredXpub);
      const expectedPath = "m/44'/195'/0'/0";
      let publicChildMatches = 0;
      for (const index of indices) {
        const expected = root.derive(expectedPath + '/' + index);
        let supplied: HDKey | null = null;
        try {
          if (configured.depth === 3) {
            const external = configured.deriveChild(0);
            supplied = external.deriveChild(index);
            external.wipePrivateData();
          } else if (configured.depth === 4 && configured.index === 0) {
            supplied = configured.deriveChild(index);
          }
          if (supplied?.publicKey && expected.publicKey
              && Buffer.from(supplied.publicKey).equals(Buffer.from(expected.publicKey))) {
            publicChildMatches++;
          }
        } finally {
          supplied?.wipePrivateData();
          expected.wipePrivateData();
        }
      }
      console.log('configured_tron_xpub_depth=' + configured.depth);
      console.log('configured_tron_xpub_child=' + (configured.index === 0x80000000 ? "0'" : String(configured.index)));
      console.log('tron_expected_child_public_key_matches=' + publicChildMatches + '/' + indices.length);
    } catch {
      console.log('configured_tron_xpub_parse=FAIL');
    } finally {
      configured?.wipePrivateData();
    }
  } finally {
    root.wipePrivateData();
  }
  console.log('tron_xpub_exact_candidate_paths=' + (matches.length ? matches.join(',') : 'NONE'));
  console.log('SECRET_VALUES_OR_ADDRESSES_PRINTED=NO');
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'unknown error';
  console.error('TRON_XPUB_PATH_AUDIT=FAIL: ' + message);
  process.exitCode = 1;
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertLegacyExportableSigningDisabled } from '../src/lib/security/production-funds-readiness';

test('legacy exportable-key signer helper is unconditionally blocked in production', () => {
  assert.throws(
    () => assertLegacyExportableSigningDisabled({ NODE_ENV: 'production' }),
    /LEGACY_EXPORTABLE_SIGNING_DISABLED/,
  );
  assert.doesNotThrow(() => assertLegacyExportableSigningDisabled({ NODE_ENV: 'test' }));
  assert.doesNotThrow(() => assertLegacyExportableSigningDisabled({ NODE_ENV: 'development' }));
});

test('every legacy library signing entrypoint has a production guard before reading signing material', () => {
  const providers = readFileSync('src/lib/blockchain/providers.ts', 'utf8');
  const tron = readFileSync('src/lib/blockchain/tron.ts', 'utf8');
  const utxo = readFileSync('src/lib/blockchain/utxo-withdrawal.ts', 'utf8');
  const sweeper = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');
  const vault = readFileSync('src/lib/security/custody-vault.ts', 'utf8');
  const hdEngine = readFileSync('src/lib/crypto/hd-engine.ts', 'utf8');

  const evmSigner = providers.slice(providers.indexOf('export async function getEvmHotWalletSigner'));
  assert.match(evmSigner.slice(0, 500), /assertLegacyExportableSigningDisabled\(\)/);

  const tronWeb = tron.slice(tron.indexOf('export async function getTronWeb'));
  assert.match(tronWeb.slice(0, 350), /if \(withSigner\) assertLegacyExportableSigningDisabled\(\)/);

  const tronPrepare = tron.slice(tron.indexOf('export async function prepareSignedTrc20Transfer'));
  assert.match(tronPrepare.slice(0, 450), /assertLegacyExportableSigningDisabled\(\)/);

  const utxoSigner = utxo.slice(utxo.indexOf('export async function signUtxoWithdrawalPlan'));
  assert.match(utxoSigner.slice(0, 300), /assertLegacyExportableSigningDisabled\(\)/);

  const derivedWallet = sweeper.slice(sweeper.indexOf('export async function getDerivedEVMWallet'));
  assert.match(derivedWallet.slice(0, 400), /assertLegacyExportableSigningDisabled\(\)/);

  assert.match(vault, /process\.env\.NODE_ENV === 'production' && EXPORTABLE_SIGNER_SECRET_NAMES\.has\(secretName\)/);
  assert.doesNotMatch(vault, /isProductionCapabilityReleased/);

  const mnemonicExport = hdEngine.slice(hdEngine.indexOf('export async function deriveUserKeys'));
  assert.match(mnemonicExport.slice(0, 300), /assertLegacyExportableSigningDisabled\(\)/);
});

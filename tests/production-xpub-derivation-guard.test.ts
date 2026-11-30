import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolvePublicXpubDerivationMode } from '../src/lib/crypto/public-xpub-mode';

const derivationEngine = readFileSync('src/lib/hd-derivation-engine.ts', 'utf8');

test('production address provisioning cannot fall back to master-mnemonic derivation', () => {
  assert.throws(
    () => resolvePublicXpubDerivationMode('production', 'false'),
    /Production deposit provisioning requires PUBLIC_XPUB_DERIVATION_ENABLED=true/,
  );
  assert.throws(
    () => resolvePublicXpubDerivationMode('production', undefined),
    /Production deposit provisioning requires PUBLIC_XPUB_DERIVATION_ENABLED=true/,
  );
  assert.equal(resolvePublicXpubDerivationMode('production', 'true'), true);
});

test('non-production derivation mode remains controlled by the explicit feature flag', () => {
  assert.equal(resolvePublicXpubDerivationMode('test', 'true'), true);
  assert.equal(resolvePublicXpubDerivationMode('test', 'false'), false);
  assert.equal(resolvePublicXpubDerivationMode('development', undefined), false);
});

test('canonical address engine delegates its mode decision to the production guard', () => {
  assert.match(derivationEngine, /import \{ resolvePublicXpubDerivationMode \} from '@\/lib\/crypto\/public-xpub-mode'/);
  assert.match(derivationEngine, /return resolvePublicXpubDerivationMode\([\s\S]*?process\.env\.NODE_ENV[\s\S]*?process\.env\.PUBLIC_XPUB_DERIVATION_ENABLED/);
});

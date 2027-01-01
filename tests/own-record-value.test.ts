import test from 'node:test';
import assert from 'node:assert/strict';
import { getOwnRecordValue } from '../src/lib/security/own-record-value';
import { isProductionCapabilityReleased } from '../src/lib/security/production-funds-readiness';

test('own-record lookup ignores inherited and accessor properties', () => {
  const inherited = Object.create({ BTC: 'inherited-value' }) as Record<string, string>;
  Object.defineProperty(inherited, 'ETH', { enumerable: true, get: () => 'getter-value' });
  inherited.USDT = 'canonical-value';

  assert.equal(getOwnRecordValue(inherited, 'BTC'), undefined);
  assert.equal(getOwnRecordValue(inherited, 'ETH'), undefined);
  assert.equal(getOwnRecordValue(inherited, 'constructor'), undefined);
  assert.equal(getOwnRecordValue(inherited, '__proto__'), undefined);
  assert.equal(getOwnRecordValue(inherited, 'USDT'), 'canonical-value');
});

test('production capability lookup fails closed for inherited property names', () => {
  const production = { NODE_ENV: 'production' };
  assert.equal(isProductionCapabilityReleased('nonExportableSigner', production), false);
  assert.equal(isProductionCapabilityReleased('onchainScreening', production), true);
  assert.equal(isProductionCapabilityReleased('ltcOnchainScreening', production), false);
  assert.equal(isProductionCapabilityReleased('constructor' as never, production), false);
  assert.equal(isProductionCapabilityReleased('__proto__' as never, production), false);
});

test('development retains local mocked capability behavior', () => {
  assert.equal(isProductionCapabilityReleased('nonExportableSigner', { NODE_ENV: 'development' }), true);
});

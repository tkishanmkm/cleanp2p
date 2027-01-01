import test from 'node:test';
import assert from 'node:assert/strict';
import { isCanonicalDecimalString } from '../src/lib/security/decimal-string';

test('decimal parser accepts plain bounded decimal forms', () => {
  for (const value of ['0', '1', '999999999999999999', '1.0', '0.00000001', '1.123456789012345678']) {
    assert.equal(isCanonicalDecimalString(value), true, value);
  }
});

test('decimal parser rejects ambiguous, non-canonical, exponent and oversized forms', () => {
  for (const value of ['', '.5', '1.', '01', '00.1', '+1', '-1', '1e18', '1.2.3', '1.1234567890123456789', '1000000000000000000', '9'.repeat(33)]) {
    assert.equal(isCanonicalDecimalString(value), false, value);
  }
  assert.equal(isCanonicalDecimalString(1), false);
});

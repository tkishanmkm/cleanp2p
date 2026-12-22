import assert from 'node:assert/strict';
import test from 'node:test';
import { multiplyPositiveDecimalStringsCeil } from '../src/lib/security/decimal-currency';

test('multiplies exact decimals without rounding ordinary exact-cent results upward', () => {
  assert.equal(multiplyPositiveDecimalStringsCeil('12.34', '1', 2), '12.34');
  assert.equal(multiplyPositiveDecimalStringsCeil('0.1', '0.1', 2), '0.01');
  assert.equal(multiplyPositiveDecimalStringsCeil('1.25', '8', 2), '10.00');
  assert.equal(multiplyPositiveDecimalStringsCeil('100', '0.003', 2), '0.30');
});

test('ceil-rounds positive fractional cents upward for financial limits', () => {
  assert.equal(multiplyPositiveDecimalStringsCeil('0.1', '0.11', 2), '0.02');
  assert.equal(multiplyPositiveDecimalStringsCeil('1', '1.005', 2), '1.01');
  assert.equal(multiplyPositiveDecimalStringsCeil('123.456', '1', 2), '123.46');
  assert.equal(multiplyPositiveDecimalStringsCeil('1', '1.001', 2), '1.01');
});

test('supports scientific notation from Number#toString without floating arithmetic', () => {
  assert.equal(multiplyPositiveDecimalStringsCeil('1', '1e-7', 2), '0.01');
  assert.equal(multiplyPositiveDecimalStringsCeil('0.0000001', '1e7', 2), '1.00');
  assert.equal(multiplyPositiveDecimalStringsCeil('2', '1.25e2', 2), '250.00');
  assert.equal(multiplyPositiveDecimalStringsCeil('2', '1E+2', 2), '200.00');
});

test('rejects malformed, non-positive, or unbounded operands and scales', () => {
  for (const [left, right] of [
    ['', '1'],
    ['-1', '1'],
    ['1e2', '1'],
    ['0', '1'],
    ['1.', '1'],
    ['1', '0'],
    ['1', '-1'],
    ['1', 'Infinity'],
    ['1', '1e'],
    ['1', '1e+'],
    ['1', '1e-'],
    ['1', '1e101'],
    ['1', '1.2e3tail'],
    ['1\n', '1'],
    ['1'.repeat(129), '1'],
  ] as const) {
    assert.throws(() => multiplyPositiveDecimalStringsCeil(left, right, 2));
  }

  assert.throws(() =>
    multiplyPositiveDecimalStringsCeil('1' + String.fromCharCode(10), '1', 2),
  );
  assert.throws(() => multiplyPositiveDecimalStringsCeil('1', '1', -1));
  assert.throws(() => multiplyPositiveDecimalStringsCeil('1', '1', 19));
});

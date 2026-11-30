import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatStrictDecimalAmount,
  parseExactPositiveDecimalString,
  parseStrictDecimalAmount,
} from '../src/lib/financial-amount-validation';

test('strict decimal parser accepts positive base-10 text within configured precision', () => {
  assert.deepEqual(parseStrictDecimalAmount('1.23456789', { maxDecimals: 8 }), {
    decimal: '1.23456789',
    value: 1.23456789,
  });
  assert.deepEqual(parseStrictDecimalAmount('00012.50', { maxDecimals: 2 }), {
    decimal: '12.50',
    value: 12.5,
  });
  assert.equal(parseStrictDecimalAmount('1', { maxDecimals: 0 })?.decimal, '1');
});

test('strict decimal parser rejects numeric coercion, exponent, sign, non-finite and whitespace forms', () => {
  for (const value of [
    1,
    0.1,
    -1,
    '-1',
    '+1',
    '1e3',
    '1E-8',
    '1.2e+3',
    'NaN',
    'Infinity',
    '-Infinity',
    ' 1',
    '1 ',
    '1,000',
    '.5',
    '1.',
    '',
  ]) {
    assert.equal(parseStrictDecimalAmount(value, { maxDecimals: 8 }), null, String(value));
  }
});

test('strict decimal parser rejects zero, negative and excessive integer/fractional precision', () => {
  assert.equal(parseStrictDecimalAmount('0', { maxDecimals: 8 }), null);
  assert.equal(parseStrictDecimalAmount('0.00000000', { maxDecimals: 8 }), null);
  assert.equal(parseStrictDecimalAmount('1.000000001', { maxDecimals: 8 }), null);
  assert.equal(parseStrictDecimalAmount('1234567890123456789', { maxDecimals: 8, maxIntegerDigits: 18 }), null);
  assert.equal(parseStrictDecimalAmount('1.0000000000000000001', { maxDecimals: 18 }), null);
});

test('strict decimal parser enforces a 2-place fiat scale and a separate 18-place asset scale', () => {
  assert.equal(parseStrictDecimalAmount('12.34', { maxDecimals: 2 })?.value, 12.34);
  assert.equal(parseStrictDecimalAmount('12.345', { maxDecimals: 2 }), null);
  assert.equal(parseStrictDecimalAmount('0.000000000000000001', { maxDecimals: 18 })?.decimal, '0.000000000000000001');
});

test('strict parser rejects decimal text that JavaScript Number would silently round', () => {
  assert.equal(parseStrictDecimalAmount('1.000000000000000001', { maxDecimals: 18 }), null);
  assert.equal(parseStrictDecimalAmount('9007199254740992.01', { maxDecimals: 2 }), null);
  assert.equal(parseStrictDecimalAmount('999999999999999999', { maxDecimals: 0 }), null);
  assert.equal(parseStrictDecimalAmount('100000000000000000.00', { maxDecimals: 2 })?.decimal, '100000000000000000.00');
});

test('exact chain decimal parser preserves 18-place units without Number conversion', () => {
  assert.equal(parseExactPositiveDecimalString('1.000000000000000001', 18), '1.000000000000000001');
  assert.equal(parseExactPositiveDecimalString('0.000000000000000001', 18), '0.000000000000000001');
  assert.equal(parseExactPositiveDecimalString('12.123456', 6), '12.123456');
  assert.equal(parseExactPositiveDecimalString('12.1234567', 6), null);
  assert.equal(parseExactPositiveDecimalString(' 1.2', 18), null);
  assert.equal(parseExactPositiveDecimalString('1.2 ', 18), null);
  assert.equal(parseExactPositiveDecimalString('1e-6', 18), null);
  assert.equal(parseExactPositiveDecimalString('-1', 18), null);
  assert.equal(parseExactPositiveDecimalString('+1', 18), null);
  assert.equal(parseExactPositiveDecimalString('0', 18), null);
  assert.equal(parseExactPositiveDecimalString('00.1', 18), null);
  assert.equal(parseExactPositiveDecimalString(1, 18), null);
});

test('server-derived formatting rounds only through the explicit formatter', () => {
  assert.equal(formatStrictDecimalAmount(1.234567891, 8), '1.23456789');
  assert.equal(formatStrictDecimalAmount(12.345, 2), '12.35');
  assert.equal(formatStrictDecimalAmount(0, 8), null);
  assert.equal(formatStrictDecimalAmount(Number.POSITIVE_INFINITY, 8), null);
});

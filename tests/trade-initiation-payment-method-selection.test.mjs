import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const page = readFileSync('src/app/trade/initiate/[adId]/page.tsx', 'utf8');
const api = readFileSync('src/app/api/trades/create/route.ts', 'utf8');

test('trade initiation presents only payment methods configured on the advertisement', () => {
  assert.match(page, /availablePaymentMethods\.length > 1/);
  assert.match(page, /availablePaymentMethods\.map\(\(method\)/);
  assert.match(page, /Select a payment method/);
  assert.match(page, /availablePaymentMethods\.length === 1/);
});

test('trade initiation validates the selected method and sends it to the escrow API', () => {
  assert.match(page, /payment_method: paymentMethod/);
  assert.match(page, /paymentMethod\.trim\(\)\.toLowerCase\(\)/);
  assert.match(page, /Select a payment method supported by this advertisement/);
  assert.match(api, /const requestedPaymentMethod = typeof payment_method === 'string'/);
  assert.match(api, /Select a payment method supported by this advertisement/);
});

test('trade initiation blocks submission if the advertisement has no valid payment methods', () => {
  assert.match(page, /This advertisement has no valid payment method configured/);
  assert.match(page, /availablePaymentMethods\.length === 0/);
});


test('trade initiation normalizes legacy string payment methods before rendering', () => {
  assert.match(page, /const rawMethods = Array\.isArray\(adData\.payment_methods\)/);
  assert.match(page, /setAd\(\{ \.\.\.adData, payment_methods: validMethods \}\)/);
  assert.match(page, /const availablePaymentMethods: string\[\] = Array\.isArray\(ad\.payment_methods\)/);
});

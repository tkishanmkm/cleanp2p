import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const catalog = readFileSync('src/lib/payment-method-catalog.ts', 'utf8');
const create = readFileSync('src/app/(dashboard)/ads/create/page.tsx', 'utf8');
const edit = readFileSync('src/app/(dashboard)/ads/edit/[adId]/page.tsx', 'utf8');
const api = [
  readFileSync('src/app/api/ads/create/route.ts', 'utf8'),
  readFileSync('src/app/api/p2p/ads/route.ts', 'utf8'),
];

test('create and edit ad screens use the same complete supported payment catalogue', () => {
  assert.match(catalog, /export const AD_PAYMENT_METHOD_GROUPS/);
  for (const group of ['bank', 'wallets', 'mobile', 'cash', 'giftcards']) {
    assert.match(catalog, new RegExp(group + ':'));
    assert.match(create, new RegExp('options: AD_PAYMENT_METHOD_GROUPS\\.' + group));
    assert.match(edit, new RegExp('options: AD_PAYMENT_METHOD_GROUPS\\.' + group));
  }
});

test('every payment method accepted by the API is exposed in a selectable UI category', () => {
  assert.match(catalog, /Object\\.values\\(AD_PAYMENT_METHOD_GROUPS\\)\\.flat\\(\\)/);
  for (const route of api) assert.match(route, /normalizeAdPaymentMethods/);
  assert.match(create, /payment_methods: selectedPaymentMethods/);
  assert.doesNotMatch(create, /\? selectedPaymentMethods\s*:\s*\['Bank Transfer'\]/);
});

test('payment method selection remains bounded to one through five listed methods', () => {
  assert.match(create, /selectedPaymentMethods\\.length > 5/);
  assert.match(catalog, /values\\.length > 5/);
});

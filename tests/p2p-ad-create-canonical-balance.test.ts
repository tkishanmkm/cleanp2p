import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('src/app/api/p2p/ads/route.ts', 'utf8');

test('P2P SELL ads fail closed before any inventory read or ad write', () => {
  const guard = source.indexOf("code: 'SELL_AD_INVENTORY_RESERVATION_UNVERIFIED'");
  const rpc = source.indexOf("rpc('create_buy_ad_atomic'");
  assert.ok(guard >= 0, 'SELL ads must return the stable reservation-unverified error');
  assert.ok(source.indexOf("if (adSide !== 'BUY')") < guard, 'guard must be inside the non-BUY branch');
  assert.ok(source.includes('{ status: 503 }'), 'SELL ad creation must return 503');
  assert.ok(rpc < 0 || guard < rpc, 'guard must run before atomic ad creation');
});

test('BUY ad path remains available through the canonical atomic ad RPC', () => {
  const guard = source.indexOf("code: 'SELL_AD_INVENTORY_RESERVATION_UNVERIFIED'");
  const rpc = source.indexOf("rpc('create_buy_ad_atomic'");
  assert.ok(guard >= 0 && rpc > guard, 'BUY path must continue to the canonical atomic ad RPC');
  assert.match(source, /p_payment_methods: paymentMethods/);
  assert.doesNotMatch(source, /\.from\('ads'\)\.insert\(/);
});

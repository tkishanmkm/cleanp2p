import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const api = readFileSync('src/app/api/p2p/market-prices/route.ts', 'utf8');
const create = readFileSync('src/app/(dashboard)/ads/create/page.tsx', 'utf8');
const edit = readFileSync('src/app/(dashboard)/ads/edit/[adId]/page.tsx', 'utf8');

test('market-price API marks malformed, future-dated, stale and invalid-price rows stale', () => {
  assert.match(api, /!hasValidTimestamp/);
  assert.match(api, /ageMs < -60_000/);
  assert.match(api, /ageMs > PRICE_FRESHNESS_TTL_MS/);
  assert.match(api, /!hasValidPrice/);
});

test('create-ad direct database fallback uses the actual market-price schema', () => {
  assert.match(create, /select\('price_in_fiat, updated_at'\)/);
  assert.match(create, /eq\('asset_symbol', crypto/);
  assert.match(create, /eq\('fiat_symbol', fiat/);
  assert.doesNotMatch(create, /select\('price'\)[\s\S]*?eq\('coin'/);
  assert.match(create, /ageMs <= 10 \* 60_000/);
});

test('create and edit forms do not use stale API quotes as reference prices', () => {
  for (const source of [create, edit]) {
    assert.match(source, /matched\.is_stale !== true/);
    assert.match(source, /ageSeconds <= 10 \* 60/);
  }
});

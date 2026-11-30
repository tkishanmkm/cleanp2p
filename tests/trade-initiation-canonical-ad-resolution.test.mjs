import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const create = readFileSync('src/app/api/trades/create/route.ts', 'utf8');
const initiate = readFileSync('src/app/api/trades/initiate/route.ts', 'utf8');

for (const [name, source] of [['trades/create', create], ['trades/initiate', initiate]]) {
  test(name + ' uses the canonical ads row for escrow initiation', () => {
    assert.match(source, /from\('ads'\)[\s\S]*?select\('\*'\)/);
    assert.match(source, /for \(const column of \['id', 'public_ad_id', 'public_id'\]/);
    assert.match(source, /from\('p2p_ads'\)\.select\('public_ad_id'\)/);
    assert.match(source, /\.eq\('public_ad_id', mirror\.public_ad_id\)/);
    assert.match(source, /const adIdentifier = String\(ad\.id \|\| ad\.public_ad_id/);
    assert.doesNotMatch(source, /from\('p2p_ads'\)\.select\('\*'\)/);
  });

  test(name + ' fails closed on canonical or mirror lookup errors', () => {
    assert.match(source, /ADVERTISEMENT_LOOKUP_UNAVAILABLE[\s\S]*?status: 503/);
    assert.match(source, /mirrorError[\s\S]*?ADVERTISEMENT_LOOKUP_UNAVAILABLE/);
  });
}

test('trade initiate validates the incoming ad identifier before database lookup', () => {
  assert.match(initiate, /const cleanAdId = typeof rawAdId === 'string'/);
  assert.match(initiate, /INVALID_ADVERTISEMENT_ID/);
});

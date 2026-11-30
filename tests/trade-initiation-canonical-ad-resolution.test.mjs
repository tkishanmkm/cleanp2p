import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const create = readFileSync('src/app/api/trades/create/route.ts', 'utf8');
const initiate = readFileSync('src/app/api/trades/initiate/route.ts', 'utf8');

for (const [name, source] of [['trades/create', create], ['trades/initiate', initiate]]) {
  test(name + ' resolves canonical ads before calling the escrow RPC', () => {
    assert.match(source, /from\('ads'\)[\s\S]*?public_ad_id\.eq/);
    assert.match(source, /public_id\.eq/);
    assert.doesNotMatch(source, /from\('p2p_ads'\)/);
    assert.match(source, /const adIdentifier = String\(ad\.id \|\| ad\.public_ad_id/);
  });

  test(name + ' fails closed when canonical ad lookup fails', () => {
    assert.match(source, /adLookupError[\s\S]*?ADVERTISEMENT_LOOKUP_UNAVAILABLE[\s\S]*?status: 503/);
  });
}

test('trade initiate route validates the incoming advertisement identifier before PostgREST filtering', () => {
  assert.match(initiate, /const cleanAdId = typeof rawAdId === 'string'/);
  assert.match(initiate, /INVALID_ADVERTISEMENT_ID/);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const createLegacy = read('src/app/api/ads/create/route.ts');
const createCanonical = read('src/app/api/p2p/ads/route.ts');
const detail = read('src/app/api/ads/[adId]/route.ts');
const toggle = read('src/app/api/ads/[adId]/toggle/route.ts');
const p2pDetail = read('src/app/api/p2p/ads/[id]/route.ts');

test('all ad create/update/status JSON entrypoints use streaming byte-bounded parsing', () => {
  assert.match(createLegacy, /readBoundedJsonObject\(req, 16 \* 1024\)/);
  assert.match(createCanonical, /readBoundedJsonObject\(request, 16 \* 1024\)/);
  assert.match(detail, /readBoundedJsonObject\(request, 4096\)/);
  assert.match(detail, /readBoundedJsonObject\(request, 16 \* 1024\)/);
  assert.match(toggle, /readBoundedJsonObject\(request, 4096\)/);
  assert.match(p2pDetail, /readBoundedJsonObject\(request, 16 \* 1024\)/);
  for (const route of [createLegacy, createCanonical, detail, toggle, p2pDetail]) {
    assert.doesNotMatch(route, /await (?:req|request)\.json\(\)/);
  }
});

test('legacy ad creation blocks all restricted account flags and unsupported assets', () => {
  for (const field of ['is_banned', 'is_restricted', 'is_suspended', 'is_on_hold', 'is_emergency_frozen', 'is_minor_restricted']) {
    assert.ok(createLegacy.includes('accountProfile.' + field), field);
  }
  assert.match(createLegacy, /VALID_SUPPORTED_ASSETS = \['USDT', 'BTC', 'ETH', 'LTC'\]/);
  assert.match(createLegacy, /SELL_AD_INVENTORY_RESERVATION_UNVERIFIED/);
  assert.match(createLegacy, /normalizeAdPaymentMethods/);
});

test('floating legacy ads derive their price from a fresh server market quote, never the caller price', () => {
  const floatBranch = createLegacy.indexOf('} else {', createLegacy.indexOf('if (isFixedPricing)'));
  const floatEnd = createLegacy.indexOf('// Persist BUY ads', floatBranch);
  const floating = createLegacy.slice(floatBranch, floatEnd);
  assert.match(floating, /from\('crypto_market_prices'\)/);
  assert.match(floating, /updated_at/);
  assert.match(floating, /marketAgeMs > 10 \* 60_000/);
  assert.match(floating, /priceValue = referencePrice \* \(1 \+ marginPct \/ 100\)/);
  assert.match(floating, /MARKET_PRICE_STALE/);
  assert.ok(floating.indexOf('referencePrice') < floating.indexOf('priceValue ='));
  assert.ok(floating.indexOf('priceValue =') < floating.lastIndexOf('cleanPayload.price = priceValue'));
});

test('fixed pricing compares only against fresh current reference and enforces -50%/+150%', () => {
  const fixedBranch = createLegacy.slice(
    createLegacy.indexOf('if (isFixedPricing)'),
    createLegacy.indexOf('} else {', createLegacy.indexOf('if (isFixedPricing)')),
  );
  assert.match(fixedBranch, /marketAgeMs > 10 \* 60_000/);
  assert.match(fixedBranch, /refPrice \* 0\.50/);
  assert.match(fixedBranch, /refPrice \* 2\.50/);
});

test('canonical and legacy status endpoints require owner or verified full admin and use atomic mirror RPCs', () => {
  assert.match(toggle, /verifyServerAdmin\(request\)/);
  assert.match(toggle, /supportAdmin !== true/);
  assert.match(toggle, /supportReadOnly !== true/);
  assert.match(toggle, /resolveBothTargetRows/);
  assert.match(toggle, /set_ad_status_atomic_authorized/);
  assert.match(detail, /setAdStatusAtomically/);
  assert.match(detail, /updateAdContentAtomically/);
  assert.match(detail, /Forbidden\. You do not have permission/);
  assert.match(p2pDetail, /String\(adOwnerId\) !== String\(user\.id\)/);
  assert.match(p2pDetail, /setAdStatusAtomically/);
});

test('SELL ads remain unavailable until per-ad inventory is reserved and recoverable', () => {
  for (const route of [createLegacy, createCanonical, toggle, p2pDetail]) {
    assert.match(route, /SELL_AD_INVENTORY_RESERVATION_UNVERIFIED/);
  }
});

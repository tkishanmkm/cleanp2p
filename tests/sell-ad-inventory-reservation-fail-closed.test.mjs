import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');
const createRoute = read('src/app/api/ads/create/route.ts');
const createPage = read('src/app/(dashboard)/ads/create/page.tsx');
const toggleRoute = read('src/app/api/ads/[adId]/toggle/route.ts');
const editRoute = read('src/app/api/ads/[adId]/route.ts');
const legacyCreateRoute = read('src/app/api/p2p/ads/route.ts');
const legacyUpdateRoute = read('src/app/api/p2p/ads/[id]/route.ts');
const escrowInterlockMigration = read('supabase/migrations/20261123155955_enforce_sell_ad_escrow_interlock.sql');
const statusMigration = read('supabase/migrations/20261108082000_atomic_ad_status_mirror_updates.sql');
const contentMigration = read('supabase/migrations/20261108135907_atomic_ad_content_mirror_updates.sql');

 test('canonical SELL creation fails closed before any wallet read or ad insert', () => {
  const guard = createRoute.indexOf("code: 'SELL_AD_INVENTORY_RESERVATION_UNVERIFIED'");
  const walletRead = createRoute.indexOf(".from('wallet_assets')");
  const adInsert = createRoute.indexOf(".rpc('create_buy_ad_atomic'");
  assert.ok(guard >= 0, 'SELL requests must fail closed with a stable error code');
  assert.ok(createRoute.includes('{ status: 503 }'), 'unverified inventory must return 503');
  assert.ok(walletRead === -1 || guard < walletRead, 'SELL must fail before any non-atomic wallet read');
  assert.ok(adInsert >= 0 && guard < adInsert, 'SELL must fail before the BUY-only atomic creation RPC');
});

test('SELL create option is disabled in the user interface with an explanation', () => {
  assert.doesNotMatch(createPage, /onClick=\{\(\) => setAdType\('sell'\)\}/);
  const sellButtonTitle = createPage.indexOf('title="SELL ads are temporarily unavailable');
  const sellButtonStart = createPage.lastIndexOf('<button', sellButtonTitle);
  const sellButtonEnd = createPage.indexOf('</button>', sellButtonTitle);
  assert.ok(sellButtonStart >= 0 && sellButtonTitle > sellButtonStart && sellButtonEnd > sellButtonTitle);
  assert.match(createPage.slice(sellButtonStart, sellButtonTitle), /disabled/);
  assert.match(createPage.slice(sellButtonStart, sellButtonEnd), /t\('adForm.sellAction'\)/);
  assert.match(createPage, /id="sell-ad-unavailable"[\s\S]{0,400}SELL advertisements are temporarily unavailable/);
});
test('legacy P2P SELL creation adapter also fails before writing marketplace rows', () => {
  const guard = legacyCreateRoute.indexOf("code: 'SELL_AD_INVENTORY_RESERVATION_UNVERIFIED'");
  const createRpc = legacyCreateRoute.indexOf("rpc('create_buy_ad_atomic'");
  assert.ok(guard >= 0, 'legacy create API must expose the stable SELL interlock');
  assert.ok(createRpc < 0 || guard < createRpc, 'legacy SELL requests must not reach the BUY RPC');
  assert.match(legacyCreateRoute, /if \(adSide !== 'BUY'\)[\s\S]{0,500}status: 503/);
});

test('both owner toggle APIs block SELL activation before the atomic status RPC', () => {
  const toggleGuard = toggleRoute.indexOf("if (isActive && existingDirection === 'SELL')");
  const toggleRpc = toggleRoute.indexOf("'set_ad_status_atomic_authorized'");
  assert.ok(toggleGuard >= 0 && toggleGuard < toggleRpc);
  assert.match(legacyUpdateRoute, /if \(isActive === true && existingDirection === 'SELL'\)/);
  assert.match(statusMigration, /IF v_p2p_direction = 'SELL' OR v_legacy_direction = 'SELL' THEN/);
});

test('both edit APIs and the database content RPC reject unreserved SELL ads', () => {
  assert.match(editRoute, /currentDirection === 'SELL' \|\| directionFromPayload === 'SELL'/);
  assert.match(legacyUpdateRoute, /existingDirection === 'SELL' && hasNonStatusEdits/);
  assert.match(contentMigration, /v_direction = 'SELL' OR v_p2p_direction = 'SELL' OR v_legacy_direction = 'SELL'/);
  assert.match(contentMigration, /SELL advertisements cannot be edited until atomic inventory reservation is enabled/);
});

test('canonical SECURITY DEFINER escrow RPC rejects direct authenticated SELL calls', () => {
  assert.match(escrowInterlockMigration, /SELL_AD_INVENTORY_RESERVATION_UNVERIFIED/);
  assert.match(escrowInterlockMigration, /SELL listings are disabled until their advertised crypto inventory is/);
  assert.match(escrowInterlockMigration, /IF v_ad_type = ''SELL'' THEN/);
  assert.match(escrowInterlockMigration, /IF v_ad_type IS DISTINCT FROM ''BUY'' THEN/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const actionRoute = readFileSync('src/app/api/trades/[tradeId]/actions/route.ts', 'utf8');
const releaseRoutes = [
  readFileSync('src/app/api/p2p/trade/release/route.ts', 'utf8'),
  readFileSync('src/app/api/p2p/trades/[tradeId]/release/route.ts', 'utf8'),
];

test('canonical participant escrow action denies status or active-dispute cases before settlement RPC', () => {
  const start = actionRoute.indexOf("if (action === 'RELEASE_ESCROW')");
  const end = actionRoute.indexOf("if (action === 'CANCEL_TRADE')", start);
  const block = actionRoute.slice(start, end);
  assert.match(block, /from\('disputes'\)/);
  assert.match(block, /disputeLookupError/);
  assert.match(block, /String\(dispute\.status \|\| ''\)\.toLowerCase\(\) === 'open'/);
  assert.match(block, /trade\?\.is_disputed === true/);
  assert.match(block, /TRADE_DISPUTE_REQUIRES_ADMIN_RESOLUTION/);
  assert.match(block, /status: 403/);
  assert.match(block, /if \(!isPaid\)/);
  assert.ok(block.indexOf('TRADE_DISPUTE_REQUIRES_ADMIN_RESOLUTION') < block.indexOf("adminClient.rpc('release_trade_escrow'"));
  assert.doesNotMatch(block, /if \(!isPaid && !isDisputed\)/);
});

test('both legacy participant release aliases fail closed when dispute state is present or unavailable', () => {
  for (const [index, route] of releaseRoutes.entries()) {
    assert.match(route, /from\('disputes'\)/);
    assert.match(route, /disputeLookupError/);
    assert.match(route, /String\(dispute\.status \|\| ''\)\.toLowerCase\(\) === 'open'/);
    assert.match(route, /trade\.is_disputed === true/);
    assert.match(route, /TRADE_DISPUTE_REQUIRES_ADMIN_RESOLUTION/);
    assert.match(route, /status: 403/);
    assert.match(route, /status: 503/);
    assert.match(route, /if \(!isPaid\)/);
    assert.ok(route.indexOf('TRADE_DISPUTE_REQUIRES_ADMIN_RESOLUTION') < route.indexOf("adminClient.rpc('release_trade_escrow'"), 'legacy participant release route ' + index);
  }
});

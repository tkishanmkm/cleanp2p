import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const notificationsRoute = readFileSync('src/app/api/notifications/route.ts', 'utf8');
const userSearchRoute = readFileSync('src/app/api/users/search/route.ts', 'utf8');
const auditLogsRoute = readFileSync('src/app/api/admin/audit-logs/route.ts', 'utf8');
const walletRoute = readFileSync('src/app/api/wallet/route.ts', 'utf8');
const updatePricesCronRoute = readFileSync('src/app/api/cron/update-prices/route.ts', 'utf8');
const depositSweepWorkerRoute = readFileSync('src/app/api/workers/deposit-sweep/route.ts', 'utf8');
const adsDetailRoute = readFileSync('src/app/api/ads/[adId]/route.ts', 'utf8');
const p2pAdsDetailRoute = readFileSync('src/app/api/p2p/ads/[id]/route.ts', 'utf8');

test('notifications route validates JSON/UUIDs and does not expose raw 500 error messages', () => {
  assert.match(notificationsRoute, /notificationIds\.length > 100/);
  assert.match(notificationsRoute, /All notificationIds must be valid UUIDs/);
  assert.doesNotMatch(notificationsRoute, /NextResponse\.json\(\{\s*error:\s*error\.message\s*\}/);
});

test('user search route does not expose raw 500 error messages', () => {
  assert.doesNotMatch(userSearchRoute, /NextResponse\.json\(\{\s*error:\s*err\.message/);
});

test('admin audit-logs route guards pagination NaN, validates admin_id UUID, and hides raw 500 errors', () => {
  assert.match(auditLogsRoute, /Number\.isFinite\(parsedPage\)/);
  assert.match(auditLogsRoute, /Number\.isFinite\(parsedLimit\)/);
  assert.match(auditLogsRoute, /Invalid admin_id filter/);
  assert.doesNotMatch(auditLogsRoute, /NextResponse\.json\(\{\s*error:\s*(?:queryErr|err)\.message/);
});

test('wallet, price-update cron, deposit-sweep worker, and ad detail routes do not expose raw 500 error messages', () => {
  assert.doesNotMatch(walletRoute, /error\.message/);
  assert.doesNotMatch(updatePricesCronRoute, /err\.message/);
  assert.doesNotMatch(depositSweepWorkerRoute, /err\.message/);
  assert.doesNotMatch(adsDetailRoute, /err\.message/);
  assert.doesNotMatch(p2pAdsDetailRoute, /err\.message/);
});

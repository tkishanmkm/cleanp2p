import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module from 'node:module';

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'server-only') return {};
  return origLoad.call(this, request, parent, isMain);
};

test('shared distributed API rate limit helper enforces IP + user bucket identification and wiring across critical routes', async () => {
  const { extractClientRateLimitIdentifier, enforceApiRateLimit } = await import(
    '../src/lib/security/api-rate-limit.ts'
  );

  const req = new Request('https://wayones.example/api/wallet/withdraw', {
    headers: {
      'x-forwarded-for': '203.0.113.10, 10.0.0.1',
    },
  });
  assert.equal(
    extractClientRateLimitIdentifier(req, '11111111-1111-4111-8111-111111111111'),
    'user:11111111-1111-4111-8111-111111111111:ip:203.0.113.10',
  );
  assert.equal(
    extractClientRateLimitIdentifier(req),
    'ip:203.0.113.10',
  );

  // In production mode with unavailable rate-limit DB, fail-closed critical routes must return 503
  const prevEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    const failClosedResp = await enforceApiRateLimit(req, {
      scope: 'wallet:withdraw',
      maxRequests: 15,
      windowSeconds: 300,
    });
    assert.ok(failClosedResp, 'Expected fail-closed response in production when DB client is unconfigured');
    assert.equal(failClosedResp.status, 503);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }

  const criticalRoutes = [
    'src/app/api/auth/forgot-password/route.ts',
    'src/app/api/auth/reset-password/route.ts',
    'src/app/api/auth/check-password/route.ts',
    'src/app/api/auth/validate-registration/route.ts',
    'src/app/api/wallets/provision-address/route.ts',
    'src/app/api/wallets/deposit-address/route.ts',
    'src/app/api/wallet/deposit-address/route.ts',
    'src/app/api/wallet/withdraw/route.ts',
    'src/app/api/withdraw/route.ts',
    'src/app/api/withdrawals/request/route.ts',
    'src/app/api/wallet/transfer/route.ts',
    'src/app/api/ads/create/route.ts',
    'src/app/api/trades/initiate/route.ts',
    'src/app/api/p2p/orders/create/route.ts',
    'src/app/api/trades/[tradeId]/actions/route.ts',
    'src/app/api/trades/[tradeId]/dispute/route.ts',
    'src/app/api/trade/report/route.ts',
    'src/app/api/upload/trade-media/route.ts',
    'src/app/api/trades/[tradeId]/files/upload/route.ts',
    'src/app/api/user/profile/avatar/route.ts',
    'src/app/api/admin/platform-controls/bulk/route.ts',
    'src/app/api/admin/platform-settings/route.ts',
    'src/app/api/admin/disputes/resolve/route.ts',
    'src/app/api/admin/users/[userId]/balance/route.ts',
    'src/app/api/webhooks/alchemy/route.ts',
    'src/app/api/webhooks/didit/route.ts',
    'src/app/api/p2p/assistant/route.ts',
    'src/app/api/user/check-username/route.ts',
    'src/app/api/users/search/route.ts',
    'src/app/api/p2p/market-prices/route.ts',
  ];

  for (const routePath of criticalRoutes) {
    const content = readFileSync(routePath, 'utf8');
    assert.match(content, /enforceApiRateLimit\(/, `${routePath} must invoke enforceApiRateLimit`);
  }

  // Verify raw error message leak fix in wallet/withdraw/route.ts
  const withdrawRoute = readFileSync('src/app/api/wallet/withdraw/route.ts', 'utf8');
  assert.doesNotMatch(withdrawRoute, /err\.message\s*\|\|\s*'Internal server error'/);
});

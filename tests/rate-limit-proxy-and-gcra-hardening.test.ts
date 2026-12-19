import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module from 'node:module';

const origLoad = Module._load;

type MockRpcHandler = (fnName: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
let activeMockRpc: MockRpcHandler | null = null;
const recordedRpcCalls: Array<{ fnName: string; args: Record<string, unknown> }> = [];

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  if (request === '@/lib/supabase/server') {
    return {
      createAdminClient: () => ({
        rpc: async (fnName: string, args: Record<string, unknown>) => {
          recordedRpcCalls.push({ fnName, args });
          if (activeMockRpc) return activeMockRpc(fnName, args);
          return { data: null, error: { code: 'MOCK_UNCONFIGURED', message: 'db offline' } };
        },
      }),
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

test('resolveVerifiedClientIp defeats spoofed X-Forwarded-For and enforces Cloudflare/Render provenance', async () => {
  const { resolveVerifiedClientIp, normalizeValidatedIp } = await import('../src/lib/security/client-ip.ts');

  assert.equal(normalizeValidatedIp('::ffff:198.51.100.42'), '198.51.100.42');
  assert.equal(normalizeValidatedIp('203.0.113.5:54321'), '203.0.113.5');
  assert.equal(normalizeValidatedIp('evil.attacker.example'), null);
  assert.equal(normalizeValidatedIp('198.51.100.1\r\nX-Injected: 1'), null);

  // Attacker prepends a spoofed public IP on the left; Render appends real peer IP (198.51.100.20) + internal proxy (10.0.0.5)
  const spoofedReq = new Request('https://wayones.example/api/wallet/withdraw', {
    headers: {
      'x-forwarded-for': '203.0.113.99, 198.51.100.20, 10.0.0.5',
    },
  });
  const resolved = resolveVerifiedClientIp(spoofedReq, { NODE_ENV: 'production' });
  assert.equal(resolved.ip, '198.51.100.20');
  assert.equal(resolved.provenance, 'trusted_xff_rightmost');

  // Unverified Cloudflare spoof attempt when not running on Render / CF opt-in disabled
  const directSpoofCf = new Request('https://wayones.example/api/wallet/withdraw', {
    headers: {
      'cf-connecting-ip': '203.0.113.77',
      'cf-ray': 'spoofed-ray',
      'x-forwarded-for': '198.51.100.33',
    },
  });
  assert.equal(resolveVerifiedClientIp(directSpoofCf, { NODE_ENV: 'production' }).ip, '198.51.100.33');

  // Genuine Render Cloudflare edge trusts cf-connecting-ip when cf-ray is present
  assert.equal(
    resolveVerifiedClientIp(directSpoofCf, { NODE_ENV: 'production', RENDER: 'true' }).ip,
    '203.0.113.77',
  );

  // Malformed rightmost proxy chain or private-only header in prod fails provenance cleanly
  const malformedReq = new Request('https://wayones.example/api/wallet/withdraw', {
    headers: { 'x-forwarded-for': '198.51.100.1, invalid-hop' },
  });
  const malformedRes = resolveVerifiedClientIp(malformedReq, { NODE_ENV: 'production' });
  assert.equal(malformedRes.ip, null);
  assert.equal(malformedRes.provenance, 'unverified');

  const internalOnlyProd = new Request('https://wayones.example/api/wallet/withdraw', {
    headers: { 'x-forwarded-for': '10.0.0.9' },
  });
  assert.equal(resolveVerifiedClientIp(internalOnlyProd, { NODE_ENV: 'production' }).provenance, 'unverified');
});

test('enforceApiRateLimit enforces separate account-wide and IP-wide budgets across rotating IPs and shared IPs', async () => {
  const { enforceApiRateLimit } = await import('../src/lib/security/api-rate-limit.ts');
  const { buildHashedRateLimitBucketKey } = await import('../src/lib/security/distributed-rate-limit.ts');

  const bucketCounts = new Map<string, number>();
  activeMockRpc = async (_fnName, args) => {
    const key = String(args.p_bucket_key);
    const max = Number(args.p_max_requests);
    const win = Number(args.p_window_seconds);
    const next = (bucketCounts.get(key) ?? 0) + 1;
    bucketCounts.set(key, next);
    if (next <= max) {
      return { data: { allowed: true, remaining: max - next, retry_after_seconds: 0 }, error: null };
    }
    return { data: { allowed: false, remaining: 0, retry_after_seconds: Math.min(42, win) }, error: null };
  };

  try {
    const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    // 1. Account-wide limit cannot be reset by rotating IPs (3 different IPs all hit same user:aaaa budget of 2)
    for (let i = 1; i <= 2; i += 1) {
      const req = new Request('https://wayones.example/api/wallet/withdraw', {
        headers: { 'x-forwarded-for': `198.51.100.${i}` },
      });
      const res = await enforceApiRateLimit(req, {
        scope: 'wallet:withdraw',
        userId,
        maxRequests: 2,
        windowSeconds: 300,
      });
      assert.equal(res, null);
    }
    const rotatedBypassReq = new Request('https://wayones.example/api/wallet/withdraw', {
      headers: { 'x-forwarded-for': '203.0.113.88' },
    });
    const blockedByAccount = await enforceApiRateLimit(rotatedBypassReq, {
      scope: 'wallet:withdraw',
      userId,
      maxRequests: 2,
      windowSeconds: 300,
    });
    assert.ok(blockedByAccount, 'Rotating IP must not reset account-wide quota');
    assert.equal(blockedByAccount.status, 429);
    assert.equal(blockedByAccount.headers.get('Retry-After'), '42');

    // 2. Multiple accounts behind ONE IP share the IP-wide cap
    bucketCounts.clear();
    const sharedIp = '192.0.2.55';
    for (let idx = 1; idx <= 3; idx += 1) {
      const req = new Request('https://wayones.example/api/p2p/trades/create', {
        headers: { 'x-forwarded-for': sharedIp },
      });
      const okRes = await enforceApiRateLimit(req, {
        scope: 'p2p:trades_create',
        userId: `00000000-0000-4000-8000-00000000000${idx}`,
        maxRequests: 2,
        ipMaxRequests: 3,
        windowSeconds: 60,
      });
      assert.equal(okRes, null);
    }
    const fourthAccountSameIp = new Request('https://wayones.example/api/p2p/trades/create', {
      headers: { 'x-forwarded-for': sharedIp },
    });
    const blockedBySharedIp = await enforceApiRateLimit(fourthAccountSameIp, {
      scope: 'p2p:trades_create',
      userId: '00000000-0000-4000-8000-000000000004',
      maxRequests: 2,
      ipMaxRequests: 3,
      windowSeconds: 60,
    });
    assert.ok(blockedBySharedIp, 'Multiple Sybil accounts behind one IP must share the IP bucket');
    assert.equal(blockedBySharedIp.status, 429);

    // 3. Bucket keys never contain clear-text IPs or user IDs
    const hashed = buildHashedRateLimitBucketKey('wallet:withdraw:ip', 'ip:203.0.113.88');
    assert.ok(!hashed.includes('203.0.113.88'));
    const hashedUser = buildHashedRateLimitBucketKey('wallet:withdraw:account', `user:${userId}`);
    assert.ok(!hashedUser.includes(userId));

    // 4. Outage resilience vs fail-closed check + recovery
    activeMockRpc = async () => ({ data: null, error: { code: '08006', message: 'connection failed' } });
    const prevEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const criticalDenied = await enforceApiRateLimit(rotatedBypassReq, {
        scope: 'wallet:withdraw',
        maxRequests: 15,
        windowSeconds: 300,
        failClosedInProduction: true,
      });
      assert.equal(criticalDenied?.status, 503);

      const publicResilient = await enforceApiRateLimit(rotatedBypassReq, {
        scope: 'public:market_prices',
        maxRequests: 120,
        windowSeconds: 60,
        failClosedInProduction: false,
      });
      assert.equal(publicResilient, null);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  } finally {
    activeMockRpc = null;
  }
});

test('all withdrawal, ad, trade, upload, username, and provisioning aliases unify on canonical rate-limit scopes', () => {
  const withdrawCanonical = readFileSync('src/app/api/wallet/withdraw/route.ts', 'utf8');
  const withdrawAlias1 = readFileSync('src/app/api/withdraw/route.ts', 'utf8');
  const withdrawAlias2 = readFileSync('src/app/api/withdrawals/request/route.ts', 'utf8');
  const withdrawalService = readFileSync('src/lib/services/withdrawalService.ts', 'utf8');

  for (const src of [withdrawCanonical, withdrawAlias1, withdrawAlias2]) {
    assert.match(src, /scope:\s*'wallet:withdraw'/);
  }
  assert.match(withdrawalService, /enforceAccountApiRateLimit\(\{[\s\S]*scope:\s*'wallet:withdraw'/);

  const canonicalGroups: Array<{ scope: string; files: string[] }> = [
    {
      scope: 'p2p:ads_create',
      files: ['src/app/api/ads/create/route.ts', 'src/app/api/p2p/ads/route.ts'],
    },
    {
      scope: 'p2p:ad_mutate',
      files: ['src/app/api/ads/[adId]/route.ts', 'src/app/api/p2p/ads/[id]/route.ts'],
    },
    {
      scope: 'p2p:trades_create',
      files: [
        'src/app/api/trades/create/route.ts',
        'src/app/api/trades/initiate/route.ts',
        'src/app/api/trades/route.ts',
        'src/app/api/p2p/orders/create/route.ts',
      ],
    },
    {
      scope: 'p2p:trade_actions',
      files: [
        'src/app/api/trades/[tradeId]/actions/route.ts',
        'src/app/api/p2p/trades/[tradeId]/release/route.ts',
        'src/app/api/p2p/trades/[tradeId]/pay/route.ts',
        'src/app/api/p2p/trades/[tradeId]/cancel/route.ts',
        'src/app/api/p2p/trade/release/route.ts',
        'src/app/api/p2p/trade/pay/route.ts',
        'src/app/api/p2p/trade/cancel/route.ts',
      ],
    },
    {
      scope: 'upload:trade_media',
      files: ['src/app/api/upload/trade-media/route.ts', 'src/app/api/trades/[tradeId]/files/upload/route.ts'],
    },
    {
      scope: 'user:username_update',
      files: ['src/app/api/user/username/route.ts', 'src/app/api/user/update-username/route.ts'],
    },
    {
      scope: 'wallet:provision_address',
      files: [
        'src/app/api/wallets/provision-address/route.ts',
        'src/app/api/wallets/deposit-address/route.ts',
        'src/app/api/internal/provision/route.ts',
      ],
    },
  ];

  for (const group of canonicalGroups) {
    for (const file of group.files) {
      const content = readFileSync(file, 'utf8');
      assert.ok(content.includes(`scope: '${group.scope}'`) || content.includes(`scope: "${group.scope}"`), `${file} must share canonical scope ${group.scope}`);
    }
  }
});

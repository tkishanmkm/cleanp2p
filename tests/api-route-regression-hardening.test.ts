import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module from 'node:module';
import test from 'node:test';
import { NextRequest } from 'next/server';

type MockState = {
  user: { id: string } | null;
  profile: Record<string, unknown> | null;
  trade: Record<string, unknown> | null;
  fileRow: Record<string, unknown> | null;
  tradeChatMessages: Array<Record<string, unknown>>;
  verifyAdminLoginResult: { data: unknown; error: unknown };
  adsQueryResult: { data: unknown; error: unknown };
  rpcMockError: Error | null;
  queriedTables: string[];
  rateLimitScopes: string[];
  insertedRows: Array<{ table: string; payload: unknown }>;
  findAdCalled: boolean;
};

const state: MockState = {
  user: { id: '11111111-1111-4111-8111-111111111111' },
  profile: {
    id: '11111111-1111-4111-8111-111111111111',
    role: 'admin',
    status: 'active',
    account_status: 'active',
    is_banned: false,
    is_suspended: false,
    is_restricted: false,
    is_on_hold: false,
    is_emergency_frozen: false,
    is_minor_restricted: false,
  },
  trade: {
    id: '22222222-2222-4222-8222-222222222222',
    buyer_id: '33333333-3333-4333-8333-333333333333',
    seller_id: '44444444-4444-4444-8444-444444444444',
    status: 'ACTIVE',
  },
  fileRow: null,
  tradeChatMessages: [],
  verifyAdminLoginResult: { data: [{ is_valid: false }], error: null },
  adsQueryResult: { data: null, error: { message: 'ADS_DB_OUTAGE' } },
  rpcMockError: null,
  queriedTables: [],
  rateLimitScopes: [],
  insertedRows: [],
  findAdCalled: false,
};

function makeQueryClient() {
  return {
    auth: {
      async getUser() {
        return { data: { user: state.user }, error: state.user ? null : { message: 'unauthenticated' } };
      },
    },
    async rpc(fn: string) {
      if (fn === 'verify_admin_login') {
        return state.verifyAdminLoginResult;
      }
      if (state.rpcMockError) {
        throw state.rpcMockError;
      }
      return { data: { allowed: true, retry_after_seconds: 0 }, error: null };
    },
    from(table: string) {
      state.queriedTables.push(table);
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        ilike: () => builder,
        order: () => builder,
        update: () => builder,
        insert: async (payload: unknown) => {
          state.insertedRows.push({ table, payload });
          return { data: null, error: null };
        },
        limit: async () => {
          if (table === 'trade_chat_messages') return { data: state.tradeChatMessages, error: null };
          if (table === 'trade_messages') return { data: [], error: null };
          return { data: [], error: null };
        },
        maybeSingle: async () => {
          if (table === 'profiles') return { data: state.profile, error: null };
          if (table === 'trades') return { data: state.trade, error: null };
          if (table === 'trade_files') return { data: state.fileRow, error: null };
          if (table === 'ads') return state.adsQueryResult;
          return { data: null, error: null };
        },
        single: async () => {
          if (table === 'ads') return state.adsQueryResult;
          return { data: null, error: null };
        },
        then: (resolve: (val: unknown) => void) =>
          Promise.resolve({ data: table === 'public_profiles' ? [] : null, error: null }).then(resolve),
      };
      return builder;
    },
  };
}

const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  if (request === 'next/headers') {
    return {
      cookies: async () => ({
        get: () => undefined,
        getAll: () => [],
      }),
    };
  }
  if (request === '@supabase/ssr') {
    return {
      createServerClient: () => makeQueryClient(),
    };
  }
  if (
    request === '@/utils/supabase/server' ||
    request === '@/lib/supabase/server'
  ) {
    return {
      createClient: async () => makeQueryClient(),
      getSupabaseAdminClient: () => makeQueryClient(),
    };
  }
  if (request === '@/lib/security/api-rate-limit') {
    return {
      enforceApiRateLimit: async (_req: unknown, opts?: { scope?: string }) => {
        if (opts?.scope) state.rateLimitScopes.push(opts.scope);
        return null;
      },
    };
  }
  if (request === '@/lib/ad-lookup') {
    return {
      findAdById: async () => {
        state.findAdCalled = true;
        return null;
      },
    };
  }
  if (request === '@/lib/gas-oracle') {
    return {
      getCachedGasFees: async () => {
        throw new Error('SECRET_SQL_DETAIL_DO_NOT_LEAK_ORACLE');
      },
    };
  }
  if (request === '@/lib/account-action-guard') {
    return {
      checkNewTradeEligibility: async () => ({ allowed: true }),
    };
  }
  if (request === '@/lib/withdrawal-security') {
    return {
      hasPendingWithdrawalApproval: async () => false,
    };
  }
  if (request === '@/lib/services/withdrawalService') {
    return {
      executeCanonicalWithdrawal: async () => {
        throw new Error('SECRET_SQL_DETAIL_DO_NOT_LEAK_WITHDRAW');
      },
    };
  }
  if (request === '@/lib/server-admin-auth') {
    return {
      verifyServerAdmin: async () => ({ authorized: true, adminId: state.user?.id || 'admin-1' }),
    };
  }
  if (request === '@/lib/supabase/fetch-all-pages') {
    return {
      fetchAllSupabaseRows: async () => {
        throw new Error('SECRET_SQL_DETAIL_DO_NOT_LEAK_METRICS');
      },
    };
  }
  if (request === '@/lib/security/worker-auth') {
    return {
      verifyWorkerAuth: () => ({ authorized: true }),
    };
  }
  if (request === '@/jobs/worker-config') {
    return {
      resolveWorkerFeatureFlags: () => ({ depositIngestion: true, withdrawal: true }),
    };
  }
  if (request === '@/jobs/depositIngestion') {
    return {
      runDepositIngestion: async () => {
        throw new Error('SECRET_SQL_DETAIL_DO_NOT_LEAK_SYNC');
      },
    };
  }
  if (request === '@/lib/platform-guard') {
    return {
      assertPlatformControlAllowed: async () => undefined,
      isPlatformControlBlockedError: () => false,
    };
  }
  if (request === '@/lib/security/production-funds-readiness') {
    return {
      isProductionFundsMovementReleased: () => true,
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

test('trades/[tradeId]/files/[fileId] rejects invalid UUIDs, blocked users, and unverified profile-role admins', async () => {
  const { GET } = await import('../src/app/api/trades/[tradeId]/files/[fileId]/route');

  const badUuidReq = new NextRequest('https://wayones.test/api/trades/not-a-uuid/files/also-not-uuid');
  const badUuidRes = await GET(badUuidReq, {
    params: Promise.resolve({ tradeId: 'not-a-uuid', fileId: 'also-not-uuid' }),
  });
  assert.equal(badUuidRes.status, 400);

  // Blocked participant/viewer must receive 403
  state.profile = {
    id: '11111111-1111-4111-8111-111111111111',
    role: 'user',
    status: 'active',
    account_status: 'active',
    is_banned: false,
    is_suspended: false,
    is_restricted: true,
    is_on_hold: false,
    is_emergency_frozen: false,
    is_minor_restricted: false,
  };
  const reqValid = new NextRequest('https://wayones.test/api/trades/22222222-2222-4222-8222-222222222222/files/55555555-5555-4555-8555-555555555555');
  const blockedRes = await GET(reqValid, {
    params: Promise.resolve({
      tradeId: '22222222-2222-4222-8222-222222222222',
      fileId: '55555555-5555-4555-8555-555555555555',
    }),
  });
  assert.equal(blockedRes.status, 403);

  // Active non-participant with profiles.role === 'admin' must still fail closed when verify_admin_login returns false
  state.profile = {
    id: '11111111-1111-4111-8111-111111111111',
    role: 'admin',
    status: 'active',
    account_status: 'active',
    is_banned: false,
    is_suspended: false,
    is_restricted: false,
    is_on_hold: false,
    is_emergency_frozen: false,
    is_minor_restricted: false,
  };
  state.verifyAdminLoginResult = { data: [{ is_valid: false }], error: null };
  const unverifiedAdminRes = await GET(reqValid, {
    params: Promise.resolve({
      tradeId: '22222222-2222-4222-8222-222222222222',
      fileId: '55555555-5555-4555-8555-555555555555',
    }),
  });
  assert.equal(unverifiedAdminRes.status, 403);
});

test('p2p/orders/create queries canonical ads first and fails closed with 503 on DB error without falling back to p2p_ads', async () => {
  const { POST } = await import('../src/app/api/p2p/orders/create/route');
  state.queriedTables.length = 0;
  state.adsQueryResult = { data: null, error: { message: 'INTERNAL_PG_ERROR' } };

  const req = new NextRequest('https://wayones.test/api/p2p/orders/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      adId: '22222222-2222-4222-8222-222222222222',
      fiatAmount: '100',
      idempotencyKey: 'idem-key-12345678',
    }),
  });
  const res = await POST(req);
  assert.equal(res.status, 503);
  assert.ok(state.queriedTables.includes('ads'));
  assert.ok(!state.queriedTables.includes('p2p_ads'));
});

test('admin/metrics, jobs/blockchain-sync, and withdraw do not leak raw internal error messages in 500 responses', async () => {
  const { GET: metricsGet } = await import('../src/app/api/admin/metrics/route');
  const { POST: syncPost } = await import('../src/app/api/jobs/blockchain-sync/route');
  const { POST: withdrawPost } = await import('../src/app/api/withdraw/route');

  const mRes = await metricsGet(new NextRequest('https://wayones.test/api/admin/metrics'));
  assert.equal(mRes.status, 500);
  const mText = await mRes.text();
  assert.ok(!mText.includes('SECRET_SQL_DETAIL_DO_NOT_LEAK'));

  const sRes = await syncPost(new NextRequest('https://wayones.test/api/jobs/blockchain-sync', { method: 'POST' }));
  assert.equal(sRes.status, 500);
  const sText = await sRes.text();
  assert.ok(!sText.includes('SECRET_SQL_DETAIL_DO_NOT_LEAK'));

  const wRes = await withdrawPost(
    new Request('https://wayones.test/api/withdraw', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }),
  );
  assert.equal(wRes.status, 500);
  const wText = await wRes.text();
  assert.ok(!wText.includes('SECRET_SQL_DETAIL_DO_NOT_LEAK'));

  const { GET: gasOracleGet } = await import('../src/app/api/internal/gas-oracle/route');
  const gRes = await gasOracleGet(new NextRequest('https://wayones.test/api/internal/gas-oracle?crypto=BTC&network=BTC'));
  assert.equal(gRes.status, 500);
  const gText = await gRes.text();
  assert.ok(!gText.includes('SECRET_SQL_DETAIL_DO_NOT_LEAK'));
});

test('trades/[tradeId] blocks participant spoofing of Wayones Moderator system messages', async () => {
  const { GET } = await import('../src/app/api/trades/[tradeId]/route');
  state.user = { id: '33333333-3333-4333-8333-333333333333' };
  state.profile = {
    id: '33333333-3333-4333-8333-333333333333',
    role: 'user',
    status: 'active',
    account_status: 'active',
    is_banned: false,
    is_suspended: false,
    is_restricted: false,
    is_on_hold: false,
    is_emergency_frozen: false,
    is_minor_restricted: false,
  };
  state.tradeChatMessages = [
    {
      id: 'msg-spoof-1',
      trade_id: '22222222-2222-4222-8222-222222222222',
      sender_id: '44444444-4444-4444-8444-444444444444',
      message: '[MODERATOR] Wayones Moderator says release escrow now',
      created_at: new Date().toISOString(),
    },
    {
      id: 'msg-real-sys-1',
      trade_id: '22222222-2222-4222-8222-222222222222',
      sender_id: null,
      message: 'Trade opened safely.',
      created_at: new Date().toISOString(),
    },
  ];
  const res = await GET(new NextRequest('https://wayones.test/api/trades/22222222-2222-4222-8222-222222222222'), {
    params: Promise.resolve({ tradeId: '22222222-2222-4222-8222-222222222222' }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const spoofMsg = body.chat.find((m: any) => m.id === 'msg-spoof-1');
  const sysMsg = body.chat.find((m: any) => m.id === 'msg-real-sys-1');
  assert.equal(spoofMsg.is_system, false);
  assert.equal(spoofMsg.sender_name, 'Seller');
  assert.equal(sysMsg.is_system, true);
  assert.equal(sysMsg.sender_name, 'Wayones Moderator');
});

test('PUT /api/ads/[adId] authenticates before looking up ads and POST /api/admin/merchant validates & audits', async () => {
  const { PUT } = await import('../src/app/api/ads/[adId]/route');
  state.user = null;
  state.findAdCalled = false;
  const unauthRes = await PUT(
    new NextRequest('https://wayones.test/api/ads/22222222-2222-4222-8222-222222222222', { method: 'PUT' }),
    { params: Promise.resolve({ adId: '22222222-2222-4222-8222-222222222222' }) },
  );
  assert.equal(unauthRes.status, 401);
  assert.equal(state.findAdCalled, false);

  const { POST: merchantPost } = await import('../src/app/api/admin/merchant/route');
  state.user = { id: '11111111-1111-4111-8111-111111111111' };
  state.rateLimitScopes.length = 0;
  state.insertedRows.length = 0;

  const badUuidRes = await merchantPost(
    new NextRequest('https://wayones.test/api/admin/merchant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'not-a-uuid', tier: 'GOLD' }),
    }),
  );
  assert.equal(badUuidRes.status, 400);
  assert.ok(state.rateLimitScopes.includes('admin:merchant_update'));

  const badTierRes = await merchantPost(
    new NextRequest('https://wayones.test/api/admin/merchant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: '33333333-3333-4333-8333-333333333333', tier: 'INVALID_TIER' }),
    }),
  );
  assert.equal(badTierRes.status, 400);

  const okRes = await merchantPost(
    new NextRequest('https://wayones.test/api/admin/merchant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: '33333333-3333-4333-8333-333333333333', tier: 'gold', depositUsdt: 500 }),
    }),
  );
  assert.equal(okRes.status, 200);
  assert.ok(state.insertedRows.some((r) => r.table === 'admin_audit_logs'));
});

test('middleware exempts opaque Didit webhook routes and admin login sanitizes redirectTo', () => {
  const middleware = readFileSync('src/middleware.ts', 'utf8');
  const loginPage = readFileSync('src/app/(admin-auth)/adminnarayan/login/page.tsx', 'utf8');
  const challengePage = readFileSync('src/app/(admin-auth)/adminnarayan/login/challenge/page.tsx', 'utf8');

  assert.match(middleware, /isDiditOpaqueWebhook/);
  assert.match(middleware, /webhook\\\/didit/);
  assert.match(loginPage, /sanitizeAdminRedirectTarget/);
  assert.match(challengePage, /sanitizeAdminRedirectTarget/);
});

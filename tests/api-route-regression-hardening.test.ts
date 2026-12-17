import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import { NextRequest } from 'next/server';

type MockState = {
  user: { id: string } | null;
  profile: Record<string, unknown> | null;
  trade: Record<string, unknown> | null;
  fileRow: Record<string, unknown> | null;
  verifyAdminLoginResult: { data: unknown; error: unknown };
  adsQueryResult: { data: unknown; error: unknown };
  rpcMockError: Error | null;
  queriedTables: string[];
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
  },
  fileRow: null,
  verifyAdminLoginResult: { data: [{ is_valid: false }], error: null },
  adsQueryResult: { data: null, error: { message: 'ADS_DB_OUTAGE' } },
  rpcMockError: null,
  queriedTables: [],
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
        ilike: () => builder,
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
      enforceApiRateLimit: async () => null,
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
});

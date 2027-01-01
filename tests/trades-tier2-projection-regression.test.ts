import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { isTier2User } from '../src/lib/kyc';

const BUYER_ID = '11111111-1111-4111-8111-111111111111';
const SELLER_ID = '22222222-2222-4222-8222-222222222222';
const AD_UUID = '33333333-3333-4333-8333-333333333333';
const TRADE_UUID = '44444444-4444-4444-8444-444444444444';

let mockBuyerProfileRow: Record<string, any> = {};
let lastProfileSelectCols = '';

function makeSupabaseClient() {
  const adRow = {
    id: AD_UUID,
    public_ad_id: 'ADTEST123456',
    user_id: SELLER_ID,
    type: 'SELL',
    trade_type: 'SELL',
    crypto: 'USDT',
    asset: 'USDT',
    fiat: 'USD',
    fiat_currency: 'USD',
    price: 1,
    fixed_rate: 1,
    min_amount: 10,
    max_amount: 500,
    min_limit: 10,
    max_limit: 500,
    payment_methods: ['Bank Transfer'],
    require_full_name_verified: false,
    require_verified_users: true,
    active: true,
    is_active: true,
    status: 'ACTIVE',
  };

  return {
    auth: {
      async getUser() {
        return {
          data: {
            user: {
              id: BUYER_ID,
              email: 'buyer@example.com',
              user_metadata: {},
            },
          },
          error: null,
        };
      },
    },
    async rpc(fn: string) {
      if (fn === 'consume_distributed_rate_limit') {
        return { data: { allowed: true, remaining: 19, retry_after_seconds: 0 }, error: null };
      }
      if (fn === 'get_user_p2p_trade_capacity') {
        return {
          data: {
            active_count: 0,
            max_active_trades: 3,
            remaining_slots: 3,
            capacity_reached: false,
            active_trade_ids: [],
          },
          error: null,
        };
      }
      if (fn === 'initiate_trade_with_escrow') {
        return {
          data: {
            success: true,
            trade_id: TRADE_UUID,
            public_id: 'TRD-TEST-001',
            buyer_id: BUYER_ID,
            seller_id: SELLER_ID,
            crypto_amount: 50,
            fiat_amount: 50,
            asset: 'USDT',
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    from(table: string) {
      const filters: Record<string, any> = {};
      const query: any = {
        select(cols: string) {
          if (table === 'profiles') lastProfileSelectCols = cols;
          return query;
        },
        eq(col: string, val: any) { filters[col] = val; return query; },
        or() { return query; },
        order() { return query; },
        limit() { return query; },
        insert() { return Promise.resolve({ data: null, error: null }); },
        upsert() { return Promise.resolve({ data: null, error: null }); },
        maybeSingle() {
          if (table === 'ads') {
            return Promise.resolve({ data: adRow, error: null });
          }
          if (table === 'profiles') {
            if (lastProfileSelectCols.includes('is_banned')) {
              return Promise.resolve({
                data: {
                  id: BUYER_ID,
                  is_banned: false,
                  is_restricted: false,
                  is_suspended: false,
                  is_minor_restricted: false,
                  is_emergency_frozen: false,
                  status: 'active',
                  account_status: 'ACTIVE',
                },
                error: null,
              });
            }
            const projected = Object.fromEntries(
              lastProfileSelectCols
                .split(',')
                .map((c) => c.trim())
                .filter(Boolean)
                .map((c) => [c, mockBuyerProfileRow[c]]),
            );
            return Promise.resolve({ data: projected, error: null });
          }
          if (table === 'trades') {
            return Promise.resolve({ data: null, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        },
        then(resolve: any) {
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return query;
    },
  };
}

const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  if (request === '@/utils/supabase/server' || request === '@/lib/supabase/server') {
    return {
      createClient: async () => makeSupabaseClient(),
      getSupabaseAdminClient: () => makeSupabaseClient(),
    };
  }
  if (request === '@/lib/supabaseAdmin') {
    return { getAuthoritativeAdminClient: () => makeSupabaseClient() };
  }
  if (request === '@supabase/ssr') {
    return { createServerClient: () => makeSupabaseClient() };
  }
  if (request === '@/lib/platform-guard') {
    return { assertPlatformControlAllowed: async () => undefined };
  }
  if (request === '@/lib/withdrawal-security') {
    return { hasPendingWithdrawalApproval: async () => false };
  }
  if (request === '@/lib/ad-owner-availability') {
    return { checkAdOwnerAvailability: async () => null };
  }
  if (request === '@/lib/email/tradeEmailService') {
    return { sendNewTradeNotificationEmail: async () => undefined };
  }
  if (request === '@/lib/security/api-rate-limit') {
    return { enforceApiRateLimit: async () => null };
  }
  return origLoad.call(this, request, parent, isMain);
};

test('isTier2User projection contract: shared privileged buyer lookup selects kyc_status, is_verified, id_verified', () => {
  const src = readFileSync('src/lib/p2p-ad-buyer-eligibility.ts', 'utf8');
  const match = src.match(/\.from\('profiles'\)[\s\S]{0,200}?\.select\('([^']+)'\)/);
  assert.ok(match, 'shared P2P buyer eligibility helper must query profiles');
  const cols = match[1].split(',').map((s) => s.trim());
  assert.ok(cols.includes('kyc_status'), 'buyer lookup must select kyc_status');
  assert.ok(cols.includes('is_verified'), 'buyer lookup must select is_verified');
  assert.ok(cols.includes('id_verified'), 'buyer lookup must select id_verified');

  for (const route of ['src/app/api/trades/create/route.ts', 'src/app/api/p2p/orders/create/route.ts']) {
    const routeSource = readFileSync(route, 'utf8');
    assert.ok(routeSource.includes('checkP2PAdBuyerEligibility'), `${route} must use shared buyer eligibility enforcement`);
  }

  assert.equal(isTier2User({ kyc_status: 'approved', is_verified: true, id_verified: true }), true);
  assert.equal(isTier2User({ kyc_status: 'approved' }), false);
});

test('POST /api/trades/create allows a verified Tier-2 buyer on a require_verified_users=true ad', async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-test-key';
  mockBuyerProfileRow = {
    full_name: 'Asha Sharma',
    display_name: 'Asha',
    kyc_status: 'approved',
    is_verified: true,
    id_verified: true,
  };

  const { POST } = await import('../src/app/api/trades/create/route');
  const req = new NextRequest('https://wayones.example/api/trades/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ad_id: AD_UUID,
      crypto_amount: '50',
      fiat_amount: '50',
      payment_method: 'Bank Transfer',
      idempotency_key: 'idem_tier2_trades_create_001',
    }),
  });
  const res = await POST(req);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.success, true);

  // Tier-1 user without verified flags must still be rejected 403
  mockBuyerProfileRow = {
    full_name: 'Tier1 User',
    display_name: 'Tier1',
    kyc_status: 'not_started',
    is_verified: false,
    id_verified: false,
  };
  const blockedRes = await POST(new NextRequest('https://wayones.example/api/trades/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ad_id: AD_UUID,
      crypto_amount: '50',
      fiat_amount: '50',
      payment_method: 'Bank Transfer',
      idempotency_key: 'idem_tier1_trades_create_002',
    }),
  }));
  assert.equal(blockedRes.status, 403);
});

test('POST /api/p2p/orders/create allows a verified Tier-2 buyer on a require_verified_users=true ad', async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-test-key';
  mockBuyerProfileRow = {
    full_name: 'Asha Sharma',
    display_name: 'Asha',
    kyc_status: 'approved',
    is_verified: true,
    id_verified: true,
  };

  const { POST } = await import('../src/app/api/p2p/orders/create/route');
  const res = await POST(new NextRequest('https://wayones.example/api/p2p/orders/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      adId: AD_UUID,
      cryptoAmount: '50',
      fiatAmount: '50',
      paymentMethod: 'Bank Transfer',
      idempotencyKey: 'idem_tier2_orders_create_001',
    }),
  }));
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.success, true);

  mockBuyerProfileRow = {
    full_name: 'Tier1 User',
    display_name: 'Tier1',
    kyc_status: 'not_started',
    is_verified: false,
    id_verified: false,
  };
  const blockedRes = await POST(new NextRequest('https://wayones.example/api/p2p/orders/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      adId: AD_UUID,
      cryptoAmount: '50',
      fiatAmount: '50',
      paymentMethod: 'Bank Transfer',
      idempotencyKey: 'idem_tier1_orders_create_002',
    }),
  }));
  assert.equal(blockedRes.status, 403);
});

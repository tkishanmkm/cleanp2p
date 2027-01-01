import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';

const origLoad = Module._load;

let mockUser: { id: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> } | null = null;
let mockProfile: Record<string, unknown> | null = null;
let mockRpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
let mockRateLimitDenied = false;

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  if (request === '@/lib/supabase/server' || request === '@/utils/supabase/server') {
    return {
      createClient: async () => ({
        auth: {
          getUser: async () => ({ data: { user: mockUser }, error: mockUser ? null : { message: 'unauth' } }),
        },
      }),
      createAdminClient: () => getAdminMock(),
      getSupabaseAdminClient: () => getAdminMock(),
    };
  }
  if (request === '@/lib/platform-guard') {
    return { assertPlatformControlAllowed: async () => undefined };
  }
  if (request === '@/lib/withdrawal-security') {
    return { checkPasswordChangeHold: async () => ({ isAvailable: true, isHeld: false, remainingHours: 0 }) };
  }
  if (request === '@/lib/security/api-rate-limit') {
    return {
      enforceApiRateLimit: async () => null,
      enforceAccountApiRateLimit: async () =>
        mockRateLimitDenied
          ? {
              status: 429,
              headers: new Headers({ 'Retry-After': '120' }),
            }
          : null,
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

function getAdminMock() {
  return {
    auth: {
      getUser: async () => ({ data: { user: mockUser }, error: mockUser ? null : { message: 'invalid' } }),
    },
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table === 'platform_settings') {
              return { data: { global_kill_switch_active: false, withdrawals_enabled: true }, error: null };
            }
            if (table === 'profiles') {
              return { data: mockProfile, error: null };
            }
            return { data: null, error: null };
          },
        }),
      }),
    }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      mockRpcCalls.push({ fn, args });
      return { data: null, error: { message: 'should_not_execute_rpc' } };
    },
  };
}

test('AI-assisted credential takeover & financial bypass matrix fails closed across gates', async () => {
  const { executeCanonicalWithdrawal } = await import('../src/lib/services/withdrawalService.ts');

  const prevNodeEnv = process.env.NODE_ENV;
  const prevEnableWithdrawals = process.env.ENABLE_WITHDRAWALS;
  try {
    // 1. In production mode, stolen valid credential CANNOT bypass source-controlled release gate
    process.env.NODE_ENV = 'production';
    process.env.ENABLE_WITHDRAWALS = 'true';
    mockUser = { id: '11111111-1111-4111-8111-111111111111' };
    mockRpcCalls = [];

    const lockedProd = await executeCanonicalWithdrawal({
      asset: 'USDT',
      network: 'ERC20',
      amount: '50',
      destinationAddress: '0x000000000000000000000000000000000000dead',
      idempotencyKey: 'takeover-attempt-0001',
    });
    assert.equal(lockedProd.success, false);
    assert.equal(lockedProd.statusCode, 503);
    assert.equal(lockedProd.status, 'PRODUCTION_FINANCIAL_RELEASE_BLOCKED');
    assert.equal(mockRpcCalls.length, 0);

    // 2. Even in non-production rehearsal mode, stolen valid token on banned/frozen/KYC-unverified account fails closed
    process.env.NODE_ENV = 'test';
    mockRateLimitDenied = false;
    mockProfile = {
      id: mockUser.id,
      is_verified: true,
      kyc_status: 'verified',
      id_verified: true,
      is_banned: true,
      is_restricted: false,
      is_suspended: false,
      is_on_hold: false,
      is_withdrawal_locked: false,
      is_emergency_frozen: false,
      is_minor_restricted: false,
      withdrawals_disabled: false,
      account_status: 'ACTIVE',
      status: 'active',
    };
    const bannedUserResp = await executeCanonicalWithdrawal({
      asset: 'USDT',
      network: 'ERC20',
      amount: '50',
      destinationAddress: '0x000000000000000000000000000000000000dead',
      idempotencyKey: 'takeover-attempt-0002',
    });
    assert.equal(bannedUserResp.success, false);
    assert.equal(bannedUserResp.status, 'ACCOUNT_RESTRICTED');
    assert.equal(bannedUserResp.statusCode, 403);
    assert.equal(mockRpcCalls.length, 0);

    // 3. Automated bot burst across rotating proxies hits account-wide limiter inside canonical withdrawal service
    mockRateLimitDenied = true;
    const rateLimitedResp = await executeCanonicalWithdrawal({
      asset: 'USDT',
      network: 'ERC20',
      amount: '50',
      destinationAddress: '0x000000000000000000000000000000000000dead',
      idempotencyKey: 'takeover-attempt-0003',
    });
    assert.equal(rateLimitedResp.success, false);
    assert.equal(rateLimitedResp.statusCode, 429);
    assert.equal(rateLimitedResp.retryAfterSeconds, 120);
    assert.equal(mockRpcCalls.length, 0);

    // 4. Coerced scientific notation or negative amounts fail before auth/reservation
    mockRateLimitDenied = false;
    for (const badAmount of ['1e2', '-10', 'NaN', '0']) {
      const badAmtResp = await executeCanonicalWithdrawal({
        asset: 'USDT',
        network: 'ERC20',
        amount: badAmount,
        destinationAddress: '0x000000000000000000000000000000000000dead',
        idempotencyKey: 'takeover-attempt-0004',
      });
      assert.equal(badAmtResp.success, false);
      assert.equal(badAmtResp.status, 'INVALID_AMOUNT');
      assert.equal(badAmtResp.statusCode, 400);
    }
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    process.env.ENABLE_WITHDRAWALS = prevEnableWithdrawals;
    mockUser = null;
    mockProfile = null;
    mockRateLimitDenied = false;
  }
});

test('Compromised worker / forged webhook / privilege-escalation boundaries fail closed', async () => {
  const { POST: diditWebhookPost } = await import('../src/app/api/webhooks/didit/route.ts');

  const prevSecret = process.env.DIDIT_WEBHOOK_SECRET;
  try {
    // 1. Unconfigured webhook secret must fail closed
    delete process.env.DIDIT_WEBHOOK_SECRET;
    const makeReq = () =>
      new Request('https://wayones.example/api/webhooks/didit', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': '00'.repeat(32),
          'x-timestamp': String(Math.floor(Date.now() / 1000)),
        },
        body: JSON.stringify({
          session_id: 'forged-session',
          status: 'Approved',
          vendor_data: '11111111-1111-4111-8111-111111111111',
        }),
      });

    const unconfigResp = await diditWebhookPost(makeReq() as any);
    assert.ok([500, 503].includes(unconfigResp.status), `Expected 500/503 fail-closed when secret unconfigured, got ${unconfigResp.status}`);

    // 2. Configured secret + forged HMAC signature must fail closed (401/403)
    process.env.DIDIT_WEBHOOK_SECRET = 'd'.repeat(64);
    const forgedResp = await diditWebhookPost(makeReq() as any);
    assert.ok([401, 403].includes(forgedResp.status), `Expected 401/403 for forged webhook signature, got ${forgedResp.status}`);
  } finally {
    if (prevSecret === undefined) delete process.env.DIDIT_WEBHOOK_SECRET;
    else process.env.DIDIT_WEBHOOK_SECRET = prevSecret;
  }
});

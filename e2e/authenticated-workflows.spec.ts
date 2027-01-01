import { test, expect } from '@playwright/test';
import http from 'node:http';

const DEMO_USER_ID = '00000000-0000-0000-0000-000000000101';
const DEMO_USER = {
  id: DEMO_USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: 'demo-user@wayones.test',
  email_confirmed_at: '2026-01-01T00:00:00.000Z',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: { username: 'demo_trader', full_name: 'Demo Trader' },
  created_at: '2026-01-01T00:00:00.000Z',
};

const DEMO_PROFILE = {
  id: DEMO_USER_ID,
  username: 'demo_trader',
  display_name: 'Demo Trader',
  full_name: 'Demo Trader',
  email: 'demo-user@wayones.test',
  role: 'user',
  is_admin: false,
  is_admin_account: false,
  status: 'active',
  account_status: 'ACTIVE',
  is_banned: false,
  is_suspended: false,
  is_restricted: false,
  is_on_hold: false,
  is_emergency_frozen: false,
  is_minor_restricted: false,
  onboarding_completed: true,
  dob: '1990-01-01',
  date_of_birth: '1990-01-01',
  security_question: 'First pet name?',
  terms_accepted_at: '2026-09-09T00:00:00.000Z',
  terms_accepted_version: '2026-09-09',
  privacy_policy_accepted_at: '2026-09-09T00:00:00.000Z',
  privacy_policy_accepted_version: '2026-09-09',
  kyc_status: 'verified',
  is_verified: true,
  id_verified: true,
  is_2fa_enabled: false,
  is_mfa_enabled: false,
  two_factor_enabled: false,
  preferred_currency: 'USD',
  country: 'US',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};

let mockServer: http.Server | null = null;

function startMockSupabaseServer(): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1:54321');
      const accept = req.headers.accept || '';
      const wantsSingle = accept.includes('application/vnd.pgrst.object+json');
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');

      if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        res.end();
        return;
      }

      if (url.pathname === '/auth/v1/user') {
        const authHdr = String(req.headers.authorization || '');
        if (!authHdr.startsWith('Bearer mock-access-token')) {
          res.statusCode = 401;
          res.end(JSON.stringify({ message: 'Unauthorized' }));
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify(DEMO_USER));
        return;
      }

      if (url.pathname.startsWith('/rest/v1/rpc/')) {
        const rpcName = url.pathname.replace('/rest/v1/rpc/', '');
        if (rpcName === 'get_public_platform_control_flags') {
          res.statusCode = 200;
          res.end(
            JSON.stringify([
              { key: 'emergency_mode', value: false },
              { key: 'maintenance_mode', value: false },
              { key: 'prevent_user_login', value: false },
            ])
          );
          return;
        }
        if (rpcName === 'enforce_and_list_device_sessions') {
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              sessions: [
                {
                  id: '00000000-0000-0000-0000-000000000201',
                  user_id: DEMO_USER_ID,
                  user_agent: 'Playwright',
                  device_id: 'playwright-device',
                  is_active: true,
                  last_seen_at: new Date().toISOString(),
                  expires_at: new Date(Date.now() + 86400000).toISOString(),
                },
              ],
            })
          );
          return;
        }
        if (rpcName === 'is_admin' || rpcName === 'check_is_admin') {
          res.statusCode = 200;
          res.end(JSON.stringify(false));
          return;
        }
        if (rpcName === 'verify_admin_login') {
          res.statusCode = 200;
          res.end(JSON.stringify([{ is_valid: false, role_val: 'user', suspended_val: false, error_msg: 'Not an admin' }]));
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify(wantsSingle ? {} : []));
        return;
      }

      if (url.pathname === '/rest/v1/profiles') {
        res.statusCode = 200;
        res.end(JSON.stringify(wantsSingle ? DEMO_PROFILE : [DEMO_PROFILE]));
        return;
      }

      if (url.pathname === '/rest/v1/system_settings') {
        const settings = [
          { key: 'emergency_mode', value: false },
          { key: 'maintenance_mode', value: false },
          { key: 'prevent_user_login', value: false },
          { key: 'prevent_new_trades', value: false },
        ];
        res.statusCode = 200;
        res.end(JSON.stringify(wantsSingle ? settings[0] : settings));
        return;
      }

      if (url.pathname === '/rest/v1/wallet_assets') {
        const assets = [
          { id: 'wa-1', user_id: DEMO_USER_ID, asset_symbol: 'USDT', balance: 100, in_escrow: 0, in_withdrawal: 0 },
          { id: 'wa-2', user_id: DEMO_USER_ID, asset_symbol: 'BTC', balance: 0.05, in_escrow: 0, in_withdrawal: 0 },
        ];
        res.statusCode = 200;
        res.end(JSON.stringify(wantsSingle ? assets[0] : assets));
        return;
      }

      if (url.pathname === '/rest/v1/crypto_market_prices') {
        const prices = [
          { asset_symbol: 'BTC', fiat_symbol: 'USD', price_in_fiat: 95000, updated_at: new Date().toISOString() },
          { asset_symbol: 'ETH', fiat_symbol: 'USD', price_in_fiat: 3500, updated_at: new Date().toISOString() },
          { asset_symbol: 'LTC', fiat_symbol: 'USD', price_in_fiat: 110, updated_at: new Date().toISOString() },
          { asset_symbol: 'USDT', fiat_symbol: 'USD', price_in_fiat: 1.0, updated_at: new Date().toISOString() },
        ];
        res.statusCode = 200;
        res.end(JSON.stringify(wantsSingle ? prices[0] : prices));
        return;
      }

      res.statusCode = 200;
      res.end(JSON.stringify(wantsSingle ? null : []));
    });

    server.on('error', reject);
    server.listen(54321, '127.0.0.1', () => {
      mockServer = server;
      resolve();
    });
  });
}

test.describe('Authenticated customer UI workflows and admin boundaries (mocked local Supabase)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    await startMockSupabaseServer();
  });

  test.afterAll(async () => {
    if (mockServer) {
      await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
      mockServer = null;
    }
  });

  test.beforeEach(async ({ context }) => {
    const sessionPayload = {
      access_token: 'mock-access-token',
      refresh_token: 'mock-refresh-token',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      token_type: 'bearer',
      user: DEMO_USER,
    };
    const encoded = 'base64-' + Buffer.from(JSON.stringify(sessionPayload), 'utf8').toString('base64url');
    await context.addCookies([
      {
        name: 'sb-127-auth-token',
        value: encoded,
        domain: '127.0.0.1',
        path: '/',
        httpOnly: false,
        sameSite: 'Lax',
      },
    ]);
  });

  const AUTH_ROUTES = [
    '/dashboard',
    '/wallets',
    '/transfer',
    '/buy',
    '/sell',
    '/ads/create',
    '/trades',
    '/support',
    '/profile',
    '/settings',
    '/notifications',
    '/settings/identity',
  ];

  test('authenticated customer routes render without 500 errors or uncaught page errors', async ({ page }) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    for (const route of AUTH_ROUTES) {
      const response = await page.goto(route, { waitUntil: 'domcontentloaded' });
      expect(response, `No response for ${route}`).not.toBeNull();
      expect(response!.status(), `Unexpected 5xx on ${route}`).toBeLessThan(500);
      await expect(page.locator('body')).toBeVisible();
    }

    expect(pageErrors, `Uncaught page errors: ${pageErrors.join('; ')}`).toEqual([]);
  });

  test('authenticated wallet, marketplace, and settings pages fit mobile, tablet, and desktop viewports', async ({ page }) => {
    test.setTimeout(90_000);
    const viewports = [
      { name: 'mobile', width: 375, height: 812 },
      { name: 'tablet', width: 768, height: 1024 },
      { name: 'desktop', width: 1280, height: 800 },
    ];

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const route of ['/dashboard', '/wallets', '/buy', '/settings']) {
        await page.goto(route, { waitUntil: 'domcontentloaded' });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `Horizontal overflow on ${route} (${vp.name})`).toBeLessThanOrEqual(2);
      }
    }
  });

  test('non-admin authenticated user cannot access admin dashboard or privileged admin APIs', async ({ page, request }) => {
    const res = await page.goto('/adminnarayan/dashboard', { waitUntil: 'domcontentloaded' });
    expect(res).not.toBeNull();
    expect(res!.status()).toBeLessThan(500);
    expect(page.url()).not.toContain('/adminnarayan/dashboard');

    const supportAdminsApi = await request.get('/api/admin/support-admins');
    expect([401, 403]).toContain(supportAdminsApi.status());

    const disputeResolveApi = await request.post('/api/admin/disputes/resolve', {
      data: { tradeId: '00000000-0000-0000-0000-000000000001', resolution: 'release' },
    });
    expect([401, 403, 503]).toContain(disputeResolveApi.status());
  });
});

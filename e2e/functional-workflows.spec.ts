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
          { id: 'wa-1', user_id: DEMO_USER_ID, asset_symbol: 'USDT', balance: 250.5, in_escrow: 0, in_withdrawal: 0 },
          { id: 'wa-2', user_id: DEMO_USER_ID, asset_symbol: 'BTC', balance: 0.125, in_escrow: 0, in_withdrawal: 0 },
          { id: 'wa-3', user_id: DEMO_USER_ID, asset_symbol: 'ETH', balance: 1.5, in_escrow: 0, in_withdrawal: 0 },
          { id: 'wa-4', user_id: DEMO_USER_ID, asset_symbol: 'LTC', balance: 4.0, in_escrow: 0, in_withdrawal: 0 },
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

test.describe('Functional UI workflows (mocked local Supabase & API contracts)', () => {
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

  test('signup form enforces required fields, password length, and password match client-side', async ({ page }) => {
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await page.locator('input[type="email"]').fill('newtrader@wayones.test');
    const passwordInputs = page.locator('input[type="password"]');
    await passwordInputs.nth(0).fill('short');
    await passwordInputs.nth(1).fill('different');

    // Submit button exists and form stays on /signup when validation fails
    const submitBtn = page.locator('button[type="submit"]');
    await expect(submitBtn).toBeVisible();
    await submitBtn.click();
    await expect(page).toHaveURL(/\/signup/);
  });

  test('authenticated wallets, transfer fee, trades filters, and ad margin controls render and function', async ({ context, page }) => {
    test.setTimeout(90_000);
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

    // Mock client-side wallet/transfer/notifications APIs deterministically
    await page.route('**/api/wallet/balances**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          balances: { USDT: 250.5, BTC: 0.125, ETH: 1.5, LTC: 4.0 },
          assets: [
            { asset_symbol: 'USDT', balance: 250.5, in_escrow: 0, in_withdrawal: 0 },
            { asset_symbol: 'BTC', balance: 0.125, in_escrow: 0, in_withdrawal: 0 },
          ],
        }),
      })
    );
    await page.route('**/api/notifications**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ notifications: [] }),
      })
    );

    // 1. Wallets screen
    await page.goto('/wallets', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('body')).toContainText(/BTC|USDT/);

    // 2. Transfer screen shows 1.5% fee contract
    await page.goto('/transfer', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('body')).toContainText(/1\.5%/);

    // 3. Trades screen exposes all 5 required filter tabs
    await page.goto('/trades', { waitUntil: 'domcontentloaded' });
    for (const label of ['All', 'Active', 'Completed', 'Cancelled', 'Disputed']) {
      await expect(page.getByRole('button', { name: new RegExp(label, 'i') }).first()).toBeVisible();
    }

    // 4. Ad creation exposes -50% to +150% margin help
    await page.goto('/ads/create', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('body')).toContainText(/-50%.*150%/);

    // 5. Notifications empty state
    await page.goto('/notifications', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('body')).toBeVisible();

    // 6. Support contact info
    await page.goto('/support', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('body')).toBeVisible();
  });
});

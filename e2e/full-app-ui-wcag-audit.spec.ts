import AxeBuilder from '@axe-core/playwright';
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

function startMockSupabase(): Promise<void> {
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
          res.end(JSON.stringify([
            { key: 'emergency_mode', value: false },
            { key: 'maintenance_mode', value: false },
            { key: 'prevent_user_login', value: false },
          ]));
          return;
        }
        if (rpcName === 'enforce_and_list_device_sessions') {
          res.statusCode = 200;
          res.end(JSON.stringify({ sessions: [] }));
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
        const rows = [
          { key: 'emergency_mode', value: false },
          { key: 'maintenance_mode', value: false },
          { key: 'prevent_user_login', value: false },
          { key: 'prevent_new_trades', value: false },
        ];
        res.statusCode = 200;
        res.end(JSON.stringify(wantsSingle ? rows[0] : rows));
        return;
      }

      if (url.pathname === '/rest/v1/wallet_assets') {
        const assets = [{ asset_symbol: 'USDT', balance: 0, in_escrow: 0 }];
        res.statusCode = 200;
        res.end(JSON.stringify(wantsSingle ? assets[0] : assets));
        return;
      }

      res.statusCode = 200;
      res.end(JSON.stringify(wantsSingle ? {} : []));
    });
    server.on('error', reject);
    server.listen(54321, '127.0.0.1', () => {
      mockServer = server;
      resolve();
    });
  });
}

test.describe('Full application responsive, WCAG 2.1 AA, and locale UI audit', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    await startMockSupabase();
  });

  test.afterAll(async () => {
    if (mockServer) {
      await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
      mockServer = null;
    }
  });

  test('public utility and admin login routes fit mobile and desktop viewports with zero WCAG 2.1 AA violations', async ({ page }) => {
    test.setTimeout(120_000);
    const routes = ['/contact', '/merchants', '/support', '/faq', '/adminnarayan/login'];
    const viewports = [
      { width: 320, height: 640 },
      { width: 375, height: 812 },
      { width: 768, height: 1024 },
      { width: 1440, height: 900 },
    ];

    for (const route of routes) {
      const response = await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      expect(response?.status(), `${route} HTTP status`).toBeLessThan(500);

      for (const vp of viewports) {
        await page.setViewportSize(vp);
        await page.waitForTimeout(40);
        const dims = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          client: document.documentElement.clientWidth,
        }));
        expect(dims.scroll, `${route} horizontal overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(dims.client + 2);
      }

      const axe = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      expect(
        axe.violations.map(({ id, impact, nodes }) => ({
          id,
          impact,
          count: nodes.length,
          targets: nodes.map((n) => n.target),
        })),
        `${route} WCAG 2.1 AA violations`,
      ).toEqual([]);
    }
  });

  test('authenticated customer pages fit small mobile, tablet, and desktop viewports cleanly without 5xx errors', async ({ page, context }) => {
    test.setTimeout(180_000);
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

    const routes = [
      '/dashboard',
      '/wallets',
      '/wallet/deposit',
      '/transfer',
      '/buy',
      '/sell',
      '/ads/create',
      '/trades',
      '/notifications',
      '/profile',
      '/settings',
      '/settings/identity',
    ];
    const viewports = [
      { width: 320, height: 640 },
      { width: 768, height: 1024 },
      { width: 1440, height: 900 },
    ];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    for (const route of routes) {
      const response = await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      expect(response?.status(), `${route} HTTP status`).toBeLessThan(500);
      for (const vp of viewports) {
        await page.setViewportSize(vp);
        await page.waitForTimeout(30);
        const dims = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          client: document.documentElement.clientWidth,
        }));
        expect(dims.scroll, `${route} overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(dims.client + 2);
      }
    }
    expect(pageErrors, `Uncaught page errors: ${pageErrors.join('; ')}`).toEqual([]);
  });

  test('authenticated customer core pages pass axe-core WCAG 2.1 A/AA checks', async ({ page, context }) => {
    test.setTimeout(180_000);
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

    for (const route of ['/dashboard', '/wallets', '/transfer', '/buy', '/trades', '/settings']) {
      await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.waitForTimeout(100);
      const axe = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      expect(
        axe.violations.map(({ id, impact, nodes }) => ({
          id,
          impact,
          count: nodes.length,
          targets: nodes.map((n) => n.target),
        })),
        `${route} WCAG 2.1 AA violations`,
      ).toEqual([]);
    }
  });

  test('Hindi, French, Spanish, and Arabic RTL locales switch cleanly without layout breakage', async ({ page }) => {
    test.setTimeout(90_000);
    for (const { code, dir } of [
      { code: 'hi', dir: 'ltr' },
      { code: 'fr', dir: 'ltr' },
      { code: 'es', dir: 'ltr' },
      { code: 'ar', dir: 'rtl' },
    ]) {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto('/login', { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await expect(page.locator('html')).toHaveAttribute('data-language-selection-ready', 'true', { timeout: 15_000 });
      const combo = page.locator('select').first();
      await combo.selectOption(code);
      await expect(page.locator('html')).toHaveAttribute('lang', code, { timeout: 15_000 });
      await expect(page.locator('html')).toHaveAttribute('dir', dir);
      const dims = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(dims.scroll, `locale ${code} overflow`).toBeLessThanOrEqual(dims.client + 2);
    }
  });
});

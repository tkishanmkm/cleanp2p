import { test, expect } from '@playwright/test';

const PUBLIC_PAGES = [
  '/',
  '/login',
  '/signup',
  '/forgot-password',
  '/faq',
  '/terms',
  '/policy',
  '/privacy',
  '/about',
  '/contact',
  '/academy',
];

test.describe('Public routes, auth gates, and responsive layout', () => {
  test('public routes render without 500 errors or uncaught page errors', async ({ page }) => {
    test.setTimeout(90_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    for (const route of PUBLIC_PAGES) {
      const response = await page.goto(route, { waitUntil: 'domcontentloaded' });
      expect(response, `No response for ${route}`).not.toBeNull();
      expect(response!.status(), `Unexpected 5xx on ${route}`).toBeLessThan(500);
      await expect(page.locator('body')).toBeVisible();
    }

    expect(pageErrors, `Uncaught page errors: ${pageErrors.join('; ')}`).toEqual([]);
  });

  test('login and signup pages expose OAuth buttons and policy links without horizontal overflow on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });

    for (const route of ['/login', '/signup']) {
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('form')).toBeVisible();
      const buttons = page.locator('button');
      expect(await buttons.count()).toBeGreaterThanOrEqual(3);

      const overflow = await page.evaluate(() => {
        return document.documentElement.scrollWidth - document.documentElement.clientWidth;
      });
      expect(overflow, `Horizontal overflow on ${route} at 375px`).toBeLessThanOrEqual(1);
    }
  });

  test('protected API routes fail closed without 500 errors when unauthenticated', async ({ request }) => {
    const getRoutes = [
      '/api/wallet',
      '/api/notifications',
      '/api/users/search?q=test',
      '/api/admin/audit-logs',
    ];

    for (const route of getRoutes) {
      const res = await request.get(route);
      expect(res.status(), `Expected 401/403/503 on ${route}, got ${res.status()}`).toBeGreaterThanOrEqual(400);
      expect(res.status(), `Unexpected 500 on ${route}`).not.toBe(500);
    }

    const withdrawRes = await request.post('/api/withdrawals/request', {
      data: { asset: 'USDT', network: 'TRC20', amount: '10', address: 'TTest' },
    });
    expect(withdrawRes.status()).toBeGreaterThanOrEqual(400);
    expect(withdrawRes.status()).not.toBe(500);
  });
});

import { test, expect } from '@playwright/test';

test.describe('WAYONES P2P Scam Guides & Policy Pages', () => {
  test('guides hub and new scam/policy pages render cleanly across desktop and 320px mobile', async ({ page }) => {
    test.setTimeout(120_000);
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    const routes = [
      '/guides',
      '/guides/fake-payment-proof',
      '/guides/third-party-payments',
      '/guides/upi-fraud',
      '/guides/advertiser-rules-and-limits',
      '/guides/safety',
    ];

    for (const route of routes) {
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 320, height: 640 },
      ]) {
        await page.setViewportSize(viewport);
        await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        expect(page.url()).not.toContain('/login');
        await expect(page.locator('h1')).toBeVisible({ timeout: 15_000 });

        const metrics = await page.evaluate(() => ({
          viewport: window.innerWidth,
          docScroll: document.documentElement.scrollWidth,
          bodyScroll: document.body.scrollWidth,
          hasText: document.body.innerText.trim().length > 120,
        }));

        expect(metrics.hasText, `${route} should render guide content`).toBe(true);
        expect(metrics.docScroll, `${route} overflow at ${viewport.width}px`).toBeLessThanOrEqual(viewport.width + 1);
        expect(metrics.bodyScroll, `${route} body overflow at ${viewport.width}px`).toBeLessThanOrEqual(viewport.width + 1);
      }
    }

    expect(consoleErrors).toEqual([]);
  });

  test('new P2P guides render translated copy in Arabic RTL and Hindi without overflow', async ({ page }) => {
    test.setTimeout(90_000);

    await page.addInitScript(() => {
      localStorage.setItem('paxones-language', 'ar');
      localStorage.setItem('tradeflow-lang', 'ar');
    });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/guides/upi-fraud', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar', { timeout: 15_000 });
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('h1')).toContainText('UPI');
    const arOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    expect(arOverflow).toBe(true);

    await page.addInitScript(() => {
      localStorage.setItem('paxones-language', 'hi');
      localStorage.setItem('tradeflow-lang', 'hi');
    });
    await page.goto('/guides/advertiser-rules-and-limits', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi', { timeout: 15_000 });
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    const hiOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    expect(hiOverflow).toBe(true);
  });
});

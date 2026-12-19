import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';

const REQUIRED_VIEWPORTS = [
  { width: 320, height: 640 },
  { width: 360, height: 800 },
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
] as const;

test('public and legal routes fit all 10 mobile, tablet, and desktop viewports without horizontal overflow', async ({ page }) => {
  test.setTimeout(120_000);
  const routes = ['/', '/login', '/signup', '/privacy', '/terms', '/faq'];

  for (const route of routes) {
    await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await expect(page.locator('body')).not.toBeEmpty();

    for (const vp of REQUIRED_VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(50);

      const overflow = await page.evaluate(() => ({
        innerWidth: window.innerWidth,
        docScroll: document.documentElement.scrollWidth,
        bodyScroll: document.body.scrollWidth,
      }));

      expect(
        overflow.docScroll,
        `${route} document overflow at ${vp.width}x${vp.height}`,
      ).toBeLessThanOrEqual(vp.width + 1);
      expect(
        overflow.bodyScroll,
        `${route} body overflow at ${vp.width}x${vp.height}`,
      ).toBeLessThanOrEqual(vp.width + 1);
    }
  }
});

test('signup and privacy pages have zero WCAG 2.1 A/AA axe-core violations', async ({ page }) => {
  test.setTimeout(90_000);
  for (const route of ['/signup', '/privacy', '/terms']) {
    const res = await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    expect(res?.status()).toBeLessThan(500);

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();

    expect(
      results.violations.map(({ id, impact, description, nodes }) => ({
        id,
        impact,
        description,
        affectedElements: nodes.length,
        targets: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
      })),
      `${route} WCAG 2.1 AA violations`,
    ).toEqual([]);
  }
});

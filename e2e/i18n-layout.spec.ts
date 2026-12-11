import { test, expect } from '@playwright/test';

test('Arabic locale sets RTL direction and mirrors physical layout on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(() => {
    localStorage.setItem('paxones-language', 'ar');
    localStorage.setItem('tradeflow-lang', 'ar');
  });
  await page.goto('/login', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar', { timeout: 15_000 });
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect.poll(() => page.evaluate(() => document.cookie.split(';').map((part) => part.trim()).some((part) => part === 'paxones-language=ar'))).toBe(true);
  const firstLayout = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, page: document.documentElement.scrollWidth }));
  expect(firstLayout.page).toBeLessThanOrEqual(firstLayout.viewport + 1);
  const rtlPhysicalStyles = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.className = 'absolute left-3 ml-2 pl-3 text-left';
    document.body.appendChild(probe);
    const style = window.getComputedStyle(probe);
    const rect = probe.getBoundingClientRect();
    const result = { right: style.right, marginLeft: style.marginLeft, marginRight: style.marginRight, paddingLeft: style.paddingLeft, paddingRight: style.paddingRight, textAlign: style.textAlign, rectRight: rect.right };
    probe.remove();
    return result;
  });
  expect(rtlPhysicalStyles).toMatchObject({ right: '12px', marginLeft: '0px', marginRight: '8px', paddingLeft: '0px', paddingRight: '12px', textAlign: 'start' });
  expect(rtlPhysicalStyles.rectRight).toBeCloseTo(355, 0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar', { timeout: 15_000 });
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
});

test('Spanish locale sets LTR direction and persists after reload', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('paxones-language', 'es');
    localStorage.setItem('tradeflow-lang', 'es');
  });
  await page.goto('/login', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await expect(page.locator('html')).toHaveAttribute('lang', 'es', { timeout: 15_000 });
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect.poll(() => page.evaluate(() => document.cookie.split(';').map((part) => part.trim()).some((part) => part === 'paxones-language=es'))).toBe(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('html')).toHaveAttribute('lang', 'es', { timeout: 15_000 });
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

test('language select changes locale and persists across reload', async ({ page }) => {
  await page.goto('/login', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await expect(page.locator('html')).toHaveAttribute('data-language-selection-ready', 'true', { timeout: 15_000 });
  const selector = page.getByRole('combobox', { name: 'EN', exact: true });
  await expect(selector).toBeVisible();
  await selector.selectOption('es');
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.getByRole('combobox', { name: 'ES', exact: true })).toHaveValue('es');
  await expect.poll(() => page.evaluate(() => document.cookie.split(';').map((part) => part.trim()).some((part) => part === 'paxones-language=es'))).toBe(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('html')).toHaveAttribute('lang', 'es', { timeout: 15_000 });
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.getByRole('combobox', { name: 'ES', exact: true })).toHaveValue('es');
});

import { test, expect } from '@playwright/test';

test('Privacy, Terms and FAQ text fit phone, tablet and desktop viewports', async ({ page }) => {
  test.setTimeout(90_000);
  const routes = ['/privacy', '/terms', '/faq'];
  const widths = [320, 375, 768, 1024, 1440, 1920];

  for (const route of routes) {
    await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await expect(page.locator('main')).toBeVisible();
    await expect(page.locator('.legal-document-content')).toBeVisible();

    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(80);

      const metrics = await page.evaluate(() => {
        const main = document.querySelector('main');
        const content = document.querySelector('.legal-document-content');
        if (!main || !content) return null;

        const visibleTextOverflow = [];
        const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
          if (!node.textContent?.trim()) continue;
          const parent = node.parentElement;
          if (!parent) continue;
          const style = window.getComputedStyle(parent);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of Array.from(range.getClientRects())) {
            if (rect.width > 0 && (rect.left < -1 || rect.right > window.innerWidth + 1)) {
              visibleTextOverflow.push({ text: node.textContent.slice(0, 70), left: rect.left, right: rect.right });
              break;
            }
          }
          if (visibleTextOverflow.length >= 5) break;
        }

        return {
          viewport: window.innerWidth,
          document: document.documentElement.scrollWidth,
          body: document.body.scrollWidth,
          mainClient: main.clientWidth,
          mainScroll: main.scrollWidth,
          contentClient: content.clientWidth,
          contentScroll: content.scrollWidth,
          textOverflow: visibleTextOverflow,
        };
      });

      expect(metrics, route + ' must render its legal content').not.toBeNull();
      expect(metrics!.document, route + ' document overflow at ' + width + 'px').toBeLessThanOrEqual(width + 1);
      expect(metrics!.body, route + ' body overflow at ' + width + 'px').toBeLessThanOrEqual(width + 1);
      expect(metrics!.mainScroll, route + ' main overflow at ' + width + 'px').toBeLessThanOrEqual(metrics!.mainClient + 1);
      expect(metrics!.contentScroll, route + ' legal content overflow at ' + width + 'px').toBeLessThanOrEqual(metrics!.contentClient + 1);
      expect(metrics!.textOverflow, route + ' visible long text overflow at ' + width + 'px').toEqual([]);
    }
  }
});
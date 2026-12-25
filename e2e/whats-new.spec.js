// What's new (#2218): the unread mark, the one-click path to a feature's
// switch, and a page that holds still while it loads.
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';

function watchShift() {
  globalThis.__shift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
}

for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
  test(`an organizer goes from the mark to a feature's switch at ${width} px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height } });
    try {
      const page = await context.newPage();
      await signIn(page, ADMIN_EMAIL);
      await page.addInitScript(watchShift);
      await page.goto('/admin/overview');
      const menu = page.getByRole('button', { name: /open menu$/ });
      const news = page.getByRole('link', { name: 'What’s new', exact: true });
      const endTour = page.getByRole('button', { name: 'End tour' });
      await endTour.click();
      if (width < 1024) {
        await expect(menu).toHaveAccessibleDescription('New features to read');
        // The mark stands inside the bar, beside the button and not over it.
        const mark = await page.locator('.admin-mobile-docket .admin-unread-mark').boundingBox();
        const [button, bar] = [await menu.boundingBox(), await page.locator('.admin-rail').boundingBox()];
        expect(mark.x + mark.width).toBeLessThanOrEqual(button.x);
        expect(mark.y).toBeGreaterThanOrEqual(bar.y + 4);
        expect(mark.y + mark.height).toBeLessThanOrEqual(bar.y + bar.height - 4);
        await menu.click();
      }
      await expect(news).toHaveAccessibleDescription('New features to read');

      // A name shown over the menu's foot never covers the account's address or tier.
      const account = await page.locator('[data-admin-tier]').locator('..').boundingBox();
      for (const name of ['Take the tour', 'Report a problem', 'View site', 'Sign out']) {
        await page.locator('.admin-rail-utilities').locator(`[aria-label="${name}"]`).hover();
        const tip = page.getByRole('tooltip', { name: new RegExp(`^${name}`), includeHidden: true });
        await expect(tip).toBeVisible();
        const box = await tip.boundingBox();
        const apart = box.x >= account.x + account.width || box.x + box.width <= account.x
          || box.y >= account.y + account.height || box.y + box.height <= account.y;
        expect(apart, `"${name}" covers the account at ${width} px`).toBe(true);
      }

      await news.click();
      await expect(page.getByRole('group', { name: 'Show' })).toBeVisible();

      const offHere = page.getByRole('button', { name: /^Off on this site/ });
      await offHere.click();
      await expect(offHere).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('link', { name: 'Open the switch for Session materials' }).click();
      const toggle = page.getByRole('switch', { name: 'Session materials' });
      await expect(toggle).toBeFocused();
      await expect(toggle).toBeInViewport();
      await page.goBack();
      await expect(offHere).toHaveAttribute('aria-pressed', 'true');

      // On a slow load the loading frame holds the page's header in place.
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      await page.route(/AdminWhatsNew/, async (route) => { await held; await route.continue(); });
      await page.goto('/admin/whats-new', { waitUntil: 'commit' });
      await expect(page.getByText('Loading what’s new…').first()).toBeVisible();
      const title = page.getByRole('heading', { level: 1, name: 'What’s new' });
      const before = await title.boundingBox();
      release();
      await expect(page.getByRole('group', { name: 'Show' })).toBeVisible();
      expect(await title.boundingBox()).toEqual(before);
      await page.evaluate(() => new Promise((done) => { globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(done)); }));
      const shift = await page.evaluate(() => globalThis.__shift);
      console.log(`whats new ${width}px CLS ${shift.toFixed(4)}`);
      expect(Number(shift.toFixed(2))).toBe(0);
      // Opened once, the mark is gone, on a fresh load too.
      await page.goto('/admin/overview');
      if (width < 1024) await menu.click();
      await expect(news).not.toHaveAccessibleDescription(/./);
    } finally {
      await context.close();
    }
  });
}

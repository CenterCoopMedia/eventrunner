// The admin Overview does not move when the event figures arrive (#2094).
// The figures request is held until the page draws its "Reading the event
// figures" line, then let through, so every run sees the same handover that
// a slow network gives. The layout-shift score must stay 0.
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

function watchShift() {
  globalThis.__shift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
}

for (const colorScheme of ['light', 'dark']) {
  for (const width of [390, 1024, 1440]) {
    test(`the Overview holds still when its figures arrive at ${width} px in ${colorScheme} mode`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme });
      try {
        const page = await context.newPage();
        await signIn(page, ADMIN_EMAIL);
        await page.addInitScript(watchShift);
        let release;
        const held = new Promise((resolve) => { release = resolve; });
        await page.route('**/getEventStats*', async (route) => {
          await held;
          await route.continue();
        });
        await page.goto('/admin/overview');
        await expect(page.locator('.admin-overview-reading')).toBeVisible();
        release();
        await expect(page.getByText(/^Figures read at /).first()).toBeVisible();
        // Two frames, so a shift from the last render is recorded.
        await page.evaluate(() => new Promise((resolve) => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
        const shift = await page.evaluate(() => globalThis.__shift);
        console.log(`admin overview ${colorScheme} ${width}px CLS ${shift.toFixed(4)}`);
        expect(Number(shift.toFixed(2))).toBe(0);
      } finally {
        await context.close();
      }
    });
  }
}

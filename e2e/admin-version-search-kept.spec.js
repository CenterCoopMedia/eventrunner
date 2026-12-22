// Version history keeps its search (#2008). From a searched and sorted list,
// an operator opens one record and goes Back to the list, then a second one:
// the search, the order and the collection come back each time, focus is on
// the row they opened, and nothing moves (layout shift 0, the first load on
// a slow network with no cache, at desktop and phone width).
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

test.use({ trace: 'off', screenshot: 'off' });

const SLOW_LOAD = { timeout: 90_000 };
const LIST = '/admin/versions?q=e&sort=name';

// Layout shift since the page started: without recent input (load) and with it.
function watchShift() {
  globalThis.__shift = { load: 0, input: 0 };
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.hadRecentInput) globalThis.__shift.input += entry.value;
      else globalThis.__shift.load += entry.value;
    }
  }).observe({ type: 'layout-shift', buffered: true });
}

for (const { name, width, height } of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
]) {
  test(`two records in a row from one search come back to it, focus on the row, and nothing moves (${name})`, async ({ browser }) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({ viewport: { width, height } });
    try {
      const page = await context.newPage();
      await signIn(page, ADMIN_EMAIL);
      await page.addInitScript(watchShift);
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      // Chrome DevTools "Slow 4G".
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
      });
      await page.goto(LIST);
      // A table on a wide screen, a list on a phone: the row links either way.
      const rows = page.getByRole('region', { name: 'Records' }).getByRole('link');
      await expect(rows.nth(1)).toBeVisible(SLOW_LOAD);
      const loaded = await page.evaluate(() => globalThis.__shift);
      console.log(`version search ${name} load CLS ${loaded.load.toFixed(4)}`);
      expect(Number(loaded.load.toFixed(2))).toBe(0);
      const end = page.getByRole('button', { name: 'End tour', exact: true });
      if (await end.isVisible()) await end.click();
      // The slow network was for the first load; the round trips run at full speed.
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

      const names = [await rows.nth(0).textContent(), await rows.nth(1).textContent()];
      for (const record of names) {
        await page.getByRole('region', { name: 'Records' }).getByRole('link', { name: record, exact: true }).click();
        const back = page.getByRole('link', { name: 'Back to the list' }).first();
        await expect(back).toBeVisible(SLOW_LOAD);
        await back.click();
        await expect(page).toHaveURL(/\/admin\/versions\?collection=cmsContent&q=e&sort=name$/);
        await expect(page.getByRole('searchbox', { name: 'Search by name' })).toHaveValue('e');
        await expect(page.getByRole('region', { name: 'Records' }).getByRole('link', { name: record, exact: true })).toBeFocused(SLOW_LOAD);
        const after = await page.evaluate(() => globalThis.__shift);
        console.log(`version search ${name} CLS after returning from a record: load ${after.load.toFixed(4)}`);
        expect(Number(after.load.toFixed(2))).toBe(0);
      }
    } finally {
      await context.close();
    }
  });
}

// "Replace the placeholder text" names its blocks (#2007). The seeded demo
// site still has published blocks that start with [Replace]. On a slow
// network with no cache, at desktop and phone width, the step names how many
// there are on one line that holds its place, so nothing moves while they
// load (layout shift 0). Opened, it lists each with its page and section,
// a block on no page last, and a block's link opens that block's editor.
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

test.use({ trace: 'off', screenshot: 'off' });

const SLOW_LOAD = { timeout: 90_000 };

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
  test(`the placeholder step lists its blocks with page and section, and nothing moves (${name})`, async ({ browser }) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({ viewport: { width, height } });
    try {
      const page = await context.newPage();
      await signIn(page, ADMIN_EMAIL);
      await page.addInitScript(watchShift);
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      // Chrome DevTools "Slow 4G", for the load only.
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
      });
      await page.goto('/admin/setup/text');
      const show = page.getByText(/^Show the \d+ blocks?$/);
      await expect(show).toBeVisible(SLOW_LOAD);
      const loaded = await page.evaluate(() => globalThis.__shift);
      console.log(`placeholder blocks ${name} load CLS ${loaded.load.toFixed(4)}`);
      expect(Number(loaded.load.toFixed(2))).toBe(0);
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

      const end = page.getByRole('button', { name: 'End tour', exact: true });
      if (await end.isVisible()) await end.click();
      await show.click();
      const list = page.getByRole('list', { name: 'Blocks with placeholder text' });
      const rows = list.getByRole('listitem');
      // The demo drops the stats section from every page, so its seeded
      // stats are on no page: still counted, and listed after the placed ones.
      const unplaced = 'On no page: visitors do not see it';
      await expect(rows.filter({ hasText: 'attendees expected' })).toContainText(unplaced);
      await expect(rows.last()).toContainText(unplaced);
      const placed = rows.filter({ hasText: '›' }).first();
      await expect(placed).toBeVisible();
      await placed.getByRole('link').click();
      await expect(page).toHaveURL(/\/admin\/pages\/[^/]+\/sections\/[^/]+\/blocks\/[^/]+$/);
    } finally {
      await context.close();
    }
  });
}

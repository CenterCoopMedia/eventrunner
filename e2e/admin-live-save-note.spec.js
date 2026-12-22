/* global requestAnimationFrame */
// The settings save bar says that saving updates the live site (#2002). On
// the coming-soon editor, at desktop and phone width, on a slow network with
// no cache: an edit brings up the bar with that line beside Save changes,
// whole and on screen, and neither the load nor the edit moves the page
// (layout shift 0; closing the first-visit tour is left out). Nothing is
// saved: the edit is discarded.
import { editAsAgent, test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';
import { expectTextFits } from './reflow.mjs';

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

test.use({ trace: 'off', screenshot: 'off' });

const LIVE = 'Saving updates the live site.';
// The app shell loads for most of a minute on Slow 4G with the cache off.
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
  test(`the coming-soon save bar says saving updates the live site, and nothing moves (${name})`, async ({ browser }) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({ viewport: { width, height } });
    await editAsAgent(context);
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
      await page.goto('/admin/coming-soon');
      const label = page.getByRole('textbox', { name: /^Label/ });
      await expect(label).toBeEditable(SLOW_LOAD);
      const loaded = await page.evaluate(() => globalThis.__shift);
      console.log(`live save note ${name} load CLS ${loaded.load.toFixed(4)}`);
      expect(Number(loaded.load.toFixed(2))).toBe(0);
      // A first visit opens the tour above the page. Closing it moves the
      // page, which is not what this measures, so the edit is measured from
      // the frame after the tour is gone.
      const endTour = page.getByRole('button', { name: 'End tour', exact: true });
      if (await endTour.isVisible()) await endTour.click();
      await page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
      const before = await page.evaluate(() => ({ ...globalThis.__shift }));

      await label.fill('Opening in spring');
      const bar = page.getByRole('region', { name: 'Unsaved changes' });
      await bar.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
      await expectTextFits(bar.getByText(LIVE));
      await expect(bar.getByRole('button', { name: 'Save changes' })).toHaveAccessibleDescription(LIVE);
      const after = await page.evaluate(() => globalThis.__shift);
      const edit = { load: after.load - before.load, input: after.input - before.input };
      console.log(`live save note ${name} CLS after the edit: load ${edit.load.toFixed(4)}, input ${edit.input.toFixed(4)}`);
      expect(Number(edit.load.toFixed(2))).toBe(0);
      expect(Number(edit.input.toFixed(2))).toBe(0);

      await bar.getByRole('button', { name: 'Discard' }).click();
      await expect(bar).toBeHidden();
    } finally {
      await context.close();
    }
  });
}

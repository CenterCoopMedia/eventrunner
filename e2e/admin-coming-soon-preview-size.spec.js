// The coming-soon preview at actual size (#2003). In a 390, 500 and 1280 px
// window, with a long unsaved message, the operator picks Desktop and then
// Actual size: the desktop page is drawn at its true 1280 px width, its
// frame scrolls sideways by keyboard where the column is narrower, the unsaved message shows, and
// the Scale control stays on screen, with focus on it. Phone and Fit
// work the same way back. Nothing is saved. The first load runs on a slow
// network with no cache and must not move the page (layout shift 0).
import { editAsAgent, test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

test.use({ trace: 'off', screenshot: 'off' });

const SLOW_LOAD = { timeout: 90_000 };
const MESSAGE = `Doors open at nine. ${'We will share the full schedule, the room list and the travel notes here soon. '.repeat(4)}`;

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

const regionWidths = (region) => region.evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth }));

for (const width of [390, 500, 1280]) {
  test(`the desktop preview can be read at actual size from a ${width} px window`, async ({ browser }) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    await editAsAgent(context);
    try {
      const page = await context.newPage();
      await signIn(page, ADMIN_EMAIL);
      await page.addInitScript(watchShift);
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      // Chrome DevTools "Slow 4G", for the first load only.
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
      });
      await page.goto('/admin/coming-soon');
      const message = page.getByRole('textbox', { name: /^Message/ });
      await expect(message).toBeEditable(SLOW_LOAD);
      const loaded = await page.evaluate(() => globalThis.__shift);
      console.log(`coming-soon preview ${width}px load CLS ${loaded.load.toFixed(4)}`);
      expect(Number(loaded.load.toFixed(2))).toBe(0);
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      const end = page.getByRole('button', { name: 'End tour', exact: true });
      if (await end.isVisible()) await end.click();
      await message.fill(MESSAGE);

      const screenWidth = page.getByRole('group', { name: 'Screen width' });
      const scaleGroup = page.getByRole('group', { name: 'Scale' });
      const region = page.getByRole('region', { name: 'Coming-soon page preview', exact: true });
      const frame = page.frameLocator('iframe[title="Coming-soon page preview"]');

      await screenWidth.getByRole('button', { name: 'Desktop' }).click();
      const actual = scaleGroup.getByRole('button', { name: 'Actual size' });
      await actual.click();
      await expect(actual).toHaveAttribute('aria-pressed', 'true');
      await expect(actual).toBeFocused();
      await expect(actual).toBeInViewport();
      // The page is drawn 1280 px wide; where the column is narrower, the
      // frame becomes a named scroll region that the keyboard can scroll.
      const frameWidth = await region.locator('iframe').evaluate((element) => element.getBoundingClientRect().width);
      expect(Math.round(frameWidth)).toBe(1280);
      await expect(frame.getByText('Doors open at nine.', { exact: false })).toBeVisible();
      const scroller = region.getByRole('region', { name: /wider than this column/ });
      if ((await regionWidths(region)).client < 1280) {
        await scroller.focus();
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowRight');
        await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
      }

      // Phone and back keep the choice; Fit draws it in the column again.
      await screenWidth.getByRole('button', { name: 'Phone' }).click();
      await screenWidth.getByRole('button', { name: 'Desktop' }).click();
      await expect(actual).toHaveAttribute('aria-pressed', 'true');
      await scaleGroup.getByRole('button', { name: 'Fit' }).click();
      await expect(scroller).toHaveCount(0);
      await expect(scaleGroup.getByRole('button', { name: 'Fit' })).toBeFocused();
      await expect(message).toContainText('Doors open at nine.');
    } finally {
      await context.close();
    }
  });
}

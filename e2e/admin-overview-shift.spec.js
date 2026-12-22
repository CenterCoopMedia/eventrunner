// The admin Overview does not move when the event figures arrive (#2094).
// The figures request is held until the page draws its "Reading the event
// figures" line, then let through, so every run sees the same handover that
// a slow network gives. One case also holds the admin's text font until the
// page has drawn in the local stand-in, which must take the same room (#2282).
// The layout-shift score must stay 0, and a failure names what moved.
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

function watchShift() {
  globalThis.__shift = 0;
  globalThis.__moved = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.hadRecentInput) continue;
      globalThis.__shift += entry.value;
      for (const { node, previousRect, currentRect } of entry.sources) {
        const text = (node?.textContent ?? '').trim().slice(0, 60);
        globalThis.__moved.push(`${entry.value.toFixed(4)} ${node?.nodeName} "${text}" y ${Math.round(previousRect.y)} to ${Math.round(currentRect.y)}`);
      }
    }
  }).observe({ type: 'layout-shift', buffered: true });
}

async function expectNoShift(browser, { width, colorScheme, lateFont = false }) {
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
    let releaseFont;
    const heldFont = new Promise((resolve) => { releaseFont = resolve; });
    if (lateFont) {
      await page.route('**/fonts/source-sans-3*', async (route) => {
        await heldFont;
        await route.continue();
      });
    }
    await page.goto('/admin/overview');
    await expect(page.locator('.admin-overview-reading')).toBeVisible();
    if (lateFont) {
      expect(await page.evaluate(() => globalThis.document.fonts.status)).toBe('loading');
      releaseFont();
      await page.evaluate(() => globalThis.document.fonts.ready);
    }
    release();
    await expect(page.getByText(/^Figures read at /).first()).toBeVisible();
    // Two frames, so a shift from the last render is recorded.
    await page.evaluate(() => new Promise((resolve) => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
    const { shift, moved } = await page.evaluate(() => ({ shift: globalThis.__shift, moved: globalThis.__moved }));
    console.log(`admin overview ${colorScheme} ${width}px CLS ${shift.toFixed(4)}`);
    expect(Number(shift.toFixed(2)), moved.join('\n')).toBe(0);
  } finally {
    await context.close();
  }
}

for (const colorScheme of ['light', 'dark']) {
  for (const width of [390, 1024, 1440]) {
    test(`the Overview holds still when its figures arrive at ${width} px in ${colorScheme} mode`, async ({ browser }) => {
      await expectNoShift(browser, { width, colorScheme });
    });
  }
}

for (const width of [390, 1440]) {
  test(`the Overview holds still when its font arrives late at ${width} px`, async ({ browser }) => {
    await expectNoShift(browser, { width, colorScheme: 'light', lateFont: true });
  });
}

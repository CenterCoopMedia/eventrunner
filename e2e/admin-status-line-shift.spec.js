// The Access page's status line does not move when the account count arrives
// (#2202). The list request is held until the page draws "Loading access…",
// then let through, so every run sees the same handover that a slow network
// gives. One case also slows the admin's text font: the admin must wait for it
// and not draw first in another font (#2288, as on the Overview in #2282).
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

async function expectNoShift(browser, { width, slowFont = false }) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  try {
    const page = await context.newPage();
    await signIn(page, ADMIN_EMAIL);
    await page.addInitScript(watchShift);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route('**/listAdminAccess*', async (route) => {
      await held;
      await route.continue();
    });
    // Less than the admin's own wait (lib/adminFont.js), so the font is in
    // time only when it is asked for together with the code.
    if (slowFont) {
      await page.route('**/fonts/source-sans-3*', async (route) => {
        await new Promise((resolve) => { setTimeout(resolve, 800); });
        await route.continue();
      });
    }
    await page.goto('/admin/access');
    await expect(page.getByText('Loading access…').first()).toBeVisible();
    await page.evaluate(() => globalThis.document.fonts.ready);
    release();
    await expect(page.getByText(/^\d+ accounts?, \d+ operators?$/)).toBeVisible();
    // Two frames, so a shift from the last render is recorded.
    await page.evaluate(() => new Promise((resolve) => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
    const { shift, moved } = await page.evaluate(() => ({ shift: globalThis.__shift, moved: globalThis.__moved }));
    console.log(`admin access ${width}px${slowFont ? ' slow font' : ''} CLS ${shift.toFixed(4)}`);
    expect(Number(shift.toFixed(2)), moved.join('\n')).toBe(0);
  } finally {
    await context.close();
  }
}

for (const width of [390, 1440]) {
  test(`the Access status line holds still when the count arrives at ${width} px`, async ({ browser }) => {
    await expectNoShift(browser, { width });
  });
  test(`the Access status line holds still when its font is slow at ${width} px`, async ({ browser }) => {
    await expectNoShift(browser, { width, slowFont: true });
  });
}

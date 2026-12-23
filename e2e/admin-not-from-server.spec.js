// An admin page says when what it shows may be stale (#1821): once its
// Firestore listeners lose the server after it answered, cached data would
// otherwise look current. A normal load on a slow network with no cache shows
// no such notice and does not move.
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

test.use({ trace: 'off', screenshot: 'off' });

const NOTICE = 'This page lost its connection to the server.';
const SLOW_LOAD = { timeout: 90_000 };

function watchShift() {
  globalThis.__shift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
  // Whether the notice was ever drawn, even for one frame.
  globalThis.__noticeSeen = false;
  const { document } = globalThis;
  new globalThis.MutationObserver(() => {
    if (document.body?.textContent?.includes('This page lost its connection to the server.')) globalThis.__noticeSeen = true;
  }).observe(document, { childList: true, subtree: true, characterData: true });
}

const frames = (page) => page.evaluate(() => new Promise((resolve) => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));

// The admin has one color scheme, whatever the browser prefers.
for (const width of [390, 1440]) {
  test(`a slow normal load shows no server notice and holds still at ${width} px`, async ({ browser }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ viewport: { width, height: 900 } });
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
      await page.goto('/admin/overview');
      await expect(page.getByText(/^Figures read at /).first()).toBeVisible(SLOW_LOAD);
      await frames(page);
      expect(await page.evaluate(() => globalThis.__noticeSeen)).toBe(false);
      const shift = await page.evaluate(() => globalThis.__shift);
      console.log(`admin overview slow load ${width}px CLS ${shift.toFixed(4)}`);
      expect(Number(shift.toFixed(2))).toBe(0);
    } finally {
      await context.close();
    }
  });

  test(`a tab that loses the server says so at ${width} px`, async ({ browser }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage();
      await signIn(page, ADMIN_EMAIL);
      await page.addInitScript(watchShift);
      await page.goto('/admin/overview');
      await expect(page.getByText(/^Figures read at /).first()).toBeVisible(SLOW_LOAD);
      await frames(page);
      const before = await page.evaluate(() => globalThis.__shift);
      // Refuse every Firestore listen request, then drop the connection for a
      // moment: the browser is online again, but no listener hears from the
      // server. A route does not end the request that is already open. That
      // one stays for 45 s, and Firestore then waits a random 15 to 45 s
      // before it reports the loss.
      await page.route('**/google.firestore.v1.Firestore/Listen/**', (route) => route.abort());
      await context.setOffline(true);
      await context.setOffline(false);
      expect(await page.evaluate(() => globalThis.navigator.onLine)).toBe(true);
      await expect(page.getByText(NOTICE)).toBeVisible(SLOW_LOAD);
      await expect(page.getByRole('status').filter({ hasText: NOTICE })).toBeVisible();
      await frames(page);
      const shift = await page.evaluate(() => globalThis.__shift) - before;
      console.log(`admin overview unreachable ${width}px notice CLS ${shift.toFixed(4)}`);
    } finally {
      await context.close();
    }
  });
}

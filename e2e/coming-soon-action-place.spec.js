// The coming-soon page's button place (#2006). With a long message, a
// visitor at 390 and 1280 px sees the one row of buttons after the message
// by default, or under the dates when the organizer puts them first. There is
// never a second row or an empty one. Each load runs on a slow network with
// no cache; the spec logs its layout shift and saves a screenshot of each
// width and setting for the PR. The stored settings are put back afterwards.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminDb } from './helpers.mjs';

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

test.use({ trace: 'off', screenshot: 'off' });

const SLOW_LOAD = { timeout: 90_000 };
const EVIDENCE = path.join('test-results', 'admin-visual-evidence');
const PARAGRAPH = 'We will share the full schedule, the room list and the travel notes here soon. Sessions run across two days, with time between them to meet the other people in the room. ';
const MESSAGE = ['Doors open at nine.', ...Array.from({ length: 4 }, () => PARAGRAPH.repeat(2))]
  .map((paragraph) => `<p>${paragraph.trim()}</p>`).join('');

function watchShift() {
  globalThis.__shift = { load: 0, input: 0 };
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.hadRecentInput) globalThis.__shift.input += entry.value;
      else globalThis.__shift.load += entry.value;
    }
  }).observe({ type: 'layout-shift', buffered: true });
}

const saved = {};
const docs = ['config/launch', 'config/event', 'config/pitch_call'];

test.beforeAll(async () => {
  for (const name of docs) {
    const snap = await adminDb().doc(name).get();
    saved[name] = snap.exists ? snap.data() : null;
  }
  await adminDb().doc('config/launch').set({ comingSoon: true }, { merge: true });
  await adminDb().doc('config/pitch_call').set({ enabled: true, closesAt: null }, { merge: true });
});

test.afterAll(async () => {
  for (const name of docs) {
    if (saved[name] === null) await adminDb().doc(name).delete();
    else await adminDb().doc(name).set(saved[name]);
  }
});

for (const actionsFirst of [false, true]) {
  for (const width of [390, 1280]) {
    const setting = actionsFirst ? 'buttons first' : 'buttons last';
    test(`a ${width} px visitor sees one row of buttons, ${setting}`, async ({ browser }) => {
      test.setTimeout(180_000);
      await adminDb().doc('config/event').set({ comingSoonPage: { message: MESSAGE, actionsFirst } }, { merge: true });
      const context = await browser.newContext({ viewport: { width, height: 844 } });
      try {
        const page = await context.newPage();
        await page.addInitScript(watchShift);
        const cdp = await context.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
        // Chrome DevTools "Slow 4G".
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
        });
        await page.goto('/');
        const main = page.locator('main');
        await expect(main.getByText('Doors open at nine.')).toBeVisible(SLOW_LOAD);
        const pitch = main.getByRole('link', { name: 'Pitch a session' });
        await expect(pitch).toHaveCount(1, SLOW_LOAD);
        await expect(main.locator('.flex-wrap.gap-sm')).toHaveCount(1);
        await page.waitForTimeout(1_000);
        const shift = await page.evaluate(() => globalThis.__shift);
        console.log(`coming-soon ${setting} ${width}px load CLS ${shift.load.toFixed(4)}`);

        // The row sits before the message only when the organizer asks.
        const message = main.getByText('Doors open at nine.');
        const rowTop = await pitch.evaluate((element) => element.getBoundingClientRect().top);
        const messageTop = await message.evaluate((element) => element.getBoundingClientRect().top);
        expect(rowTop < messageTop).toBe(actionsFirst);

        fs.mkdirSync(EVIDENCE, { recursive: true });
        await page.screenshot({
          path: path.join(EVIDENCE, `coming-soon-${actionsFirst ? 'buttons-first' : 'buttons-last'}-${width}.png`),
          fullPage: true,
        });
      } finally {
        await context.close();
      }
    });
  }
}

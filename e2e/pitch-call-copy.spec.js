// A call for sessions opened or closed after the site was built (#2320). The
// server puts the current call in the page, so the home page draws the right
// button from its first paint and the live answer moves nothing.
import { test, expect } from './fixtures.mjs';
import { adminDb, setBuiltContent } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

const OPEN = { enabled: true, closesAt: null, externalFormUrl: null };
const CLOSED = { enabled: false, closesAt: null, externalFormUrl: null };
const call = () => adminDb().doc('config/pitch_call');
const event = () => adminDb().doc('config/event');

function watchPage() {
  const seen = { shift: 0, states: [] };
  globalThis.__seen = seen;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) seen.shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
  // Whether the hero had the button at every frame that had a hero.
  const look = () => {
    const hero = globalThis.document.querySelector('.event-hero');
    const has = Boolean(hero?.querySelector('a[href$="/pitch"]'));
    if (hero && seen.states.at(-1) !== has) seen.states.push(has);
    globalThis.requestAnimationFrame(look);
  };
  look();
}

let savedCall;
let savedEvent;
let putContentBack;
test.beforeAll(async () => {
  putContentBack = await setBuiltContent();
  savedCall = await call().get();
  savedEvent = (await event().get()).data();
  await event().set({ ...savedEvent, historicalDemo: false });
});
test.afterAll(async () => {
  await putContentBack?.();
  await event().set(savedEvent);
  if (savedCall.exists) await call().set(savedCall.data()); else await call().delete();
});

for (const [name, built, live] of [['closed', OPEN, CLOSED], ['opened', CLOSED, OPEN]]) {
  test(`a call ${name} since the build shows the right button from the first paint`, async ({ page }) => {
    await call().set(live);
    await page.addInitScript(watchPage);
    await page.route('**/src/generated/eventConfig.js*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, { historicalDemo: false });\nObject.assign(pitchCall, ${JSON.stringify(built)});` });
    });
    // The served head. Not a rewritten document: Chrome does not let one reach
    // the emulators on the loopback address.
    await page.addInitScript((content) => {
      new globalThis.MutationObserver((_, observer) => {
        if (!globalThis.document.head) return;
        observer.disconnect();
        const meta = globalThis.document.createElement('meta');
        meta.name = 'eventrunner-pitch-call';
        meta.content = content;
        globalThis.document.head.append(meta);
      }).observe(globalThis.document, { childList: true, subtree: true });
    }, JSON.stringify(live));
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('data-live-data', 'ready');
      await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
      await page.waitForTimeout(1500);
      const { shift, states } = await page.evaluate(() => globalThis.__seen);
      expect(states, `button at ${width} px`).toEqual([live.enabled]);
      expect(shift, `load shift at ${width} px`).toBeLessThan(0.005);
    }
  });
}

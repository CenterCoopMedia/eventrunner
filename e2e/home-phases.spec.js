// The home page before, during and after the event (#1731), with the countdown
// at an organizer's deadline before it (#1739), at phone and
// desktop width in light and dark. The settings are in the built snapshot and
// the live document alike, as they are on a published site, so the layout
// must not move on load.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminDb, setBuiltContent } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

const EVIDENCE = path.join('test-results', 'admin-visual-evidence');
const event = () => adminDb().doc('config/event');
const theme = () => adminDb().doc('config/theme');
const dayAt = (offset) => ({
  id: `day-${offset}`, label: 'Event day', startTime: '00:00', endTime: '23:59',
  date: new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10),
});
const PHASES = {
  before: [20, 21],
  during: [-1, 1],
  after: [-21, -20],
};
const HOME_PAGE = {
  liveUrl: 'https://video.example.org/live', recapUrl: '/schedule',
  recapLabel: 'Watch the recordings', nextDates: 'October 13–15, 2027',
  recapLabelEs: 'Ver las grabaciones', nextDatesEs: '13–15 de octubre de 2027',
  deadline: { label: 'Early-bird price ends', labelEs: 'Termina el precio anticipado', at: `${dayAt(9).date}T23:59:00Z` },
};
const LINES = {
  during: 'Happening now',
  after: 'Thank you for joining us. Next event: October 13–15, 2027',
};

function watchShift() {
  globalThis.__shift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
}

let saved;
let savedTheme;
let putContentBack;
test.beforeAll(async () => {
  putContentBack = await setBuiltContent();
  saved = (await event().get()).data();
  savedTheme = (await theme().get()).data();
});
test.afterAll(async () => {
  await putContentBack?.();
  await event().set(saved);
  await theme().set(savedTheme);
});

for (const [phase, offsets] of Object.entries(PHASES)) {
  test(`the home page ${phase} the event`, async ({ page }) => {
    const settings = {
      timezone: 'UTC', announcedAt: '2020-01-01T00:00', archivedAt: null,
      days: offsets.map(dayAt), homePage: HOME_PAGE,
      ...(phase !== 'during' ? { contentLanguages: { default: 'en', available: ['en', 'es'] } } : {}),
    };
    await event().set({ ...saved, ...settings });
    await page.addInitScript(watchShift);
    await page.route('**/src/generated/eventConfig.js*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, ${JSON.stringify(settings)});` });
    });
    const hero = page.locator('.event-hero');
    const live = hero.getByRole('link', { name: /^Watch live/ });
    const recap = hero.getByRole('link', { name: 'Watch the recordings' });
    for (const width of [390, 1280]) {
      await theme().set({ ...savedTheme, mode: 'light' });
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/');
      await expect(hero.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(live).toHaveCount(phase === 'during' ? 1 : 0);
      await expect(recap).toHaveCount(phase === 'after' ? 1 : 0);
      for (const [when, line] of Object.entries(LINES)) {
        await expect(hero.getByText(line, { exact: true })).toHaveCount(when === phase ? 1 : 0);
      }
      await expect(page.getByRole('heading', { name: 'Early-bird price ends' })).toHaveCount(phase === 'before' ? 1 : 0);
      if (phase === 'during') await expect(live).toBeInViewport();
      if (phase === 'after') await expect(recap).toBeInViewport();
      await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
      expect(await page.evaluate(() => globalThis.__shift), `load shift at ${width} px`).toBeLessThan(0.005);
      fs.mkdirSync(EVIDENCE, { recursive: true });
      for (const mode of ['light', 'dark']) {
        await theme().set({ ...savedTheme, mode });
        await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
        await page.screenshot({ path: path.join(EVIDENCE, `home-${phase}-${width}-${mode}.png`), animations: 'disabled' });
      }
    }
    // The Spanish page shows the deadline's Spanish name, and holds as still.
    for (const width of phase === 'before' ? [390, 1280] : []) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/?lang=es');
      await expect(page.getByRole('heading', { name: 'Termina el precio anticipado' })).toBeVisible();
      await expect(page.getByText('Early-bird price ends')).toHaveCount(0);
      await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
      const shift = await page.evaluate(() => globalThis.__shift);
      console.log(`Spanish home ${width}px CLS ${shift.toFixed(4)}`);
      expect(shift, `Spanish load shift at ${width} px`).toBeLessThan(0.005);
      await page.getByRole('heading', { name: 'Termina el precio anticipado' }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(EVIDENCE, `home-before-${width}-es.png`), animations: 'disabled' });
    }
    if (phase === 'after') {
      await page.goto('/?lang=es');
      await expect(hero.getByText('Gracias por acompañarnos. Próximo evento: 13–15 de octubre de 2027', { exact: true })).toBeVisible();
      await expect(hero.getByRole('link', { name: 'Ver las grabaciones' })).toBeVisible();
      await page.goto('/?lang=en');
      await recap.click();
      await expect(page).toHaveURL(/\/schedule(\?lang=en)?$/);
    }
  });
}

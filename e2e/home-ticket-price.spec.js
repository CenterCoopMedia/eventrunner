// The ticket price beside the home page's ticket button (#1739) on a Stripe
// site, at phone and desktop width in light and dark. The deployed snapshot
// holds the price's place, so the live catalog answer must not move the page.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { APP_BASE_URL, adminDb, setBuiltContent } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

const EVIDENCE = path.join('test-results', 'admin-visual-evidence');
const EARLY = { name: 'Early bird', unitAmount: 20000, regularAmount: 25000 };
const type = (id, fields) => ({
  id, description: '', available: true, remaining: 20, minPerOrder: 1, maxPerOrder: 4,
  salesStartAt: null, salesEndAt: null, emailEndings: [], regularAmount: null, ...fields,
});
const CATALOG = {
  provider: 'stripe', mode: 'test', salesEnabled: true, catalogRevision: 1, currency: 'usd', maxPerOrder: 4,
  refundPolicy: '', taxTreatment: 'inclusive', salesStartAt: null, salesEndAt: null, showHomePrice: true, addOns: [],
  ticketTypes: [type('general', { name: 'General admission', unitAmount: 25000 }), type('early', EARLY)],
};
const event = () => adminDb().doc('config/event');
const theme = () => adminDb().doc('config/theme');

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
  await event().set({ ...saved, historicalDemo: false });
});
test.afterAll(async () => {
  await putContentBack?.();
  await event().set(saved);
  await theme().set(savedTheme);
});

test('the home page shows the current price with the regular price struck out', async ({ page }) => {
  await page.addInitScript(watchShift);
  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    const ticketing = { provider: 'stripe', catalogPublished: true, homePrice: { ...EARLY, currency: 'usd' } };
    await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, { historicalDemo: false });\nObject.assign(ticketing, ${JSON.stringify(ticketing)});` });
  });
  let answer;
  await page.route('**/ticketingCatalog**', async (route) => {
    const headers = { 'access-control-allow-origin': APP_BASE_URL, 'access-control-allow-headers': 'authorization, content-type, x-firebase-appcheck' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    await answer.promise;
    return route.fulfill({ status: 200, headers, json: CATALOG });
  });
  const hero = page.locator('.event-hero');
  const price = hero.getByRole('paragraph').filter({ hasText: 'Early bird' });
  for (const width of [390, 1280]) {
    answer = Promise.withResolvers();
    await theme().set({ ...savedTheme, mode: 'light' });
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    await expect(hero.getByRole('heading', { level: 1 })).toBeVisible();
    await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
    await expect(hero.getByText('$200')).toBeHidden();
    answer.resolve();
    await expect(price).toBeVisible();
    await expect(price).toHaveText(/Early bird\s*\$200\s*Regular price\s*\$250$/);
    await expect(price.locator('s')).toHaveText('$250');
    await expect(hero.getByRole('link', { name: 'Get tickets' })).toBeVisible();
    expect(await page.evaluate(() => globalThis.__shift), `load shift at ${width} px`).toBeLessThan(0.005);
    fs.mkdirSync(EVIDENCE, { recursive: true });
    for (const mode of ['light', 'dark']) {
      await theme().set({ ...savedTheme, mode });
      await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
      await page.screenshot({ path: path.join(EVIDENCE, `home-price-${width}-${mode}.png`), animations: 'disabled' });
    }
  }
});

// The server puts the present state in the page (functions
// public/oldCopy.cjs), so a save after the build moves nothing (#2076). While
// no tickets are published, the organizer's own register link shows (#1804).
for (const [name, published, link] of [['opened', true], ['closed', false], ['closed beside a register link', false, 'https://register.example.test/event']]) {
  test(`ticket sales ${name} since the build move nothing`, async ({ page }) => {
    const live = { historicalDemo: false, registration: { ...saved.registration, externalUrl: link ?? null, actionLabel: null } };
    await event().set({ ...saved, ...live });
    await page.addInitScript(watchShift);
    await page.route('**/src/generated/eventConfig.js*', async (route) => {
      const response = await route.fetch();
      const ticketing = { provider: 'stripe', catalogPublished: !published, homePrice: null };
      await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, ${JSON.stringify(live)});\nObject.assign(ticketing, ${JSON.stringify(ticketing)});` });
    });
    await page.addInitScript((content) => {
      new globalThis.MutationObserver((_, observer) => {
        if (!globalThis.document.head) return;
        observer.disconnect();
        const meta = globalThis.document.createElement('meta');
        meta.name = 'eventrunner-tickets';
        meta.content = content;
        globalThis.document.head.append(meta);
      }).observe(globalThis.document, { childList: true, subtree: true });
    }, JSON.stringify({ catalogPublished: published, homePrice: null }));
    let answer;
    await page.route('**/ticketingCatalog**', async (route) => {
      const headers = { 'access-control-allow-origin': APP_BASE_URL, 'access-control-allow-headers': 'authorization, content-type, x-firebase-appcheck' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      await answer.promise;
      return route.fulfill({ status: 200, headers, json: { ...CATALOG, showHomePrice: false, ...(published ? {} : { catalogRevision: null, ticketTypes: [] }) } });
    });
    for (const width of [390, 1280]) {
      answer = Promise.withResolvers();
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/');
      await expect(page.locator('.event-hero').getByRole('heading', { level: 1 })).toBeVisible();
      await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
      const answered = page.waitForResponse((response) => response.url().includes('ticketingCatalog') && response.request().method() === 'GET');
      answer.resolve();
      await answered;
      // One button in the hero and one in the header, where the phone header
      // of a site with one language has the short label.
      await expect(page.locator('.event-hero').getByRole('link', { name: 'Get tickets', exact: true })).toHaveCount(published ? 1 : 0);
      await expect(page.locator('#site-top .site-header-cta').getByRole('link', { name: width < 640 ? 'Tickets' : 'Get tickets', exact: true })).toHaveCount(published ? 1 : 0);
      const own = page.locator(`.event-hero a[href="${link}"], #site-top .site-header-cta a[href="${link}"]`);
      await expect(own).toHaveCount(link ? 2 : 0);
      await expect(page.locator('#main-content a[href="/tickets"], .site-header-cta a')).toHaveCount(published ? 2 : link ? 1 : 0);
      await page.waitForTimeout(500);
      if (link) await page.screenshot({ path: path.join(EVIDENCE, `home-register-link-${width}.png`), animations: 'disabled' });
      expect(await page.evaluate(() => globalThis.__shift), `load shift at ${width} px`).toBeLessThan(0.005);
    }
  });
}

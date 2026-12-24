// The language choice in the header from 640px (#2055): at the end of the
// navigation's row at every width, and a load that moves nothing while its
// code arrives late.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminDb, setBuiltContent } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

const EVIDENCE = path.join('test-results', 'admin-visual-evidence');
const event = () => adminDb().doc('config/event');
const theme = () => adminDb().doc('config/theme');
const LIVE = { historicalDemo: false, contentLanguages: { default: 'en', available: ['en', 'es'] } };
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

const SHORT = 'Harbor';
const LONG = 'Harbor and River News and Information Summit 2027';
for (const [width, name] of [[1440, SHORT], [1440, LONG], [1024, SHORT], [768, LONG]]) {
  test(`${width}px, ${name === LONG ? 'a long name' : 'a short name'}`, async ({ page }) => {
    const live = { ...LIVE, name, shortName: name };
    await event().set({ ...saved, ...live });
    await page.addInitScript(() => {
      globalThis.__shift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.route('**/src/generated/eventConfig.js*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, ${JSON.stringify(live)});` });
    });
    const late = Promise.withResolvers();
    await page.route('**/LanguageChoice.jsx*', async (route) => { await late.promise; await route.continue(); });

    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    const header = page.locator('#site-top');
    await expect(page.locator('.event-hero').getByRole('heading', { level: 1 })).toBeVisible();
    await expect(header.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
    const boxes = () => page.evaluate(() => [...globalThis.document.querySelectorAll('.site-header-bar > *, .event-hero h1')].map((node) => {
      const { x, y, width: w, height: h } = node.getBoundingClientRect();
      return [x, y, w, h].map(Math.round);
    }));
    await expect(header.getByRole('button', { name: 'Español' })).toHaveCount(0);
    const before = await boxes();
    late.resolve();
    const spanish = header.getByRole('button', { name: 'Español' });
    await expect(spanish).toBeVisible();
    await page.waitForTimeout(500);
    expect(await boxes(), 'places after the late code').toEqual(before);
    expect(await page.evaluate(() => globalThis.__shift), 'load shift').toBeLessThan(0.005);

    // The navigation's row: never a row with nothing else in it.
    const nav = await header.getByRole('navigation', { name: 'Main' }).boundingBox();
    const choice = await header.locator('.site-header-languages').boundingBox();
    const account = await header.locator('.site-header-actions').boundingBox();
    const middle = (box) => box.y + box.height / 2;
    expect(Math.abs(middle(choice) - middle(nav)), 'beside the navigation').toBeLessThan(6);
    expect(choice.y).toBeGreaterThanOrEqual(account.y + account.height);
    expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth)).toBe(true);

    // The keyboard meets it last in the header, and each option is a full target.
    for (const option of ['English', 'Español']) {
      const box = await header.getByRole('button', { name: option }).boundingBox();
      expect(Math.min(box.width, box.height), option).toBeGreaterThanOrEqual(44);
    }
    await header.getByRole('button', { name: 'English' }).focus();
    await page.keyboard.press('Tab');
    await expect(spanish).toBeFocused();
    fs.mkdirSync(EVIDENCE, { recursive: true });
    const shot = (state) => page.screenshot({ path: path.join(EVIDENCE, `header-languages-${width}-${name === LONG ? 'long' : 'short'}-${state}.png`), animations: 'disabled' });
    await shot('en');
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    await expect(spanish).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#site-footer, footer').getByText('Puede haber textos en inglés.')).toBeVisible();
    await shot('es');
  });
}

test('the Spanish navigation keeps one row at 640px on a site with a look option', async ({ page }) => {
  await event().set({ ...saved, ...LIVE });
  await theme().set({ ...savedTheme, homeLook: 'left' });
  await page.setViewportSize({ width: 640, height: 900 });
  await page.goto('/?lang=es');
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  const items = page.locator('.site-header-nav > ul').first();
  await expect(items).toBeVisible();
  await expect(page.locator('link[data-site-look], link[href*="siteLook"]')).not.toHaveCount(0);
  await expect(items).toHaveCSS('column-gap', '8px');
  // The widths of a live site's five links and its menu button in Sketchbook's font.
  const tops = await items.evaluate((list) => {
    list.replaceChildren(...[44, 65, 61, 94, 77, 44].map((wide) => {
      const item = globalThis.document.createElement('li');
      item.style.cssText = `inline-size: ${wide}px; block-size: 44px`;
      return item;
    }));
    return [...list.children].map((item) => Math.round(item.getBoundingClientRect().top));
  });
  expect(new Set(tops).size).toBe(1);
});

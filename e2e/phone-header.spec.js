// The phone headers of #2055 on a Stripe site: what stands in the header, its
// keyboard order, 200% text, and a load that moves nothing while the ticket
// catalog and the language code arrive late.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { expectPageFits, setReflowProfile } from './reflow.mjs';
import { APP_BASE_URL, adminDb, setBuiltContent } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

const EVIDENCE = path.join('test-results', 'admin-visual-evidence');
const CATALOG = {
  provider: 'stripe', mode: 'test', salesEnabled: true, catalogRevision: 1, currency: 'usd', maxPerOrder: 4,
  refundPolicy: '', taxTreatment: 'inclusive', salesStartAt: null, salesEndAt: null, showHomePrice: false, addOns: [],
  ticketTypes: [{
    id: 'general', name: 'General admission', unitAmount: 25000, description: '', available: true, remaining: 20, minPerOrder: 1,
    maxPerOrder: 4, salesStartAt: null, salesEndAt: null, emailEndings: [], regularAmount: null,
  }],
};
const event = () => adminDb().doc('config/event');
const theme = () => adminDb().doc('config/theme');
const BILINGUAL = { default: 'en', available: ['en', 'es'] };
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

const LAYOUTS = [
  { choice: 'auto', bilingual: true, selling: true, order: ['Menu', 'Get tickets', 'English', 'Español'] },
  { choice: 'auto', bilingual: false, selling: true, order: ['Tickets', 'Menu'] },
  { choice: 'row', bilingual: true, selling: true, order: ['Menu'] },
  { choice: 'two-rows', bilingual: true, selling: false, order: ['English', 'Español', 'Menu'] },
];

for (const { choice, bilingual, selling, order } of LAYOUTS) {
  test(`${choice}, ${bilingual ? 'two languages' : 'one language'}, ${selling ? 'on sale' : 'not on sale'}`, async ({ page }) => {
    const live = { historicalDemo: false, contentLanguages: bilingual ? BILINGUAL : { default: 'en', available: ['en'] } };
    await event().set({ ...saved, ...live });
    await theme().set({ ...savedTheme, phoneHeader: choice, mode: 'light' });
    await page.addInitScript(() => {
      globalThis.__shift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.route('**/src/generated/eventConfig.js*', async (route) => {
      const response = await route.fetch();
      const built = { provider: 'stripe', catalogPublished: selling, homePrice: null };
      await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, ${JSON.stringify(live)});\nObject.assign(ticketing, ${JSON.stringify(built)});\nObject.assign(theme, ${JSON.stringify({ phoneHeader: choice })});` });
    });
    const late = Promise.withResolvers();
    await page.route('**/ticketingCatalog**', async (route) => {
      const headers = { 'access-control-allow-origin': APP_BASE_URL, 'access-control-allow-headers': 'authorization, content-type, x-firebase-appcheck' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      await late.promise;
      return route.fulfill({ status: 200, headers, json: selling ? CATALOG : { ...CATALOG, catalogRevision: null, ticketTypes: [] } });
    });
    await page.route('**/LanguageChoice.jsx*', async (route) => { await late.promise; await route.continue(); });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const header = page.locator('#site-top');
    await expect(page.locator('.event-hero').getByRole('heading', { level: 1 })).toBeVisible();
    await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
    // The shift score leaves out a box that only changes its size, so the
    // places are compared too: each header part, the held ones included.
    const places = () => page.evaluate(() => [...globalThis.document.querySelectorAll(
      '.site-header-bar > :not(nav), .site-header-controls > *, .site-header-second-row > *, .event-hero h1',
    )].map((node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return [x, y, width, height].map(Math.round);
    }));
    await expect(header.getByRole('button', { name: 'Español' })).toHaveCount(0);
    const before = await places();
    const answered = page.waitForResponse((response) => response.url().includes('ticketingCatalog') && response.request().method() === 'GET');
    late.resolve();
    await answered;
    for (const name of order) await expect(header.getByRole(/tickets/i.test(name) ? 'link' : 'button', { name, exact: true })).toBeVisible();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => globalThis.__shift), 'load shift').toBeLessThan(0.005);
    expect(await places(), 'places after the late answers').toEqual(before);

    // The order of the keyboard, and the size of each control.
    await header.locator('.site-header-bar a:not([aria-hidden])').first().focus();
    for (const name of order) {
      await page.keyboard.press('Tab');
      const control = header.getByRole(/tickets/i.test(name) ? 'link' : 'button', { name, exact: true });
      await expect(control).toBeFocused();
      const box = await control.boundingBox();
      expect(box.height, name).toBeGreaterThanOrEqual(44);
      expect(box.width, name).toBeGreaterThanOrEqual(44);
    }
    fs.mkdirSync(EVIDENCE, { recursive: true });
    const shot = (state) => page.screenshot({ path: path.join(EVIDENCE, `phone-header-${choice}-${bilingual ? 'es' : 'en'}-${selling ? 'sale' : 'no-sale'}-${state}.png`), animations: 'disabled' });
    await shot('light');
    const menu = header.getByRole('button', { name: 'Menu', exact: true });
    await menu.focus();
    await page.keyboard.press('Enter');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Get tickets' })).toHaveCount(choice === 'row' ? 1 : 0);
    await expect(nav.getByRole('button', { name: 'Español' })).toHaveCount(choice === 'row' ? 1 : 0);
    await shot('menu');
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();

    if (bilingual) {
      if (choice === 'row') await menu.click();
      await header.getByRole('button', { name: 'Español' }).click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'es');
      await expect(header.getByRole('button', { name: 'Menú', exact: true })).toBeVisible();
      await shot('spanish');
    }
    // A wider window redraws the ticket button; the keyboard stays in the header.
    if (choice === 'auto') {
      await header.locator('.site-header-cta > a').focus();
      await page.setViewportSize({ width: 1280, height: 844 });
      await expect(header.locator('[data-phone-header]')).toHaveCount(0);
      await expect(header.locator(':focus')).toHaveCount(1);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(header.locator('[data-phone-header]')).toHaveCount(1);
      await expect(header.locator(':focus')).toHaveCount(1);
    }
    // 200% text, and the narrowest phone: whole words, nothing off the side.
    for (const [width, text] of [[320, '100%'], [390, '200%'], [360, '200%'], [320, '200%']]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate((size) => { globalThis.document.documentElement.style.fontSize = size; }, text);
      const beyond = await header.evaluate((root) => [...root.querySelectorAll('*')]
        .filter((node) => node.getBoundingClientRect().right > globalThis.innerWidth + 1 && !node.closest('.sr-only')).map((node) => node.className));
      expect(beyond, `${width}px at ${text}`).toEqual([]);
      const title = header.locator('.site-header-title').filter({ visible: true }).first();
      expect(await title.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    }
    await theme().set({ ...savedTheme, phoneHeader: choice, mode: 'dark' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => { globalThis.document.documentElement.style.fontSize = ''; });
    await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
    await shot('dark');
  });
}

for (const buttons of ['offset', 'flat']) {
  test(`the language switch is one control with ${buttons} buttons`, async ({ page }) => {
    const live = { historicalDemo: false, contentLanguages: BILINGUAL };
    const look = { preset: 'sketchbook', buttons, phoneHeader: 'auto' };
    await event().set({ ...saved, ...live });
    await page.route('**/src/generated/eventConfig.js*', async (route) => {
      const response = await route.fetch();
      const built = { provider: 'stripe', catalogPublished: true, homePrice: null };
      await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, ${JSON.stringify(live)});\nObject.assign(ticketing, ${JSON.stringify(built)});\nObject.assign(theme, ${JSON.stringify(look)});` });
    });
    await page.route('**/ticketingCatalog**', (route) => route.fulfill({
      status: 200, headers: { 'access-control-allow-origin': APP_BASE_URL, 'access-control-allow-headers': 'authorization, content-type, x-firebase-appcheck' }, json: CATALOG,
    }));
    await page.setViewportSize({ width: 390, height: 844 });
    fs.mkdirSync(EVIDENCE, { recursive: true });
    for (const mode of ['light', 'dark']) {
      await theme().set({ ...savedTheme, ...look, mode });
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
      const control = page.locator('#site-top').getByRole('group', { name: 'Site language' });
      await expect(control.getByRole('button')).toHaveCount(2);
      const ticket = page.locator('#site-top').getByRole('link', { name: 'Get tickets' });
      await expect(ticket).toHaveCSS('box-shadow', buttons === 'offset' ? /3px 3px/ : 'none');
      // One shadow, the ticket button's, and none inside the switch.
      expect(await control.evaluate((node) => globalThis.getComputedStyle(node).boxShadow))
        .toBe(await ticket.evaluate((node) => globalThis.getComputedStyle(node).boxShadow));
      const halves = await control.getByRole('button').evaluateAll((nodes) => nodes.map((node) => {
        const { boxShadow, borderTopLeftRadius, borderBottomRightRadius } = globalThis.getComputedStyle(node);
        const { left, right, height } = node.getBoundingClientRect();
        return { boxShadow, outer: node.previousElementSibling ? borderBottomRightRadius : borderTopLeftRadius, left, right, height };
      }));
      const outline = await control.evaluate((node) => parseFloat(globalThis.getComputedStyle(node).borderTopLeftRadius));
      for (const half of halves) {
        expect(half.boxShadow).toBe('none');
        expect(half.height).toBeGreaterThanOrEqual(44);
        // Each outer corner follows the outline it sits in.
        expect(parseFloat(half.outer)).toBe(Math.max(0, outline - 1));
      }
      expect(Math.abs(halves[1].left - halves[0].right)).toBeLessThanOrEqual(1);
      await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
      await page.locator('#site-top').screenshot({ path: path.join(EVIDENCE, `language-switch-${buttons}-${mode}.png`), animations: 'disabled' });
    }
  });
}

test('a wide logo stays on the page with 200% text, in the footer and on the coming-soon page', async ({ page }) => {
  await page.route(/branding.*e2e-wide/, (route) => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="240"><rect width="1200" height="240"/></svg>',
  }));
  await theme().set({ ...savedTheme, logos: { ...savedTheme.logos, primary: 'branding/e2e-wide/logo.svg' } });
  const launch = adminDb().doc('config/launch');
  const savedLaunch = (await launch.get()).data();
  try {
    for (const comingSoon of [false, true]) {
      await launch.set({ ...savedLaunch, comingSoon });
      await setReflowProfile(page, { width: 390 });
      await page.goto(comingSoon ? '/' : '/faq');
      const logo = page.locator(comingSoon ? 'main img[src*="e2e-wide"]' : '.site-footer-logo');
      await logo.scrollIntoViewIfNeeded();
      await expect.poll(() => logo.evaluate((image) => image.naturalWidth)).toBe(1200);
      expect((await logo.boundingBox()).width).toBe(192);
      for (const width of [390, 320]) {
        await setReflowProfile(page, { width, rootSize: 32 });
        await expectPageFits(page);
        const { x, width: wide } = await logo.boundingBox();
        expect(x + wide).toBeLessThanOrEqual(width);
      }
    }
  } finally {
    if (savedLaunch) await launch.set(savedLaunch);
    else await launch.delete();
  }
});

test('a long event name is never cut from 640px, and does not move the page', async ({ page }) => {
  const live = { historicalDemo: false, name: 'North Carolina News, Information and Community Journalism Summit 2027' };
  await event().set({ ...saved, ...live });
  await page.addInitScript(() => {
    globalThis.__shift = 0;
    new PerformanceObserver((list) => {
      for (const change of list.getEntries()) if (!change.hadRecentInput) globalThis.__shift += change.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, ${JSON.stringify(live)});` });
  });
  for (const width of [640, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/faq');
    const title = page.locator('.site-header-title').filter({ visible: true }).first();
    await expect(title).toHaveText(live.name);
    await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
    await page.waitForTimeout(500);
    expect(await title.evaluate((node) => [node.scrollWidth - node.clientWidth, node.scrollHeight - node.clientHeight].every((cut) => cut <= 1)), `the whole name at ${width}px`).toBe(true);
    expect(await page.evaluate(() => globalThis.__shift), `load shift at ${width}px`).toBeLessThan(0.02);
  }
});

test('the event name keeps its words whole on a phone, at 200% text too', async ({ page }) => {
  const NAMES = { 'Rehearsal Summit': 2, 'North Carolina News, Information and Community Journalism Summit 2027': 3 };
  let live;
  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, ${JSON.stringify(live)});\ntheme.phoneHeader = 'auto';` });
  });
  await theme().set({ ...savedTheme, phoneHeader: 'auto' });
  for (const [name, mostLines] of Object.entries(NAMES)) {
    live = { historicalDemo: false, contentLanguages: BILINGUAL, name };
    await event().set({ ...saved, ...live });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/faq');
    const title = page.locator('#site-top .site-header-title').filter({ visible: true }).first();
    await expect(title).toHaveText(name);
    await expect(page.locator('#site-top').getByRole('button', { name: 'Español' })).toBeVisible();
    for (const [width, text] of [[390, '100%'], [390, '200%'], [360, '200%'], [320, '200%']]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate((size) => { globalThis.document.documentElement.style.fontSize = size; return globalThis.document.fonts.ready.then(() => null); }, text);
      // The line of each piece of each word: a whole word has one.
      const words = await title.evaluate((node) => [...node.textContent.matchAll(/\S+/g)].map((word) => {
        const range = globalThis.document.createRange();
        range.setStart(node.firstChild, word.index);
        range.setEnd(node.firstChild, word.index + word[0].length);
        return [...new Set([...range.getClientRects()].map((box) => Math.round(box.top)))];
      }));
      expect(words.every((lines) => lines.length === 1), `${name} at ${width}px and ${text}: ${JSON.stringify(words)}`).toBe(true);
      if (text === '100%') expect(new Set(words.flat()).size, `lines of ${name}`).toBeLessThanOrEqual(mostLines);
    }
  }
});

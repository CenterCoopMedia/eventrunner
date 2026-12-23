// The compact header with a date line (Refs #2073): the navigation keeps one
// row from 1024px, and the bar keeps one height from page to page.
/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminDb } from './helpers.mjs';

const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const theme = () => adminDb().doc('config/theme');
let original;

test.beforeAll(async () => {
  original = (await theme().get()).data();
  await theme().set({ header: 'compact' }, { merge: true });
  await fs.mkdir(EVIDENCE, { recursive: true });
});
test.afterAll(async () => {
  if (original) await theme().set(original);
  else await theme().delete();
});

test('the date line leaves the navigation on one row', async ({ page }) => {
  await page.addInitScript(() => {
    window.shifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 80)) });
    }).observe({ type: 'layout-shift', buffered: true });
  });
  const heights = {};
  for (const width of [390, 1024, 1280, 1440]) for (const address of ['/', '/travel']) {
    const at = `${address} at ${width}px`;
    await page.setViewportSize({ width, height: 800 });
    await page.goto(address);
    await expect(page.locator('.site-header--compact')).toBeVisible();
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const read = () => page.evaluate(() => {
      const bar = document.querySelector('.site-header-bar');
      const links = [...bar.querySelectorAll('.site-header-nav > ul:first-child > li')].filter((item) => item.getClientRects().length);
      return {
        rows: new Set(links.map((item) => Math.round(item.getBoundingClientRect().top))).size,
        height: bar.getBoundingClientRect().height,
        wide: document.documentElement.scrollWidth - document.documentElement.getBoundingClientRect().width,
        moved: window.shifts.reduce((sum, { value }) => sum + value, 0),
        shifts: window.shifts,
      };
    });
    if (width >= 1024) await expect.poll(async () => (await read()).rows, { message: at }).toBe(1);
    const { height, wide, moved, shifts } = await read();
    await page.screenshot({ path: path.join(EVIDENCE, `compact-date-line-${address === '/' ? 'home' : 'travel'}-${width}.png`), animations: 'disabled' });
    expect(wide, at).toBeLessThanOrEqual(1);
    expect.soft(moved, `${at}: ${JSON.stringify(shifts)}`).toBeLessThan(0.005);
    heights[width] ??= height;
    expect(Math.abs(height - heights[width]), at).toBeLessThanOrEqual(1);
  }
  // The type grows a little with the window; a second row would add 44px.
  expect(Math.abs(heights[1024] - heights[1440])).toBeLessThanOrEqual(4);
});

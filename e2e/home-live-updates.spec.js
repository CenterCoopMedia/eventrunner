// The live updates on the home page (#2643): the first answer comes when the
// page is drawn, and moves nothing. The place is kept only on a site with updates.
/* global MutationObserver, document, requestAnimationFrame, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminDb } from './helpers.mjs';

const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const long = 'The shuttle from the station leaves every twenty minutes from the north door. '.repeat(6);
const at = (minute) => `2031-03-10T09:${minute}:00Z`;
const ANSWERS = {
  none: { rows: [], says: 'No updates yet.' },
  failure: { rows: [], failed: true, says: 'The updates could not be loaded.' },
  one: { rows: [{ id: 'a', message: 'The doors open at nine.', postedAt: at('10') }], says: 'The doors open at nine.' },
  long: { rows: [{ id: 'a', message: long, category: 'Transport and parking', audience: 'attendees', pinned: true, postedAt: at('10') }], says: 'The shuttle', more: 'Show the full update' },
  several: {
    rows: ['40', '30', '20', '10'].map((minute) => ({ id: minute, message: `Posted at ${minute}.`, postedAt: at(minute) }))
      .concat({ id: 'pinned', message: 'Lunch is on the second floor.', category: 'Food', pinned: true, postedAt: at('00') }),
    says: 'Lunch is on the second floor.',
    more: 'Show all 5 updates',
  },
};
let features;

// The source files, because the module that gets the answer is replaced.
test.use({ bundled: false });

test.beforeAll(async () => {
  const doc = adminDb().doc('config/features');
  features = (await doc.get()).data();
  await doc.set({ liveUpdates: true }, { merge: true });
});
test.afterAll(async () => {
  if (features) await adminDb().doc('config/features').set(features);
});

const answerLate = (page) => page.route('**/src/lib/liveUpdatesSource.js*', (route) => route.fulfill({
  contentType: 'text/javascript',
  body: 'export const subscribeLiveUpdates = (audiences, next) => { window.answer = () => next(window.given.rows, window.given.failed); return () => {}; };',
}));

test('a site with no updates has no empty part', async ({ page }) => {
  await answerLate(page);
  await page.addInitScript(() => { window.given = { rows: [], failed: false }; });
  await page.goto('/');
  await page.waitForFunction(() => typeof window.answer === 'function');
  const part = page.getByRole('region', { name: 'Live updates' });
  await expect(part).toHaveCount(0);
  await page.evaluate(() => new Promise((done) => { window.answer(); requestAnimationFrame(() => requestAnimationFrame(done)); }));
  await expect(part).toHaveCount(0);
});

// At 320 the sentence about the connection takes more than the two lines of an update.
for (const width of [320, 390, 1440]) for (const [name, { rows, failed = false, says, more }] of Object.entries(ANSWERS)) {
  test(`a late answer (${name}) moves nothing at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await answerLate(page);
    await page.addInitScript((given) => {
      window.given = given;
      // The served head of a site with updates (functions/src/public/oldCopy.cjs).
      new MutationObserver((_, observer) => {
        if (!document.head) return;
        observer.disconnect();
        const mark = document.createElement('meta');
        mark.name = 'eventrunner-live-updates';
        document.head.append(mark);
      }).observe(document, { childList: true, subtree: true });
      window.shifts = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 80)) });
      }).observe({ type: 'layout-shift' });
    }, { rows, failed });
    await page.goto('/');
    const part = page.getByRole('region', { name: 'Live updates' });
    await expect(part.getByText('Loading the updates…')).toBeVisible();
    await page.waitForFunction(() => typeof window.answer === 'function');
    await page.evaluate(() => document.fonts.ready);
    const places = () => page.locator('#main-content h2, #main-content section, #site-footer').evaluateAll((nodes) => nodes.map((node) => {
      const { top, height } = node.getBoundingClientRect();
      return [top + window.scrollY, height];
    }));
    await part.scrollIntoViewIfNeeded();
    // The rest of the page is drawn: two readings in a row are the same.
    let before;
    await expect.poll(async () => {
      const last = before;
      before = await places();
      return JSON.stringify(last) === JSON.stringify(before);
    }, { intervals: [500] }).toBe(true);
    expect(before.length).toBeGreaterThan(3);
    await fs.mkdir(EVIDENCE, { recursive: true });
    await page.screenshot({ path: path.join(EVIDENCE, `home-live-updates-${name}-${width}-wait.png`) });
    await page.evaluate(() => { window.shifts = []; window.answer(); });
    await expect(part.getByText(says)).toBeVisible();
    await page.screenshot({ path: path.join(EVIDENCE, `home-live-updates-${name}-${width}-answer.png`) });
    expect(await places()).toEqual(before);
    const shifts = await page.evaluate(() => window.shifts);
    expect(shifts.reduce((sum, { value }) => sum + value, 0), JSON.stringify(shifts)).toBeLessThan(0.005);

    if (!more) {
      await expect(part.getByRole('button')).toHaveCount(0);
      return;
    }
    await part.getByRole('button', { name: more }).click();
    await expect(part.getByRole('listitem')).toHaveCount(rows.length);
    await expect(part.getByRole('list')).toBeFocused();
    await expect(part.getByText(rows.at(name === 'long' ? 0 : 3).message.trim())).toBeVisible();
    await page.screenshot({ path: path.join(EVIDENCE, `home-live-updates-${name}-${width}-open.png`) });
  });
}

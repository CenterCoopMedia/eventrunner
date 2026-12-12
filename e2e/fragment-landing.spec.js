// A fragment link waits for a target the page has not drawn yet (#1584). A
// reader who scrolls while it waits cancels the landing; layout that moves
// the page does not. jsdom cannot show the order in which a browser
// dispatches a layout scroll, so this runs in Chromium and WebKit
// (PLAYWRIGHT_FRAGMENT_LANDING; WebKit dispatches a clamp before its
// observers run).
import { expect, test } from '@playwright/test';

const nextFrames = (page) => page.evaluate(() => new Promise((resolve) => {
  globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve));
}));
const scrollY = (page) => page.evaluate(() => Math.round(globalThis.scrollY));
const maxScroll = (page) => page.evaluate(() => globalThis.document.documentElement.scrollHeight - globalThis.innerHeight);

/** Follow a footer link from 1500 px down a long page, with no pointer or key event. */
async function followFooterLink(page, placeholder, block, swap = '') {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/test-fixtures/fragment-landing/index.html?placeholder=${placeholder}&block=${block}${swap}`);
  await page.evaluate(() => globalThis.scrollTo(0, 1500));
  await expect.poll(() => scrollY(page)).toBe(1500);
  await page.evaluate(() => globalThis.document.getElementById('go').click());
  await expect.poll(() => page.evaluate(() => typeof globalThis.fixture)).toBe('object');
}

for (const [swap, how] of [['', 'shrinks in place'], ['&replace', 'replaces its placeholder']]) {
  test(`lands on the footer after a block that ${how} clamps the offset`, async ({ page }) => {
    await followFooterLink(page, 1000, 100, swap);
    await page.evaluate(() => globalThis.fixture.swap());
    await expect.poll(() => scrollY(page)).toBe(700);
    await nextFrames(page);
    await page.evaluate(() => globalThis.fixture.draw());
    await expect.poll(async () => (await scrollY(page)) - (await maxScroll(page))).toBe(0);
    await expect(page.locator('#site-footer')).toBeInViewport();
  });
}

test('lands on the footer after a taller block loads above the reader', async ({ page }) => {
  await followFooterLink(page, 1000, 1600);
  await page.evaluate(() => globalThis.fixture.swap());
  await nextFrames(page);
  await page.evaluate(() => globalThis.fixture.draw());
  await expect.poll(async () => (await scrollY(page)) - (await maxScroll(page))).toBe(0);
  await expect(page.locator('#site-footer')).toBeInViewport();
});

test('stays where the reader scrolled, which sends no input event', async ({ page }) => {
  await followFooterLink(page, 1000, 1000);
  await page.evaluate(() => globalThis.scrollTo(0, 1300));
  await nextFrames(page);
  await page.evaluate(() => globalThis.fixture.draw());
  await expect(page.locator('#site-footer')).toBeVisible();
  await page.evaluate(() => globalThis.document.fonts.ready);
  await nextFrames(page);
  expect(await scrollY(page)).toBe(1300);
});

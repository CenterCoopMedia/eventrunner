// The page's one divider ornament (issue #2065, lib/openingDivider.js).
// With the set's divider on, a page draws it once, above the first section
// heading after the opening, across that block's full width; every other
// section opens on the hairline rule. jsdom has no layout, so the drawn
// ornament and the rules given up to it are checked here, in Chromium.
/* global document, getComputedStyle */
import { test, expect } from './fixtures.mjs';
import { adminDb } from './helpers.mjs';

test.use({ trace: 'off' });

function ruleFacts(page) {
  return page.evaluate(() => {
    const main = document.querySelector('main');
    const openings = [...main.querySelectorAll('[data-opening]')];
    const ornament = openings[0] ? getComputedStyle(openings[0], '::after') : null;    const shown = (element) => getComputedStyle(element).display !== 'none' && element.getBoundingClientRect().height > 0;
    const rules = [...main.querySelectorAll('.section-boundary > :first-child')].map((rule) => ({
      head: rule.parentElement.querySelector('.section-head')?.textContent.trim() ?? '',
      shown: shown(rule),
      hairline: rule.classList.contains('border-t-hairline'),
    }));
    return {
      openings: openings.length,
      opening: openings[0]?.className ?? null,
      next: openings[0]?.querySelector('.section-head')?.textContent.trim() ?? null,
      ornamentWidth: ornament ? parseFloat(ornament.width) : 0,
      blockWidth: openings[0]?.getBoundingClientRect().width ?? 0,
      dividers: [...main.querySelectorAll('.motif--divider, .motif-art--divider')].filter(shown).length,
      // Atlas draws its coordinate sheet with each .map-grid's ::before.
      sheets: [...main.querySelectorAll('.map-grid')].map((grid) => getComputedStyle(grid, '::before').backgroundImage),
      rules,
    };
  });
}

test.describe('the set’s divider', () => {
  // The plain home page draws the divider. The card looks do not: the change
  // of ground is their boundary (e2e/home-look.spec.js).
  let saved;
  test.beforeAll(async () => {
    saved = (await adminDb().doc('config/theme').get()).data();
    await adminDb().doc('config/theme').set({ ...saved, homeLook: 'plain', setDividers: true, motifSet: 'botanical' });
  });
  test.afterAll(async () => {
    await adminDb().doc('config/theme').set(saved);
  });

  test('opens Home once, above both columns of the summary row', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/');
    await expect(page.locator('main [data-opening]')).toHaveCount(1, { timeout: 20_000 });
    const facts = await ruleFacts(page);
    expect(facts.opening).toContain('stage-row');
    expect(facts.dividers).toBe(0);
    expect(facts.ornamentWidth).toBeCloseTo(facts.blockWidth, 0);
    // Both columns' heads give their rule to the one drawing; every later
    // section keeps a hairline.
    const [dates, keyFacts, ...rest] = facts.rules.filter((rule) => rule.head);
    expect([dates.shown, keyFacts.shown]).toEqual([false, false]);
    expect(rest.length).toBeGreaterThan(0);
    for (const rule of rest.filter((item) => item.shown)) expect(rule.hairline).toBe(true);

    // A full-page capture resizes the viewport; the marks hold through it.
    await page.screenshot({ fullPage: true });
    const [datesAfter, keyFactsAfter] = (await ruleFacts(page)).rules.filter((rule) => rule.head);
    expect([datesAfter.shown, keyFactsAfter.shown]).toEqual([false, false]);
  });

  test('gives up only the first column’s rule where the row stacks on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.locator('main [data-opening]')).toHaveCount(1, { timeout: 20_000 });
    const [dates, keyFacts] = (await ruleFacts(page)).rules.filter((rule) => rule.head);
    expect(dates.shown).toBe(false);
    expect(keyFacts.shown).toBe(true);
    expect(keyFacts.hairline).toBe(true);
  });

  test('opens an inner page above its first section heading, past the page header', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/travel');
    await expect(page.locator('main [data-opening]')).toHaveCount(1, { timeout: 20_000 });
    const facts = await ruleFacts(page);
    expect(facts.next).toMatch(/^Venue/);
    expect(facts.dividers).toBe(0);
  });

  for (const width of [390, 1440]) test(`stays clear of the title block on the schedule: ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/schedule');
    await expect(page.locator('main .schedule-screen[data-opening]')).toHaveCount(1, { timeout: 20_000 });
    await page.evaluate(() => document.fonts.ready);
    const gap = await page.locator('main .schedule-screen').evaluate((screen) => screen.getBoundingClientRect().top - screen.previousElementSibling.getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(16);
  });

  test('leaves Atlas’s coordinate sheet on the schedule block it opens', async ({ page }) => {
    await adminDb().doc('config/theme').set({ ...saved, homeLook: 'plain', setDividers: true, motifSet: 'botanical', preset: 'atlas' });
    try {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/schedule');
      await expect(page.locator('main [data-opening]')).toHaveCount(1, { timeout: 20_000 });
      await expect(page.locator('main .map-grid').first()).toBeVisible();
      const facts = await ruleFacts(page);
      expect(facts.ornamentWidth).toBeGreaterThan(0);
      expect(facts.sheets.length).toBeGreaterThan(0);
      for (const sheet of facts.sheets) expect(sheet).toContain('linear-gradient');
      // Where a day's block is itself the opening (My Schedule's first day),
      // it draws the ornament and keeps its sheet. The seeded Schedule opens
      // on the screen around the days, so the mark is moved onto the first
      // day to read the CSS for that case; the marker watches the page's
      // children, not its attributes, so the moved mark holds.
      const moved = await page.evaluate(() => {
        const main = document.querySelector('main');
        main.querySelector('[data-opening]').removeAttribute('data-opening');
        const day = main.querySelector('.map-grid');
        day.setAttribute('data-opening', '');
        return {
          sheet: getComputedStyle(day, '::before').backgroundImage,
          ornament: parseFloat(getComputedStyle(day, '::after').width) || 0,
        };
      });
      expect(moved.sheet).toContain('linear-gradient');
      expect(moved.ornament).toBeGreaterThan(0);
    } finally {
      await adminDb().doc('config/theme').set({ ...saved, homeLook: 'plain', setDividers: true, motifSet: 'botanical' });
    }
  });
});

test('a site with the divider off has no mark and no ornament', async ({ page }) => {
  const saved = (await adminDb().doc('config/theme').get()).data();
  expect(saved.setDividers).not.toBe(true);
  expect(saved.motifArt?.divider).toBeFalsy();
  await page.goto('/');
  await expect(page.locator('main h1').first()).toBeVisible();
  await expect(page.locator('main')).not.toHaveAttribute('data-opening-divider');
  await expect(page.locator('main [data-opening], main [data-opening-boundary]')).toHaveCount(0);
});

test('the day buttons on a card schedule stay in place while the reader searches', async ({ page }) => {
  const theme = adminDb().doc('config/theme');
  const saved = (await theme.get()).data();
  await theme.set({ scheduleLayout: 'cards' }, { merge: true });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/schedule');
    const bar = page.locator('.schedule-screen--cards .schedule-bar');
    await expect(bar).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => document.fonts.ready);
    const top = () => bar.evaluate((node) => ({ days: Math.round(node.firstElementChild.getBoundingClientRect().top), bar: Math.round(node.getBoundingClientRect().height) }));
    const before = await top();
    await page.getByRole('searchbox').fill('zzzz');
    await expect(page.getByText(/match “zzzz”/).first()).toBeVisible();
    const after = await top();
    expect(after.bar, 'the search result makes the bar taller').toBeGreaterThan(before.bar);
    expect(after.days).toBe(before.days);
  } finally {
    await theme.set(saved);
  }
});

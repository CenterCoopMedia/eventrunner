// Playbill's schedule as a running order (#550): a title, a dotted line after
// its last word, then the end time and the room, with long titles too.
import { createRequire } from 'node:module';
import { test, expect } from './fixtures.mjs';
import { adminDb, brokenWords, setBuiltContent } from './helpers.mjs';

const { BUTTON_TEXT_COLORS_FOR } = createRequire(import.meta.url)('../packages/shared/src/buttonStyle.cjs');

test.use({ trace: 'off', screenshot: 'off' });

const DAY = 'playbill-day';
const LONG = 'Cómo contar la reconstrucción de un vecindario después de una inundación, con documentos públicos y las voces de sus habitantes';
const SESSIONS = [
  { id: 'program-welcome', title: 'Welcome', startTime: '09:00', endTime: '09:45', location: 'Main hall' },
  { id: 'program-long', title: LONG, startTime: '10:00', endTime: '11:00', location: 'Auditorio principal de la Biblioteca Pública' },
];
const event = () => adminDb().doc('config/event');
const theme = () => adminDb().doc('config/theme');
let saved;
let savedTheme;
let putContentBack;

test.beforeAll(async () => {
  putContentBack = await setBuiltContent();
  saved = (await event().get()).data();
  savedTheme = (await theme().get()).data();
  await event().set({ ...saved, historicalDemo: false, tracks: [], days: [{ id: DAY, label: 'Day 1', date: '2099-03-15' }] });
  await theme().set({ ...savedTheme, preset: 'playbill', optionPicks: {}, cards: '', scheduleLayout: 'cards', mode: 'light' });
  const batch = adminDb().batch();
  for (const { id, ...session } of SESSIONS) batch.set(adminDb().doc(`cmsSchedule/${id}`), { ...session, dayId: DAY, description: '', speakerIds: [], visible: true, order: 0 });
  await batch.commit();
});
test.afterAll(async () => {
  const batch = adminDb().batch();
  for (const { id } of SESSIONS) batch.delete(adminDb().doc(`cmsSchedule/${id}`));
  await batch.commit();
  await event().set(saved);
  await theme().set(savedTheme);
  await putContentBack?.();
});

const tile = (page, name) => page.locator('.session-tile', { has: page.getByRole('heading', { name }) });
const open = async (page, width) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/schedule');
  await expect(page.locator('html')).toHaveAttribute('data-live-data', 'ready');
  await expect(tile(page, 'Welcome')).toBeVisible();
  await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
};

test('sets each session as a title, a dotted line, its end and its room', async ({ page }) => {
  await open(page, 1440);
  for (const { title, location } of SESSIONS) {
    const line = await tile(page, title).evaluate((node) => {
      const [heading, credit, text] = ['.session-tile__title', '.session-tile__credit', '.session-tile__title a'].map((selector) => node.querySelector(selector));
      const range = globalThis.document.createRange();
      range.selectNodeContents(text);
      const words = [...range.getClientRects()].at(-1);
      const line = heading.getBoundingClientRect();
      return { afterWords: line.right - words.right, gap: credit.getBoundingClientRect().left - line.right, end: line.bottom - words.bottom, lineHeight: words.height };
    });
    // The dots have room after the last word, and the detail is after them. No
    // empty line stands under the title, so the dots are on its last line.
    expect(line.afterWords, title).toBeGreaterThanOrEqual(20);
    expect(line.gap, title).toBeGreaterThanOrEqual(0);
    expect(line.end, title).toBeLessThan(line.lineHeight / 2);
    await expect(tile(page, title).locator('.session-tile__credit')).toContainText(location);
  }
  await page.getByRole('link', { name: LONG }).click();
  await expect(page).toHaveURL(/\/schedule\/program-long/);
});

test('fits a phone, with large text too', async ({ page }) => {
  await open(page, 390);
  const [title, credit] = await Promise.all(['.session-tile__title', '.session-tile__credit'].map((selector) => tile(page, LONG).locator(selector).boundingBox()));
  expect(credit.y).toBeGreaterThanOrEqual(title.y + title.height);
  // The bookmark's tap area reaches 4px past its icon, into the page margin.
  for (const [width, text] of [[320, '100%'], [390, '200%']]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((size) => { globalThis.document.documentElement.style.fontSize = size; }, text);
    const beyond = await page.locator('.schedule-cards--program').evaluate((list) => {
      const edge = list.getBoundingClientRect().right + 1;
      return [...list.querySelectorAll('*')].filter((node) => !node.closest('svg, .sr-only, .session-tile__keep') && node.getBoundingClientRect().right > edge).map((node) => node.className || node.tagName);
    });
    expect(beyond, `${width}px at ${text}`).toEqual([]);
  }
});

test('keeps the words of a title whole on the session’s own page', async ({ page }) => {
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/schedule/program-long');
    const title = page.locator('.session-head h1');
    await expect(title).toHaveText(LONG);
    await expect.poll(() => brokenWords(title), { message: `${width}px` }).toEqual([]);
  }
});

test('keeps every button color readable on the title page', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-live-data', 'ready');
  const low = await page.locator('[data-home-form="title-page"] .event-hero__copy').evaluate((copy, pairs) => {
    const style = globalThis.getComputedStyle(copy);
    const token = { ink: 'text-primary', 'ink-muted': 'text-secondary' };
    const light = (name) => style.getPropertyValue(`--color-${token[name] ?? name}-rgb`).trim().split(/[\s,]+/)
      .map((part) => part / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4))
      .reduce((sum, part, index) => sum + part * [0.2126, 0.7152, 0.0722][index], 0);
    const ratio = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
    return Object.entries(pairs).flatMap(([ground, words]) => words.map((word) => [`${word} on ${ground}`, ratio(ground, word)])).filter(([, value]) => !(value >= 4.5));
  }, BUTTON_TEXT_COLORS_FOR);
  expect(low).toEqual([]);
});

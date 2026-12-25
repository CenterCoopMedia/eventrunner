// Listings' schedule as a broadcast guide (#550): time runs across and each
// room is a line, a phone has the sessions in time order with the room on
// each, and nothing runs off the side at 200% text.
import { test, expect } from './fixtures.mjs';
import { adminDb, brokenWords, setBuiltContent } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

const DAY = 'listings-day';
const at = (id, startTime, endTime, location, more = {}) => ({
  id: `guide-${id}`, dayId: DAY, title: `Session ${id}`, startTime, endTime, location, description: '', speakerIds: [], visible: true, order: 0, ...more,
});
const SESSIONS = [
  at('welcome', '09:00', '09:45', 'Auditorio principal de la Biblioteca Pública'),
  at('budget', '10:00', '11:00', 'River room', { title: 'Reading a county budget with internationalized spreadsheets' }),
  at('audio', '10:00', '12:30', 'Studio'),
  at('records', '11:15', '12:00', 'River room'),
  at('lunch', '12:30', '13:30', ''),
  at('storm', '13:30', '14:00', 'Studio'),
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
  await theme().set({ ...savedTheme, preset: 'listings', optionPicks: {}, cards: '', scheduleLayout: 'cards', mode: 'light' });
  const batch = adminDb().batch();
  for (const { id, ...session } of SESSIONS) batch.set(adminDb().doc(`cmsSchedule/${id}`), session);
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

const box = (locator) => locator.boundingBox();
const card = (page, name) => page.locator('.session-tile', { has: page.getByRole('heading', { name }) });
const open = async (page, width) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/schedule');
  await expect(page.locator('html')).toHaveAttribute('data-live-data', 'ready');
  await expect(card(page, 'Session welcome')).toBeVisible();
  await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
};

test('runs time across and sets each room on a line', async ({ page }) => {
  await open(page, 1440);
  // Five start times are a block of three and a block of two.
  const bands = page.locator('.listings__band');
  expect(await bands.evaluateAll((all) => all.map((band) => band.querySelectorAll('.schedule-slot').length))).toEqual([3, 2]);
  const [budget, audio, records] = [await box(card(page, 'Reading a county budget')), await box(card(page, 'Session audio')), await box(card(page, 'Session records'))];
  // One room is one line, and one start is one column.
  expect(records.y).toBeCloseTo(budget.y, 0);
  expect(audio.x).toBeCloseTo(budget.x, 0);
  // A session runs on past each start before its end.
  expect(audio.x + audio.width).toBeCloseTo(records.x + records.width, 0);
  expect(audio.y).toBeGreaterThanOrEqual(budget.y + budget.height);
  // The room's name is whole, and level with its line.
  const line = page.locator('.listings__line', { hasText: 'River room' }).first();
  expect((await box(line)).y).toBeCloseTo(budget.y, 0);
  const cut = await page.locator('.listings__line span').evaluateAll((names) => names.filter((name) => name.scrollWidth > name.clientWidth || name.scrollHeight > name.parentElement.clientHeight).length);
  expect(cut).toBe(0);
  await page.getByRole('link', { name: 'Session records' }).click();
  await expect(page).toHaveURL(/\/schedule\/guide-records/);
});

test('has the sessions in time order on a phone, each with its room', async ({ page }) => {
  await open(page, 390);
  const tops = await page.locator('.session-tile').evaluateAll((all) => all.map((tile) => tile.getBoundingClientRect().top));
  expect(tops).toHaveLength(SESSIONS.length);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  await expect(page.locator('.listings__line').first()).toBeHidden();
  await expect(card(page, 'Session records').locator('.listings__plate')).toBeVisible();
  // Forced colors drop the plate's fill, so an edge takes its place.
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(page.locator('.listings__plate').first()).toHaveCSS('border-top-width', '1px');
  await page.emulateMedia({ forcedColors: 'none' });

  for (const [width, text] of [[320, '100%'], [390, '200%']]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((size) => { globalThis.document.documentElement.style.fontSize = size; }, text);
    const beyond = await page.locator('.listings').evaluate((guide) => {
      const edge = guide.getBoundingClientRect().right + 1;
      return [...guide.querySelectorAll('*')].filter((node) => !node.closest('svg, .sr-only') && node.getBoundingClientRect().right > edge).map((node) => node.className || node.tagName);
    });
    expect(beyond, `${width}px at ${text}`).toEqual([]);
  }
});

test('keeps the words of a title whole on the session’s own page', async ({ page }) => {
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/schedule/guide-budget');
    const title = page.locator('.session-head h1');
    await expect(title).toHaveText(SESSIONS[1].title);
    await expect.poll(() => brokenWords(title), { message: `${width}px` }).toEqual([]);
  }
});

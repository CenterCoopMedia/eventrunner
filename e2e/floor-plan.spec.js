// Gallery's schedule as a floor plan (#550): each session is level with its
// hour and inside its room's walls, a load moves nothing, a phone has the
// rooms one after the other, and nothing runs off the side at 200% text.
import { test, expect } from './fixtures.mjs';
import { adminDb, setBuiltContent } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

const DAY = 'floor-plan-day';
const at = (id, startTime, endTime, location, more = {}) => ({
  id: `floor-${id}`, dayId: DAY, title: `Session ${id}`, startTime, endTime, location, description: '', speakerIds: [], visible: true, order: 0, ...more,
});
const SESSIONS = [
  at('welcome', '09:00', '09:45', 'Main hall'),
  at('budget', '10:00', '11:00', 'River room', { title: 'Reading a county budget with internationalized spreadsheets' }),
  at('donors', '10:00', '11:00', 'Main hall'),
  at('lunch', '12:00', '13:00', ''),
  at('audio', '13:30', '14:00', 'Studio'),
  at('storm', '13:30', '14:00', 'Library'),
  at('records', '14:30', '15:00', 'Courtyard tent'),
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
  await theme().set({ ...savedTheme, preset: 'gallery', optionPicks: {}, cards: '', scheduleLayout: 'cards', mode: 'light' });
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
const open = async (page, width) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/schedule');
  await expect(page.locator('html')).toHaveAttribute('data-live-data', 'ready');
  await expect(page.getByRole('region', { name: 'Main hall' })).toBeVisible();
  await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
};

test('sets the rooms side by side, each session level with its hour', async ({ page }) => {
  await open(page, 1440);
  // Five rooms are a row of three and a row of two.
  const floors = page.locator('.floor-plan__floor');
  await expect(floors).toHaveCount(2);
  expect(await floors.evaluateAll((all) => all.map((floor) => floor.querySelectorAll('.floor-plan__room').length))).toEqual([3, 2]);
  const card = (name) => page.locator('.session-tile', { has: page.getByRole('heading', { name }) });
  const [donors, budget] = [await box(card('Session donors')), await box(card('Reading a county budget'))];
  expect(donors.y).toBeCloseTo(budget.y, 0);
  const ten = await box(floors.first().locator('.floor-plan__time', { hasText: '10:00' }));
  expect(ten.y).toBeCloseTo(donors.y, 0);
  // Each card is between its own room's walls.
  for (const room of await page.locator('.floor-plan__room').all()) {
    const walls = await box(room);
    for (const tile of await room.locator('.session-tile').all()) {
      const inside = await box(tile);
      expect(inside.x).toBeGreaterThanOrEqual(walls.x + 4);
      expect(inside.x + inside.width).toBeLessThanOrEqual(walls.x + walls.width - 4);
      expect(inside.y + inside.height).toBeLessThan(walls.y + walls.height);
    }
  }
  // Lunch has no room: it runs across all of them and covers no other card.
  const lunch = await box(card('Session lunch'));
  const first = await box(floors.first());
  expect(lunch.width).toBeGreaterThan(first.width * .8);
  expect(lunch.y).toBeGreaterThan(budget.y + budget.height);
  // The cards under that row's layer still take a press.
  await page.getByRole('link', { name: 'Session welcome' }).click();
  await expect(page).toHaveURL(/\/schedule\/floor-welcome/);
});

test('has the rooms one after the other on a phone, with a link to each', async ({ page }) => {
  await open(page, 390);
  const rooms = await page.locator('.floor-plan__room').evaluateAll((all) => all.map((room) => Math.round(room.getBoundingClientRect().left)));
  expect(new Set(rooms).size).toBe(1);
  await expect(page.locator('.floor-plan__time').first()).toBeHidden();
  // Each card shows its end time and the time zone, not only the large start.
  const time = page.locator('.session-tile', { hasText: 'Session welcome' }).locator('.session-tile__fact').first();
  await expect(time).toContainText(/9:45 AM [A-Z]/);
  expect((await box(time)).width).toBeGreaterThan(80);
  // Forced colors drop the card's fill, so an edge takes its place.
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(page.locator('.session-tile').first()).toHaveCSS('border-top-width', '1px');
  await page.emulateMedia({ forcedColors: 'none' });
  const link = page.getByRole('navigation', { name: 'Rooms' }).getByRole('link', { name: 'River room' });
  expect((await box(link)).height).toBeGreaterThanOrEqual(44);
  await link.focus();
  await page.keyboard.press('Enter');
  const heading = page.getByRole('heading', { name: 'River room' });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();

  for (const [width, text] of [[320, '100%'], [390, '200%']]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((size) => { globalThis.document.documentElement.style.fontSize = size; }, text);
    const beyond = await page.locator('.floor-plan').evaluate((plan) => {
      const edge = plan.getBoundingClientRect().right + 1;
      return [...plan.querySelectorAll('*')].filter((node) => !node.closest('svg') && node.getBoundingClientRect().right > edge).map((node) => node.className || node.tagName);
    });
    expect(beyond, `${width}px at ${text}`).toEqual([]);
  }
});

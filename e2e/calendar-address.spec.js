// The private calendar address against the emulators (issue #2273): what an
// attendee presses on My schedule, and what a calendar app with no sign-in
// then receives at that address.
import fs from 'node:fs/promises';
import { test, expect } from './fixtures.mjs';
import { FUNCTIONS_ORIGIN, PORTS, adminAuth, adminDb, callFunction, ensureUser, idTokenFor, signIn } from './helpers.mjs';

const FLAGS = ['schedule', 'sessionBookmarks', 'icsExport'];
const SHOTS = 'test-results/calendar-address';
let db;
let uid;
let email;
let ids;
let savedFeatures;
let savedTheme;

/** The feed function at an address, as Hosting forwards it. */
const feed = (address) => fetch(`${FUNCTIONS_ORIGIN}/calendarFeed${new URL(address).pathname}`);
const entries = (body) => [...body.matchAll(/^UID:([^@]*)@/gm)].map((match) => match[1]);

test.beforeEach(async () => {
  expect(process.env.FIRESTORE_EMULATOR_HOST).toBeTruthy();
  db = adminDb();
  const stamp = `${Date.now()}-${test.info().retry}`;
  email = `calendar-address-${stamp}@example.test`;
  uid = await ensureUser(email);
  ids = [`calendar-a-${stamp}`, `calendar-b-${stamp}`];
  savedFeatures = (await db.doc('config/features').get()).data();
  savedTheme = (await db.doc('config/theme').get()).data() ?? {};
  // Follow the browser's mode, so one page draws light and dark.
  await db.doc('config/theme').set({ mode: 'system' }, { merge: true });
  const { days } = (await db.doc('config/event').get()).data();
  await db.doc('config/features').set({ ...savedFeatures, ...Object.fromEntries(FLAGS.map((key) => [key, true])) });
  await db.doc(`users/${uid}`).set({ email, displayName: 'Calendar reader', profileVisibility: 'private', registrationStatus: 'approved', role: 'attendee' });
  await Promise.all(ids.map((id, index) => db.doc(`cmsSchedule/${id}`).set({
    title: `Calendar session ${index + 1}`, visible: true, type: 'panel', dayId: days[0].id,
    startTime: `1${index}:00`, endTime: `1${index}:45`, location: 'Room 2', speakerIds: [], order: 900 + index,
  })));
  await Promise.all(ids.map((id) => db.doc(`users/${uid}/bookmarks/${id}`).set({ bookmarkedAt: new Date() })));
});

test.afterEach(async () => {
  await db.doc('config/features').set(savedFeatures);
  await db.doc('config/theme').set(savedTheme);
  await adminAuth().deleteUser(uid);
  await Promise.all([
    ...ids.flatMap((id) => [db.doc(`cmsSchedule/${id}`).delete(), db.doc(`users/${uid}/bookmarks/${id}`).delete()]),
    db.doc(`calendar_addresses/${uid}`).delete(), db.doc(`schedule_shares/${uid}`).delete(), db.doc(`users/${uid}`).delete(),
  ]);
});

async function openCard(page) {
  await page.goto('/schedule/mine');
  await expect(page.getByRole('heading', { name: 'Calendar session 2' })).toBeVisible();
  return page.getByRole('region', { name: 'Keep my calendar up to date' });
}

test('an attendee makes, replaces and turns off a private calendar address', async ({ page }) => {
  await signIn(page, email);
  const card = await openCard(page);
  expect((await db.doc(`calendar_addresses/${uid}`).get()).exists).toBe(false);

  await card.getByRole('button', { name: 'Show my calendar address' }).click();
  const field = card.getByRole('textbox', { name: 'Your private calendar address' });
  await expect(field).toHaveValue(/\/calendar\/[\w-]{43}\.ics$/);
  const first = await field.inputValue();
  expect(first).not.toContain(uid);
  const response = await feed(first);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/calendar');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-robots-tag')).toBe('noindex');
  const body = await response.text();
  expect(entries(body)).toEqual(ids);
  expect(body).not.toContain('Calendar reader');
  expect(body).not.toContain(email);

  // Another visit shows the same address.
  await (await openCard(page)).getByRole('button', { name: 'Show my calendar address' }).click();
  await expect(field).toHaveValue(first);

  // An un-saved session leaves the calendar.
  await db.doc(`users/${uid}/bookmarks/${ids[1]}`).delete();
  await expect.poll(async () => entries(await (await feed(first)).text()), { timeout: 20_000 }).toEqual([ids[0]]);

  await card.getByRole('button', { name: 'Get a new address' }).click();
  await card.getByRole('button', { name: 'Replace my address' }).click();
  await expect(field).not.toHaveValue(first);
  const second = await field.inputValue();
  expect((await feed(first)).status).toBe(404);
  expect((await feed(second)).status).toBe(200);

  await card.getByRole('button', { name: 'Turn off' }).click();
  await card.getByRole('button', { name: 'Turn off my address' }).click();
  await expect(card.getByRole('status')).toHaveText(/^Your address is off/);
  expect((await feed(second)).status).toBe(404);
  expect((await db.doc(`calendar_addresses/${uid}`).get()).exists).toBe(false);
});

test('presses that arrive together leave one address', async () => {
  const token = await idTokenFor(uid);
  const send = async (body) => (await callFunction('calendarAddress', body, token)).body.address;
  const made = await Promise.all([1, 2, 3].map(() => send({ action: 'create' })));
  expect(new Set(made).size).toBe(1);
  const replaced = await Promise.all([1, 2, 3].map(() => send({ action: 'replace', replaces: made[0] })));
  expect(new Set(replaced).size).toBe(1);
  expect(replaced[0]).not.toBe(made[0]);
  expect((await feed(made[0])).status).toBe(404);
  expect((await feed(replaced[0])).status).toBe(200);
});

for (const width of [390, 1440]) {
  test(`the card moves nothing on a slow network at ${width}px`, async ({ page }) => {
    await fs.mkdir(SHOTS, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, email);
    const card = await openCard(page);
    await page.route(`http://127.0.0.1:${PORTS.functions}/**/calendarAddress`, async (route) => {
      await new Promise((resolve) => { setTimeout(resolve, 1500); });
      await route.continue();
    });
    await page.evaluate(() => globalThis.document.fonts.ready);
    const button = card.getByRole('button', { name: 'Show my calendar address' });
    await button.scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      globalThis.cardShift = 0;
      new globalThis.PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.cardShift += entry.value;
      }).observe({ type: 'layout-shift' });
    });
    await button.click();
    await expect(card.getByRole('textbox')).toHaveValue(/\.ics$/);
    await expect(card.getByRole('status')).toHaveText('Your address is ready.');
    await page.waitForTimeout(300);
    // `card` as a visitor sees it, before the later presses change it.
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator('html')).toHaveAttribute('data-mode', colorScheme);
      await card.screenshot({ path: `${SHOTS}/${width}-${colorScheme}.png` });
    }
    await card.getByRole('button', { name: 'Get a new address' }).click();
    await card.getByRole('button', { name: 'Replace my address' }).click();
    await expect(card.getByRole('status')).toHaveText(/^This is your new address/);
    await card.getByRole('button', { name: 'Turn off' }).click();
    await card.getByRole('button', { name: 'Turn off my address' }).click();
    await expect(card.getByRole('status')).toHaveText(/^Your address is off/);
    await page.waitForTimeout(300);
    const shift = await page.evaluate(() => globalThis.cardShift);
    test.info().annotations.push({ type: 'layout-shift', description: `${width}px: ${shift.toFixed(4)}` });
    console.log(`calendar card layout shift at ${width}px: ${shift.toFixed(4)}`);
    expect(shift).toBe(0);
    expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

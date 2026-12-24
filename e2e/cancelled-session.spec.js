/* global document */
// A cancelled session against the emulators (issue #2274): staff mark it and
// publish, readers see it said in words, the server takes no new save, the
// calendar address keeps the entry, and undo brings everything back.
import fs from 'node:fs/promises';
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, FUNCTIONS_ORIGIN, adminAuth, adminDb, callFunction, ensureUser, idTokenFor, signIn } from './helpers.mjs';

const FLAGS = ['schedule', 'sessionBookmarks', 'icsExport'];
const SHOTS = 'test-results/cancelled-session';
let db;
let uid;
let email;
let id;
let title;
let savedFeatures;
let savedTheme;

test.beforeEach(async () => {
  expect(process.env.FIRESTORE_EMULATOR_HOST).toBeTruthy();
  db = adminDb();
  const stamp = `${Date.now()}-${test.info().retry}`;
  email = `cancelled-session-${stamp}@example.test`;
  uid = await ensureUser(email);
  id = `cancelled-${stamp}`;
  title = 'Records request clinic';
  savedFeatures = (await db.doc('config/features').get()).data();
  savedTheme = (await db.doc('config/theme').get()).data() ?? {};
  await db.doc('config/theme').set({ mode: 'system' }, { merge: true });
  const { days } = (await db.doc('config/event').get()).data();
  await db.doc('config/features').set({ ...savedFeatures, ...Object.fromEntries(FLAGS.map((key) => [key, true])) });
  await db.doc(`users/${uid}`).set({ email, displayName: 'Schedule reader', profileVisibility: 'private', registrationStatus: 'approved', role: 'attendee' });
  await db.doc(`cmsSchedule/${id}`).set({
    title, description: 'Bring a request you want to send.', visible: true, type: 'workshop', dayId: days[0].id,
    startTime: '10:00', endTime: '10:45', location: 'Room 2', speakerIds: [], order: 900,
  });
  await db.doc(`users/${uid}/bookmarks/${id}`).set({ bookmarkedAt: new Date() });
});

test.afterEach(async () => {
  await db.doc('config/features').set(savedFeatures);
  await db.doc('config/theme').set(savedTheme);
  await adminAuth().deleteUser(uid);
  await Promise.all([
    db.doc(`cmsSchedule/${id}`).delete(), db.doc(`cmsSchedule_drafts/${id}`).delete(), db.doc(`sessionBookmarks/${id}`).delete(),
    db.doc(`users/${uid}/bookmarks/${id}`).delete(), db.doc(`calendar_addresses/${uid}`).delete(),
    db.doc(`schedule_shares/${uid}`).delete(), db.doc(`users/${uid}`).delete(),
  ]);
});

/** Set the switch in the session editor and publish. */
async function publishCancelled(page, on) {
  await page.goto(`/admin/sessions/${id}`);
  const mark = page.getByLabel('This session is cancelled');
  await expect(mark).toBeVisible();
  await mark.setChecked(on);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect.poll(async () => (await db.doc(`cmsSchedule/${id}`).get()).data().cancelled === true, { timeout: 20_000 }).toBe(on);
}

test('staff cancel a session, every reader is told, new saves stop, and undo restores it', async ({ page, browser }) => {
  const readerToken = await idTokenFor(uid);
  const { address } = (await callFunction('calendarAddress', { action: 'create' }, readerToken)).body;
  const feed = async () => (await fetch(`${FUNCTIONS_ORIGIN}/calendarFeed${new URL(address).pathname}`)).text();
  await signIn(page, ADMIN_EMAIL);
  await publishCancelled(page, true);

  // The draft email opens written and unsent.
  await page.getByRole('link', { name: 'Open a draft email' }).click();
  await expect(page.getByRole('textbox', { name: 'Subject' })).toHaveValue(`Cancelled: ${title}`);

  const reader = await browser.newContext();
  const visitor = await reader.newPage();
  await visitor.goto(`/schedule/${id}`);
  await expect(visitor.getByText('This session is cancelled. It will not take place.')).toBeVisible();
  await expect(visitor).toHaveTitle(new RegExp(`Cancelled: ${title}`));
  await signIn(visitor, email);
  await visitor.goto('/schedule/mine');
  const row = visitor.getByRole('listitem').filter({ has: visitor.getByRole('heading', { name: title }) });
  await expect(row.getByText('Cancelled', { exact: true })).toBeVisible();

  // On paper: the word goes before the title, and no control or menu prints.
  for (const path of ['/schedule', '/schedule/mine']) {
    await visitor.goto(path);
    await expect(visitor.getByText('Cancelled', { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await visitor.emulateMedia({ media: 'print' });
    await expect(visitor.locator('.schedule-print').getByText(`Cancelled: ${title}`)).toBeVisible();
    for (const role of ['button', 'textbox', 'radio', 'navigation']) await expect(visitor.getByRole(role)).toHaveCount(0);
    await expect(visitor.getByText('bookmarked a session')).toBeHidden();
    await fs.mkdir(SHOTS, { recursive: true });
    await visitor.screenshot({ path: `${SHOTS}/print${path.replaceAll('/', '-')}.png`, fullPage: true });
    await visitor.emulateMedia({ media: 'screen' });
  }

  // Removing the save works; saving again is refused by the server.
  await row.getByRole('button', { name: 'Bookmarked' }).click();
  await expect.poll(async () => (await db.doc(`users/${uid}/bookmarks/${id}`).get()).exists).toBe(false);
  const refused = await callFunction('bookmarkSession', { sessionId: id, bookmarked: true }, readerToken);
  expect(refused.status).toBe(409);
  expect(refused.body.error.code).toBe('session-cancelled');
  await db.doc(`users/${uid}/bookmarks/${id}`).set({ bookmarkedAt: new Date() });
  await expect.poll(feed, { timeout: 20_000 }).toMatch(/SUMMARY[^\r]*:Cancelled: Records request clinic\r\nSTATUS:CANCELLED/);

  await publishCancelled(page, false);
  await visitor.goto(`/schedule/${id}`);
  await expect(visitor.getByRole('heading', { name: title })).toBeVisible();
  await expect(visitor.getByText('This session is cancelled.')).toHaveCount(0);
  await reader.close();
});

test('the cancelled state in both modes at phone and computer width', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await fs.mkdir(SHOTS, { recursive: true });
  await db.doc(`cmsSchedule/${id}`).set({ cancelled: true }, { merge: true });
  await signIn(page, email);
  const shoot = async (name, mode, width, on = page) => {
    await expect(on.locator('html')).toHaveAttribute('data-mode', mode);
    expect(await on.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await on.screenshot({ path: `${SHOTS}/${name}-${width}-${mode}.png`, fullPage: true });
  };
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    for (const mode of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: mode });
      for (const [name, path] of [['session', `/schedule/${id}`], ['mine', '/schedule/mine'], ['schedule', '/schedule']]) {
        await page.goto(path);
        await expect(page.getByText('Cancelled', { exact: true }).first()).toBeVisible();
        await shoot(name, mode, width);
      }
    }
  }
  // The session cards, then the staff pages.
  await db.doc('config/theme').set({ scheduleLayout: 'cards' }, { merge: true });
  const staff = await browser.newContext();
  const desk = await staff.newPage();
  await signIn(desk, ADMIN_EMAIL);
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    await desk.setViewportSize({ width, height });
    for (const mode of ['light', 'dark']) {
      await desk.emulateMedia({ colorScheme: mode });
      await desk.goto('/schedule');
      await expect(desk.locator('.session-tile').getByText('Cancelled', { exact: true })).toBeVisible();
      await shoot('cards', mode, width, desk);
      // The bookmark is a 44px target level with the title's first line.
      const card = await desk.locator('.session-tile:has(.session-tile__keep button)').first().evaluate((tile) => {
        const range = globalThis.document.createRange();
        range.selectNodeContents(tile.querySelector('.session-tile__title'));
        const line = range.getClientRects()[0];
        const box = tile.querySelector('.session-tile__keep button').getBoundingClientRect();
        return { size: Math.min(box.width, box.height), level: Math.abs((line.top + line.bottom - box.top - box.bottom) / 2), beside: line.right <= box.left };
      });
      expect(card.size).toBeGreaterThanOrEqual(44);
      expect(card.level).toBeLessThan(4);
      expect(card.beside).toBe(true);
    }
    await desk.goto(`/admin/sessions/${id}`);
    await expect(desk.getByRole('link', { name: 'Open a draft email' })).toBeVisible();
    await desk.getByLabel('This session is cancelled').scrollIntoViewIfNeeded();
    await desk.screenshot({ path: `${SHOTS}/admin-editor-${width}.png` });
    await desk.getByRole('link', { name: 'Open a draft email' }).click();
    await expect(desk.getByRole('textbox', { name: 'Subject' })).toHaveValue(/^Cancelled: /);
    await desk.screenshot({ path: `${SHOTS}/admin-draft-${width}.png`, fullPage: true });
  }
  await staff.close();
});

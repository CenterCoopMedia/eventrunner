// A page opened with no signal (#2433). A person with a ticket has the code of
// the pages for the venue before the signal goes; anybody else reads that
// there is no connection, and the page loads by itself when it is back.
import { test, expect } from './fixtures.mjs';
import { adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

// Page files exist only in the built bundle.
test.use({ bundled: true, viewport: { width: 390, height: 844 } });

let savedEvent;
test.beforeAll(async () => {
  const event = adminDb().doc('config/event');
  savedEvent = (await event.get()).data();
  const date = new Date().toLocaleDateString('en-CA', { timeZone: savedEvent.timezone });
  await event.update({ announcedAt: '2020-01-01T00:00', archivedAt: null, contentLanguages: { default: 'en', available: ['en', 'es'] },
    days: [{ ...savedEvent.days[0], date, startTime: '00:00', endTime: '23:59' }] });
});
test.afterAll(async () => { await adminDb().doc('config/event').set(savedEvent); });

// The app's own navigation, with no press that would load the page's code first.
const follow = (page, path) => page.evaluate((to) => {
  globalThis.history.pushState(null, '', to);
  globalThis.dispatchEvent(new globalThis.PopStateEvent('popstate', { state: null }));
}, path);
const live = (page) => expect(page.locator('html')).toHaveAttribute('data-live-data', 'ready', { timeout: 30_000 });

test('during the event a person with a ticket opens My schedule and My tickets for the first time with no signal', async ({ page, context }) => {
  const email = `venue-${Date.now()}@example.test`;
  const uid = await ensureUser(email);
  await adminDb().doc(`users/${uid}`).set({ email, displayName: 'Venue reader', registrationStatus: 'approved', role: 'attendee', profileVisibility: 'private' });
  const sessionRef = adminDb().doc(`cmsSchedule/venue-${uid}`);
  await sessionRef.set({ title: 'Saved for the venue', visible: true, type: 'panel', dayId: savedEvent.days[0].id, startTime: '16:00', endTime: '16:30', speakerIds: [], order: 900 });
  await adminDb().doc(`users/${uid}/bookmarks/${sessionRef.id}`).set({ sessionId: sessionRef.id });
  try {
    await signIn(page, email);
    await page.route(/\/ticketingMyTickets(\?|$)/, (route) => route.fulfill({ json: { tickets: [
      { externalId: 'venue-ticket-1', ticketClass: 'General admission', firstName: 'Venue', lastName: 'Reader', status: 'valid', claimedByMe: true },
    ], nextCursor: null } }));
    const files = [];
    page.on('requestfinished', (request) => files.push(new URL(request.url()).pathname));
    await page.goto('/');
    await live(page);
    for (const name of ['MySchedule', 'SessionDetail', 'MyTickets']) {
      await expect.poll(() => files.some((file) => file.includes(`/${name}-`) && file.endsWith('.js'))).toBe(true);
    }
    // The files that these pages share come with them.
    await page.waitForTimeout(1000);
    await page.unroute(/\/ticketingMyTickets(\?|$)/);
    await context.setOffline(true);
    await follow(page, '/schedule/mine');
    await expect(page.getByRole('heading', { level: 1, name: 'My schedule' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Saved for the venue' })).toBeVisible();
    await follow(page, '/tickets/mine');
    await expect(page.getByText('venue-ticket-1')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveText(/^Saved at \d{1,2}:\d{2} [AP]M\. No connection\.$/);
  } finally {
    await context.setOffline(false);
    await adminAuth().deleteUser(uid);
    await adminDb().recursiveDelete(adminDb().doc(`users/${uid}`));
    await sessionRef.delete();
  }
});

test('a profile saved with no signal says that nothing was sent, and saves when the signal is back', async ({ page, context }) => {
  const email = `venue-profile-${Date.now()}@example.test`;
  const uid = await ensureUser(email);
  const account = adminDb().doc(`users/${uid}`);
  await account.set({ email, displayName: 'Venue reader', registrationStatus: 'approved', role: 'attendee', profileVisibility: 'private' });
  try {
    await signIn(page, email);
    await page.goto('/profile');
    const name = page.getByLabel('Name', { exact: true });
    await expect(name).toHaveValue('Venue reader');
    await name.fill('Venue reader two');
    await context.setOffline(true);
    const save = page.getByRole('button', { name: 'Save profile' });
    await save.click();
    await expect(page.getByText('You have no connection, so nothing was sent. Try again when the signal is back.')).toBeVisible();
    expect((await account.get()).data().displayName).toBe('Venue reader');
    await context.setOffline(false);
    await expect(name).toHaveValue('Venue reader two');
    await save.click();
    await expect(page.getByText('Profile saved.')).toBeVisible({ timeout: 20_000 });
    expect((await account.get()).data().displayName).toBe('Venue reader two');
  } finally {
    await context.setOffline(false);
    await adminAuth().deleteUser(uid);
    await adminDb().recursiveDelete(account);
  }
});

for (const [language, title, words, heading] of [
  ['en', 'This page could not be shown', 'You have no connection. This page loads when the signal is back.', 'My schedule'],
  ['es', 'No se pudo mostrar esta página', 'No tienes conexión. Esta página se cargará cuando vuelva la señal.', 'Mi programa'],
]) {
  test(`a page whose code is missing waits for the signal in ${language}`, async ({ page, context }) => {
    const files = [];
    page.on('request', (request) => files.push(request.url()));
    await page.goto(`/?lang=${language}`);
    await live(page);
    // No ticket, so nothing was downloaded early.
    expect(files.filter((url) => /MySchedule|MyTickets/.test(url))).toEqual([]);
    await context.setOffline(true);
    await follow(page, `/schedule/mine?lang=${language}`);
    const alert = page.getByRole('alert').filter({ hasText: title });
    await expect(alert).toContainText(words);
    await expect(alert.getByRole('button')).toHaveCount(0);
    await context.setOffline(false);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  });
}

test('Home opened with no signal has no page file warning, and its live updates load when the signal is back', async ({ page, context }) => {
  const update = adminDb().doc(`live_updates/venue-${Date.now()}`);
  await update.set({ message: 'Doors are open at the venue.', audience: 'everyone', category: 'general', pinned: false, postedAt: new Date() });
  try {
    await page.goto('/schedule');
    await live(page);
    await context.setOffline(true);
    await follow(page, '/');
    await expect(page.locator('#home-content')).toBeAttached();
    // A page file warning comes only after the site was asked for its build.
    await page.waitForTimeout(2000);
    await expect(page.getByText('A page file did not load.')).toHaveCount(0);
    await context.setOffline(false);
    await expect(page.getByText('Doors are open at the venue.')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('A page file did not load.')).toHaveCount(0);
  } finally {
    await context.setOffline(false);
    await update.delete();
  }
});

test('a page file that is gone when the signal is back still offers a reload', async ({ page, context }) => {
  await page.goto('/schedule');
  await live(page);
  await context.setOffline(true);
  await follow(page, '/');
  await expect(page.locator('#home-content')).toBeAttached();
  await page.route(/\/LiveUpdatesFeed-[^/]*\.js/, (route) => route.abort());
  await context.setOffline(false);
  await expect(page.getByRole('alert').filter({ hasText: 'A page file did not load.' })).toBeVisible();
});

test('a profile save with no answer keeps its notice up until the answer comes', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const email = `venue-wait-${Date.now()}@example.test`;
  const uid = await ensureUser(email);
  const account = adminDb().doc(`users/${uid}`);
  await account.set({ email, displayName: 'Venue reader', registrationStatus: 'approved', role: 'attendee', profileVisibility: 'private' });
  const held = Promise.withResolvers();
  try {
    await signIn(page, email);
    await page.goto('/profile');
    const name = page.getByLabel('Name', { exact: true });
    await expect(name).toHaveValue('Venue reader');
    await page.route(/Firestore\/Write\/channel/, async (route) => { await held.promise; await route.continue(); });
    await name.fill('Venue reader two');
    await page.getByRole('button', { name: 'Save profile' }).click();
    const notice = page.getByText('There is no answer yet. Keep this page open: your profile is saved when the signal is back.');
    await expect(notice).toBeVisible({ timeout: 25_000 });
    // An ordinary notice closes after 5 seconds.
    await page.waitForTimeout(7_000);
    await expect(notice).toBeVisible();
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/notice-390.png` });
    held.resolve();
    await expect(page.getByText('Profile saved.')).toBeVisible({ timeout: 30_000 });
    await expect(notice).toHaveCount(0);
    expect((await account.get()).data().displayName).toBe('Venue reader two');
  } finally {
    held.resolve();
    await adminAuth().deleteUser(uid);
    await adminDb().recursiveDelete(account);
  }
});

// The attendee dashboard on a slow network: its cards draw together, so a card
// with a late answer does not move the others.
/* global window */
import { test, expect } from './fixtures.mjs';
import { adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

// The built app, so the delay counts for the reader's requests and not for each source file.
test.use({ bundled: true });

const stamp = Date.now();
const email = `dashboard-slow-${stamp}@example.test`;
const ticket = `e2e-dashboard-slow-${stamp}`;
let uid;
let form;

test.beforeAll(async () => {
  const db = adminDb();
  form = (await db.doc('config/registration_form').get()).data();
  uid = await ensureUser(email);
  await expect.poll(async () => (await db.doc(`users/${uid}`).get()).exists).toBe(true);
  await db.doc(`users/${uid}`).set({ displayName: 'Slow Reader', registrationStatus: 'approved', profileVisibility: 'attendees_only' }, { merge: true });
  await db.doc('config/registration_form').set({ revision: 1, standard: { organization: { enabled: true, required: true } }, custom: [] });
  await db.doc(`tickets/${ticket}`).set({
    externalId: ticket, orderId: ticket, provider: 'manual', status: 'valid', email, firstName: 'Slow', lastName: 'Reader', ticketClass: 'General', claimedByUid: uid, claimedAt: new Date(),
  });
  const [session] = (await db.collection('cmsSchedule').where('visible', '==', true).limit(1).get()).docs;
  await db.doc(`users/${uid}/bookmarks/${session.id}`).set({ bookmarkedAt: new Date() });
});

test.afterAll(async () => {
  const db = adminDb();
  if (form) await db.doc('config/registration_form').set(form);
  else await db.doc('config/registration_form').delete();
  for (const { ref } of (await db.collection(`users/${uid}/bookmarks`).get()).docs) await ref.delete();
  await Promise.all([`tickets/${ticket}`, `users/${uid}`, `users_public/${uid}`].map((doc) => db.doc(doc).delete()));
  await adminAuth().deleteUser(uid);
});

for (const width of [390, 1440]) test(`the cards draw together at ${width}px`, async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height: 844 });
  await signIn(page, email);
  await page.addInitScript(() => {
    window.shifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 80)) });
    }).observe({ type: 'layout-shift', buffered: true });
  });
  const network = await page.context().newCDPSession(page);
  await network.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: -1, uploadThroughput: -1 });
  await page.goto('/dashboard');
  // The slowest card: it reads the form, then the tickets, then their answers.
  await expect(page.getByRole('heading', { name: 'Complete your registration' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('region', { name: 'My sessions' }).getByRole('listitem')).toHaveCount(1);
  await page.waitForTimeout(600);
  const shifts = await page.evaluate(() => window.shifts);
  const moved = shifts.reduce((sum, { value }) => sum + value, 0);
  console.log(`dashboard ${width}px layout shift ${moved.toFixed(4)}`);
  expect(moved, JSON.stringify(shifts)).toBeLessThan(0.005);
});

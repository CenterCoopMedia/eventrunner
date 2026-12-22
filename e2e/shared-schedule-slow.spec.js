// A shared schedule on a slow network (Refs #2216): an attendee sees the
// sessions once and never an answer meant for a person with no access.
/* global MutationObserver, document, window */
import { test, expect } from './fixtures.mjs';
import { adminDb, ensureUser, signIn } from './helpers.mjs';

// The built app, so the delay counts for the reader's requests and not for each source file.
test.use({ bundled: true });

const SESSION = 'e2e-shared-slow';
const OWNER = 'e2e-shared-slow-owner';
let originalFeatures;

test.beforeAll(async () => {
  const db = adminDb();
  originalFeatures = (await db.doc('config/features').get()).data();
  await db.doc('config/features').set({ schedule: true, sessionBookmarks: true }, { merge: true });
  const [day] = (await db.doc('config/event').get()).data().days;
  await db.doc(`cmsSchedule/${SESSION}`).set({ title: 'Slow network workshop', visible: true, type: 'workshop', dayId: day.id, startTime: '16:00', endTime: '16:30', speakerIds: [], order: 900 });
  await db.doc(`schedule_shares/${OWNER}`).set({ uid: OWNER, displayName: 'Ana Prueba', scheduleVisibility: 'attendees_only', sessionIds: [SESSION] });
});

test.afterAll(async () => {
  const db = adminDb();
  await db.doc('config/features').set(originalFeatures);
  await db.doc(`cmsSchedule/${SESSION}`).delete();
  await db.doc(`schedule_shares/${OWNER}`).delete();
});

for (const width of [390, 1440]) test(`a shared schedule draws once at ${width}px`, async ({ page }) => {
  const email = `shared-slow-${width}@example.test`;
  const uid = await ensureUser(email);
  await adminDb().doc(`users/${uid}`).set({ displayName: 'Reader', registrationStatus: 'approved' }, { merge: true });
  await adminDb().doc(`users/${uid}/bookmarks/${SESSION}`).set({ sessionId: SESSION, createdAt: new Date() });
  await page.setViewportSize({ width, height: 844 });
  await signIn(page, email);
  await page.addInitScript(() => {
    window.shifts = [];
    window.headings = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push(entry.value);
    }).observe({ type: 'layout-shift', buffered: true });
    new MutationObserver(() => {
      const heading = document.querySelector('main h1, main h2')?.textContent ?? '';
      if (window.headings.at(-1) !== heading) window.headings.push(heading);
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  const network = await page.context().newCDPSession(page);
  for (const latency of [150, 400]) {
    await network.send('Network.emulateNetworkConditions', { offline: false, latency, downloadThroughput: -1, uploadThroughput: -1 });
    await page.goto(`/schedule/user/${OWNER}`);
    await expect(page.getByRole('heading', { name: 'Slow network workshop' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Bookmarked' })).toBeVisible();
    // Long enough for a second draw to show itself.
    await page.waitForTimeout(latency * 3);
    const { headings, shifts } = await page.evaluate(() => ({ headings: window.headings, shifts: window.shifts }));
    expect(headings.filter(Boolean)).toEqual(['Ana Prueba’s schedule']);
    expect(shifts.reduce((sum, value) => sum + value, 0), JSON.stringify(shifts)).toBeLessThan(0.005);
  }
});

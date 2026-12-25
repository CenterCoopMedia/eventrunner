// The program and My schedule hold still while a signed-in reader's account
// loads (issue #2376). The bundle's first paint and the live data are the
// same seed, so nothing but the account's own answers can move a row.
import { test, expect } from './fixtures.mjs';
import { adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

test.use({ bundled: true, trace: 'off', screenshot: 'off' });

function watchShift() {
  globalThis.__shift = 0;
  globalThis.__moved = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.hadRecentInput) continue;
      globalThis.__shift += entry.value;
      for (const { node, previousRect, currentRect } of entry.sources) {
        // A pixel or two is text taking the place of its gray figure.
        if (Math.abs(previousRect.y - currentRect.y) <= 2) continue;
        const words = (node?.textContent ?? '').trim().slice(0, 60);
        globalThis.__moved.push(`${entry.value.toFixed(4)} ${node?.nodeName} "${words}" y ${Math.round(previousRect.y)} to ${Math.round(currentRect.y)}`);
      }
    }
  }).observe({ type: 'layout-shift', buffered: true });
}

const NOTE = 'Ask about the dataset.';

let db;
let uid;
let email;
let saved;

test.beforeEach(async () => {
  db = adminDb();
  // Another spec's save can leave a public count. The bundle was built without it, so its figure would move the row.
  for (const { ref } of (await db.collection('sessionBookmarks').get()).docs) await ref.delete();
  email = `schedule-shift-${Date.now()}-${test.info().retry}@example.test`;
  uid = await ensureUser(email);
  const { days } = (await db.doc('config/event').get()).data();
  saved = (await db.collection('cmsSchedule').get()).docs.map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((session) => session.visible && !session.parentId && session.dayId === days[0].id).slice(0, 2);
  expect(saved).toHaveLength(2);
  await db.doc(`users/${uid}`).set({ email, displayName: 'Schedule reader', profileVisibility: 'private', registrationStatus: 'approved', role: 'attendee' });
  for (const { id } of saved) {
    await db.doc(`users/${uid}/bookmarks/${id}`).set({ bookmarkedAt: new Date() });
    await db.doc(`users/${uid}/sessionNotes/${id}`).set({ text: NOTE });
  }
});

test.afterEach(async () => {
  await adminAuth().deleteUser(uid);
  for (const { id } of saved) {
    await db.doc(`users/${uid}/bookmarks/${id}`).delete();
    await db.doc(`users/${uid}/sessionNotes/${id}`).delete();
  }
  await db.doc(`users/${uid}`).delete();
});

for (const [width, height] of [[390, 844], [1440, 900]]) {
  for (const path of ['/schedule', '/schedule/mine']) {
    test(`${path} holds still while the account loads at ${width} px`, async ({ page }) => {
      test.slow();
      await signIn(page, email);
      await page.addInitScript(watchShift);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
      });
      await page.setViewportSize({ width, height });
      await page.goto(path);
      // The account has answered: its save is marked, or its note is read.
      const answered = path === '/schedule'
        ? page.getByRole('button', { name: 'Bookmarked', exact: true })
        : page.getByLabel('Private note');
      await expect(answered.filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
      if (path === '/schedule/mine') {
        const notes = page.getByLabel('Private note');
        await expect(notes).toHaveCount(saved.length);
        for (const note of await notes.all()) await expect(note).toHaveValue(NOTE);
        // The page saved nothing, so it says nothing.
        await expect(page.getByText('Saved.', { exact: true })).toHaveCount(0);
      }
      await page.evaluate(() => new Promise((resolve) => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
      const { shift, moved } = await page.evaluate(() => ({ shift: globalThis.__shift, moved: globalThis.__moved }));
      console.log(`${path} ${width}px CLS ${shift.toFixed(4)}`);
      expect(moved).toEqual([]);
      expect(Number(shift.toFixed(2))).toBe(0);
    });
  }
}

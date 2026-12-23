/* global document, requestAnimationFrame */
// A row on the full schedule keeps its height when the live count of its
// materials arrives (issue #2368). The built copy holds the count as
// published, so the link is in the row from the first paint.
import { test, expect } from './fixtures.mjs';
import { adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

const LANGUAGES = { default: 'en', available: ['en', 'es'] };
const FEATURES = { schedule: true, sessionBookmarks: true, sessionMaterials: true, sessionReactions: true };
const WORDS = {
  en: { saved: 'Bookmarked', materials: 'Materials (1)' },
  es: { saved: 'Guardada', materials: 'Materiales (1)' },
};

let db;
let uid;
let email;
let saved;
let event;
let features;

test.beforeAll(async () => {
  db = adminDb();
  event = (await db.doc('config/event').get()).data();
  features = (await db.doc('config/features').get()).data();
  await db.doc('config/event').set({ contentLanguages: LANGUAGES }, { merge: true });
  await db.doc('config/features').set(FEATURES, { merge: true });
  email = `schedule-materials-${Date.now()}-${test.info().retry}@example.test`;
  uid = await ensureUser(email);
  await db.doc(`users/${uid}`).set({ email, displayName: 'Schedule reader', profileVisibility: 'private', registrationStatus: 'approved', role: 'attendee' });
  saved = (await db.collection('cmsSchedule').get()).docs.map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((session) => session.visible && !session.parentId && session.dayId === event.days[0].id).slice(0, 2);
  expect(saved).toHaveLength(2);
  for (const { id } of saved) {
    await db.doc(`users/${uid}/bookmarks/${id}`).set({ bookmarkedAt: new Date() });
    await db.doc(`session_materials_public/e2e-${id}`).set({ sessionId: id, type: 'link', filename: 'Slides', reviewStatus: 'approved' });
  }
});

test.afterAll(async () => {
  for (const { id } of saved) {
    await db.doc(`users/${uid}/bookmarks/${id}`).delete();
    await db.doc(`session_materials_public/e2e-${id}`).delete();
  }
  await db.doc(`users/${uid}`).delete();
  await adminAuth().deleteUser(uid);
  await db.doc('config/event').set(event);
  await db.doc('config/features').set(features);
});

/** The built copy of this site, with its settings and the counts, and a live count that waits for the test. */
async function build(page) {
  const rewrite = (path, change) => page.route(path, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: change(await response.text()) });
  });
  await rewrite('**/src/generated/eventConfig.js*', (code) => `${code}\nObject.assign(eventConfig, ${JSON.stringify({ contentLanguages: LANGUAGES })});\nObject.assign(features, ${JSON.stringify(FEATURES)});`);
  const counts = Object.fromEntries(saved.map(({ id }) => [id, 1]));
  await rewrite('**/src/generated/scheduleData.js*', (code) => `${code}\nObject.assign(materialCounts, ${JSON.stringify(counts)});`);
  await rewrite('**/src/lib/materialsSource.js*', (code) => {
    const held = 'function regroupSnapshot(snapshot) {';
    expect(code).toContain(held);
    return code.replace(held, `${held} if (!globalThis.__answer) { globalThis.__held = () => { globalThis.__answer = true; regroupSnapshot(snapshot); }; return; }`);
  });
}

function watchShift() {
  globalThis.__shift = 0;
  globalThis.__moved = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.hadRecentInput) continue;
      globalThis.__shift += entry.value;
      for (const { node, previousRect: a, currentRect: b } of entry.sources) {
        globalThis.__moved.push(`${entry.value.toFixed(4)} ${node?.nodeName} "${(node?.textContent ?? '').trim().slice(0, 50)}" y ${Math.round(a.y)} to ${Math.round(b.y)}, height ${Math.round(a.height)} to ${Math.round(b.height)}`);
      }
    }
  }).observe({ type: 'layout-shift', buffered: true });
}

for (const width of [390, 1440]) for (const language of ['en', 'es']) {
  test(`a schedule row keeps its height when its materials arrive, at ${width} px in ${language}`, async ({ page }) => {
    const words = WORDS[language];
    await signIn(page, email);
    await build(page);
    await page.addInitScript(watchShift);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/schedule?lang=${language}`);
    const rows = page.locator('.session-actions').filter({ visible: true });
    await expect(rows.getByRole('button', { name: words.saved, exact: true })).toHaveCount(saved.length);
    await page.waitForFunction(() => globalThis.__held);
    await page.evaluate(() => document.fonts.ready);
    const read = () => page.evaluate(() => new Promise((done) => {
      requestAnimationFrame(() => requestAnimationFrame(() => done({
        shift: globalThis.__shift, moved: globalThis.__moved, heights: [...document.querySelectorAll('.session-actions')].map((row) => row.getBoundingClientRect().height),
      })));
    }));
    const before = await read();
    await page.evaluate(() => globalThis.__held());
    await expect(rows.getByRole('link', { name: words.materials })).toHaveCount(saved.length);
    const after = await read();
    console.log(`${width} ${language}: ${(after.shift - before.shift).toFixed(4)} when the materials arrive, ${after.shift.toFixed(4)} in all`);
    expect(after.heights).toEqual(before.heights);
    // The account's answers count too: the link is in the row before them.
    expect(after.shift, after.moved.join('\n')).toBeLessThan(0.005);
  });
}

// On the session's own page the list is the last thing above the footer. The
// footer is drawn after it, so it does not move (issue #2416).
for (const width of [390, 1440]) test(`the footer of a session page comes after its materials, at ${width} px`, async ({ page }) => {
  await signIn(page, email);
  await build(page);
  await page.addInitScript(watchShift);
  await page.setViewportSize({ width, height: 844 });
  await page.goto(`/schedule/${saved[0].id}`);
  await page.waitForFunction(() => globalThis.__held);
  // The page is painted without the list, and the answer comes well inside the three seconds it waits.
  await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }).then(() => globalThis.__held()));
  await expect(page.getByRole('heading', { name: 'Materials', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bookmarked', exact: true })).toBeVisible();
  await expect(page.locator('#site-footer')).toBeVisible();
  const { shift, moved } = await page.evaluate(() => new Promise((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done({ shift: globalThis.__shift, moved: globalThis.__moved })));
  }));
  console.log(`session page ${width}: ${shift.toFixed(4)}`);
  expect(shift, moved.join('\n')).toBeLessThan(0.005);
});

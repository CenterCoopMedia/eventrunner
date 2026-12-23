// When session materials open to an attendee (issue #2226), against the
// emulators: after the session ends on its assigned day, and not before. A
// download that gets no answer ends, and the file can be taken again (#2433).
import { readFile } from 'node:fs/promises';
import { getStorage } from 'firebase-admin/storage';
import { test, expect } from './fixtures.mjs';
import { PROJECT_ID, adminApp, adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

// The seeded event is in the future, so the test adds one day that is over.
const OVER = { id: 'e2e-day-over', label: 'Day that is over', date: '2026-01-15', startTime: '09:00', endTime: '17:00' };

let db;
let uid;
let email;
let stamp;
let savedEvent;
let savedFeatures;
let sessions;

test.beforeEach(async () => {
  expect(process.env.FIRESTORE_EMULATOR_HOST).toBeTruthy();
  db = adminDb();
  stamp = `${Date.now()}-${test.info().retry}`;
  email = `attendee-materials-${stamp}@example.test`;
  uid = await ensureUser(email);
  savedEvent = (await db.doc('config/event').get()).data();
  savedFeatures = (await db.doc('config/features').get()).data();
  await db.doc('config/event').set({ ...savedEvent, days: [OVER, ...savedEvent.days] });
  await db.doc('config/features').set({ ...savedFeatures, schedule: true, sessionMaterials: true });
  await db.doc(`users/${uid}`).set({ email, displayName: 'Materials reader', profileVisibility: 'private', registrationStatus: 'approved', role: 'attendee' });
  const nextDay = savedEvent.days[0].id;
  sessions = {
    over: { dayId: OVER.id, startTime: '10:00', endTime: '11:00' },
    ahead: { dayId: nextDay, startTime: '10:00', endTime: '11:00' },
    // Staff moved this older session to a later day; its stored date stayed behind.
    moved: { dayId: nextDay, startTime: `${OVER.date}T10:00:00`, endTime: `${OVER.date}T11:00:00` },
  };
  for (const [key, times] of Object.entries(sessions)) {
    const id = `materials-${key}-${stamp}`;
    await db.doc(`cmsSchedule/${id}`).set({
      ...times, title: `Records clinic ${key}`, description: 'Bring a request you want to send.',
      visible: true, type: 'workshop', location: 'Room 2', speakerIds: [], order: 900,
    });
    await db.doc(`session_materials/${id}`).set({
      sessionId: id, type: 'link', url: `https://example.org/${key}`, filename: 'Clinic slides', reviewStatus: 'approved',
    });
  }
});

test.afterEach(async () => {
  await db.doc('config/event').set(savedEvent);
  await db.doc('config/features').set(savedFeatures);
  await adminAuth().deleteUser(uid);
  await Promise.all([
    db.doc(`users/${uid}`).delete(),
    ...Object.keys(sessions).flatMap((key) => ['cmsSchedule', 'session_materials', 'session_materials_public']
      .map((name) => db.doc(`${name}/materials-${key}-${stamp}`).delete())),
  ]);
});

test('an attendee opens approved materials after the session ends on its assigned day', async ({ page, context }) => {
  await context.route('https://example.org/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Slides</title>' }));
  await signIn(page, email);
  const slides = page.getByRole('button', { name: /Clinic slides/ });

  await page.goto(`/schedule/materials-over-${stamp}`);
  const [tab] = await Promise.all([context.waitForEvent('page'), slides.click()]);
  await expect(tab).toHaveURL('https://example.org/over');

  for (const key of ['ahead', 'moved']) {
    await page.goto(`/schedule/materials-${key}-${stamp}`);
    await slides.click();
    await expect(page.getByText('This material is not available yet.')).toBeVisible();
  }
});

test('a download with no answer ends with a message, and the next press saves the file', async ({ page }) => {
  const id = `materials-over-${stamp}`;
  const bytes = Buffer.from(`Synthetic handout ${stamp}\n`);
  const stored = getStorage(adminApp()).bucket(process.env.EVENT_STORAGE_BUCKET || `${PROJECT_ID}.appspot.com`)
    .file(`session-materials/${id}/handout.txt`);
  await stored.save(bytes, { contentType: 'text/plain' });
  try {
    await db.doc(`session_materials/${id}`).set({
      sessionId: id, type: 'file', storagePath: stored.name, filename: 'handout.txt', reviewStatus: 'approved',
    });
    await signIn(page, email);
    await page.goto(`/schedule/${id}`);
    const handout = page.getByRole('button', { name: 'handout.txt' });
    await expect(handout).toBeVisible();

    // The request leaves and nothing answers it.
    const download = /\/downloadSessionMaterial(\?|$)/;
    await page.route(download, () => {});
    await handout.click();
    await expect(handout).toBeDisabled();
    await expect(page.getByText('We could not reach the server. Check your connection and try again.')).toBeVisible({ timeout: 25_000 });
    await expect(handout).toBeEnabled();

    await page.unroute(download);
    const [file] = await Promise.all([page.waitForEvent('download'), handout.click()]);
    expect(file.suggestedFilename()).toBe('handout.txt');
    expect((await readFile(await file.path())).equals(bytes)).toBe(true);
  } finally {
    await stored.delete({ ignoreNotFound: true });
  }
});

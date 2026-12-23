// The speaker dashboard on a slow network (Refs #2396): the checklist and the
// sessions below it draw together, so the sessions do not move.
/* global window, document, MutationObserver */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

// The built app, so the delay counts for the reader's requests and not for each source file.
test.use({ bundled: true });

const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const stamp = Date.now();
const email = `speaker-slow-${stamp}@example.test`;
const speakerId = `e2e-speaker-slow-${stamp}`;
const sessionId = `e2e-speaker-slow-session-${stamp}`;
const title = `Slow network session ${stamp}`;
let uid;

test.beforeAll(async () => {
  const db = adminDb();
  uid = await ensureUser(email);
  await expect.poll(async () => (await db.doc(`users/${uid}`).get()).exists).toBe(true);
  await db.doc(`users/${uid}`).set({ displayName: 'Slow Speaker', registrationStatus: 'approved', speakerId }, { merge: true });
  await db.doc(`speakers/${speakerId}`).set({ firstName: 'Slow', lastName: 'Speaker', slug: speakerId, email, status: 'approved', uid });
  await db.doc(`cmsSchedule/${sessionId}`).set({ title, dayId: 'day-1', startTime: '10:00', endTime: '11:00', description: 'A session for the slow network test.', location: 'Test room', type: 'workshop', visible: true, materialCount: 0, speakerIds: [speakerId] });
});

test.afterAll(async () => {
  const db = adminDb();
  const materials = await db.collection('session_materials').where('sessionId', '==', sessionId).get();
  await Promise.all(materials.docs.flatMap(({ id, ref }) => [ref.delete(), db.doc(`session_materials_public/${id}`).delete()]));
  await Promise.all([`cmsSchedule/${sessionId}`, `speakers/${speakerId}`, `users/${uid}`, `users_public/${uid}`].map((doc) => db.doc(doc).delete()));
  await adminAuth().deleteUser(uid);
});

for (const width of [390, 1440]) test(`the checklist and the sessions draw together at ${width}px`, async ({ page }) => {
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
  const steps = page.getByRole('region', { name: 'Speaker checklist' });
  const sessions = page.locator('#speaker-sessions-heading');
  const check = async (name, latency) => {
    // Long enough for a late move to show itself.
    await page.waitForTimeout(latency * 4);
    const shifts = await page.evaluate(() => window.shifts);
    const moved = shifts.reduce((sum, { value }) => sum + value, 0);
    await fs.mkdir(EVIDENCE, { recursive: true });
    await fs.writeFile(path.join(EVIDENCE, `slow-speaker-${name}-${latency}ms-${width}-shift.txt`), String(moved));
    expect.soft(moved, `${name}, ${latency} ms: ${JSON.stringify(shifts)}`).toBeLessThan(0.005);
  };

  for (const latency of [150, 400]) {
    await network.send('Network.emulateNetworkConditions', { offline: false, latency, downloadThroughput: -1, uploadThroughput: -1 });
    await page.goto('/speaker/dashboard');
    await expect(steps.getByRole('listitem').first()).toBeVisible({ timeout: 20_000 });
    await expect(sessions).toBeVisible();
    await check('dashboard', latency);
    await page.screenshot({ path: path.join(EVIDENCE, `slow-speaker-dashboard-${latency}ms-${width}.png`), fullPage: true });
  }

  // A link to the sessions still puts the reader and the keyboard there.
  // ScrollReset looks for the place for three seconds, so not at 400 ms.
  await network.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: -1, uploadThroughput: -1 });
  await page.goto('/');
  await page.goto(`/speaker/dashboard?session=${sessionId}&tab=materials#speaker-sessions-heading`);
  await expect(sessions).toBeFocused({ timeout: 20_000 });
  await expect(steps.getByRole('listitem').first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1_000);
  await expect(sessions).toBeFocused();
  await expect(sessions).toBeInViewport();

  // A sent material checks the list again. The rows stay until the answer.
  await page.getByLabel('Link URL', { exact: true }).fill('https://example.org/slides');
  await page.getByLabel('Display name', { exact: true }).fill(`Slides ${width}`);
  await page.evaluate(() => {
    window.emptied = false;
    const region = document.querySelector('[aria-label="Speaker checklist"]');
    new MutationObserver(() => { if (!region.querySelector('li, p')) window.emptied = true; }).observe(region, { childList: true, subtree: true });
  });
  await page.getByRole('button', { name: 'Send link' }).click();
  await expect(page.getByText('Link sent for organizer review.')).toBeVisible({ timeout: 20_000 });
  await expect(steps).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  expect(await page.evaluate(() => window.emptied)).toBe(false);
});

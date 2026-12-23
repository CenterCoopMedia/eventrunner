// The attendee directory with its feed on a slow network (Refs #2385): the feed
// and the directory below it draw together, so no name moves.
/* global window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

// The built app, so the delay counts for the reader's requests and not for each source file.
test.use({ bundled: true });

const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const POST = 'e2eSlowFeedSeededPost';
const PEOPLE = Array.from({ length: 14 }, (_, index) => `users_public/e2e-slow-feed-${index}`);
const email = `feed-slow-${Date.now()}@example.test`;
let originalFeatures;
let uid;

test.beforeAll(async () => {
  const db = adminDb();
  originalFeatures = (await db.doc('config/features').get()).data();
  uid = await ensureUser(email);
  await expect.poll(async () => (await db.doc(`users/${uid}`).get()).exists).toBe(true);
  await db.doc(`users/${uid}`).set({ displayName: 'Slow Reader', registrationStatus: 'approved', profileVisibility: 'attendees_only' }, { merge: true });
  await db.doc('config/features').set({ attendeeDirectory: true, socialFeed: true }, { merge: true });
  await db.doc(`social_posts/${POST}`).set({ authorUid: uid, text: 'A first post.', parentPostId: null, state: 'active', createdAt: new Date('2027-05-01T12:00:00Z') });
  await Promise.all(PEOPLE.map((doc, index) => db.doc(doc).set({ displayName: `${'ABCDEFG'[index % 7]}na Example ${index}`, profileVisibility: 'attendees_only' })));
});

test.afterAll(async () => {
  const db = adminDb();
  await db.doc('config/features').set(originalFeatures);
  await adminAuth().deleteUser(uid);
  await Promise.all([...PEOPLE, `social_posts/${POST}`, `users/${uid}`, `users_public/${uid}`].map((doc) => db.doc(doc).delete()));
});

for (const width of [390, 1440]) test(`the feed and the directory draw together at ${width}px`, async ({ page }) => {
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
  for (const latency of [150, 400]) {
    await network.send('Network.emulateNetworkConditions', { offline: false, latency, downloadThroughput: -1, uploadThroughput: -1 });
    await page.goto('/attendees');
    await expect(page.getByRole('link', { name: 'Ana Example 0' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('textbox', { name: 'Write a post' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('A first post.')).toBeVisible();
    // Long enough for a late move to show itself.
    await page.waitForTimeout(latency * 4);
    const shifts = await page.evaluate(() => window.shifts);
    const moved = shifts.reduce((sum, { value }) => sum + value, 0);
    await fs.mkdir(EVIDENCE, { recursive: true });
    await fs.writeFile(path.join(EVIDENCE, `slow-feed-${latency}ms-${width}-shift.txt`), String(moved));
    expect.soft(moved, `${latency} ms: ${JSON.stringify(shifts)}`).toBeLessThan(0.005);
  }
});

// The attendee dashboard on a slow network: its cards are drawn in order, each
// one after all before it have answered, so no late answer moves a card.
/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { FUNCTIONS_ORIGIN, PORTS, adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

// The built app, so the delay counts for the reader's requests and not for each source file.
test.use({ bundled: true });

const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const stamp = Date.now();
const update = `e2e-dashboard-slow-${stamp}`;
const email = `dashboard-slow-${stamp}@example.test`;
const ticket = `e2e-dashboard-slow-${stamp}`;
let uid;
let form;
let features;

test.beforeAll(async () => {
  const db = adminDb();
  form = (await db.doc('config/registration_form').get()).data();
  features = (await db.doc('config/features').get()).data();
  await db.doc('config/features').set({ sessionBookmarks: true, liveUpdates: true, attendeeDirectory: true, socialFeed: true }, { merge: true });
  uid = await ensureUser(email);
  await expect.poll(async () => (await db.doc(`users/${uid}`).get()).exists).toBe(true);
  await db.doc(`users/${uid}`).set({ displayName: 'Slow Reader', registrationStatus: 'approved', profileVisibility: 'attendees_only' }, { merge: true });
  await db.doc('config/registration_form').set({ revision: 1, standard: { organization: { enabled: true, required: true } }, custom: [] });
  await db.doc(`tickets/${ticket}`).set({
    externalId: ticket, orderId: ticket, provider: 'manual', status: 'valid', email, firstName: 'Slow', lastName: 'Reader', ticketClass: 'General', claimedByUid: uid, claimedAt: new Date(),
  });
  const [session] = (await db.collection('cmsSchedule').where('visible', '==', true).limit(1).get()).docs;
  await db.doc(`users/${uid}/bookmarks/${session.id}`).set({ bookmarkedAt: new Date() });
  await db.doc(`users/${uid}/notifications/${update}`).set({ kind: 'post_reply', rootPostId: update, replyPostId: update, createdAt: new Date(), readAt: null });
  await db.doc(`live_updates/${update}`).set({ message: 'The doors open at nine.', audience: 'everyone', pinned: false, postedAt: new Date() });
});

test.afterAll(async () => {
  const db = adminDb();
  if (form) await db.doc('config/registration_form').set(form);
  else await db.doc('config/registration_form').delete();
  await db.doc('config/features').set(features);
  for (const name of ['bookmarks', 'notifications']) for (const { ref } of (await db.collection(`users/${uid}/${name}`).get()).docs) await ref.delete();
  await Promise.all([`live_updates/${update}`, `tickets/${ticket}`, `users/${uid}`, `users_public/${uid}`].map((doc) => db.doc(doc).delete()));
  await adminAuth().deleteUser(uid);
});

for (const width of [390, 1440]) test(`the cards come in without a move at ${width}px`, async ({ page }) => {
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

// The tickets behind the registration card come from a function, and a cold one
// takes seconds. The other cards are drawn before it answers.
for (const width of [390, 1440]) for (const result of ['answer', 'failure']) test(`a late registration ${result} moves no card at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await signIn(page, email);
  const { promise: held, resolve: release } = Promise.withResolvers();
  await page.route(`${FUNCTIONS_ORIGIN}/ticketingMyTickets`, async (route) => {
    await held;
    if (result === 'failure') await route.abort();
    else await route.continue();
  });
  await page.goto('/dashboard');
  const card = page.locator('section[aria-labelledby="registration-reminder-heading"]');
  await expect(card.getByText('Checking your answers…')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('region', { name: 'My sessions' }).getByRole('listitem')).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  const places = () => page.locator('#main-content h2').evaluateAll((nodes) => nodes.map((node) => {
    const { left, top } = node.getBoundingClientRect();
    return [left + window.scrollX, top + window.scrollY];
  }));
  const before = await places();
  expect(before.length).toBeGreaterThan(2);
  release();
  await expect(card.getByText(result === 'failure' ? 'Your answers could not be checked.' : 'The organizers have a few questions for you.')).toBeVisible({ timeout: 20_000 });
  expect(await places()).toEqual(before);
});

// One late card at a time. The served source of its data is wrapped, so the
// first answer waits and nothing else does; that needs the source files.
const onNext = (name) => `export const ${name} = (first, next, ...rest) => real.${name}(first, async (...answer) => { await window.held; next(...answer); }, ...rest);`;
const LATE = [
  { card: 'registration', file: 'registrationFormSource.js', heading: 'Complete your registration', above: 0,
    wrap: 'export const subscribeRegistrationForm = (next, ...rest) => real.subscribeRegistrationForm(async (...answer) => { await window.held; next(...answer); }, ...rest);' },
  { card: 'sessions', file: 'bookmarksSource.js', heading: 'My sessions', above: 1, wrap: onNext('subscribeMyBookmarks') },
  { card: 'inbox', file: 'socialNotificationSource.js', heading: 'Reply notifications', above: 2,
    wrap: 'export const watchSocialNotifications = (options) => real.watchSocialNotifications({ ...options, onData: async (answer) => { await window.held; options.onData(answer); } });' },
  { card: 'updates', file: 'liveUpdatesSource.js', heading: 'Live updates', above: 4, wrap: onNext('subscribeLiveUpdates') },
];
const ANSWERS = {
  registration: 'The organizers have a few questions for you.',
  sessions: 'Your full schedule',
  inbox: 'Someone replied to your post.',
  updates: 'The doors open at nine.',
};
test.describe('one late card', () => {
  test.use({ bundled: false });
  for (const width of [390, 1440]) for (const { card, file, heading, above, wrap } of LATE) test(`a late ${card} answer moves nothing at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    await signIn(page, email);
    const source = `/src/lib/${file}`;
    let wrapped = 0;
    await page.route((url) => url.pathname === source && !url.searchParams.has('real'), (route) => {
      wrapped += 1;
      return route.fulfill({ contentType: 'text/javascript', body: `import * as real from '${source}?real'; export * from '${source}?real'; ${wrap}` });
    });
    await page.addInitScript(() => {
      window.held = new Promise((resolve) => { window.release = resolve; });
      window.shifts = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 80)) });
      }).observe({ type: 'layout-shift' });
    });
    await page.goto('/dashboard');
    const headings = page.locator('#main-content h2:visible');
    const loading = page.locator('#main-content .loading-status__label', { hasText: 'Loading your dashboard' });
    await expect(headings).toHaveCount(above, { timeout: 30_000 });
    await expect(loading).toHaveCount(1);
    // The other answers are here, behind the late one.
    const behind = page.locator('#main-content');
    for (const [name, answer] of Object.entries(ANSWERS)) if (name !== card) await expect(behind.getByText(answer)).toBeAttached({ timeout: 20_000 });
    await page.evaluate(() => document.fonts.ready);
    expect(wrapped).toBeGreaterThan(0);
    await expect(headings).toHaveCount(above);
    await expect(page.locator('#site-footer')).toBeHidden();
    const places = () => headings.evaluateAll((nodes) => nodes.map((node) => {
      const { left, top } = node.getBoundingClientRect();
      return [node.textContent, left + window.scrollX, top + window.scrollY];
    }));
    const before = await places();
    await fs.mkdir(EVIDENCE, { recursive: true });
    await page.screenshot({ fullPage: true, path: path.join(EVIDENCE, `dashboard-late-${card}-${width}-wait.png`) });
    await page.evaluate(() => { window.shifts = []; window.release(); });
    await expect(headings.nth(above)).toHaveText(heading, { timeout: 20_000 });
    await expect(loading).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Event resources' })).toBeVisible();
    expect((await places()).slice(0, above)).toEqual(before);
    const shifts = await page.evaluate(() => window.shifts);
    const moved = shifts.reduce((sum, { value }) => sum + value, 0);
    await page.screenshot({ fullPage: true, path: path.join(EVIDENCE, `dashboard-late-${card}-${width}-drawn.png`) });
    expect(moved, JSON.stringify(shifts)).toBeLessThan(0.005);
  });

  // The same four, each with no answer: its source gets what the SDK gives
  // when it cannot reach the server, and the other cards get their answers.
  const LOST = {
    registration: { wrap: 'export const subscribeRegistrationForm = (next, error, unanswered) => { queueMicrotask(unanswered); return () => {}; };', missing: 'Complete your registration' },
    sessions: { wrap: 'export const subscribeMyBookmarks = (uid, next, error, unanswered) => { queueMicrotask(unanswered); return () => {}; };', says: 'Your saved sessions could not be loaded.' },
    inbox: { wrap: "export const watchSocialNotifications = ({ onError }) => { queueMicrotask(() => onError(new Error('no server'))); return () => {}; };", says: 'Your inbox could not load.' },
    updates: { wrap: 'export const subscribeLiveUpdates = (audiences, next) => { queueMicrotask(() => next([])); return () => {}; };', missing: 'Live updates' },
  };
  for (const width of [390, 1440]) for (const { card, file } of LATE) test(`no ${card} answer holds back no other card at ${width}px`, async ({ page }) => {
    const { wrap, missing, says } = LOST[card];
    await page.setViewportSize({ width, height: 844 });
    await signIn(page, email);
    const source = `/src/lib/${file}`;
    await page.route((url) => url.pathname === source && !url.searchParams.has('real'), (route) => route.fulfill({ contentType: 'text/javascript', body: `import * as real from '${source}?real'; export * from '${source}?real'; ${wrap}` }));
    await page.goto('/dashboard');
    await expect(page.getByRole('navigation', { name: 'Event resources' })).toBeVisible({ timeout: 30_000 });
    const main = page.locator('#main-content');
    for (const [name, answer] of Object.entries(ANSWERS)) if (name !== card) await expect(main.getByText(answer)).toBeVisible();
    if (says) await expect(main.getByText(says)).toBeVisible();
    if (missing) await expect(main.getByRole('heading', { name: missing })).toHaveCount(0);
    await expect(main.getByRole('heading', { name: 'Your profile' })).toBeVisible();
    await expect(main.getByText(/Loading|Setting up/)).toHaveCount(0);
  });
});

// No answer from Firestore at all: the SDK says so, and no wait stays.
for (const width of [390, 1440]) test(`with no connection to Firestore the dashboard ends its waits at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await signIn(page, email);
  await page.route((url) => url.port === String(PORTS.firestore), (route) => route.abort());
  await page.goto('/dashboard');
  const main = page.locator('#main-content');
  await expect(page.getByRole('navigation', { name: 'Event resources' })).toBeVisible({ timeout: 30_000 });
  await expect(main.getByText('Your saved sessions could not be loaded.')).toBeVisible();
  await expect(main.getByText('Your profile could not be loaded.')).toBeVisible();
  await expect(main.getByText(/Loading|Setting up/)).toHaveCount(0);
  await expect(page.locator('#site-footer')).toBeVisible();
  // The registration card has nothing to show, and leaves no gap in the grid.
  const left = async (locator) => (await locator.boundingBox()).x;
  expect(await left(main.getByRole('region', { name: 'My sessions' }))).toBeCloseTo(await left(main.getByRole('heading', { level: 1 })), 0);
  console.log(`dashboard ${width}px, no Firestore: ${(await main.innerText()).replace(/\n+/g, ' | ')}`);
  await fs.mkdir(EVIDENCE, { recursive: true });
  await page.screenshot({ fullPage: true, path: path.join(EVIDENCE, `dashboard-no-connection-${width}.png`) });
});

// The connection goes away while the reader is on another page: the site still
// has its settings and the account, but only from the cache.
for (const width of [390, 1440]) test(`a dashboard opened after the connection went away ends its waits at ${width}px`, async ({ page, context }) => {
  await page.setViewportSize({ width, height: 844 });
  await signIn(page, email);
  await page.goto('/dashboard');
  const main = page.locator('#main-content');
  const pages = page.getByRole('navigation', { name: 'Event resources' });
  await expect(pages).toBeVisible({ timeout: 30_000 });
  await pages.getByRole('link', { name: 'FAQ' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Frequently asked questions' })).toBeVisible();
  await context.setOffline(true);
  await page.goBack();
  await expect(main.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  await expect(pages).toBeVisible({ timeout: 30_000 });
  await expect(main.getByText(/Loading|Setting up/)).toHaveCount(0);
  console.log(`dashboard ${width}px, connection lost: ${(await main.innerText()).replace(/\n+/g, ' | ')}`);
});

// Sign-in after a site deleted its attendee accounts (#675): the page says
// so, an emailed code and Google open no new account, and the team gets in.
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminAuth, adminDb, clearSignInRateLimits, mailFileSize, signIn, waitForOtpCode } from './helpers.mjs';

test.use({ bundled: true });

const EVIDENCE = 'test-results/accounts-deleted';
const SENTENCE = 'This event is over, and the accounts were deleted on October 21, 2027.';
const eventDoc = () => adminDb().doc('config/event');
const themeDoc = () => adminDb().doc('config/theme');
let event;
let theme;

test.beforeAll(async () => {
  event = (await eventDoc().get()).data();
  theme = (await themeDoc().get()).data();
  await eventDoc().set({
    ...event, days: event.days.map((day, index) => ({ ...day, date: `2026-10-${20 + index}` })),
    accountsDeletedOn: '2027-10-21', auth: { ...event.auth, googleProviderEnabled: true },
  });
  await themeDoc().set({ mode: 'system' }, { merge: true });
});
test.afterAll(async () => {
  await eventDoc().set(event);
  await (theme ? themeDoc().set(theme) : themeDoc().delete());
});
const accountOf = (email) => adminAuth().getUserByEmail(email).then(({ uid }) => uid, (err) => err.code);

test('an emailed code opens no new attendee account', async ({ page }) => {
  const email = `closed-${Date.now()}@example.test`;
  await clearSignInRateLimits();
  const since = mailFileSize();
  await page.goto('/signin');
  await expect(page.getByText(SENTENCE)).toBeVisible();
  for (const [width, height] of [[390, 844], [1280, 800], [1920, 1080]]) for (const colorScheme of ['light', 'dark']) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-mode', colorScheme);
    await page.screenshot({ path: `${EVIDENCE}/signin-${width}-${colorScheme}.png` });
  }
  await page.locator('#signin-email').fill(email);
  await page.keyboard.press('Enter');
  await page.locator('#signin-code').fill(await waitForOtpCode(since, email, 30_000));
  await page.keyboard.press('Enter');
  await expect(page.locator('#signin-code-error')).toContainText(SENTENCE);
  await page.screenshot({ path: `${EVIDENCE}/signin-refused-1920.png` });
  expect(await accountOf(email)).toBe('auth/user-not-found');
});

test('a new Google account of an attendee does not stay', async ({ page }) => {
  const email = `closed-google-${Date.now()}@example.test`;
  await page.goto('/signin', { waitUntil: 'domcontentloaded' });
  const opening = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  const popup = await opening;
  await popup.waitForLoadState('load');
  await popup.getByText('Add new account').click();
  await popup.locator('#email-input').fill(email);
  await popup.locator('#sign-in').click();
  await expect.poll(() => accountOf(email), { timeout: 20_000 }).toBe('auth/user-not-found');
  await expect(page.locator('#signin-email')).toBeVisible();
  await expect(page.getByText(SENTENCE).first()).toBeVisible();
});

test('a person on the team still signs in with a code', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/admin');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  // The next test makes the site read-only, which stores no account. Later specs need this one.
  const uid = await accountOf(ADMIN_EMAIL);
  await expect.poll(async () => (await adminDb().doc(`users/${uid}`).get()).exists, { timeout: 20_000 }).toBe(true);
});

test('on a read-only site an Owner signs in with a code and downloads, and an attendee does not', async ({ page }) => {
  test.setTimeout(120_000);
  const attendee = `closed-kept-${Date.now()}@example.test`;
  const { accountsDeletedOn: _deleted, ...before } = (await eventDoc().get()).data();
  await eventDoc().set({ ...before, historicalDemo: true, conferenceDeletionSince: '2026-01-01T00:00:00.000Z' });
  // After the write: a site that deleted its accounts removes a new one.
  const { uid } = await adminAuth().createUser({ email: attendee, emailVerified: true });
  try {
    await clearSignInRateLimits();
    await page.goto('/admin/data-export');
    await expect(page.getByText('This event is over. Only the people who run this site can sign in.')).toBeVisible();
    for (const [width, height] of [[390, 844], [1280, 800], [1920, 1080]]) for (const colorScheme of ['light', 'dark']) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      await expect(page.locator('html')).toHaveAttribute('data-mode', colorScheme);
      await page.screenshot({ path: `${EVIDENCE}/team-signin-${width}-${colorScheme}.png` });
    }
    const enter = async (email) => {
      const since = mailFileSize();
      await page.locator('#signin-email').fill(email);
      await page.keyboard.press('Enter');
      await page.locator('#signin-code').fill(await waitForOtpCode(since, email, 30_000));
      await page.keyboard.press('Enter');
    };
    await enter(attendee);
    await expect(page.locator('#signin-code-error')).toContainText('Only the people who run this site can sign in.');
    await page.goto('/admin/data-export');
    await enter(ADMIN_EMAIL);
    await expect(page).toHaveURL(/\/admin\/data-export$/);
    await expect(page.getByRole('heading', { name: 'Data export', level: 1 })).toBeVisible();
    await page.screenshot({ path: `${EVIDENCE}/team-data-export.png` });
    const saved = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export admissions' }).click();
    expect((await saved).suggestedFilename()).toMatch(/\.csv$/);
  } finally {
    await eventDoc().set({ ...before, accountsDeletedOn: '2027-10-21' });
    await adminAuth().deleteUser(uid);
  }
});

for (const team of [false, true]) for (const width of [390, 768, 1440]) {
  test(`the ${team ? 'team’s ' : ''}page moves nothing while it loads at ${width} pixels`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    // This build is not read-only, so its account link leaves the header when
    // the live settings arrive. The team's page measures its own content.
    await page.addInitScript((contentOnly) => {
      globalThis.__shift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!entry.hadRecentInput && (!contentOnly || entry.sources.some(({ node }) => (node?.closest ? node : node?.parentElement)?.closest('main')))) globalThis.__shift += entry.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    }, team);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
    });
    // A deployed site is built with its own sign-in methods; this build has no Google button.
    await eventDoc().set({ auth: event.auth ?? {}, historicalDemo: team }, { mergeFields: ['auth', 'historicalDemo'] });
    await page.goto(team ? '/admin/data-export' : '/signin');
    await expect(page.getByText(team ? 'Only the people who run this site can sign in.' : SENTENCE)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(3000);
    const shift = await page.evaluate(() => globalThis.__shift);
    console.log(`${team ? 'team' : 'closed'} sign-in layout shift at ${width}: ${shift.toFixed(4)}`);
    expect(shift).toBeLessThan(0.005);
  });
}

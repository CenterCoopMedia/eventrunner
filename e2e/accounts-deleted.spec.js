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
});

for (const width of [390, 768, 1440]) {
  test(`the page moves nothing while it loads at ${width} pixels`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(() => {
      globalThis.__shift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
      }).observe({ type: 'layout-shift', buffered: true });
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
    });
    // A deployed site is built with its own sign-in methods; this build has no Google button.
    await eventDoc().set({ auth: event.auth ?? {} }, { mergeFields: ['auth'] });
    await page.goto('/signin');
    await expect(page.getByText(SENTENCE)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(3000);
    const shift = await page.evaluate(() => globalThis.__shift);
    console.log(`closed sign-in layout shift at ${width}: ${shift.toFixed(4)}`);
    expect(shift).toBeLessThan(0.005);
  });
}

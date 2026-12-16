// Google sign-in for an address that already has an emailed-code account,
// when Google does not host that address's mail (a Google account made with
// a Yahoo address, say). Firebase refuses that Google sign-in with
// auth/account-exists-with-different-credential; the sign-in panel sends a
// code to the address, and the code sign-in adds Google to the account.
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import { adminAuth, adminDb, clearSignInRateLimits, mailFileSize, signIn, waitForOtpCode } from './helpers.mjs';

const authModule = `/@fs/${resolve('e2e/browser-auth.js').replaceAll('\\', '/')}`;
const signedInUid = (page) => page.evaluate((moduleUrl) => import(moduleUrl).then((m) => m.signedInUid()), authModule);

// The seeded event has Google sign-in off; specs run one at a time
// (playwright.config.js), so this one turns it on and puts the seed back.
const eventDoc = () => adminDb().doc('config/event');
let seededAuth;
test.beforeAll(async () => {
  seededAuth = (await eventDoc().get()).get('auth') ?? null;
  await eventDoc().set({ auth: { ...seededAuth, googleProviderEnabled: true } }, { merge: true });
});
test.afterAll(async () => {
  await eventDoc().update({ auth: seededAuth });
});

async function openGooglePopup(page) {
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  // The emulator's account picker binds its buttons once its scripts load.
  const opened = await popup;
  await opened.waitForLoadState('load');
  return opened;
}

test('adds Google to the emailed-code account for an address Google does not host', async ({ browser }) => {
  const email = `google-link-${Date.now()}@example.test`;

  const codeContext = await browser.newContext();
  await signIn(await codeContext.newPage(), email);
  await codeContext.close();
  const { uid } = await adminAuth().getUserByEmail(email);

  const linkContext = await browser.newContext();
  const page = await linkContext.newPage();
  await clearSignInRateLimits();
  await page.goto('/signin', { waitUntil: 'domcontentloaded' });
  const since = mailFileSize();
  const popup = await openGooglePopup(page);
  await popup.getByText('Add new account').click();
  await popup.locator('#email-input').fill(email);
  // The emulator's Google says every address is verified. Production Google
  // vouches only for mail it hosts, so the token says unverified here.
  await popup.evaluate(() => {
    const fakeClaims = globalThis.createFakeClaims;
    globalThis.createFakeClaims = (info) => encodeURIComponent(JSON.stringify({
      ...JSON.parse(decodeURIComponent(fakeClaims(info))),
      email_verified: false,
    }));
  });
  await popup.locator('#sign-in').click();

  await expect(page.getByRole('status').filter({ hasText: 'This email address already has an account.' })).toBeVisible();
  await expect(page.locator('#signin-code-hint')).toContainText(email);
  await page.locator('#signin-code').fill(await waitForOtpCode(since, email, 30_000));
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await expect.poll(() => signedInUid(page)).toBe(uid);
  await expect.poll(async () => (await adminAuth().getUser(uid)).providerData.map((p) => p.providerId)).toContain('google.com');
  await linkContext.close();

  // The next Google sign-in opens the same account with no code.
  const googleContext = await browser.newContext();
  const next = await googleContext.newPage();
  await next.goto('/signin', { waitUntil: 'domcontentloaded' });
  const again = await openGooglePopup(next);
  await again.locator('.js-reuse-account').filter({ hasText: email }).click();
  await expect.poll(() => signedInUid(next)).toBe(uid);
  await googleContext.close();
});

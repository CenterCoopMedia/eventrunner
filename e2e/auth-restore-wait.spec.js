// A signed-in reader never sees a sign-in prompt while the site restores
// their session (#957). The Firebase module is held for 6 s on every load,
// as a slow network would hold it. A recorder counts, on every animation
// frame, whether the page's main content asks the reader to sign in. A
// signed-in reader must get 0 such frames; a signed-out reader still gets
// the sign-in prompt once auth answers.
/* global window, document, requestAnimationFrame */
import { test, expect } from '@playwright/test';
import { signIn } from './helpers.mjs';

const EMAIL = 'e2e-auth-restore@example.test';
const HOLD_MS = 6000;
// Pages that branched on `!user` without the auth wait before #957, and
// the route-gated pages that inherited a wrong profile status.
const PAGES = ['/speaker/profile', '/profile', '/profile/organization', '/attendees', '/schedule/user/no-such-share', '/dashboard'];
const SIGN_IN_PAGES = ['/speaker/profile', '/profile', '/profile/organization'];

async function holdFirebase(page) {
  const held = { count: 0 };
  await page.route(/\/src\/firebase\.js(?:\?|$)/, async (route) => {
    held.count += 1;
    await new Promise((resolve) => { setTimeout(resolve, HOLD_MS); });
    await route.continue();
  });
  await page.addInitScript(() => {
    window.__authFrames = { total: 0, signIn: 0, checking: 0 };
    const asksToSignIn = () => {
      const main = document.querySelector('main');
      if (!main) return false;
      const heading = main.querySelector('h1')?.textContent.trim() ?? '';
      if (/^sign in/i.test(heading)) return true;
      if (main.querySelector('#signin-email')) return true;
      return [...main.querySelectorAll('a, button')].some((control) => /^(go to )?sign in( to .*)?$/i.test(control.textContent.trim()));
    };
    const frame = () => {
      window.__authFrames.total += 1;
      if (asksToSignIn()) window.__authFrames.signIn += 1;
      if (document.querySelector('main')?.textContent.includes('Checking your sign-in…')) window.__authFrames.checking += 1;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  return held;
}

const frames = (page) => page.evaluate(() => window.__authFrames);

for (const width of [390, 1440]) {
  test(`a signed-in reader sees no sign-in prompt while auth restores (${width} px)`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, EMAIL);
    const held = await holdFirebase(page);
    for (const path of PAGES) {
      const before = held.count;
      await page.goto(path, { waitUntil: 'commit' });
      await page.waitForTimeout(HOLD_MS + 3000);
      const seen = await frames(page);
      expect(held.count, `${path}: the SDK was held`).toBeGreaterThan(before);
      expect(seen.total, `${path}: frames recorded`).toBeGreaterThan(60);
      expect(seen.signIn, `${path}: frames asking a signed-in reader to sign in`).toBe(0);
      // Auth answered: the gate's wait has gone, and the page decided.
      await expect(page.getByText('Checking your sign-in…')).toHaveCount(0);
      expect(seen.checking, `${path}: the sign-in check showed while auth was unknown`).toBeGreaterThan(0);
    }
  });
}

test('a signed-out reader still gets the sign-in prompt once auth answers', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 900 });
  await holdFirebase(page);
  for (const path of SIGN_IN_PAGES) {
    await page.goto(path, { waitUntil: 'commit' });
    await page.waitForTimeout(HOLD_MS + 3000);
    const seen = await frames(page);
    expect(seen.checking, `${path}: the sign-in check showed while auth was unknown`).toBeGreaterThan(0);
    expect(seen.signIn, `${path}: the sign-in prompt after auth answered`).toBeGreaterThan(0);
  }
});

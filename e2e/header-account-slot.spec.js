// The header's account control holds one box through the auth wait (#957).
// The Firebase module is held 6 s, as a slow network would hold it. While
// it waits, the header shows a neutral slot, never "Sign in" to a reader
// who is signed in. When auth answers, the real control takes the same
// box: same position and size, and no layout shift inside the header.
/* global window, document */
import { test, expect } from '@playwright/test';
import { signIn } from './helpers.mjs';

const EMAIL = 'e2e-header-account-slot@example.test';
const HOLD_MS = 6000;
const ACCOUNT_LINK = '.site-header-account-actions a[href="/signin"], .site-header-account-actions a[href="/dashboard"], .site-header-account-actions a[href^="/speaker"]';

async function holdFirebase(page) {
  // A deployed client has an active event on first paint. The committed
  // historical demo snapshot hides the account actions until Firestore
  // arrives, which would hide the slot this spec measures.
  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    await route.fulfill({ response, body: source.replace('historicalDemo: true', 'historicalDemo: false') });
  });
  await page.route(/\/src\/firebase\.js(?:\?|$)/, async (route) => {
    await new Promise((resolve) => { setTimeout(resolve, HOLD_MS); });
    await route.continue();
  });
  await page.addInitScript(() => {
    window.__headerShift = { header: 0, page: 0 };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.hadRecentInput) continue;
        window.__headerShift.page += entry.value;
        if (entry.sources?.some((source) => source.node && document.querySelector('header')?.contains(source.node))) {
          window.__headerShift.header += entry.value;
        }
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
}

const box = (locator) => locator.evaluate((element) => {
  const rect = element.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
});

// /dashboard and /signin mark the control as the current page, which sets
// it in semibold; the box is sized for that weight too.
const CASES = [
  ...[true, false].flatMap((signedIn) => [390, 1440].map((width) => ({ signedIn, width, path: '/schedule' }))),
  { signedIn: true, width: 1440, path: '/dashboard' },
  { signedIn: false, width: 1440, path: '/signin' },
];

for (const { signedIn, width, path } of CASES) {
  test(`the account control keeps its box through the auth wait (${signedIn ? 'signed in' : 'signed out'}, ${width} px, ${path})`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 900 });
    if (signedIn) await signIn(page, EMAIL);
    await holdFirebase(page);
    await page.goto(path, { waitUntil: 'commit' });
    if (width < 640) {
      const menu = page.getByRole('button', { name: 'Menu', exact: true });
      await menu.click();
      await expect(menu).toHaveAttribute('aria-expanded', 'true');
    }
    const slot = page.locator('.site-header-account-actions [data-account-slot]');
    await expect(slot).toBeVisible();
    await expect(page.locator('.site-header-account-actions a[href="/signin"]')).toHaveCount(0);
    const waiting = await box(slot);

    const link = page.locator(ACCOUNT_LINK).first();
    await expect(link).toBeVisible({ timeout: HOLD_MS + 15_000 });
    await expect(slot).toHaveCount(0);
    await page.waitForTimeout(500);
    const answered = await box(link);
    const shift = await page.evaluate(() => window.__headerShift);
    // Reported in the CI log as the measurement record.
    console.log(`header-account-slot ${signedIn ? 'signed-in' : 'signed-out'} ${width}px ${path}`, JSON.stringify({ waiting, answered, label: await link.textContent(), shift }));
    expect(await link.getAttribute('href')).toBe(signedIn ? '/dashboard' : '/signin');
    for (const key of ['x', 'y', 'width', 'height']) expect(Math.abs(answered[key] - waiting[key]), key).toBeLessThan(0.5);
    expect(shift.header).toBeLessThan(0.0001);
  });
}

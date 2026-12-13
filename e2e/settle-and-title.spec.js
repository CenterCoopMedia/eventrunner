// An account page that ends on a way to sign in says so, and the tab names
// the page while it waits (#957). The Firebase module is held 3 s, so the
// reader hears "Checking your sign-in…" before auth answers signed out.
// Before this change the route then said nothing, and the tab read the
// bare event name until the page rendered, or for good.
//
// The committed snapshot is served with `historicalDemo` off, as a deployed
// client is, so the pages show their sign-in forms rather than the demo
// notice, and with the attendee directory on. Firestore listeners are held,
// so the snapshot's event name stays.
/* global window, document, MutationObserver */
import { test, expect } from '@playwright/test';

const HOLD_MS = 3000;
const EVENT = 'NC News & Information Summit';
const FORM = 'Sign-in options are ready.';

// [path, the tab's page name, the line said when the route settles]
const CASES = [
  ['/tickets/mine', 'Your tickets', FORM],
  ['/tickets/status', 'Order status', FORM],
  ['/profile/change-requests', 'Your change requests', FORM],
  ['/profile/organization', 'Your organization', FORM],
  ['/speaker/dashboard', 'Speaker dashboard', FORM],
  ['/speaker/profile', 'Your speaker profile', FORM],
  ['/registration', 'Complete your registration', FORM],
  ['/profile', 'Your profile', 'Sign in to set up your profile.'],
  ['/dashboard', 'Dashboard', 'Sign in to see your dashboard.'],
  ['/signin', 'Sign in', FORM],
  ['/attendees', 'Attendees', 'Sign in to see who’s attending.'],
  ['/ticket/claim?order=e2e-0000', 'Claim your ticket', 'Sign-in options are ready to claim your ticket.'],
];

async function hold(page) {
  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    await route.fulfill({ response, body: source.replace('historicalDemo: true', 'historicalDemo: false').replace('attendeeDirectory: false', 'attendeeDirectory: true') });
  });
  await page.route('**/google.firestore.v1.Firestore/Listen/**', () => {});
  await page.route(/\/src\/firebase\.js(?:\?|$)/, async (route) => {
    await new Promise((resolve) => { setTimeout(resolve, HOLD_MS); });
    await route.continue();
  });
  // Every line a live region shows, in order, and every tab title.
  await page.addInitScript(() => {
    window.__spoken = [];
    window.__titles = [];
    const last = new WeakMap();
    const look = () => {
      if (window.__titles.at(-1) !== document.title) window.__titles.push(document.title);
      for (const region of document.querySelectorAll('[aria-live]')) {
        const text = region.textContent.replace(/\s+/g, ' ').trim();
        if (text && text !== last.get(region)) window.__spoken.push(text);
        last.set(region, text);
      }
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true });
  });
}

for (const [path, name, line] of CASES) {
  test(`${path} names itself while it waits and says what a signed-out reader can do`, async ({ page }) => {
    await hold(page);
    await page.goto(path);
    await page.waitForTimeout(1500);
    const waiting = await page.title();
    await expect.poll(() => page.evaluate(() => window.__spoken), { timeout: 15_000 }).toContain(line);
    await page.waitForTimeout(1000);
    const spoken = await page.evaluate(() => window.__spoken);
    const titles = await page.evaluate(() => window.__titles);
    console.log(`settle-and-title ${path}`, JSON.stringify({ waiting, titles, spoken }));
    expect(waiting).toBe(`${name} · ${EVENT}`);
    expect(await page.title()).toBe(`${name} · ${EVENT}`);
    expect(spoken).toContain('Checking your sign-in…');
    expect(spoken.filter((text) => text === line)).toHaveLength(1);
  });
}

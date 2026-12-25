// An account page that ends on a way to sign in says so, and the tab names
// the page while it waits (#957). The Firebase module is held until the
// reader has heard the line for the wait, so auth answers signed out after it.
// Before this change the route then said nothing, and the tab read the
// bare event name until the page rendered, or for good.
//
// The run's snapshot is generated from the seeded event (playwright.config.js),
// as a deployed client's is, so the pages show their sign-in forms and the
// attendee directory is on. Firestore listeners are held, so the snapshot's
// event name stays.
/* global window, document, MutationObserver */
import { test, expect } from './fixtures.mjs';

const CHECKING = 'Checking your sign-in…';
const EVENT = 'E2E Test Summit';
const FORM = 'Sign-in options are ready.';

// [path, the tab's page name, the line said when the route settles, another
// line it can say while it waits]. The last two load Firebase with the page
// itself, so they wait for the page or for the sign-in, whichever is slower.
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
  ['/attendees', 'Attendees', 'Sign in to see who’s attending.'],
  ['/signin', 'Sign in', FORM, 'Loading sign in…'],
  ['/ticket/claim?order=e2e-0000', 'Claim your ticket', 'Sign-in options are ready to claim your ticket.', 'Loading ticket claim…'],
];

async function hold(page) {
  await page.route('**/google.firestore.v1.Firestore/Listen/**', () => {});
  const firebase = Promise.withResolvers();
  await page.route(/\/src\/firebase\.js(?:\?|$)/, async (route) => {
    await firebase.promise;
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
  return firebase.resolve;
}

for (const [path, name, line, loading = CHECKING] of CASES) {
  test(`${path} names itself while it waits and says what a signed-out reader can do`, async ({ page }) => {
    const release = await hold(page);
    await page.goto(path, { waitUntil: 'commit' });
    await expect.poll(() => page.evaluate((lines) => window.__spoken.some((said) => lines.includes(said)), [CHECKING, loading]), { timeout: 30_000 }).toBe(true);
    const waiting = await page.title();
    release();
    await expect.poll(() => page.evaluate(() => window.__spoken), { timeout: 15_000 }).toContain(line);
    await page.waitForTimeout(1000);
    const spoken = await page.evaluate(() => window.__spoken);
    const titles = await page.evaluate(() => window.__titles);
    console.log(`settle-and-title ${path}`, JSON.stringify({ waiting, titles, spoken }));
    expect(waiting).toBe(`${name} · ${EVENT}`);
    expect(await page.title()).toBe(`${name} · ${EVENT}`);
    expect(spoken.filter((text) => text === line)).toHaveLength(1);
  });
}

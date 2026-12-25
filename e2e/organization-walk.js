// A site that runs only small events (ADR 0012), seeded from console answers
// with no conference (e2e/global-setup.mjs, PLAYWRIGHT_ORGANIZATION_SITE).
// It walks the public site and looks for what a site without a conference
// must not show: an empty date, "Event" as a name, or a conference link.
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { ADMIN_EMAIL, adminAuth, adminDb, ensureUser } from './helpers.mjs';

const NAME = 'Example Press Club';
const CONFERENCE_LINK = /^\/(schedule|speakers?|sponsors|attendees|pitch|registration|tickets?|updates|travel)(\/|$|\?|#)/;
const EMPTY_VALUE = /\bundefined\b|\bnull\b|\bNaN\b|Invalid Date|\(\s*\)/;
const CONFERENCE_WORDS = /\b(attendees?|speakers?|sponsors?|sessions|tickets?|schedule|registration|this event|the event)\b/i;

// Admin lines that name a conference or a sponsor on purpose.
const ADMIN_LINES = new Set([
  'A conference gets a site of its own, with a schedule, speakers and tickets.',
  'Create and send invoices to sponsors and partners, then track payments.',
  'Create an invoice for a sponsor or partner.',
]);

/** What a reader of the page must not find. */
async function expectNoConference(page, { words = true } = {}) {
  await expect(page).not.toHaveTitle(/(^|· )Event( ·|$)|undefined/);
  const links = await page.locator('a[href]:not([href^="#"])').evaluateAll((nodes) => nodes.map((node) => new URL(node.href)).filter((url) => url.origin === globalThis.location.origin).map((url) => url.pathname));
  expect(links.filter((link) => CONFERENCE_LINK.test(link))).toEqual([]);
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(EMPTY_VALUE);
  if (words) expect(text.match(CONFERENCE_WORDS)?.[0] ?? null).toBeNull();
}

async function signIn(page, email, landing) {
  const token = await adminAuth().createCustomToken(await ensureUser(email));
  await page.goto(landing, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  const moduleUrl = `/@fs/${path.resolve('e2e/browser-auth.js').split(path.sep).join('/')}`;
  await page.evaluate(async ({ from, value }) => {
    const { signInWithEmulatorToken } = await import(from);
    await signInWithEmulatorToken(value);
  }, { from: moduleUrl, value: token });
}

test.describe.serial('a site with no conference', () => {
  test('opens on a coming soon page that promises no conference', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible();
    await expectNoConference(page);
    await adminDb().doc('config/launch').set({ comingSoon: false }, { merge: true });
  });

  test('shows the organizer profile on the home page', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible();
    await expect(page.getByText('We train local reporters and bring them together.')).toBeVisible();
    await expect(page.getByText('The club is a nonprofit membership group.')).toBeVisible();
    await expect(page.getByText('No events are scheduled right now.')).toBeVisible();
    await expectNoConference(page);
  });

  for (const [address, heading] of [['/events', /events/i], ['/contact', 'Contact'], ['/conduct', 'Code of conduct'], ['/privacy', /privacy/i], ['/terms', /terms/i], ['/signin', 'Sign in']]) {
    test(`${address} names no conference`, async ({ page }) => {
      await page.goto(address);
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      await expectNoConference(page);
    });
  }

  test('has no page at a conference address', async ({ page }) => {
    for (const address of ['/schedule', '/schedule/mine', '/speakers', '/speaker/dashboard', '/sponsors', '/attendees', '/pitch', '/registration', '/tickets', '/tickets/mine', '/ticket/claim', '/updates', '/travel']) {
      await page.goto(address);
      await expect(page.getByRole('heading', { level: 1, name: 'Page not found' }), address).toBeVisible();
      // The page's drawing is a ticket stub that says so.
      await expectNoConference(page, { words: false });
    }
  });

  test('leaves a new account where it landed and asks for no attendee details', async ({ page }) => {
    await signIn(page, 'reader@example.test', '/signin');
    await expect(page.getByText('You are signed in as reader@example.test.')).toBeVisible();
    await page.goto('/profile');
    await expect(page.getByRole('heading', { level: 1, name: 'Complete your profile' })).toBeVisible();
    await expectNoConference(page);
    // The profile is still not set up, and the home page stays the home page.
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible();
    await page.goto('/dashboard');
    await expect(page.getByText(/^Welcome back/)).toBeVisible();
    await expectNoConference(page);
  });

  test('the admin has no conference section, and the setup checklist has no ticket step', async ({ page }) => {
    test.slow();
    await signIn(page, ADMIN_EMAIL, '/signin');
    await page.goto('/admin/setup');
    await expect(page.getByRole('heading', { level: 1, name: 'Set up your site' })).toBeVisible();
    const steps = page.getByRole('list', { name: 'Setup steps' });
    await expect(steps).toContainText('Add your first event');
    await expect(steps).toContainText('Open the site');
    await expect(steps).not.toContainText(/ticket/i);

    const rail = page.getByRole('navigation', { name: 'Admin sections' });
    const addresses = await rail.locator('a[href^="/admin/"]').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    expect(addresses).toContain('/admin/events');
    for (const address of addresses) {
      await page.goto(address);
      await expect(page.locator('main h1'), address).toBeVisible();
      // A page draws its heading before its content arrives.
      await expect(page.locator('main').locator('.admin-loading-state, [aria-busy="true"]'), address).toHaveCount(0);
      const text = await page.locator('main').innerText();
      expect(text, address).not.toMatch(EMPTY_VALUE);
      const lines = text.replaceAll('Event Runner', '').split('\n').filter((line) => CONFERENCE_WORDS.test(line) && !ADMIN_LINES.has(line));
      expect.soft(lines, address).toEqual([]);
    }
    await page.goto('/admin/sessions');
    await expect(page).toHaveURL(/\/admin\/overview$/);
    await expect(page.getByRole('heading', { name: 'Plan a conference' })).toBeVisible();
  });
});

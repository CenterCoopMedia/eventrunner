// Automated accessibility check (#1957): axe on the public pages and the
// main signed-in pages, at phone and desktop width. A serious or critical
// finding fails the run. This is the standing check, so a real screen-reader
// run stays occasional and optional (#1953).
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { ADMIN_EMAIL, adminDb, endTourAt, signIn } from './helpers.mjs';

const WIDTHS = [390, 1440];
const PUBLIC_ROUTES = ['/', '/schedule', '/speakers', '/sponsors', '/updates', '/attendees', '/signin', '/tickets', '/ticket/claim', '/tickets/status'];
const SIGNED_IN_ROUTES = ['/dashboard', '/profile', '/schedule/mine', '/tickets/mine', '/admin/overview', '/admin/whats-new', '/admin/pages', '/admin/speakers', '/admin/sessions'];

/** Serious and critical findings on the page as it stands, one line each. */
async function blockingFindings(page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .flatMap((violation) => violation.nodes.map((node) => `${violation.impact} ${violation.id}: ${node.target.join(' ')} (${violation.help})`));
}

// Everything the app draws while a page or a region of it waits: a busy
// region, a LoadingState (public), an AdminLoadingState, and a route's
// page-shape outline. axe runs only once none is left, so it scans the
// page's content, not its placeholder.
const WAITING = '[aria-busy="true"], [data-loading-stage], .admin-loading-state, .page-shape__label, .page-shape__bar';

async function settled(page) {
  await expect(page.locator('main h1, #admin-content h1').first()).toBeVisible();
  await expect(page.locator(WAITING)).toHaveCount(0, { timeout: 15_000 });
}

async function check(page, path) {
  const found = [];
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(path);
    await settled(page);
    found.push(...(await blockingFindings(page)).map((line) => `${width}px ${line}`));
  }
  expect(found, `${path} has serious or critical accessibility findings`).toEqual([]);
}

test.describe('accessibility, signed out', () => {
  for (const path of PUBLIC_ROUTES) {
    test(`axe finds nothing serious on ${path}`, async ({ page }) => {
      if (path === '/updates') await withUpdatesOn(() => check(page, path));
      else await check(page, path);
    });
  }
});

// The seeded site has updates off, as a new site does, so /updates is
// scanned as visitors read it once a team turns them on (cms-updates.spec.js).
async function withUpdatesOn(run) {
  const features = adminDb().collection('config').doc('features');
  const seeded = (await features.get()).data() ?? null;
  if (seeded?.updates !== true) await features.set({ updates: true }, { merge: true });
  try {
    await run();
  } finally {
    if (seeded === null) await features.delete();
    else if (seeded.updates !== true) await features.set(seeded);
  }
}

test.describe('accessibility, signed in', () => {
  test.describe.configure({ mode: 'serial' });
  let context;
  /** @type {import('@playwright/test').Page} */
  let page;

  test.beforeAll(async ({ browser }) => {
    // AxeBuilder needs a page from an explicit context.
    context = await browser.newContext();
    page = await context.newPage();
    await signIn(page, ADMIN_EMAIL);
    await endTourAt(page, '/admin/overview');
  });

  test.afterAll(async () => {
    await context?.close();
  });

  for (const path of SIGNED_IN_ROUTES) {
    test(`axe finds nothing serious on ${path}`, async () => {
      await check(page, path);
    });
  }
});

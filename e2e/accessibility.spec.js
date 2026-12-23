/* global document, getComputedStyle */
// Automated accessibility check (#1957): axe on the public pages and the
// main signed-in pages, at phone and desktop width. A serious or critical
// finding fails the run. This is the standing check, so a real screen-reader
// run stays occasional and optional (#1953).
import { test, expect } from './fixtures.mjs';
import AxeBuilder from '@axe-core/playwright';
import { ADMIN_EMAIL, adminDb, endTourAt, signIn } from './helpers.mjs';

const WIDTHS = [390, 1440];
const PUBLIC_ROUTES = ['/', '/schedule', '/speakers', '/sponsors', '/updates', '/attendees', '/signin', '/tickets', '/ticket/claim', '/tickets/status'];
const SIGNED_IN_ROUTES = ['/dashboard', '/profile', '/schedule/mine', '/tickets/mine', '/admin/overview', '/admin/whats-new', '/admin/pages', '/admin/speakers', '/admin/sessions'];

/**
 * axe gives no contrast result for text over a background image, and reports
 * it as "incomplete", which this check does not read. Buttons and links paint
 * their state tint as an image of one flat color, and a schedule row paints
 * its ground the same way (index.css). This puts that same color in as the
 * background color, so axe can judge the text (#2425). It judges the page at
 * rest, not a control that is hovered or pressed.
 */
function flattenPaints() {
  const parse = (color) => {
    const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number);
    const scale = color.startsWith('color(') ? 255 : 1;
    return [r * scale, g * scale, b * scale, a];
  };
  const over = (top, ground) => [0, 1, 2].map((i) => top[i] * top[3] + ground[i] * (1 - top[3]));
  const groundOf = (element) => {
    const layers = [];
    for (let node = element; node; node = node.parentElement) {
      const color = parse(getComputedStyle(node).backgroundColor);
      if (color[3] > 0) layers.push(color);
      if (color[3] >= 1) break;
    }
    // A page with no ground of its own shows the browser's white.
    return layers.reduceRight((ground, color) => over(color, ground), [255, 255, 255]);
  };
  // Both paints are `linear-gradient(color, color)`.
  const paintOf = (element) => {
    const colors = getComputedStyle(element).backgroundImage.match(/(?:rgba?|color)\([^()]*\)/g);
    return colors ? parse(colors[0]) : null;
  };
  const put = (element, color) => {
    element.style.setProperty('background-image', 'none', 'important');
    element.style.setProperty('background-color', `rgb(${color.map(Math.round).join(' ')})`, 'important');
  };
  // Rows first: a control in a row sits on the row's ground.
  for (const selector of ['.session-block__face', '.control-tint']) {
    for (const element of document.querySelectorAll(selector)) {
      const paint = paintOf(element);
      if (paint) put(element, over(paint, groundOf(element)));
    }
  }
}

/** One axe run on the page as it stands. */
async function analyze(page) {
  await page.evaluate(flattenPaints);
  // A row's second print pass is a decoration behind the row's own ground, so
  // it does not change what the text sits on.
  const { violations, incomplete } = await new AxeBuilder({ page })
    .options({ checks: { 'color-contrast': { options: { ignorePseudo: true } } } })
    .analyze();
  // Text that axe could not judge because of a painted ground is a gap in this
  // check, so it fails too.
  const unjudged = incomplete
    .filter(({ id }) => id === 'color-contrast')
    .flatMap(({ nodes }) => nodes)
    .filter((node) => node.any.some(({ data }) => ['bgGradient', 'bgImage', 'pseudoContent'].includes(data?.messageKey)))
    .map((node) => `not judged color-contrast: ${node.target.join(' ')} (${node.any[0].message})`);
  return { violations, unjudged };
}

/** Serious and critical findings on the page as it stands, one line each. */
async function blockingFindings(page) {
  let { violations, unjudged } = await analyze(page);
  // A control drawn again after its paint was replaced, as the sign-in link is
  // when the session answer arrives, has its tint back. Look once more.
  if (unjudged.length > 0) ({ violations, unjudged } = await analyze(page));
  return violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .flatMap((violation) => violation.nodes.map((node) => `${violation.impact} ${violation.id}: ${node.target.join(' ')} (${violation.help})`))
    .concat(unjudged);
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

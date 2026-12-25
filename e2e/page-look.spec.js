// Speakers, Sponsors, Travel and Tickets in the home page's card looks (#2055):
// a load that moves nothing, cards that fit, and a plain site with none of it.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { PORTS, adminDb, setBuiltContent } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

const EVIDENCE = path.join('test-results', 'admin-visual-evidence');
const CATALOG = { provider: 'stripe', mode: 'test', salesEnabled: true, catalogRevision: 1, currency: 'usd', maxPerOrder: 4, refundPolicy: 'No refunds.', taxTreatment: 'inclusive', ticketTypes: [] };
const event = () => adminDb().doc('config/event');
const theme = () => adminDb().doc('config/theme');
let saved;
let savedTheme;
let putContentBack;

test.beforeAll(async () => {
  putContentBack = await setBuiltContent();
  saved = (await event().get()).data();
  savedTheme = (await theme().get()).data();
  // The seeded event is a past demo, which does not read the live theme.
  await event().set({ ...saved, historicalDemo: false });
});
test.afterAll(async () => {
  await putContentBack?.();
  await event().set(saved);
  await theme().set(savedTheme);
});

async function open(page, route, look, width, mode = 'light', catalog = CATALOG) {
  await theme().set({ ...savedTheme, homeLook: look, mode });
  await page.addInitScript(() => {
    globalThis.__shift = 0;
    new PerformanceObserver((list) => {
      for (const change of list.getEntries()) if (!change.hadRecentInput) globalThis.__shift += change.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.route('**/src/generated/eventConfig.js*', async (request) => {
    const response = await request.fetch();
    const body = (await response.text()).replace(/(export const ticketing = \{\s*provider: )"manual"/, '$1"stripe"');
    await request.fulfill({ response, body: `${body}\neventConfig.historicalDemo = false;\ntheme.homeLook = '${look}';` });
  });
  await page.route('**/ticketingCatalog**', (request) => request.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, json: catalog }));
  await page.setViewportSize({ width, height: 2400 });
  await page.goto(route);
}

const FIRST = { '/speakers': '.portrait-shelf__plate', '/sponsors': '.logo-wall', '/tickets': '.site-card:has(#signin-email)' };

for (const look of ['centered', 'left']) for (const width of [1440, 390]) {
  for (const route of ['/speakers', '/sponsors', '/tickets']) test(`${route} in the ${look} look at ${width}px`, async ({ page }) => {
    await open(page, route, look, width);
    const article = page.locator(`article[data-page-look="${look}"]`);
    const card = article.locator(FIRST[route]).first();
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toHaveClass(/site-card/);
    await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
    await page.waitForTimeout(1000);
    expect(await page.evaluate(() => globalThis.__shift), 'load shift').toBeLessThan(0.02);
    const fits = await article.evaluate((node) => ({
      over: globalThis.document.documentElement.scrollWidth - globalThis.innerWidth,
      title: globalThis.getComputedStyle(node.querySelector('h1')).textAlign,
      edge: parseFloat(globalThis.getComputedStyle(node.querySelector('.site-card')).borderTopWidth),
    }));
    expect(fits.over).toBeLessThanOrEqual(0);
    expect(fits.title).toBe(look === 'centered' ? 'center' : 'start');
    // The seeded style is Institutional, which states a thin edge and a small corner.
    expect(fits.edge).toBe(1);
    fs.mkdirSync(EVIDENCE, { recursive: true });
    await page.screenshot({ path: path.join(EVIDENCE, `page-look-${route.slice(1)}-${look}-${width}.png`), fullPage: true });

    if (route === '/sponsors') {
      // The card has one inner margin on all four sides round what it holds.
      const margins = await card.evaluate((wall) => {
        const box = wall.getBoundingClientRect();
        const cells = [...wall.children].map((cell) => cell.getBoundingClientRect());
        return [Math.min(...cells.map((cell) => cell.top)) - box.top, box.bottom - Math.max(...cells.map((cell) => cell.bottom)), Math.min(...cells.map((cell) => cell.left)) - box.left];
      });
      expect(Math.abs(margins[0] - margins[1])).toBeLessThan(2);
      expect(margins[2]).toBeGreaterThanOrEqual(margins[0] - 2);
    }
    if (route === '/tickets') {
      expect((await card.boundingBox()).width).toBeLessThanOrEqual(448);
      const lines = await article.locator('[aria-labelledby="ticket-signin-heading"] > p').evaluate((words) => {
        const range = globalThis.document.createRange();
        range.selectNodeContents(words);
        return { count: new Set([...range.getClientRects()].map((line) => Math.round(line.top))).size, align: globalThis.getComputedStyle(words).textAlign };
      });
      if (width === 1440) expect(lines.count).toBeLessThanOrEqual(2);
      expect(lines.align).toBe(look === 'centered' ? 'center' : 'start');
    }
  });
}

for (const [mode, ground] of [['system', 'rgb(255, 255, 255)'], ['dark', 'rgba(0, 0, 0, 0)']]) test(`a sponsor logo has ${mode === 'system' ? 'a white ground' : 'its own ground'} on a dark page of a ${mode} site`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await open(page, '/sponsors', 'centered', 390, mode);
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
  await expect(page.locator('.logo-wall').first()).toBeVisible({ timeout: 20_000 });
  // The seeded sponsors can be without logos: the box is drawn from the page's own classes.
  const drawn = await page.locator('.logo-wall').first().evaluate((wall) => {
    wall.insertAdjacentHTML('beforeend', '<li><div class="logo-wall__mark"><img alt=""></div></li>');
    return globalThis.getComputedStyle(wall.lastElementChild.querySelector('img')).backgroundColor;
  });
  expect(drawn).toBe(ground);
});

test('a photo on a speaker card has the corner of the card and shows the upper middle', async ({ page }) => {
  await open(page, '/speakers', 'centered', 390);
  await expect(page.locator('li.portrait-shelf__plate').first()).toBeVisible({ timeout: 20_000 });
  const frame = await page.locator('ul.portrait-shelf').evaluate((shelf) => {
    // The seeded speakers can be without photos: the frame is drawn from the page's own classes.
    shelf.classList.add('portrait-shelf--over');
    shelf.firstElementChild.insertAdjacentHTML('afterbegin', '<div class="portrait-shelf__frame"><img alt="" class="speaker-photo h-full w-full object-cover"></div>');
    const drawn = shelf.querySelector('.portrait-shelf__frame');
    const box = drawn.getBoundingClientRect();
    return { top: globalThis.getComputedStyle(drawn).borderTopWidth, ratio: box.width / box.height, radius: globalThis.getComputedStyle(drawn).borderRadius, position: globalThis.getComputedStyle(drawn.querySelector('img')).objectPosition,
      // A style that states no card corner, such as Sketchbook, keeps a round photo.
      plain: (drawn.style.setProperty('--home-card-radius', 'initial'), globalThis.getComputedStyle(drawn).borderRadius) };
  });
  expect(frame.plain).toBe('50%');
  expect(frame.top).toBe('1px');
  expect(frame.ratio).toBeCloseTo(1, 1);
  expect(frame.radius).toBe('4px');
  expect(frame.position).toBe('50% 25%');
});

test('a long word in an address wraps inside the map card', async ({ page }) => {
  for (const width of [320, 1440]) {
    await open(page, '/speakers', 'centered', width);
    await expect(page.locator('li.portrait-shelf__plate').first()).toBeVisible({ timeout: 20_000 });
    const over = await page.locator('article[data-page-look]').evaluate((article) => {
      // The seeded event has no map: the card is drawn from the page's own classes.
      article.insertAdjacentHTML('beforeend', `<div class="map-card site-card"><div></div><p class="break-words">${'Strasse'.repeat(20)}</p></div>`);
      const card = article.lastElementChild;
      return card.lastElementChild.getBoundingClientRect().right - card.getBoundingClientRect().right;
    });
    expect(over, `at ${width}px`).toBeLessThan(0);
  }
});

test('the box of a single sponsor with a short name keeps its width when the logo loads', async ({ page }) => {
  await open(page, '/sponsors', 'centered', 390);
  await expect(page.locator('.logo-wall').first()).toBeVisible({ timeout: 20_000 });
  const [before, after] = await page.locator('.logo-wall').first().evaluate(async (wall) => {
    // The seeded sponsors can be without logos: the box is drawn from the page's own classes.
    wall.innerHTML = '<li><div class="logo-wall__mark"><img alt=""></div><h4>Ada</h4></li>';
    const width = () => wall.querySelector('.logo-wall__mark').getBoundingClientRect().width;
    const empty = width();
    const logo = wall.querySelector('img');
    logo.src = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"/>')}`;
    await logo.decode();
    return [empty, width()];
  });
  expect(before).toBe(after);
});

test('a page with one sentence keeps it under the centered title', async ({ page }) => {
  await open(page, '/tickets', 'centered', 1440, 'light', { provider: 'manual' });
  await expect(page.getByText('Tickets are not sold on this site.')).toBeVisible({ timeout: 20_000 });
  const middles = await page.locator('article[data-page-look] :is(h1, [role="region"] p)').evaluateAll((lines) => lines.map((line) => {
    const words = globalThis.document.createRange();
    words.selectNodeContents(line);
    const box = words.getBoundingClientRect();
    return box.left + box.width / 2;
  }));
  expect(middles.length).toBeGreaterThan(2);
  expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(2);
});

test('the sign-in box on Your tickets is as wide as on the sign-in page', async ({ page }) => {
  await open(page, '/tickets/mine', 'plain', 1440);
  const width = async () => (await page.locator('form:has(#signin-email)').boundingBox()).width;
  await expect(page.locator('#signin-email')).toBeVisible({ timeout: 20_000 });
  const here = await width();
  await page.goto('/signin');
  await expect(page.locator('#signin-email')).toBeVisible({ timeout: 20_000 });
  expect(here).toBe(await width());
});

test('a section under the list of sponsors waits for the list', async ({ page }) => {
  const edits = {
    organizationsData: 'organizationsData.length = 0;',
    pagesData: "pagesData.find(({ id }) => id === 'sponsors').sections = [{ id: 'e2e_packages', label: 'Packages', order: 0 }];",
    siteContent: "siteContent.e2e_packages__text = { section: 'e2e_packages', field: 'text', blockType: 'text', value: 'Pick a package.', visible: true, order: 0 };",
  };
  for (const [name, edit] of Object.entries(edits)) {
    await page.route(`**/src/generated/${name}.js*`, async (request) => {
      const response = await request.fetch();
      await request.fulfill({ response, body: `${await response.text()}\n${edit}` });
    });
  }
  // The live answer does not come, so the page stays at its wait.
  await page.route((url) => url.port === String(PORTS.firestore), () => {});
  await open(page, '/sponsors', 'plain', 1440);
  await expect(page.locator('#main-content [data-page-load]')).toBeVisible({ timeout: 20_000 });
  const section = page.locator('.page-section', { hasText: 'Pick a package.' });
  await expect(section).toBeAttached({ timeout: 20_000 });
  await expect(section).toBeHidden();
});

test('the last link group in the footer uses the empty columns beside it', async ({ page }) => {
  const names = ['About', 'Program', 'Help'];
  await page.route('**/src/generated/siteContent.js*', async (request) => {
    const response = await request.fetch();
    const links = names.map((group, order) => `siteContent.e2e_footer_${order} = { section: 'footer', field: 'e2e_${order}', blockType: 'link_group', label: '${group} the organizers of the event', group: '${group}', url: 'https://example.org/${order}', visible: true, order: ${order} };`);
    await request.fulfill({ response, body: `${await response.text()}\nfor (const id of Object.keys(siteContent)) if (siteContent[id].blockType === 'link_group') delete siteContent[id];\n${links.join('\n')}` });
  });
  await page.route((url) => url.port === String(PORTS.firestore), () => {});
  await open(page, '/', 'plain', 1280);
  const groups = page.locator('#site-footer nav > .grid > div');
  await expect(groups).toHaveCount(3, { timeout: 20_000 });
  const boxes = await groups.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()).map(({ left, right }) => ({ left, right })));
  const list = await page.locator('#site-footer nav > .grid').boundingBox();
  // The three groups start where three of four columns start; the last one ends at the edge.
  expect(boxes[2].left - boxes[1].left).toBeCloseTo(boxes[1].left - boxes[0].left, 0);
  expect(boxes[0].right - boxes[0].left).toBeLessThan(list.width / 4);
  expect(boxes[2].right).toBeCloseTo(list.x + list.width, 0);
});

test('a plain site has no cards on these pages', async ({ page }) => {
  await open(page, '/speakers', 'plain', 1440);
  await expect(page.locator('.portrait-shelf__plate').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-page-look], .site-card')).toHaveCount(0);
});

test('the sign-in box keeps the plain card ground in a style that fills its cards', async ({ page }) => {
  await open(page, '/tickets', 'centered', 390);
  const card = page.locator(FIRST['/tickets']);
  await expect(card).toBeVisible({ timeout: 20_000 });
  // The values NC Local's preset states.
  await page.addStyleTag({ content: ':root:root:root:root { --home-card-ground: rgb(1 2 3); --home-logos-form: framed; }' });
  await expect(card).not.toHaveCSS('background-color', 'rgb(1, 2, 3)');
  await expect(card).toHaveCSS('border-top-width', '1px');
});

// The organizations that run a conference with its operator, in the site
// footer (#2389). One, three and six of them, with wide, tall and square logos
// and one with none, at 390 and 1440 pixels, in English and Spanish, light and
// dark. The six are also loaded on Slow 4G with the cache off: their logos are
// held back until the footer has been measured, and must move nothing. The
// settings and the logos are put back.
import { test, expect } from './fixtures.mjs';
import { adminDb, adminIdToken, callFunction } from './helpers.mjs';

// The built bundle, as visitors get it.
test.use({ bundled: true });

const EVIDENCE = 'test-results/admin-visual-evidence';
const BILINGUAL = { default: 'en', available: ['en', 'es'] };
const doc = (path) => adminDb().doc(path);
const assets = [];
const saved = {};
let partners = [];

test.beforeAll(async ({ browser }) => {
  for (const path of ['config/event', 'config/features', 'config/theme']) saved[path] = (await doc(path).get()).data();
  await doc('config/features').set({ events: false }, { merge: true });
  await doc('config/theme').set({ mode: 'system' }, { merge: true });
  const page = await browser.newPage();
  partners = [
    { name: 'Example Public Library', website: 'https://library.example.org/', logo: await logo(page, 'LIB', [400, 400]) },
    { name: 'Example Radio', website: 'https://radio.example.org/', logo: await logo(page, 'RADIO', [800, 200]) },
    { name: 'Example College of Journalism and Public Affairs', website: null, logo: null },
    { name: 'Example Tower', website: 'https://tower.example.org/', logo: await logo(page, 'T', [200, 400]) },
    { name: 'Example Coalition', website: 'https://coalition.example.org/', logo: await logo(page, 'CO', [600, 300]) },
    { name: 'Example Press', website: 'https://press.example.org/', logo: await logo(page, 'PRESS', [1200, 240]) },
  ];
  await page.close();
});

test.afterAll(async () => {
  for (const [path, data] of Object.entries(saved)) await (data ? doc(path).set(data) : doc(path).delete());
  for (const assetId of assets) {
    const answer = await callFunction('mediaDelete', { assetId, force: true }, await adminIdToken());
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  }
});

/** A stored logo of dark letters on no ground, `size` pixels wide and high. */
async function logo(page, letters, size) {
  const data = await page.evaluate(([text, [width, height]]) => {
    const canvas = Object.assign(globalThis.document.createElement('canvas'), { width, height });
    const paint = canvas.getContext('2d');
    paint.fillStyle = 'navy';
    paint.font = `bold ${Math.min(height * 0.7, (width / text.length) * 1.4)}px sans-serif`;
    paint.textAlign = 'center';
    paint.textBaseline = 'middle';
    paint.fillText(text, width / 2, height / 2, width);
    return canvas.toDataURL('image/png').split(',')[1];
  }, [letters, size]);
  const upload = await callFunction('mediaUpload', {
    folder: 'cms-images', contentType: 'image/png', filename: `${letters.toLowerCase()}.png`, data, alt: `${letters} logo`,
  }, await adminIdToken());
  expect(upload.status, JSON.stringify(upload.body)).toBe(200);
  assets.push(upload.body.asset.id);
  return upload.body.asset.path;
}

/** Slow 4G with the cache off. */
async function slow(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
  });
}

function watchShift() {
  globalThis.__shift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
}

async function credit(page, count, language) {
  await doc('config/event').set({ coOrganizers: partners.slice(0, count), contentLanguages: BILINGUAL }, { merge: true });
  const heading = language === 'es' ? 'Organizado con' : 'Organized with';
  await page.goto(language === 'es' ? '/?lang=es' : '/', { timeout: 150_000 });
  const region = page.getByRole('contentinfo').getByRole('region', { name: heading });
  await expect(region.getByRole('listitem')).toHaveText(partners.slice(0, count).map(({ name }) => name), { timeout: 60_000 });
  return region;
}

/** The footer credit's spacing, in pixels: the space above its list, between rows and between organizations. */
function spacing(region) {
  return region.evaluate((section) => {
    const list = section.querySelector('ul');
    const style = globalThis.getComputedStyle(list);
    return {
      above: Number.parseFloat(globalThis.getComputedStyle(section).marginTop),
      rowGap: Number.parseFloat(style.rowGap),
      columnGap: Number.parseFloat(style.columnGap),
    };
  });
}

for (const [width, height] of [[390, 844], [1440, 900]]) {
  test(`the footer credits one, three and six co-organizers at ${width} pixels`, async ({ browser }) => {
    test.setTimeout(240_000);
    for (const colorScheme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height }, colorScheme });
      for (const language of ['en', 'es']) {
        for (const count of [1, 3, 6]) {
          const region = await credit(page, count, language);
          // The logos load lazily, so the footer is brought into view first.
          await region.scrollIntoViewIfNeeded();
          await expect.poll(() => region.locator('img').evaluateAll((list) => list.every((image) => image.complete && image.naturalWidth > 0))).toBe(true);
          const boxes = await region.locator('img').evaluateAll((list) => list.map((image) => [image.clientWidth, image.clientHeight]));
          // Every logo, wide or tall, fills the same box.
          expect(new Set(boxes.map(String)).size, JSON.stringify(boxes)).toBeLessThanOrEqual(1);
          expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
          const gaps = await spacing(region);
          expect(gaps).toEqual({ above: 16, rowGap: 16, columnGap: 24 });
          console.log(`footer co-organizers ${count} ${language} ${colorScheme} ${width}: spacing ${JSON.stringify(gaps)}, logo box ${boxes[0]}`);
          await page.getByRole('contentinfo').screenshot({ path: `${EVIDENCE}/conference-co-organizers-${count}-${language}-${colorScheme}-${width}.png` });
        }
      }
      await page.close();
    }
  });

  test(`six co-organizer logos move nothing on Slow 4G at ${width} pixels`, async ({ browser }) => {
    test.setTimeout(240_000);
    // The same load with no co-organizers, so the page's own shift is known.
    // English only: a language list that differs from the first-paint
    // snapshot moves the page on its own (0.0224 at 1440 pixels, with no
    // co-organizers), which is not what this test measures.
    await doc('config/event').set({ coOrganizers: null, contentLanguages: saved['config/event']?.contentLanguages ?? null }, { merge: true });
    const plain = await browser.newPage({ viewport: { width, height } });
    await plain.addInitScript(watchShift);
    await slow(plain);
    await plain.goto('/', { timeout: 150_000 });
    await plain.getByRole('contentinfo').scrollIntoViewIfNeeded();
    await plain.waitForTimeout(5000);
    const baseline = await plain.evaluate(() => globalThis.__shift);
    await plain.close();
    await doc('config/event').set({ coOrganizers: partners }, { merge: true });
    for (const colorScheme of ['light', 'dark']) {
      const visitor = await browser.newPage({ viewport: { width, height }, colorScheme });
      await visitor.addInitScript(watchShift);
      // The logos wait here until the footer has been measured without them.
      let send;
      const measured = new Promise((resolve) => { send = resolve; });
      await visitor.route((url) => /cms-images/.test(decodeURIComponent(url.href)), async (route) => {
        await measured;
        await route.continue();
      });
      await slow(visitor);
      await visitor.goto('/', { timeout: 150_000 });
      const region = visitor.getByRole('contentinfo').getByRole('region', { name: 'Organized with' });
      await expect(region.getByRole('listitem')).toHaveCount(6, { timeout: 150_000 });
      await region.scrollIntoViewIfNeeded();
      // Late fonts get time to land.
      await visitor.waitForTimeout(4000);
      const before = await region.boundingBox();
      const shiftBefore = await visitor.evaluate(() => globalThis.__shift);
      send();
      await expect.poll(() => region.locator('img').evaluateAll((list) => list.map((image) => image.complete && image.naturalWidth > 0)), { timeout: 30_000 })
        .toEqual([true, true, true, true, true]);
      await visitor.waitForTimeout(1000);
      expect(await region.boundingBox()).toEqual(before);
      const shift = await visitor.evaluate(() => globalThis.__shift);
      console.log(`footer co-organizers layout shift at ${width} in ${colorScheme}: ${shift.toFixed(4)} in all (${baseline.toFixed(4)} with none), ${(shift - shiftBefore).toFixed(4)} as the logos loaded`);
      expect(shift - shiftBefore).toBe(0);
      expect(shift).toBeCloseTo(baseline, 3);
      await visitor.close();
    }
  });
}

test('a logo that cannot load keeps its box and moves no name', async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route((url) => /cms-images/.test(decodeURIComponent(url.href)), (route) => route.abort());
  for (const count of [3, 1]) {
    // Three: two failed logos and one partner with none. One: every logo failed.
    const region = await credit(page, count, 'en');
    await region.scrollIntoViewIfNeeded();
    await expect(region.locator('span.footer-co-organizers__logo')).toHaveCount(Math.min(count, 2), { timeout: 30_000 });
    const layout = await region.evaluate((section) => ({
      slots: [...section.querySelectorAll('.footer-co-organizers__logo')].map((slot) => [slot.clientWidth, slot.clientHeight]),
      names: [...section.querySelectorAll('.footer-co-organizers__name')].map((name) => {
        const box = name.getBoundingClientRect();
        const item = name.closest('li').getBoundingClientRect();
        return [Math.round(box.top - item.top), Math.round(box.left - item.left)];
      }),
    }));
    console.log(`footer co-organizers with failed logos (${count}): ${JSON.stringify(layout)}`);
    // The empty slot keeps the logo box, and each name, linked or not, sits
    // under it at the left of its column: 2 px of link padding, the 48 px
    // box and a 4 px gap.
    expect(layout.slots.every(([width, height]) => width === 128 && height === 48), JSON.stringify(layout.slots)).toBe(true);
    expect(layout.names, JSON.stringify(layout.names)).toEqual(Array(count).fill([54, 0]));
  }
  await page.close();
});

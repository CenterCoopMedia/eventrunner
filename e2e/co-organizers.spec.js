// The organizations that run a small event together (#832): staff add one with
// the keyboard and publish it, and the event page shows every name and logo.
// The page is loaded on Slow 4G with the cache off, in light and dark, and the
// logos must move nothing. The settings, the event and the logos are put back.
import { editAsAgent, test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, adminIdToken, callFunction, signIn } from './helpers.mjs';

// The built bundle, as visitors get it.
test.use({ bundled: true });

const EVIDENCE = 'test-results/admin-visual-evidence';
const doc = (path) => adminDb().doc(path);
const assets = [];
const saved = {};
const idAt = (width) => `e2e-co-organizers-${width}`;

test.beforeAll(async () => {
  for (const path of ['config/features', 'config/organizer', 'config/theme']) saved[path] = (await doc(path).get()).data();
  await doc('config/features').set({ events: true }, { merge: true });
  await doc('config/theme').set({ mode: 'system' }, { merge: true });
});

test.afterAll(async () => {
  for (const [path, data] of Object.entries(saved)) await (data ? doc(path).set(data) : doc(path).delete());
  for (const width of [390, 1440]) for (const name of ['cmsEvents', 'cmsEvents_drafts']) await doc(`${name}/${idAt(width)}`).delete();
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
    paint.font = `bold ${height * 0.7}px sans-serif`;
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

function watchShift() {
  globalThis.__shift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
}

for (const [width, height] of [[390, 844], [1440, 900]]) {
  test(`staff name a co-organizer and visitors see every organizer at ${width} pixels`, async ({ page, context, browser }) => {
    test.setTimeout(240_000);
    await editAsAgent(context);
    await page.setViewportSize({ width, height });
    await signIn(page, ADMIN_EMAIL);
    // No logo of its own: the site header shows that one too, and it is not measured here.
    await doc('config/organizer').set({
      name: 'Example Press Club', logo: null, summary: null, description: null,
      website: 'https://club.example.org/', links: [], contactEmail: null,
    });
    const id = idAt(width);
    await doc(`cmsEvents/${id}`).set({
      title: `Budget clinic ${width}`, subtitle: 'Bring a page of your own budget.', image: null, alt: null,
      startsAt: '2030-01-17T19:00:00.000Z', endsAt: '2030-01-17T20:30:00.000Z', timezone: 'America/New_York',
      format: 'online', venueName: null, venueAddress: null, eventType: 'Workshop',
      description: '<p>We read a city budget together.</p>', people: [], cancelled: false, linkUrl: null, flagship: false, color: null, visible: true,
      coOrganizers: [
        { name: 'Example Public Library', website: 'https://library.example.org/', logo: await logo(page, 'LIB', [400, 400]) },
        { name: 'Example Radio', website: 'https://radio.example.org/', logo: await logo(page, 'RADIO', [800, 200]) },
      ],
    });

    await page.goto(`/admin/events/${id}`);
    const editor = page.getByRole('dialog', { name: `Budget clinic ${width}` });
    const section = editor.getByRole('region', { name: 'Co-organizers' });
    await expect(section.locator('.asset-slot-frame img')).toHaveCount(2);
    await section.getByRole('button', { name: 'Add a co-organizer' }).press('Enter');
    await expect(section.getByLabel('Organization name').nth(2)).toBeFocused();
    await page.keyboard.type('Example College of Journalism and Public Affairs');
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${EVIDENCE}/co-organizers-editor-${width}.png` });
    await editor.getByRole('button', { name: 'Publish', exact: true }).press('Enter');
    await expect(editor.getByText('Published.')).toBeVisible();

    for (const colorScheme of ['light', 'dark']) {
      const visitor = await browser.newPage({ viewport: { width, height }, colorScheme });
      await visitor.addInitScript(watchShift);
      // The logos wait here until the page has been measured without them.
      let send;
      const measured = new Promise((resolve) => { send = resolve; });
      await visitor.route((url) => /cms-images/.test(decodeURIComponent(url.href)), async (route) => {
        await measured;
        await route.continue();
      });
      const cdp = await visitor.context().newCDPSession(visitor);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
      });
      await visitor.goto(`/events/${id}`, { timeout: 150_000 });
      const hosts = visitor.getByRole('region', { name: 'Organized by' });
      await expect(hosts.getByRole('listitem')).toHaveText(
        ['Example Press Club', 'Example Public Library', 'Example Radio', 'Example College of Journalism and Public Affairs'], { timeout: 150_000 });
      // Late fonts get time to land.
      await visitor.waitForTimeout(4000);
      const before = await hosts.boundingBox();
      send();
      await expect.poll(() => hosts.locator('img').evaluateAll((list) => list.map((image) => image.complete && image.naturalWidth > 0)), { timeout: 30_000 })
        .toEqual([true, true]);
      await visitor.waitForTimeout(1000);
      expect(await hosts.boundingBox()).toEqual(before);
      const shift = await visitor.evaluate(() => globalThis.__shift);
      console.log(`co-organizers layout shift at ${width} in ${colorScheme}: ${shift.toFixed(4)}`);
      expect(shift).toBe(0);
      expect(await visitor.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
      await visitor.screenshot({ path: `${EVIDENCE}/co-organizers-${colorScheme}-${width}.png`, fullPage: true });
      await visitor.close();
    }
  });
}

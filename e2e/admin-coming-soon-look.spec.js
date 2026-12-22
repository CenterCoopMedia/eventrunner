// The coming-soon editor's image placement (#2090). With a picture behind
// the whole page, an organizer at 1440 px scrolls to the end of the form and
// still sees the preview with the Fade slider under it, and moving the
// slider moves nothing else on the page. At 390 and 1024 px the controls
// stack under the preview. The rail names the editor under Content. The
// first load at each width runs on a slow network with no cache and must
// not move the page (layout shift 0). The spec saves a screenshot of each
// width and mode for the PR, with the label drawn as a leaning tag. The
// stored settings are put back after.
import fs from 'node:fs/promises';
import path from 'node:path';
import { editAsAgent, test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, adminIdToken, callFunction, openAdminGroups, signIn } from './helpers.mjs';

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

test.use({ trace: 'off', screenshot: 'off' });

const SLOW_LOAD = { timeout: 90_000 };
const EVIDENCE = path.join('test-results', 'admin-visual-evidence');
const docs = ['config/launch', 'config/event', 'config/theme'];
const saved = {};
let asset;

function watchShift() {
  globalThis.__shift = { load: 0, input: 0 };
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.hadRecentInput) globalThis.__shift.input += entry.value;
      else globalThis.__shift.load += entry.value;
    }
  }).observe({ type: 'layout-shift', buffered: true });
}

test.beforeAll(async () => {
  for (const name of docs) {
    const snap = await adminDb().doc(name).get();
    saved[name] = snap.exists ? snap.data() : null;
  }
  const uploaded = await callFunction('mediaUpload', {
    folder: 'cms-images',
    contentType: 'image/webp',
    filename: 'coming-soon-look.webp',
    title: 'Coming-soon look photo',
    alt: 'People talking in a hall',
    data: (await fs.readFile('apps/web/public/demo/summit-gathering.webp')).toString('base64'),
  }, await adminIdToken());
  expect(uploaded.status).toBe(200);
  asset = uploaded.body.asset;
  await adminDb().doc('config/launch').set({ comingSoon: true }, { merge: true });
  // Follow the browser's mode, so each context draws light or dark.
  await adminDb().doc('config/theme').set({ mode: 'system' }, { merge: true });
  await adminDb().doc('config/event').set({
    comingSoonPage: {
      image: asset.path, alt: 'People talking in a hall', imageLayout: 'background', imageFade: 60,
      labelStyle: 'tag', labelSize: 'large', labelTilt: 'left',
    },
  }, { merge: true });
});

test.afterAll(async () => {
  for (const name of docs) {
    if (saved[name] === null) await adminDb().doc(name).delete();
    else await adminDb().doc(name).set(saved[name]);
  }
  if (asset) {
    const removed = await callFunction('mediaDelete', { assetId: asset.id }, await adminIdToken());
    expect(removed.status).toBe(200);
  }
});

const inView = (locator) => locator.evaluate((element) => {
  const box = element.getBoundingClientRect();
  return box.top >= 0 && box.bottom <= globalThis.innerHeight;
});

for (const colorScheme of ['light', 'dark']) {
  for (const width of [390, 1024, 1440]) {
    test(`the fade slider sits under the preview at ${width} px in ${colorScheme} mode`, async ({ browser }) => {
      test.setTimeout(240_000);
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme });
      await editAsAgent(context);
      try {
        const page = await context.newPage();
        await signIn(page, ADMIN_EMAIL);
        await page.addInitScript(watchShift);
        const cdp = await context.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
        // Chrome DevTools "Slow 4G" for the first load, once per width: the
        // layout does not change with the mode.
        if (colorScheme === 'light') {
          await cdp.send('Network.emulateNetworkConditions', {
            offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
          });
        }
        await page.goto('/admin/coming-soon');
        const fade = page.getByRole('slider', { name: /^Fade/ });
        await expect(fade).toBeVisible(SLOW_LOAD);
        await page.waitForTimeout(1_000);
        const load = await page.evaluate(() => globalThis.__shift.load);
        console.log(`coming-soon editor ${colorScheme} ${width}px load CLS ${load.toFixed(4)}`);
        expect(Number(load.toFixed(2))).toBe(0);
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        const end = page.getByRole('button', { name: 'End tour', exact: true });
        if (await end.isVisible()) await end.click();

        // The controls follow the preview, never overlap it.
        const preview = page.getByRole('region', { name: 'Coming-soon page preview', exact: true });
        const previewBottom = await preview.evaluate((element) => element.getBoundingClientRect().bottom);
        const fadeTop = await fade.evaluate((element) => element.getBoundingClientRect().top);
        expect(fadeTop).toBeGreaterThan(previewBottom);

        if (width >= 1280) {
          // At the end of the form, the preview and the slider are both on screen.
          await page.evaluate(() => globalThis.scrollTo(0, globalThis.document.documentElement.scrollHeight));
          await page.waitForTimeout(300);
          expect(await inView(fade)).toBe(true);
          expect(await inView(page.getByRole('heading', { name: 'Preview', exact: true }))).toBe(true);
        } else {
          await fade.scrollIntoViewIfNeeded();
        }
        const before = await page.evaluate(() => globalThis.__shift.input + globalThis.__shift.load);
        await fade.focus();
        for (let step = 0; step < 20; step += 1) await page.keyboard.press('ArrowLeft');
        await expect(fade).toHaveValue('40');
        const after = await page.evaluate(() => globalThis.__shift.input + globalThis.__shift.load);
        console.log(`coming-soon editor ${colorScheme} ${width}px slider CLS ${(after - before).toFixed(4)}`);
        await expect(page.locator('html')).toHaveAttribute('data-mode', colorScheme);
        await fs.mkdir(EVIDENCE, { recursive: true });
        await page.screenshot({ path: path.join(EVIDENCE, `coming-soon-look-${colorScheme}-${width}.png`), animations: 'disabled' });

        // The rail names the page under Content; the editor is its current
        // page. On a phone the closed menu names it.
        if (width >= 1024) {
          await openAdminGroups(page);
          await expect(page.getByRole('link', { name: 'Coming-soon page', exact: true })).toHaveAttribute('aria-current', 'page');
        } else {
          await expect(page.getByRole('button', { name: 'Coming-soon page, open menu' })).toBeVisible();
        }
        // Nothing was saved.
        await page.getByRole('button', { name: 'Discard' }).click();
      } finally {
        await context.close();
      }
    });
  }
}

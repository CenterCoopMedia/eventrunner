// Staff cut an event's picture to the wide shape of its page (#682), with the
// keyboard, at both widths. The stored file holds what the frame showed, and
// the event page draws all of it. The event, its picture and the features are
// put back at the end.
import { editAsAgent, test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, adminIdToken, callFunction, signIn } from './helpers.mjs';

// The built bundle, as visitors get it.
test.use({ bundled: true });

const doc = (path) => adminDb().doc(path);
const assets = [];
let savedFeatures;

test.beforeAll(async () => {
  savedFeatures = (await doc('config/features').get()).data();
  await doc('config/features').set({ events: true }, { merge: true });
});

test.afterAll(async () => {
  await (savedFeatures ? doc('config/features').set(savedFeatures) : doc('config/features').delete());
  for (const width of [390, 1440]) for (const name of ['cmsEvents', 'cmsEvents_drafts']) await doc(`${name}/e2e-crop-${width}`).delete();
  for (const assetId of assets) {
    const answer = await callFunction('mediaDelete', { assetId, force: true }, await adminIdToken());
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  }
});

/** The color in the middle of a picture: 'red', 'green' or 'blue'. */
const middle = (page, source) => page.evaluate(async (src) => {
  const image = new globalThis.Image();
  image.crossOrigin = 'anonymous';
  image.src = src;
  await image.decode();
  const canvas = Object.assign(globalThis.document.createElement('canvas'), { width: image.naturalWidth, height: image.naturalHeight });
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const [r, g, b] = context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data;
  const names = [[r, 'red'], [g, 'green'], [b, 'blue']];
  return { color: names.sort((x, y) => y[0] - x[0])[0][1], width: canvas.width, height: canvas.height };
}, source);

const shot = async (locator) => `data:image/png;base64,${(await locator.screenshot()).toString('base64')}`;

function watchShift(from = 0) {
  globalThis.__shift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput && entry.startTime >= from) globalThis.__shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
}

async function slowNetwork(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
  });
}

for (const [width, height] of [[390, 844], [1440, 900]]) {
  test(`staff crop the picture of an event with the keyboard at ${width} pixels`, async ({ page, context }) => {
    // The visitor's page loads on Slow 4G.
    test.setTimeout(120_000);
    const still = async (view, name) => {
      await view.waitForTimeout(2000);
      const shift = await view.evaluate(() => globalThis.__shift);
      console.log(`${name} layout shift at ${width}: ${shift.toFixed(4)}`);
      expect(shift).toBeLessThan(0.005);
    };
    await editAsAgent(context);
    await page.setViewportSize({ width, height });
    await signIn(page, ADMIN_EMAIL);
    // A tall picture: a red, a green and a blue band.
    const data = await page.evaluate(() => {
      const canvas = Object.assign(globalThis.document.createElement('canvas'), { width: 1200, height: 1500 });
      const paint = canvas.getContext('2d');
      ['red', 'lime', 'blue'].forEach((color, index) => { paint.fillStyle = color; paint.fillRect(0, index * 500, 1200, 500); });
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const upload = await callFunction('mediaUpload', {
      folder: 'cms-images', contentType: 'image/png', filename: `bands-${width}.png`, data, alt: 'Three bands',
    }, await adminIdToken());
    expect(upload.status, JSON.stringify(upload.body)).toBe(200);
    const original = upload.body.asset.path;
    assets.push(upload.body.asset.id);
    const id = `e2e-crop-${width}`;
    await doc(`cmsEvents/${id}`).set({
      title: `Crop check ${width}`, subtitle: null, image: original, alt: 'Three bands',
      startsAt: '2030-01-17T19:00:00.000Z', endsAt: '2030-01-17T20:30:00.000Z', timezone: 'America/New_York', format: 'online',
      venueName: null, venueAddress: null, eventType: 'Workshop', description: null, people: [], cancelled: false,
      linkUrl: null, flagship: false, color: null, visible: true,
    });

    await page.goto(`/admin/events/${id}`);
    const editor = page.getByRole('dialog', { name: `Crop check ${width}` });
    const open = editor.getByRole('button', { name: 'Crop to a wide picture' });
    // The text editor and the picture load late, and each moves the form, crop or no crop.
    await expect(editor.locator('[contenteditable=true]')).toBeVisible();
    await expect(editor.locator('.asset-slot-frame img')).toBeVisible();
    await open.focus();
    await page.evaluate(watchShift, await page.evaluate(() => performance.now()));
    await page.keyboard.press('Enter');
    const frame = editor.getByRole('application', { name: 'Position the crop for the event picture' });
    await expect(editor.getByRole('button', { name: 'Use this crop' })).toBeEnabled();
    const box = await frame.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    // It fills its column, 2 to 1, up to 20rem high.
    expect(box.width / box.height).toBeCloseTo(2, 1);
    const column = await frame.evaluate((node) => node.parentElement.clientWidth);
    expect(box.width).toBeCloseTo(Math.min(column, 640), 0);
    expect((await middle(page, await shot(frame))).color).toBe('green');

    await still(page, 'crop frame');

    // The picture goes down, so the frame shows its top.
    await frame.focus();
    for (let step = 0; step < 6; step += 1) await page.keyboard.press('Shift+ArrowDown');
    expect((await middle(page, await shot(frame))).color).toBe('red');
    await page.screenshot({ path: `test-results/admin-visual-evidence/event-crop-${width}.png` });
    await page.keyboard.press('Tab');
    await expect(editor.getByLabel('Zoom')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(editor.getByRole('button', { name: 'Use this crop' })).toBeFocused();
    await page.keyboard.press('Enter');

    const field = editor.getByLabel('Picture', { exact: true });
    await expect(field).toHaveValue(/bands-\d+-wide-crop/);
    // A stored path is folder, asset id, file name.
    assets.push((await field.inputValue()).split('/')[1]);
    await expect(open).toBeFocused();
    await expect(editor.getByLabel('Alt text')).toHaveValue('Three bands');
    const preview = editor.locator('.asset-slot-frame img');
    await expect(preview).toBeVisible();
    expect(await middle(page, await preview.getAttribute('src'))).toEqual({ color: 'red', width: 1200, height: 600 });

    // The event page draws the whole crop, at the same shape.
    await doc(`cmsEvents/${id}`).update({ image: await field.inputValue() });
    const visitor = await context.newPage();
    await visitor.setViewportSize({ width, height });
    await visitor.addInitScript(watchShift);
    await slowNetwork(visitor);
    await visitor.goto(`/events/${id}`);
    const picture = visitor.getByRole('img', { name: 'Three bands' });
    await expect(picture).toBeVisible({ timeout: 60_000 });
    await picture.evaluate((image) => image.decode());
    await still(visitor, 'event page');
    const drawn = await picture.boundingBox();
    expect(drawn.width / drawn.height).toBeCloseTo(2, 1);
    await visitor.screenshot({ path: `test-results/admin-visual-evidence/event-picture-${width}.png` });
    // The uncropped picture keeps the look that it was published with: at most 26rem high.
    const plain = await context.newPage();
    await plain.setViewportSize({ width, height });
    await doc(`cmsEvents/${id}`).update({ image: original });
    await plain.goto(`/events/${id}`);
    await expect.poll(async () => (await plain.getByRole('img', { name: 'Three bands' }).boundingBox())?.height ?? 0)
      .toBeCloseTo(Math.min(416, drawn.width / 2), 0);
    if (width === 1440) expect((await plain.getByRole('img', { name: 'Three bands' }).boundingBox()).width).toBeGreaterThan(832);
    await plain.close();
    await visitor.close();
  });
}

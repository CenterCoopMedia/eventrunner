// A picture field holds its room while its picture loads (#2327), so nothing
// under it moves. The test holds the picture back and compares the two. The
// features are put back and the event deleted at the end.
import { editAsAgent, test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, signIn } from './helpers.mjs';

// The built bundle, as staff get it.
test.use({ bundled: true });

const doc = (path) => adminDb().doc(path);
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let savedFeatures;

test.beforeAll(async () => {
  savedFeatures = (await doc('config/features').get()).data();
  await doc('config/features').set({ events: true }, { merge: true });
  await doc('cmsEvents/e2e-picture-room').set({
    title: 'Picture room', subtitle: null, image: 'cms-images/e2e/picture-room.png', alt: 'A room', startsAt: '2030-01-17T19:00:00.000Z',
    endsAt: '2030-01-17T20:30:00.000Z', timezone: 'America/New_York', format: 'online', venueName: null, venueAddress: null,
    eventType: 'Workshop', description: null, people: [], cancelled: false, linkUrl: null, flagship: false, color: null, visible: true,
  });
});

test.afterAll(async () => {
  await (savedFeatures ? doc('config/features').set(savedFeatures) : doc('config/features').delete());
  await doc('cmsEvents/e2e-picture-room').delete();
});

for (const [width, height] of [[390, 844], [1440, 900]]) {
  test(`a form does not move when its picture has loaded at ${width} pixels`, async ({ page, context }) => {
    await editAsAgent(context);
    await page.setViewportSize({ width, height });
    let load;
    const held = new Promise((resolve) => { load = resolve; });
    await page.route(/picture-room\.png/, async (route) => { await held; await route.fulfill({ contentType: 'image/png', body: PIXEL }); });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/events/e2e-picture-room');
    const editor = page.getByRole('dialog', { name: 'Picture room' });
    await expect(editor.locator('[contenteditable=true]')).toBeVisible();
    const below = editor.getByLabel('Alt text');
    await below.scrollIntoViewIfNeeded();
    const mark = editor.locator('.asset-slot-frame .admin-busy-mark');
    await expect(mark).toBeVisible();
    // The panel's entrance is not the subject here.
    await page.waitForTimeout(1000);
    const before = await below.boundingBox();
    await page.screenshot({ path: `test-results/admin-visual-evidence/picture-room-${width}.png` });
    await page.evaluate(() => {
      globalThis.__shift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
      }).observe({ type: 'layout-shift' });
    });
    load();
    await expect(editor.locator('.asset-slot-frame img')).toBeVisible();
    await expect(mark).toHaveCount(0);
    await page.waitForTimeout(500);
    const after = await below.boundingBox();
    const shift = await page.evaluate(() => globalThis.__shift);
    console.log(`picture field at ${width}: ${before.y} to ${after.y} px, layout shift ${shift.toFixed(4)}`);
    expect(after.y).toBe(before.y);
    expect(shift).toBeLessThan(0.005);
  });
}

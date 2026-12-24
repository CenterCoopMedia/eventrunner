// Issue #1737. Beside a speaker with a photo, a speaker without one draws
// their initials in a frame of the same size. jsdom does not lay the frame
// out, so this check uses a real browser.
import { test, expect } from './fixtures.mjs';
import { adminDb } from './helpers.mjs';

test.describe('speaker directory fallback', () => {
  const stamp = Date.now();
  const missingId = `e2e-no-headshot-${stamp}`;
  const presentId = `e2e-with-headshot-${stamp}`;

  test.beforeAll(async () => {
    const db = adminDb();
    await db.collection('speakers_public').doc(missingId).set({
      displayName: `No Photo ${stamp}`,
      slug: missingId,
      jobTitle: 'Reporter',
      organization: 'NC Local',
      bio: '',
      headshotPath: null,
      firstName: 'No',
      lastName: 'Photo',
      socialHandles: {},
    });
    await db.collection('speakers_public').doc(presentId).set({
      displayName: `With Photo ${stamp}`,
      slug: presentId,
      jobTitle: 'Editor',
      organization: 'NC Local',
      bio: '',
      headshotPath: 'speakers/with.jpg',
      firstName: 'With',
      lastName: 'Photo',
      socialHandles: {},
    });
  });

  test.afterAll(async () => {
    const db = adminDb();
    await db.collection('speakers_public').doc(missingId).delete();
    await db.collection('speakers_public').doc(presentId).delete();
  });

  test('a missing headshot draws initials in a frame of the same size', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 900 });
    await page.goto('/speakers');
    const missing = page.getByRole('listitem').filter({ hasText: `No Photo ${stamp}` });
    const present = page.getByRole('listitem').filter({ hasText: `With Photo ${stamp}` });
    await expect(missing).toBeVisible();
    await expect(present).toBeVisible();
    const initials = missing.locator('.portrait-shelf__frame');
    await expect(initials).toHaveText('NP');
    await expect(missing.getByRole('link', { name: `No Photo ${stamp}` })).toBeVisible();
    const [stub, photo] = [await initials.boundingBox(), await present.locator('.portrait-shelf__frame').boundingBox()];
    expect([stub.width, stub.height]).toEqual([photo.width, photo.height]);
    // On a phone the frame is small, with the name beside it. A new site's
    // speakers are cards, whose frame is 4.5rem (siteLook.css).
    const name = await missing.getByRole('heading').boundingBox();
    expect(stub.width).toBe(72);
    expect(name.x).toBeGreaterThan(stub.x + stub.width);
    expect(name.y).toBeLessThan(stub.y + stub.height);
  });
});

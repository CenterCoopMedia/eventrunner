// The Email design screen (#2343) through the real functions: a picked design
// shows in the preview, a test goes once to the signed-in operator, and the
// next email the site sends uses the saved design.
import { getStorage } from 'firebase-admin/storage';
import sharp from 'sharp';
import { rgbToHex } from 'shared/theme';
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, PROJECT_ID, adminApp, adminDb, mailFileSize, signIn, taggedMailSince, waitForTaggedMail } from './helpers.mjs';

const PLUM = rgbToHex([122, 31, 92]);
const choice = () => adminDb().collection('config').doc('email');

test.describe.serial('Email design', () => {
  let seeded;
  test.beforeAll(async () => {
    seeded = (await choice().get()).data();
    await choice().delete();
  });
  test.afterAll(() => (seeded ? choice().set(seeded) : choice().delete()));

  test('an operator picks a design, tests it and saves it', async ({ page }) => {
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/email-design');
    await expect(page.getByText('Your emails keep their present look until you save a design.')).toBeVisible();
    const email = page.frameLocator('iframe[title="Email preview"]');
    await expect(email.getByRole('heading', { level: 1 })).toHaveCount(0);

    await page.getByRole('radio', { name: 'Detail card' }).check();
    await expect(email.getByRole('heading', { level: 1, name: 'Thank you for your order' })).toBeVisible();

    const since = mailFileSize();
    await page.getByRole('button', { name: 'Send a test' }).dblclick();
    await expect(page.getByText(`Test sent to ${ADMIN_EMAIL}.`)).toBeVisible();
    const mail = await waitForTaggedMail(since, ADMIN_EMAIL, 'email.design_test', 30_000);
    expect(mail.subject).toMatch(/^Test: /);
    expect(mail.html).toContain('Thank you for your order');
    expect(mail.text).toMatch(/^Test sent by \S/);
    expect((await choice().get()).exists).toBe(false);

    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Your emails use this design: Detail card.')).toBeVisible();
    expect((await choice().get()).data().design).toBe('ticket');
    expect(taggedMailSince(since, ADMIN_EMAIL, 'email.design_test')).toHaveLength(1);

    await page.reload();
    await expect(page.getByRole('radio', { name: 'Detail card' })).toBeChecked();
  });

  test('a header picture and a button color for email only show in the preview, and one button clears them', async ({ page }) => {
    const path = `cms-images/email${Date.now()}/room.png`;
    const bucket = getStorage(adminApp()).bucket(process.env.EVENT_STORAGE_BUCKET || `${PROJECT_ID}.appspot.com`);
    const png = await sharp({ create: { width: 1400, height: 1400, channels: 3, background: { r: 40, g: 90, b: 70 } } }).png().toBuffer();
    await bucket.file(path).save(png, { contentType: 'image/png' });
    // The upload trigger makes the copy that an email shows.
    const copies = bucket.file(path.replace('room.png', '_sizes/manifest.json'));
    await expect.poll(async () => (await copies.exists())[0], { timeout: 30_000 }).toBe(true);

    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/email-design');
    await page.getByRole('radio', { name: 'Picture header' }).check();
    const header = page.getByLabel('Header picture', { exact: true });
    await header.locator('../..').getByRole('button', { name: 'Type a file address' }).click();
    await header.fill(path);
    await page.getByLabel('Picture description').fill('A full room');
    await page.getByLabel('Button color', { exact: true }).fill(PLUM);
    const email = page.frameLocator('iframe[title="Email preview"]');
    await expect(email.getByRole('img', { name: 'A full room' })).toHaveAttribute('src', /email\.jpg/);
    await expect(email.locator(`[bgcolor="${PLUM}"]`).first()).toBeVisible();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Your emails use this design: Picture header.')).toBeVisible();
    expect((await choice().get()).data()).toMatchObject({ design: 'picture', headerImage: path, alt: 'A full room', buttonColor: PLUM });

    await page.getByRole('button', { name: 'Use the look of your site' }).click();
    await expect(email.getByRole('img', { name: 'A full room' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(async () => (await choice().get()).data().headerImage).toBe(undefined);
    expect((await choice().get()).data().design).toBe('picture');
  });

  test('words for the ticket order email show in the preview, and a sent test has them', async ({ page }) => {
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/email-design');
    const opening = page.getByLabel('Opening words').first();
    await expect(opening).toHaveAttribute('placeholder', /is confirmed/);
    await opening.fill('Hello from the team of {{event_name}}.');
    const email = page.frameLocator('iframe[title="Email preview"]');
    await expect(email.getByText(/^Hello from the team of (?!\{)/)).toBeVisible();
    await expect(email.getByText('SAMPLE')).toBeVisible();
    const since = mailFileSize();
    await page.getByRole('button', { name: 'Send a test' }).click();
    const mail = await waitForTaggedMail(since, ADMIN_EMAIL, 'email.design_test', 30_000);
    expect(mail.text).toContain('Hello from the team of');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(async () => (await choice().get()).data()?.order_en_opening).toBe('Hello from the team of {{event_name}}.');
    await opening.fill('');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(async () => (await choice().get()).data()?.order_en_opening).toBe(undefined);
  });

  // The saved design adds a field above others. Tall windows, so the browser
  // counts a move of every field (#2560).
  for (const [width, height] of [[390, 4000], [1440, 1800]]) {
    test(`the page opens with no move when the saved design comes late at ${width} px`, async ({ browser }) => {
      await choice().set({ design: 'picture' });
      const context = await browser.newContext({ viewport: { width, height } });
      try {
        const page = await context.newPage();
        await signIn(page, ADMIN_EMAIL);
        await page.addInitScript(() => {
          globalThis.__shift = 0;
          globalThis.__moved = [];
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              globalThis.__shift += entry.value;
              for (const { node, previousRect, currentRect } of entry.sources) {
                globalThis.__moved.push(`${entry.value.toFixed(4)} "${(node?.textContent ?? '').trim().slice(0, 60)}" y ${Math.round(previousRect.y)} to ${Math.round(currentRect.y)}`);
              }
            }
          }).observe({ type: 'layout-shift', buffered: true });
        });
        await page.route(/Firestore\/Listen/, async (route) => {
          await new Promise((resolve) => { setTimeout(resolve, 500); });
          await route.continue().catch(() => {}); // A listener that ended meanwhile.
        });
        for (const visit of ['first', 'second']) {
          await page.goto('/admin/email-design');
          await expect(page.getByText('Loading the saved design…')).toBeVisible();
          await expect(page.getByText('Your emails use this design: Picture header.')).toBeVisible();
          await expect(page.getByLabel('Main color', { exact: true })).toBeInViewport();
          await expect(page.locator('iframe[title="Email preview"]')).toBeInViewport();
          await page.evaluate(() => new Promise((resolve) => { globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)); }));
          const { shift, moved } = await page.evaluate(() => ({ shift: globalThis.__shift, moved: globalThis.__moved }));
          expect(shift, `${visit} visit\n${moved.join('\n')}`).toBeLessThan(0.005);
        }
      } finally {
        await context.close();
      }
    });
  }
});

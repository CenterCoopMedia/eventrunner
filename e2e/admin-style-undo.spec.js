// Undo after publishing the site style (#1815), against the real functions
// and Firestore. Takes the review pictures at desktop and phone width.
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, adminDb, adminIdToken, callFunction, signIn } from './helpers.mjs';

const EVIDENCE = 'test-results/admin-visual-evidence';
const ref = () => adminDb().doc('config/theme');
const stored = async () => (await ref().get()).data();
let seeded;

test.beforeAll(async () => { seeded = await stored(); });
test.afterEach(async () => { await ref().set(seeded); });

test('the server applies a style Undo once and never over a later change to the same field', async () => {
  const token = await adminIdToken();
  const save = (theme, expected) => callFunction('updateTheme', { theme, expected }, token);
  const { updatedAt, updatedBy, ...before } = seeded;
  const style = (fields) => ({ ...before, ...fields });
  const opened = style({ logoAlt: 'Before' });
  expect((await save(opened, before)).status).toBe(200);

  // Two editors publish over the same opened style at once: one is stored.
  const race = await Promise.all(['Mine', 'Theirs'].map((logoAlt) => save(style({ logoAlt }), opened)));
  expect(race.map(({ status }) => status).sort()).toEqual([200, 409]);
  const winner = style({ logoAlt: (await stored()).logoAlt });

  // Two Undo presses at once put the earlier style back.
  const undone = await Promise.all([save(opened, winner), save(opened, winner)]);
  expect(undone.map(({ status }) => status)).toEqual([200, 200]);
  expect((await stored()).logoAlt).toBe('Before');

  // A later change to the same field refuses the Undo; nothing changes.
  const mine = style({ logoAlt: 'Mine' });
  const later = style({ logoAlt: 'Later' });
  expect((await save(mine, opened)).status).toBe(200);
  expect((await save(later, mine)).status).toBe(200);
  expect((await save(opened, mine)).status).toBe(409);
  expect((await stored()).logoAlt).toBe('Later');

  // A later change to another field stays when the Undo goes through.
  expect((await save(style({ logoAlt: 'Later', headlineAccentWords: 'Theirs' }), later)).status).toBe(200);
  const undo = await save(opened, later);
  expect(undo.status).toBe(200);
  expect(undo.body.saved).toMatchObject({ logoAlt: 'Before', headlineAccentWords: 'Theirs' });
  expect(await stored()).toMatchObject({ logoAlt: 'Before', headlineAccentWords: 'Theirs' });
});

for (const [width, height] of [[1280, 800], [390, 844]]) {
  test(`a published style can be undone from the same screen at ${width} px`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/branding');
    const words = page.getByLabel('Logo description', { exact: true });
    await expect(words).toBeVisible();
    const before = await words.inputValue();
    const earlier = await stored();
    await words.fill(`Published by mistake ${width}`);
    const publish = page.getByRole('button', { name: 'Publish the theme', exact: true });
    const undo = page.getByRole('button', { name: 'Undo publish', exact: true });
    const place = async () => (await publish.boundingBox()).y;
    await publish.scrollIntoViewIfNeeded();
    const placed = await place();
    // Pressed by pointer: a locator press may scroll the page itself.
    const box = await publish.boundingBox();
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await expect(undo).toBeVisible();
    // The result takes the place kept for it, so nothing on the page moves.
    expect(await place()).toBe(placed);
    expect((await stored()).logoAlt).toBe(`Published by mistake ${width}`);
    await page.screenshot({ path: `${EVIDENCE}/style-undo-published-${width}.png`, animations: 'disabled' });

    await undo.dblclick();
    await expect(page.getByText('Undone. The earlier style is live again.')).toBeVisible();
    expect(await place()).toBe(placed);
    await expect(words).toHaveValue(before);
    const { updatedAt: _at, updatedBy: _by, ...now } = await stored();
    const { updatedAt: _was, updatedBy: _who, ...then } = earlier;
    expect(now).toEqual(then);
    await page.screenshot({ path: `${EVIDENCE}/style-undo-undone-${width}.png`, animations: 'disabled' });
  });
}

// Undo after a settings save that is live at once, and the question before a
// published speaker leaves the site (#1815), against the real functions and
// Firestore. Takes the review pictures at desktop and phone width.
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, adminDb, adminIdToken, callFunction, signIn } from './helpers.mjs';

const EVIDENCE = 'test-results/admin-visual-evidence';
const SPEAKER = `undo-speaker-${Date.now()}`;
const seeded = {};
const config = (id) => adminDb().collection('config').doc(id);
const stored = async (id) => (await config(id).get()).data() ?? {};

test.beforeAll(async () => {
  for (const id of ['event', 'badges']) seeded[id] = (await config(id).get()).data() ?? null;
  await config('badges').set({ categories: [{ id: 'role', label: 'Role', maxPicks: 1, badges: [{ id: 'editor', label: 'Editor' }] }] });
});

test.afterAll(async () => {
  for (const [id, data] of Object.entries(seeded)) {
    if (data === null) await config(id).delete();
    else await config(id).set(data);
  }
  await adminDb().doc(`speakers/${SPEAKER}`).delete();
});

test('the server applies a settings Undo once and never over a later change', async () => {
  const token = await adminIdToken();
  const save = (changes, expected) => callFunction('updateEventConfig', { event: { changes, expected } }, token);
  const button = async () => (await stored('event')).registration?.ticketButtonSize ?? null;
  const size = (value) => ({ registration: { ticketButtonSize: value } });
  const seen = (value) => ({ registration: { ticketButtonSize: value, $present: true } });
  expect((await save(size('small'), size(await button()))).status).toBe(200);

  // Two editors save over the same opened value at once: one is stored.
  const race = await Promise.all([save(size('large'), seen('small')), save(size('standard'), seen('small'))]);
  expect(race.map(({ status }) => status).sort()).toEqual([200, 409]);
  const winner = await button();

  // Two Undo presses at once put the earlier value back once.
  const undo = () => save(size('small'), seen(winner));
  expect((await Promise.all([undo(), undo()])).map(({ status }) => status).sort()).toEqual([200, 409]);
  expect(await button()).toBe('small');

  // After a later save, the same Undo changes nothing.
  expect((await save(size('large'), seen('small'))).status).toBe(200);
  expect((await save(size('small'), seen('standard'))).status).toBe(409);
  expect(await button()).toBe('large');

  const set = (label) => ({ categories: [{ id: 'role', label, maxPicks: 1, badges: [] }] });
  const badges = (label, opened) => callFunction('updateBadges', { badges: set(label), expected: set(opened) }, token);
  const first = await stored('badges');
  expect((await callFunction('updateBadges', { badges: set('Mine') }, token)).status).toBe(200);
  expect((await badges('Theirs', 'Mine')).status).toBe(200);
  expect((await badges('Before', 'Mine')).status).toBe(409);
  expect((await stored('badges')).categories[0].label).toBe('Theirs');
  await config('badges').set(first);
});

for (const [width, height] of [[1280, 800], [390, 844]]) {
  test(`badges, footer pages and a speaker status are safe to change at ${width} px`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    await signIn(page, ADMIN_EMAIL);
    const shot = (name) => page.screenshot({ path: `${EVIDENCE}/settings-undo-${name}-${width}.png`, animations: 'disabled' });
    const undo = page.getByRole('button', { name: 'Undo', exact: true });

    await page.goto('/admin/badges');
    const label = page.getByLabel('Category 1 label', { exact: true });
    await expect(label).toHaveValue('Role');
    const panel = page.getByRole('heading', { name: 'Categories', exact: true });
    const top = () => panel.evaluate((node) => node.getBoundingClientRect().top + node.ownerDocument.defaultView.scrollY);
    const before = await top();
    await label.fill('Team');
    await page.getByRole('button', { name: 'Save changes', exact: true }).dblclick();
    await expect(page.getByText('Saved. Attendees see the new set immediately.')).toBeVisible();
    // The result takes the place kept for it, so the work below does not move.
    expect(await top()).toBe(before);
    expect((await stored('badges')).categories[0].label).toBe('Team');
    await undo.scrollIntoViewIfNeeded();
    await shot('badges');
    await undo.dblclick();
    await expect(page.getByText('Undone. Attendees see the earlier set again.')).toBeVisible();
    await expect(label).toHaveValue('Role');
    expect(await top()).toBe(before);
    expect((await stored('badges')).categories[0].label).toBe('Role');

    await page.goto('/admin/pages/home?section=footer');
    const heading = page.getByLabel('Group heading', { exact: true });
    await expect(heading).toBeEnabled();
    const opened = await heading.inputValue();
    await heading.fill('Explore');
    await page.getByRole('button', { name: 'Save footer pages', exact: true }).dblclick();
    await expect(page.getByText('Footer pages saved.')).toBeVisible();
    expect((await stored('event')).footerPageGroup.heading).toBe('Explore');
    await undo.scrollIntoViewIfNeeded();
    await shot('footer');
    await undo.dblclick();
    await expect(page.getByText('Undone. The footer pages are back to how they were before your change.')).toBeVisible();
    expect((await stored('event')).footerPageGroup.heading ?? '').toBe(opened);
    await expect(heading).toHaveValue(opened);

    const speaker = adminDb().doc(`speakers/${SPEAKER}`);
    await speaker.set({ firstName: 'Dana', lastName: 'Rivera', slug: SPEAKER, status: 'approved', email: 'undo-speaker@example.test' });
    await page.goto(`/admin/speakers/${SPEAKER}`);
    await page.getByLabel('Status', { exact: true }).selectOption('removed');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Take Dana Rivera off the site?' });
    await expect(dialog).toBeVisible();
    // Clear of both screen edges, with the admin's own face in the heading.
    const box = await dialog.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(16);
    expect(box.x + box.width).toBeLessThanOrEqual(width - 16);
    const face = (locator) => locator.evaluate((node) => node.ownerDocument.defaultView.getComputedStyle(node).fontFamily);
    expect(await face(dialog.getByRole('heading'))).toBe(await face(dialog));
    await shot('speaker');
    // Escape answers this question only; the panel and its edit stay.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByLabel('Status', { exact: true })).toHaveValue('removed');
    expect((await speaker.get()).data().status).toBe('approved');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await dialog.getByRole('button', { name: 'Take off the site' }).dblclick();
    await expect(page.getByText('Saved. The public directory updates within moments.')).toBeVisible();
    expect((await speaker.get()).data().status).toBe('removed');
  });
}

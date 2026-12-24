import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, signIn } from './helpers.mjs';

// The organizer picks an accent taken from the home page image. The pick
// stays in the draft: the stored theme does not change (#1736).
const EVIDENCE = path.resolve('test-results/admin-visual-evidence');

test('Branding suggests accents from the home page image and changes only the draft', async ({ page }) => {
  const block = adminDb().doc('cmsContent/hero__image');
  const saved = await block.get();
  await block.set({ section: 'hero', field: 'image', blockType: 'image', url: '/hero/nclocal-summit.jpg', alt: 'The summit', visible: true, order: 0 });
  try {
    const themeBefore = (await adminDb().doc('config/theme').get()).data();
    await page.setViewportSize({ width: 1280, height: 900 });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/branding');
    await page.getByRole('button', { name: 'Page style', exact: true }).click();
    const accent = page.getByLabel('Accent / secondary color', { exact: true });
    const old = await accent.inputValue();
    await page.getByRole('button', { name: 'Suggest accents from the home page image', exact: true }).click();
    const group = page.getByRole('group', { name: 'Suggested accents' });
    const radios = group.getByRole('radio');
    await expect(group.getByRole('radio', { name: 'The accent you had' })).toBeChecked();
    expect(await radios.count()).toBeGreaterThanOrEqual(4);
    expect(await radios.count()).toBeLessThanOrEqual(6);

    await radios.nth(1).check();
    await expect(accent).toHaveValue(/^#[0-9a-f]{6}$/);
    expect(await accent.inputValue()).not.toBe(old);
    await expect(page.getByText('This accent is hard to see on the page background', { exact: false })).toHaveCount(0);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await group.scrollIntoViewIfNeeded();
      expect(await group.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.screenshot({ path: path.join(EVIDENCE, `accent-suggestions-${width}.png`) });
    }

    await group.getByRole('radio', { name: 'The accent you had' }).check();
    await expect(accent).toHaveValue(old);
    expect((await adminDb().doc('config/theme').get()).data()).toEqual(themeBefore);
  } finally {
    if (saved.exists) await block.set(saved.data());
    else await block.delete();
  }
});

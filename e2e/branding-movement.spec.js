import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';

// The organizer sees the site's movement in the preview before publishing,
// in every site style and in both modes (#2055).
test.use({ viewport: { width: 1440, height: 900 }, video: process.env.RECORD_BRANDING_MOVEMENT ? 'on' : 'off' });

test('the Branding preview plays the chosen movement in every site style, light and dark', async ({ page }) => {
  // Two passes through every site style, so it gets more than one page's time.
  test.setTimeout(120_000);
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/admin/branding');
  await page.getByRole('button', { name: 'Look and movement', exact: true }).click();
  await page.getByRole('group', { name: 'Movement' }).getByRole('radio', { name: 'Gentle' }).check();

  const frame = page.frameLocator('iframe[data-theme-proof]').first();
  const root = frame.locator('html');
  await expect(root).toHaveAttribute('data-movement', 'gentle');

  await page.getByRole('button', { name: 'Page style', exact: true }).click();
  const styles = page.getByLabel('Site style', { exact: true });
  const ids = await styles.locator('option').evaluateAll((options) => options.map((option) => option.value).filter(Boolean));
  expect(ids.length).toBeGreaterThan(1);
  for (const mode of ['light', 'dark']) {
    await page.getByLabel('Mode', { exact: true }).selectOption(mode);
    for (const id of ids) {
      await styles.selectOption(id);
      await page.getByRole('button', { name: 'Look and movement', exact: true }).click();
      await page.getByRole('button', { name: 'Play the movement again' }).click();
      await expect(root).toHaveAttribute('data-theme', id);
      await expect(root).toHaveAttribute('data-movement', 'gentle');
      await expect(root).toHaveAttribute('data-mode', mode);
      // The headline's words play their entrance in the frame.
      await expect(frame.locator('.word-reveal__word').first()).toBeVisible();
      await expect.poll(() => frame.locator('.word-reveal__word').first().evaluate((word) => word.ownerDocument.defaultView.getComputedStyle(word).animationName))
        .toBe('word-reveal');
      await page.getByRole('button', { name: 'Page style', exact: true }).click();
    }
  }
});

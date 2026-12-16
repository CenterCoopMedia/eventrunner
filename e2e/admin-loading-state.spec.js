// Hold one real emulator response so the pending state can be inspected;
// no production delays, fake progress, or test-only application flags.
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';

test('CMS loading activity is labelled, motion-aware, and removed when the request finishes', async ({ page }) => {
  test.setTimeout(90_000);
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  await page.route('**/getEventStats', async (route) => {
    if (route.request().method() === 'POST') await pending;
    await route.continue();
  });

  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 320, height: 844 });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/overview');
    // The status line under the title says what is loading from the first
    // frame; the ring joins it at one second and turns only when motion is allowed.
    const reading = page.locator('.admin-overview-reading');
    await expect(reading).toBeVisible();
    await expect(reading).toHaveText('Reading the event figures…');
    const spinner = reading.locator('.loading-status__activity');
    await expect(spinner).toBeVisible();
    await expect(reading.locator('.loading-status__activity-slot')).toHaveAttribute('aria-hidden', 'true');
    await expect(spinner).toHaveCSS('animation-name', 'loading-status-turn');
    await expect(spinner).toHaveCSS('animation-duration', '1.2s');
    // The panels already stand at their final size, with no figures in them.
    const figures = page.locator('section', { has: page.getByRole('heading', { name: 'Event figures', exact: true }) });
    await expect(figures).toHaveAttribute('aria-busy', 'true');
    const firstRow = figures.locator('.admin-register-item').first();
    const secondFigure = figures.locator('.admin-register-item').nth(1);
    await expect(firstRow).toBeVisible();
    await expect(secondFigure).toBeVisible();
    expect((await secondFigure.boundingBox()).y).toBe((await firstRow.boundingBox()).y);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(spinner).toHaveCSS('animation-name', 'none');
    await expect(reading).toHaveText('Reading the event figures…');
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    const evidenceDir = path.resolve('test-results/admin-visual-evidence');
    await fs.mkdir(evidenceDir, { recursive: true });
    await page.screenshot({ path: path.join(evidenceDir, 'admin-loading-320-reduced-motion.png'), fullPage: true });

    release();
    await expect(figures).not.toHaveAttribute('aria-busy');
    await expect(reading).toHaveCount(0);
    await expect(page.locator('.loading-status__activity')).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: /^Figures read at / })).toHaveCount(1);
    expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBe(320);
  } finally {
    release();
  }
});

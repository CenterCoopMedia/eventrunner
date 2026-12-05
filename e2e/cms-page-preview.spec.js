// Page preview (#1451): an organizer previews unsaved page changes as the
// public page draws them, and nothing is saved or published by looking.
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';
import { RETRY_DELAY_MS } from '../apps/web/src/lib/retrySubscription.js';

const CONTENT_TIMEOUT_MS = RETRY_DELAY_MS + 15_000;

test('the page editor previews an unsaved page through the public renderers', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/admin/pages/travel');
  await page.getByRole('button', { name: /^Page settings/ }).click();
  const label = page.getByLabel('Navigation label', { exact: true });
  await expect(label).toBeVisible({ timeout: CONTENT_TIMEOUT_MS });
  await label.fill('Travel and stays');

  // The preview stands beside the outline (redesign slice A1).
  const region = page.getByRole('region', { name: 'Travel and stays page preview' });
  const pane = page.locator('.admin-page-preview');
  const frame = region.frameLocator('iframe[title="Travel and stays page preview"]');
  // The unsaved label reaches the site navigation, and the page's own
  // blocks draw through the public renderers.
  // The frame is inert, so it is read by text rather than by role.
  await expect(frame.locator('body')).toContainText('Travel and stays', { timeout: CONTENT_TIMEOUT_MS });
  await expect(frame.locator('body')).toContainText('Example Hall');
  await pane.screenshot({ path: 'test-results/admin-visual-evidence/page-preview-desktop.png' });

  await pane.getByRole('button', { name: 'Phone' }).click();
  await expect(region.frameLocator('iframe[title="Travel and stays page preview"]').locator('body'))
    .toContainText('Example Hall');
  await pane.screenshot({ path: 'test-results/admin-visual-evidence/page-preview-phone.png' });

  // Looking saved nothing: the form still holds the edit as unsaved.
  await expect(label).toHaveValue('Travel and stays');
  await expect(page.getByText('Unsaved changes').first()).toBeVisible();

  // On a phone the preview is one tab away from the outline.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(region).toBeHidden();
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Preview' }).click();
  await expect(region).toBeVisible();
});

// A first admin visit that is a direct link to a record in a side panel
// (#2028). The panel is modal, so the welcome tour behind it is inert; it
// is hidden while the panel is open instead of showing controls nobody can
// press, and it is there, usable, once the panel closes. The rule is CSS
// (adminWorkspace.css), which jsdom does not apply, so a browser proves it.
// Nothing is saved.
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

test('a first visit to a panel link hides the tour until the panel closes', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/admin/sessions/new/session');
  const panel = page.getByRole('dialog', { name: 'New session' });
  await expect(page.getByRole('textbox', { name: /^Public title/ })).toBeEditable();
  const tour = page.getByRole('complementary', { name: 'Admin tour' });
  await expect(page.getByRole('button', { name: 'End tour', exact: true })).toBeHidden();
  await expect(tour).toBeHidden();

  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(tour).toBeVisible();
  await expect(tour.getByRole('heading', { name: 'Welcome to the admin panel' })).toBeVisible();

  // A modal opened from the tour hides it too, and closing that modal gives
  // the focus back to the tour control it was opened from.
  const next = tour.getByRole('button', { name: 'Next', exact: true });
  await next.focus();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(tour).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(next).toBeFocused();

  await tour.getByRole('button', { name: 'End tour', exact: true }).click();
  await expect(tour).toBeHidden();
  await expect(page.getByRole('button', { name: 'Take the tour' })).toBeFocused();
});

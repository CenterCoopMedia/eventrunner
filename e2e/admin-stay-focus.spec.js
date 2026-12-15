// Stay on the unsaved-changes prompt puts focus back where the operator was
// (#2004), in a real browser where the editor's form is inert while the
// prompt is open. In a new session, Escape from the title asks; Stay (and
// then Escape on the prompt) returns focus to the title, twice, with Tab and
// Shift+Tab between, and the words stay. In a new page, Back to pages by
// keyboard and by mouse asks; Stay returns focus to Back to pages. Nothing
// is saved: each editor is discarded at the end.
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

const prompt = (page) => page.getByRole('alertdialog', { name: 'Unsaved changes' });

async function endTour(page) {
  const end = page.getByRole('button', { name: 'End tour', exact: true });
  if (await end.isVisible()) await end.click();
}

test('Stay after Escape in a new session puts focus back in the title, twice', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  // The session opens in a modal panel, which makes the tour behind it
  // inert, so the tour is closed on the list first.
  await page.goto('/admin/sessions');
  await expect(page.getByRole('heading', { level: 1, name: 'Sessions' })).toBeVisible();
  await endTour(page);
  await page.goto('/admin/sessions/new/session');
  const title = page.getByRole('textbox', { name: /^Public title/ });
  await expect(title).toBeEditable();
  await title.fill('Words not saved yet');
  for (const choose of ['Enter', 'Escape']) {
    await title.focus();
    await title.press('Escape');
    await expect(prompt(page)).toBeVisible();
    await expect(prompt(page).getByRole('button', { name: 'Stay' })).toBeFocused();
    await page.keyboard.press(choose);
    await expect(prompt(page)).toBeHidden();
    await expect(title).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(title).toBeFocused();
    await expect(title).toHaveValue('Words not saved yet');
  }
  await title.press('Escape');
  await prompt(page).getByRole('button', { name: 'Discard changes' }).click();
  await expect(page).toHaveURL(/\/admin\/sessions(\?|$)/);
});

test('Stay after Back to pages in a new page puts focus back on Back to pages, by keyboard and by mouse', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/admin/pages/new');
  const label = page.getByRole('textbox', { name: /^Navigation label/ });
  await expect(label).toBeEditable();
  await endTour(page);
  await label.fill('Temporary label');
  const back = page.getByRole('link', { name: 'Back to pages' });
  for (const press of ['keyboard', 'mouse']) {
    if (press === 'keyboard') {
      await back.focus();
      await back.press('Enter');
    } else {
      await back.click();
    }
    await expect(prompt(page)).toBeVisible();
    await prompt(page).getByRole('button', { name: 'Stay' }).press('Enter');
    await expect(prompt(page)).toBeHidden();
    await expect(back).toBeFocused();
    await expect(label).toHaveValue('Temporary label');
  }
  await back.click();
  await prompt(page).getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Pages' })).toBeVisible();
});

import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, endTourAt, signIn } from './helpers.mjs';

// #1928: Escape on an open public menu puts focus on the button that opened
// it, the button reports collapsed, and the closed list leaves the
// accessibility tree. VoiceOver can read inside the list while focus stays on
// the button; it returns to the button only when both hold.
const FIXTURE = '/test-fixtures/public-enter/index.html';

async function escapeReturns(page, { trigger, list, inside }) {
  for (const from of ['trigger', 'inside']) {
    await trigger.focus();
    await trigger.press('Enter');
    await expect(list).toBeVisible();
    if (from === 'inside') await inside.focus();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(list).toBeHidden();
    if (await list.count()) expect(await list.ariaSnapshot()).toBe('');
  }
}

test('Escape returns focus and removes the list in the component menus', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(FIXTURE);
  await expect(page.getByRole('heading', { name: 'Public enter component fixture' })).toBeVisible();
  await escapeReturns(page, {
    trigger: page.getByRole('button', { name: 'Account', exact: true }),
    list: page.locator('#account .site-account-menu__content'),
    inside: page.locator('#account nav a').first(),
  });
  await escapeReturns(page, {
    trigger: page.locator('#calendar button').first(),
    list: page.locator('#calendar ul'),
    inside: page.locator('#calendar ul button'),
  });
  const settings = page.locator('#demo .demo-settings');
  await escapeReturns(page, {
    trigger: page.getByRole('button', { name: 'Demo settings', exact: true }),
    list: settings,
    inside: settings.locator('button, select, input').first(),
  });
});

test('Escape returns focus from the phone account sheet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(FIXTURE);
  const sheet = page.getByRole('dialog', { name: 'Account', exact: true });
  await escapeReturns(page, {
    trigger: page.getByRole('button', { name: 'Account', exact: true }),
    list: sheet,
    inside: sheet.getByRole('button', { name: 'Close', exact: true }),
  });
});

test('Escape returns focus and removes the list in the site Menu, More and Filters', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('article[data-content-source="live"]')).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main', includeHidden: true });
  await escapeReturns(page, {
    trigger: page.getByRole('button', { name: 'Menu', exact: true }),
    list: nav,
    inside: nav.locator('a').first(),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(nav).toBeVisible();
  await escapeReturns(page, {
    trigger: nav.getByRole('button', { name: 'More', exact: true }),
    list: nav.locator('.site-nav-more__links'),
    inside: nav.locator('.site-nav-more__links a').first(),
  });
  await nav.locator('a[href="/schedule"]').press('Enter');
  await expect(page.locator('.session-block').first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await escapeReturns(page, {
    trigger: page.getByRole('button', { name: 'Filters', exact: true }),
    list: page.locator('.schedule-facets'),
    inside: page.locator('.schedule-facets input').first(),
  });
});

test('Escape returns focus and removes the sheet in the admin phone docket', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn(page, ADMIN_EMAIL);
  await endTourAt(page, '/admin/pages');
  const sheet = page.locator('#admin-docket');
  await escapeReturns(page, {
    trigger: page.locator('.admin-mobile-docket__toggle'),
    list: sheet,
    inside: sheet.getByRole('link', { name: 'Pages', exact: true }),
  });
});

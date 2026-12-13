// Issue #477. The admin rail folds its groups and hides on a wide screen,
// and the Branding editor and preview share the row by a bar the reader
// moves. Each is checked by keyboard, in a real browser, at real widths.
/* global document, getComputedStyle */
import { expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { settingsTag, test } from './browser-text-settings.mjs';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';
import { adminControlTarget, expectControlFits, expectPageFits, expectTextFits } from './reflow.mjs';

const pageWidth = (page) =>
  page.evaluate(() => ({
    client: document.documentElement.getBoundingClientRect().width,
    scroll: document.documentElement.scrollWidth,
  }));

async function evidencePath(name) {
  const directory = path.resolve('test-results/admin-visual-evidence');
  await fs.mkdir(directory, { recursive: true });
  return path.join(directory, name);
}

test('the rail folds and hides by keyboard, and remembers it', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/admin/pages');
  await expect(page.getByRole('heading', { level: 1, name: 'Pages' })).toBeVisible();
  const endTour = page.getByRole('button', { name: 'End tour', exact: true });
  if (await endTour.isVisible()) await endTour.click();

  const nav = page.getByRole('navigation', { name: 'Admin sections' });
  const content = nav.getByRole('button', { name: 'Content', exact: true });
  const program = nav.getByRole('button', { name: 'Program', exact: true });
  await expect(content).toHaveAttribute('aria-expanded', 'true');
  await expect(program).toHaveAttribute('aria-expanded', 'false');
  await expect(nav.getByRole('link', { name: 'Sessions', exact: true })).toBeHidden();

  // Open Program from the keyboard, then follow a link in it.
  await program.focus();
  await page.keyboard.press('Enter');
  await expect(program).toHaveAttribute('aria-expanded', 'true');
  await expect(program).toBeFocused();
  const outline = await program.evaluate((element) => getComputedStyle(element).outlineStyle);
  expect(outline, 'the group head shows its focus').not.toBe('none');
  await page.keyboard.press('Tab');
  await expect(nav.getByRole('link', { name: 'Sessions', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Sessions' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Sessions', exact: true })).toHaveAttribute('aria-current', 'page');

  // Close Content: the Pages page is not current now, so nothing names it.
  await content.click();
  await expect(content).toHaveAttribute('aria-expanded', 'false');
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Sessions' })).toBeVisible();
  await expect(content).toHaveAttribute('aria-expanded', 'false');
  await expect(program).toHaveAttribute('aria-expanded', 'true');

  // The rail's toggle is the first stop after the skip link.
  const toggle = page.getByRole('button', { name: 'Hide menu' });
  await expect(toggle).toHaveText('');
  await expect(toggle.locator('svg')).toBeVisible();
  // A mouse on a wide screen gets the 36px control (direction: 36px with a
  // mouse, 44px on touch); the touch test below keeps 44px.
  expect((await toggle.boundingBox()).width).toBeGreaterThanOrEqual(36);
  await page.screenshot({ path: await evidencePath('navigation-expanded-desktop.png'), animations: 'disabled' });
  await page.locator('body').focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const wideMain = (await page.locator('#admin-content').boundingBox()).width;
  await page.keyboard.press('Enter');
  const show = page.getByRole('button', { name: 'Show menu' });
  await expect(show).toBeFocused();
  await expect(show).toHaveAttribute('aria-expanded', 'false');
  // The collapsed rail keeps one icon per section; a group's icon opens its pages.
  const programIcon = nav.getByRole('button', { name: 'Program', exact: true });
  await expect(programIcon).toHaveAttribute('aria-expanded', 'false');
  await expect(programIcon).toHaveAttribute('data-current', 'true');
  await programIcon.click();
  await expect(nav.getByRole('link', { name: 'Session pitches', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(programIcon).toHaveAttribute('aria-expanded', 'false');
  await expect(programIcon).toBeFocused();
  await expect(nav.getByRole('link', { name: 'Session pitches', exact: true })).toBeHidden();
  await expect(page).toHaveURL(/\/admin\/sessions$/);
  const railBox = await page.locator('.admin-rail').boundingBox();
  expect(railBox.width).toBeLessThanOrEqual(68);
  // The collapsed toggle is the same 36px mouse control on a wide screen.
  expect((await show.boundingBox()).height).toBeGreaterThanOrEqual(36);
  await page.screenshot({ path: await evidencePath('navigation-collapsed-desktop.png'), animations: 'disabled' });
  expect((await page.locator('#admin-content').boundingBox()).width).toBeGreaterThan(wideMain + 100);
  // The global reduce block disables transitions, so the width changes immediately.
  const motion = await page.locator('.admin-rail').evaluate((element) => getComputedStyle(element).transitionDuration);
  expect(Number.parseFloat(motion)).toBeLessThanOrEqual(0.0001);

  await page.reload();
  await expect(page.getByRole('button', { name: 'Show menu' })).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: 'Show menu' }).click();
  await expect(nav).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hide menu' })).toBeFocused();
  const tour = page.getByRole('button', { name: 'Take the tour' });
  await tour.focus();
  await expect(page.getByRole('tooltip', { name: 'Take the tour' })).toBeVisible();
  await expect(tour).toHaveText('');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);

  // A hovered name stays while the pointer rests in the gap and on the
  // tooltip (WCAG 1.4.13), and closes once the pointer leaves both.
  await tour.blur();
  const box = await tour.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const hint = page.getByRole('tooltip', { name: 'Take the tour' });
  await expect(hint).toBeVisible();
  const hintBox = await hint.boundingBox();
  const side = await hint.getAttribute('data-side');
  expect(await hint.getAttribute('data-pass-through')).toBeNull();
  // The open tooltip leaves its rail neighbours to themselves.
  const nameAt = ([x, y]) => document.elementFromPoint(x, y)?.closest('a, button')?.getAttribute('aria-label');
  for (const neighbour of [page.getByRole('button', { name: 'Report a problem' }), page.getByRole('link', { name: 'View site' })]) {
    const at = await neighbour.boundingBox();
    expect(await page.evaluate(nameAt, [at.x + at.width / 2, at.y + at.height / 2]))
      .toBe(await neighbour.getAttribute('aria-label'));
  }
  // Leave from near the control's top or left edge, not the tooltip's middle.
  const gap = {
    beside: { x: (box.x + box.width + hintBox.x) / 2, y: box.y + 2 },
    below: { x: box.x + 2, y: (box.y + box.height + hintBox.y) / 2 },
    above: { x: box.x + 2, y: (hintBox.y + hintBox.height + box.y) / 2 },
  }[side];
  // The bridge ends at the control, so the control's own edge stays the
  // control's (at its middle: a rounded corner is not part of the button).
  const edge = {
    beside: [box.x + box.width - 1, box.y + box.height / 2],
    below: [box.x + box.width / 2, box.y + box.height - 1],
    above: [box.x + box.width / 2, box.y + 1],
  }[side];
  expect(await page.evaluate(nameAt, edge)).toBe('Take the tour');
  await page.mouse.move(gap.x, gap.y);
  await page.waitForTimeout(400);
  await expect(hint).toBeVisible();
  await page.mouse.move(hintBox.x + hintBox.width / 2, hintBox.y + hintBox.height / 2);
  await page.waitForTimeout(400);
  await expect(hint).toBeVisible();
  const main = await page.locator('#admin-content').boundingBox();
  await page.mouse.move(main.x + main.width - 20, main.y + main.height / 2);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
});

test('the phone menu uses a compact named icon and keeps the current destination visible', settingsTag, async ({ page, checkReflow, textSettings }) => {
  test.setTimeout(120_000);
  if (!textSettings) await page.setViewportSize({ width: 320, height: 800 });
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/admin/pages');
  const heading = page.getByRole('heading', { name: 'Pages', level: 1 });
  await expect(heading).toBeVisible();
  const endTour = page.getByRole('button', { name: 'End tour', exact: true });
  if (await endTour.isVisible()) await endTour.click();
  const summary = page.locator('.admin-mobile-docket__toggle');
  if (!textSettings) {
    await expect(summary).toHaveAccessibleName(/, open menu$/);
    await expect(summary).toContainText('Pages');
    await expect(summary.locator('svg')).toBeVisible();
    expect((await summary.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: await evidencePath('navigation-320.png'), animations: 'disabled' });
    await summary.click();
    await expect(summary).toHaveAccessibleName(/, close menu$/);
    await expect(page.locator('#admin-content')).toHaveAttribute('inert');
    const dimensions = await pageWidth(page);
    expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client + 1);
    await page.screenshot({ path: await evidencePath('navigation-menu-320.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(summary).toHaveAccessibleName(/, open menu$/);
    await expect(summary).toBeFocused();
  }

  await checkReflow(heading, async ({ minimumTarget }) => {
    // The sheet's rows are admin controls: 36px with a mouse at 720.
    const target = Math.min(minimumTarget, await adminControlTarget(page));
    await expectPageFits(page);
    await expectTextFits(heading);
    await expect(summary).toHaveAccessibleName(/, open menu$/);
    await expect(summary).toContainText('Pages');
    await expectControlFits(summary, minimumTarget);
    await expectTextFits(summary);
    await summary.press('Enter');
    await expect(summary).toHaveAccessibleName(/, close menu$/);
    await expect(page.locator('#admin-content')).toHaveAttribute('inert');
    const nav = page.getByRole('navigation', { name: 'Admin sections' });
    const operations = nav.getByRole('button', { name: 'Operations', exact: true });
    await expectControlFits(operations, target);
    if (await operations.getAttribute('aria-expanded') === 'false') await operations.press('Enter');
    const feedback = nav.getByRole('link', { name: 'Feedback', exact: true });
    await expectControlFits(feedback, target);
    await expectTextFits(feedback);
    await expectPageFits(page);
    await feedback.press('Escape');
    await expect(summary).toHaveAccessibleName(/, open menu$/);
    await expect(summary).toBeFocused();
  }, summary);
});

test('the Branding bar resizes the panes by keyboard, keeps the frame width, and stacks on a phone', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/admin/branding');
  await expect(page.getByRole('heading', { level: 1, name: 'Branding' })).toBeVisible();
  const endTour = page.getByRole('button', { name: 'End tour', exact: true });
  if (await endTour.isVisible()) await endTour.click();

  const bar = page.getByRole('separator', { name: 'Resize the editor and the preview' });
  const editor = page.locator('#admin-branding-editor');
  const preview = page.locator('.admin-branding-preview');
  await expect(bar).toHaveAttribute('aria-valuenow', '50');
  const before = (await editor.boundingBox()).width;
  await bar.focus();
  await expect(bar).toBeFocused();
  await page.keyboard.press('End');
  await expect(bar).toHaveAttribute('aria-valuenow', '70');
  // A key press on the bar makes its focus a keyboard focus, and it shows.
  const outline = await bar.evaluate((element) => getComputedStyle(element).outlineStyle);
  expect(outline, 'the bar shows its focus').not.toBe('none');
  const wider = (await editor.boundingBox()).width;
  expect(wider).toBeGreaterThan(before + 100);
  await page.keyboard.press('Home');
  await expect(bar).toHaveAttribute('aria-valuenow', '30');
  const narrow = (await editor.boundingBox()).width;
  expect(narrow).toBeLessThan(before - 100);
  // The minimum keeps both panes usable.
  expect(narrow).toBeGreaterThanOrEqual(300);
  expect((await preview.boundingBox()).width).toBeGreaterThanOrEqual(300);
  // The frame renders at the CSS width the operator picked, whatever its pane.
  await expect(page.locator('iframe[data-theme-proof]').first()).toHaveAttribute('width', '1440');

  // A drag moves it too, and a reload keeps the share.
  const box = await bar.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 200, box.y + 40, { steps: 5 });
  await page.mouse.up();
  const dragged = Number(await bar.getAttribute('aria-valuenow'));
  expect(dragged).toBeGreaterThan(30);
  await page.reload();
  await expect(bar).toHaveAttribute('aria-valuenow', String(dragged));
  await page.getByRole('button', { name: 'Reset widths' }).click();
  await expect(bar).toHaveAttribute('aria-valuenow', '50');
  await expect(bar).toBeFocused();

  // Compare light and dark: one more bar, between the two frames.
  await page.getByLabel('Mode', { exact: true }).selectOption('compare');
  const frames = page.getByRole('separator', { name: 'Resize the light and dark previews' });
  await frames.focus();
  await page.keyboard.press('ArrowRight');
  await expect(frames).toHaveAttribute('aria-valuenow', '55');
  await expect(page.locator('iframe[data-theme-proof]')).toHaveCount(2);
  for (const frame of await page.locator('iframe[data-theme-proof]').all()) {
    await expect(frame).toHaveAttribute('width', '1440');
  }
  await page.keyboard.press('Enter');
  await expect(frames).toHaveAttribute('aria-valuenow', '50');

  // A screen at 200% zoom, and a 320px phone: the panes stack, the editor's
  // bar is gone, and nothing scrolls sideways.
  for (const width of [640, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(bar).toHaveCount(0);
    const widths = await pageWidth(page);
    expect(widths.scroll, `no sideways scroll at ${width}`).toBeLessThanOrEqual(widths.client + 1);
  }
  // On a phone the Menu sheet holds the same folding groups.
  await page.locator('.admin-mobile-docket__toggle').click();
  const sheetNav = page.getByRole('navigation', { name: 'Admin sections' });
  const operations = sheetNav.getByRole('button', { name: 'Operations', exact: true });
  await operations.focus();
  await page.keyboard.press('Enter');
  await expect(operations).toHaveAttribute('aria-expanded', 'true');
  const link = sheetNav.getByRole('link', { name: 'Feedback', exact: true });
  await expect(link).toBeVisible();
  const linkBox = await link.boundingBox();
  expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(321);
  expect((await operations.boundingBox()).height).toBeGreaterThanOrEqual(44);
});

test.describe('with a touch pointer', () => {
  test.use({ hasTouch: true });

  test('a coarse pointer on a wide screen keeps 44px controls', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/pages');
    await expect(page.getByRole('heading', { level: 1, name: 'Pages' })).toBeVisible();
    expect(await page.evaluate(() => globalThis.matchMedia('(any-pointer: coarse)').matches)).toBe(true);
    const box = await page.getByRole('button', { name: 'Hide menu' }).boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  });
});

// Real public components with controlled responses; GitHub-hosted CI only.
// No feedback leaves the browser: every submission is intercepted here.
/* global document, getComputedStyle, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, APP_BASE_URL, signIn } from './helpers.mjs';
import { eventConfig } from '../apps/web/src/generated/eventConfig.js';
import generatorTokens from '../scripts/lib/tokens.cjs';

const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const THEMES = ['civic', 'newsroom', 'broadsheet', 'atlas', 'field-guide', 'zine'];

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function capture(page, name) {
  await fs.mkdir(EVIDENCE, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE, `interface-${name}.png`) });
}

async function openFeedback(page) {
  await page.goto('/specimen');
  const opener = page.getByRole('button', { name: 'Open the real dialog', exact: true });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Share feedback' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused();
  return { dialog, opener };
}

for (const width of [1440, 390, 320]) {
  test(`segmented choices keep separated touch targets and keyboard access at ${width}px`, async ({ browser }) => {
    const touch = width < 1440;
    const context = await browser.newContext({
      baseURL: APP_BASE_URL,
      viewport: { width, height: touch ? 844 : 1000 },
      isMobile: touch,
      hasTouch: touch,
    });
    const page = await context.newPage();
    try {
      // The historical demo has one day. Give the real specimen a short
      // synthetic programme so adjacent choices and its unavailable state
      // can be exercised without changing stored emulator or client data.
      await page.route(/\/src\/generated\/eventConfig\.js(?:\?|$)/, async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          body: `${await response.text()}\neventConfig.days = ${JSON.stringify(
            ['Friday, March 27', 'Saturday, March 28', 'Sunday, March 29'].map((label, index) => ({
              ...eventConfig.days[0], id: `day-${index + 1}`, label, date: `2026-03-${27 + index}`,
            })),
          )};`,
        });
      });
      await page.goto('/specimen');
      const specimen = page.locator('[data-specimen-file="components/forms/SegmentedControl.jsx"]');
      const groups = specimen.getByRole('radiogroup', { name: 'Day', exact: true });
      await expect(groups).toHaveCount(3);
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches)).toBe(touch);

      for (const group of await groups.all()) {
        await expect(group.getByRole('radio')).toHaveCount(3);
        await expect(group.locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
        const bounds = await group.getByRole('radio').evaluateAll((options) => options.map((option) => {
          const { x, y, width: targetWidth, height } = option.getBoundingClientRect();
          return { x, y, width: targetWidth, height };
        }));
        for (const [index, target] of bounds.entries()) {
          expect(target.width).toBeGreaterThanOrEqual(44);
          expect(target.height).toBeGreaterThanOrEqual(44);
          expect(target.x).toBeGreaterThanOrEqual(0);
          expect(target.x + target.width).toBeLessThanOrEqual(width);
          for (const other of bounds.slice(index + 1)) {
            const horizontal = Math.max(other.x - target.x - target.width, target.x - other.x - other.width);
            const vertical = Math.max(other.y - target.y - target.height, target.y - other.y - other.height);
            expect(Math.max(horizontal, vertical)).toBeGreaterThanOrEqual(8);
          }
        }
        if (width === 320) expect(new Set(bounds.map((target) => target.y)).size).toBeGreaterThan(1);
        await expect(group).toHaveCSS('border-top-style', 'solid');
      }

      const available = groups.first();
      const choices = available.getByRole('radio');
      await choices.first().focus();
      await page.keyboard.press('ArrowRight');
      await expect(choices.nth(1)).toBeFocused();
      await expect(choices.nth(1)).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('End');
      await expect(choices.last()).toBeFocused();
      await expect(choices.last()).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('Home');
      await expect(choices.first()).toBeFocused();
      await expect(choices.first()).toHaveAttribute('aria-checked', 'true');

      const unavailable = groups.last().getByRole('radio').last();
      await groups.last().getByRole('radio').first().focus();
      await page.keyboard.press('End');
      await expect(unavailable).toBeFocused();
      await expect(unavailable).toHaveAttribute('aria-disabled', 'true');
      await expect(unavailable).toHaveAttribute('aria-checked', 'false');
      await expect(unavailable).toHaveAccessibleName('Sunday, March 29 (No sessions published for this day yet)');
      await expect(specimen.locator('.segmented__reason')).toHaveText('No sessions published for this day yet');
      await expect(groups.last().locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
      await specimen.scrollIntoViewIfNeeded();
      await capture(page, `segmented-touch-targets-${width}`);
    } finally {
      await context.close();
    }
  });
}

for (const width of [1440, 390, 320]) {
  test(`feedback retains focus, work and its result at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    await page.emulateMedia({ reducedMotion: width === 320 ? 'reduce' : 'no-preference' });
    const first = deferred();
    const payloads = [];
    await page.route('**/submitFeedback', async (route) => {
      const headers = {
        'access-control-allow-origin': APP_BASE_URL,
        'access-control-allow-methods': 'POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
      };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      payloads.push(route.request().postDataJSON());
      if (payloads.length === 1) {
        await first.promise;
        return route.fulfill({ status: 503, headers, json: { error: { message: 'We could not confirm receipt. Try again.' } } });
      }
      return route.fulfill({ headers, json: { id: 'feedback-browser-proof' } });
    });

    try {
      const { dialog, opener } = await openFeedback(page);
      const message = dialog.getByRole('textbox', { name: 'Message', exact: true });
      const email = dialog.getByRole('textbox', { name: 'Email (optional)' });
      const category = dialog.getByRole('combobox', { name: 'What is this about?' });
      const send = dialog.getByRole('button', { name: 'Send feedback', exact: true });
      const close = dialog.getByRole('button', { name: 'Close', exact: true });
      const firstControl = width < 768 ? close : category;

      // Native modality and shared boundary handling keep both directions
      // inside the dialog, including browsers that otherwise focus the page.
      await send.focus();
      await page.keyboard.press('Tab');
      await expect(firstControl).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(send).toBeFocused();
      await dialog.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished));
      });
      const bounds = await dialog.boundingBox();
      if (width < 768) {
        expect(Math.round(bounds.x)).toBe(0);
        expect(Math.round(bounds.width)).toBe(width);
        expect(Math.round(bounds.y + bounds.height)).toBe(844);
        expect((await close.boundingBox()).height).toBeGreaterThanOrEqual(44);
      } else {
        expect(bounds.x).toBeGreaterThanOrEqual(8);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 8);
      }
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await expect(page.locator('body')).toHaveCSS('overflow', 'hidden');
      if (width === 320) await expect(dialog).toHaveCSS('animation-name', 'none');

      await message.fill('Please make the room directions easier to find on the schedule.');
      await email.fill('reader@example.test');
      if (width < 768) {
        await close.click();
        await expect(dialog.getByText('Discard your draft?')).toBeVisible();
        await dialog.getByRole('button', { name: 'Keep writing' }).click();
        await expect(message).toHaveValue('Please make the room directions easier to find on the schedule.');
        await expect(message).toBeFocused();
      }
      await capture(page, `feedback-form-${width}`);
      await send.click();
      const sending = dialog.getByRole('button', { name: 'Sending feedback…', exact: true });
      await expect(sending).toHaveAttribute('aria-busy', 'true');
      await expect(sending).toBeFocused();
      await expect(message).toHaveAttribute('readonly', '');
      await expect(email).toHaveAttribute('readonly', '');
      await expect(category).toBeDisabled();
      await expect(dialog.locator('.loading-status__label')).toContainText('Sending your feedback');
      await page.keyboard.press('Tab');
      await expect(width < 768 ? close : message).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(sending).toBeFocused();
      // Pending controls remain keyboard reachable, but cannot repeat or
      // discard an unresolved submission.
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(dialog).toBeVisible();
      await expect(page.locator('body')).toHaveCSS('overflow', 'hidden');
      await expect(message).toHaveValue('Please make the room directions easier to find on the schedule.');
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).focus();
      await page.keyboard.press('Enter');
      await expect(dialog).toBeVisible();
      await expect.poll(() => payloads.length).toBe(1);
      // Past one second the busy control draws the page's one figure, an
      // ampersand outside its accessible name; the status beside it draws none.
      await expect(sending).toHaveAttribute('data-held-stage', 'active');
      expect(await sending.evaluate((element) => getComputedStyle(element, '::after').content)).toMatch(/&/);
      await expect(dialog.getByRole('button', { name: 'Sending feedback…', exact: true })).toBeVisible();
      await expect(dialog.locator('.held-figure')).toHaveCount(0);
      await capture(page, `feedback-pending-${width}`);

      first.resolve();
      await expect(dialog.getByRole('alert')).toHaveText('We could not confirm receipt. Try again.');
      await expect(message).toHaveValue('Please make the room directions easier to find on the schedule.');
      await expect(email).toHaveValue('reader@example.test');
      await expect(message).not.toHaveAttribute('readonly');
      await capture(page, `feedback-retry-${width}`);
      await send.click();
      const receipt = page.getByRole('heading', { name: 'Thanks for letting us know' });
      await expect(receipt).toBeFocused();
      await expect(page.getByText('We got your feedback.', { exact: false })).toBeVisible();
      expect(payloads).toHaveLength(2);
      expect(payloads[1].submissionKey).toBe(payloads[0].submissionKey);
      await capture(page, `feedback-receipt-${width}`);
      await page.keyboard.press('Shift+Tab');
      await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
      if (width === 320) await opener.evaluate((element) => element.remove());
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(width === 320 ? page.locator('#main-content') : opener).toBeFocused();
      await expect(page.locator('body')).not.toHaveCSS('overflow', 'hidden');
    } finally {
      first.resolve();
    }
  });
}

function contrast(foreground, background) {
  const luminance = (color) => {
    const channels = color.match(/[\d.]+/g).slice(0, 3).map(Number);
    const linear = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

for (const width of [1440, 390, 320]) {
  test(`loading previews explain elapsed waits and keep each shape usable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/specimen');
    const preview = page.locator('[data-loading-preview]');
    const stage = preview.getByLabel('Loading preview stage');
    const layout = preview.getByLabel('Loading preview layout');
    // The figure's visible moving layer: the drawing's part, or the ampersand.
    const indicator = preview.locator('.held-figure__part:visible, .held-figure__glyph:visible');
    await expect(stage).toHaveValue('initial');
    const copy = preview.locator('.loading-status__copy');
    await expect(copy).toHaveText('Loading the schedule…');
    await expect(indicator).toHaveCount(0);
    await stage.selectOption('active');
    await expect(indicator).toBeVisible();
    await expect(indicator).toHaveCSS('animation-name', 'held-figure-gesture');
    await stage.selectOption('slow');
    await expect(copy).toContainText('longer than usual');
    await expect(preview.getByRole('progressbar')).toHaveCount(0);

    for (const shape of ['rows', 'schedule', 'directory']) {
      await layout.selectOption(shape);
      const placeholder = preview.locator('.loading-state__placeholder');
      await expect(placeholder).toHaveAttribute('aria-hidden', 'true');
      await expect(placeholder).toHaveAttribute('data-loading-shape', shape);
      expect(await preview.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      if (shape === 'directory') {
        // auto-fit exposes collapsed zero-width tracks in computed CSS.
        // Count the occupied tracks, rather than mistaking those for columns.
        const columns = await placeholder.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').filter((size) => Number.parseFloat(size) > 0).length);
        expect(columns).toBe(width === 1440 ? 3 : 1);
      }
      await preview.scrollIntoViewIfNeeded();
      await capture(page, `loading-${shape}-${width}`);
    }

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(indicator).toHaveCSS('animation-name', 'none');
    await expect(copy).toContainText('longer than usual');
    await stage.selectOption('prolonged');
    await expect(copy).toContainText('after a minute');
    await expect(preview.getByRole('button')).toHaveCount(0);
    await expect(indicator).toHaveCSS('animation-name', 'none');
    await capture(page, `loading-continued-wait-${width}`);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(indicator).toHaveCSS('animation-name', 'held-figure-gesture');
  });
}

test('a pending Schedule request offers recovery after a minute and still accepts the page', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.install({ time: new Date('2026-11-01T12:00:00.000Z') });
  const pending = deferred();
  await page.route(/\/src\/pages\/Schedule\.jsx(?:\?|$)/, async (route) => {
    await pending.promise;
    await route.continue();
  });
  const loading = page.locator('.loading-status__copy').filter({ hasText: 'Loading schedule…' });
  const indicator = page.locator('.held-figure__part:visible, .held-figure__glyph:visible');
  const retry = page.getByRole('main').getByRole('button', { name: 'Try again', exact: true });

  try {
    await page.goto('/');
    const schedule = page.getByRole('navigation', { name: 'Main' }).locator('a[href="/schedule"]');
    await expect(schedule).toBeVisible();
    await page.clock.pauseAt(new Date('2026-11-01T12:10:00.000Z'));
    await schedule.press('Enter');
    await expect(loading).toBeVisible();
    await page.clock.fastForward(59_999);
    await expect(loading).toContainText('This is taking longer than usual.');
    await expect(indicator).toBeVisible();
    await expect(indicator).toHaveCSS('animation-name', 'held-figure-gesture');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(indicator).toHaveCSS('animation-name', 'none');
    await expect(retry).toHaveCount(0);

    await page.clock.fastForward(1);
    await expect(page.getByRole('main').getByRole('status').filter({ hasText: 'This is taking longer than a minute.' })).toBeVisible();
    await expect(retry).toBeVisible();
    await expect(loading).toHaveCount(0);
    await expect(indicator).toHaveCount(0);
  } finally {
    pending.resolve();
    await page.clock.resume();
  }
  await expect(page.locator('[data-schedule-results]')).toBeVisible();
  await expect(loading).toHaveCount(0);
  await expect(indicator).toHaveCount(0);
  await expect(retry).toHaveCount(0);
});

test('shared public controls keep readable edges across generated presets and modes', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { dialog } = await openFeedback(page);
  // A build ships only its own style's blocks, so each style's scoped
  // blocks come from the stylesheet a site in that style gets. They outrank
  // the page's attribute-free and mode-only blocks on the dialog, as the
  // shipped blocks did when every style was built in.
  await page.addStyleTag({ content: THEMES.map((preset) => generatorTokens.buildTokenCss({ preset })).join('\n') });
  const results = [];
  for (const theme of THEMES) {
    for (const mode of ['light', 'dark']) {
      // The shipped scoped preset selectors override inherited root brand
      // tokens on this dialog. Changing only html data-theme would keep the
      // live event's more-specific runtime palette and measure it six times.
      // Runtime branding is covered by theme-responsive.spec.js. No stored
      // config changes, and live provider updates cannot race this scope.
      await dialog.evaluate((element, { selectedTheme, selectedMode }) => {
        element.dataset.theme = selectedTheme;
        element.dataset.mode = selectedMode;
      }, { selectedTheme: theme, selectedMode: mode });
      const colors = await dialog.evaluate((element) => {
        const secondary = getComputedStyle(element.querySelector('button[type="button"]'));
        const primary = getComputedStyle(element.querySelector('button[type="submit"]'));
        return {
          secondaryInk: secondary.color, secondaryGround: secondary.backgroundColor,
          secondaryEdge: secondary.borderTopColor,
          primaryInk: primary.color, primaryGround: primary.backgroundColor,
        };
      });
      const ratios = {
        theme, mode,
        palette: `${colors.primaryGround}|${colors.secondaryGround}|${colors.secondaryEdge}`,
        edge: contrast(colors.secondaryEdge, colors.secondaryGround),
        secondaryText: contrast(colors.secondaryInk, colors.secondaryGround),
        primaryText: contrast(colors.primaryInk, colors.primaryGround),
      };
      expect(ratios.edge, `${theme}/${mode} secondary boundary`).toBeGreaterThanOrEqual(3);
      expect(ratios.secondaryText, `${theme}/${mode} secondary label`).toBeGreaterThanOrEqual(4.5);
      expect(ratios.primaryText, `${theme}/${mode} primary label`).toBeGreaterThanOrEqual(4.5);
      results.push(ratios);
    }
  }
  expect(new Set(results.map((result) => result.palette)).size).toBeGreaterThan(2);
  await testInfo.attach('shared-control-contrast', { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
});

test('press motion disappears under reduced motion and focus stays visible in forced colors', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const { dialog } = await openFeedback(page);
  const send = dialog.getByRole('button', { name: 'Send feedback', exact: true });
  await send.scrollIntoViewIfNeeded();
  const box = await send.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(send).not.toHaveCSS('transform', 'none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(send).toHaveCSS('transform', 'none');
  await expect(send).toHaveCSS('transition-duration', '0s');
  // Move away before release so this proof does not submit an empty form.
  await page.mouse.move(1, 1);
  await page.mouse.up();
  await page.emulateMedia({ forcedColors: 'active' });
  await send.focus();
  await page.keyboard.press('Tab');
  const category = dialog.getByRole('combobox', { name: 'What is this about?' });
  await expect(category).toBeFocused();
  expect(await category.evaluate((element) => {
    const style = getComputedStyle(element);
    return element.matches(':focus-visible') && style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0;
  })).toBe(true);
  await capture(page, 'feedback-forced-colors');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('touch admin fields retain readable type without disabling browser zoom', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ baseURL: APP_BASE_URL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/settings');
    const field = page.getByLabel('Event name', { exact: true });
    await expect(field).toBeVisible();
    expect(await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches)).toBe(true);
    expect(await field.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
    expect(await page.locator('meta[name="viewport"]').getAttribute('content')).not.toMatch(/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\D|$)/);
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    await capture(page, 'admin-touch-fields-390');
  } finally {
    await context.close();
  }
});

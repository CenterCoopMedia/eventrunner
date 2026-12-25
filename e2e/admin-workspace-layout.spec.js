// Read-only synthetic workspace evidence: real geometry across admin tasks.
/* global document */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, signIn } from './helpers.mjs';
import { expectControlFits, expectNoOverlap, expectPageFits, setReflowProfile } from './reflow.mjs';

async function firstId(collection) {
  const snapshot = await adminDb().collection(collection).limit(1).get();
  expect(snapshot.empty, `the synthetic ${collection} fixture exists`).toBe(false);
  return snapshot.docs[0].id;
}

test('admin workspaces fill the workspace and group readable cards without narrow overflow', async ({ page }) => {
  test.setTimeout(180_000);
  const [sessionId, organizationId, speakerId, event] = await Promise.all([
    firstId('cmsSchedule'), firstId('cmsOrganizations'), firstId('speakers'),
    adminDb().doc('config/event').get(),
  ]);
  await signIn(page, ADMIN_EMAIL);
  const evidenceDir = path.resolve('test-results/admin-visual-evidence');
  await fs.mkdir(evidenceDir, { recursive: true });
  const tasks = [
    { name: 'page-editor', route: '/admin/pages/home', ready: '.admin-page-outline', open: /^Page settings/, cards: '.admin-page-basics > .admin-panel', count: 2 },
    { name: 'content-editor', route: '/admin/pages/home/sections/hero/blocks/title', ready: '.admin-content-editor-layout', cards: '.admin-content-editor-layout > .admin-panel', count: 2 },
    // A session opens in a side panel over the list, its fields in one column.
    // The panel opens before its form loads, so the check waits for both
    // time inputs it measures.
    { name: 'session-editor', route: `/admin/sessions/${encodeURIComponent(sessionId)}`, ready: '.admin-side-panel', inputs: '.admin-side-panel input[type="time"]', inputCount: 2 },
    // The record opens in a side panel over the list; its fields sit in one
    // column, and three cards follow them: Logistics (ADR 0008 §3),
    // Discussion points and Sessions (confirmations).
    { name: 'speaker-editor', route: `/admin/speakers/${encodeURIComponent(speakerId)}`, ready: '.admin-side-panel', cards: '.admin-side-panel .admin-panel', count: 3 },
    { name: 'organization-editor', route: `/admin/organizations/${encodeURIComponent(organizationId)}`, ready: '.admin-side-panel form >> nth=0', cards: '.admin-side-panel .admin-panel', count: 1 },
    { name: 'event-settings', route: '/admin/settings', ready: '.admin-settings-layout' },
    { name: 'feature-settings', route: '/admin/features', ready: '.admin-settings-layout' },
    { name: 'branding', route: '/admin/branding', ready: '.admin-branding-workspace' },
  ];
  for (const task of tasks) {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(task.route);
    await expect(page.locator(task.ready)).toBeVisible();
    if (task.open) await page.getByRole('button', { name: task.open }).click();
    if (task.cards) await expect(page.locator(task.cards)).toHaveCount(task.count);
    if (task.inputs) await expect(page.locator(task.inputs)).toHaveCount(task.inputCount);
    if (task.name === 'event-settings') {
      await expect(page.getByLabel('Event name', { exact: true })).toHaveValue(event.data().name);
      // An additional unsaved day exercises nested row-card widths; no save occurs.
      // Add day waits until the live and draft session lists have loaded.
      await expect(page.getByRole('button', { name: 'Add day', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
      await page.getByRole('button', { name: 'Add day', exact: true }).click();
    }
    if (task.name === 'content-editor') await page.getByRole('button', { name: 'Edit block settings', exact: true }).click();
    if (task.name === 'branding') {
      await expect(page.getByLabel('Site style')).toHaveValue('civic');
      await page.getByRole('button', { name: 'Page style', exact: true }).click();
      await expect(page.frameLocator('iframe[data-theme-proof]').first().locator('.event-hero__title')).toBeVisible();
    }
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    if (task.name === 'page-editor') {
      await page.locator('.admin-rail').evaluate((element) => { element.scrollTop = 0; });
      await page.locator('html').evaluate((element) => element.ownerDocument.fonts.ready);
      await page.screenshot({ path: path.join(evidenceDir, 'page-editor-collapsed-desktop-1920.png'), fullPage: true, animations: 'disabled' });
      await page.locator('.admin-page-outline__toggle').first().click();
    }
    for (const viewport of [
      { name: 'desktop', width: 1920, height: 1080 },
      { name: 'ultrawide', width: 2560, height: 1440 },
      { name: 'narrow', width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.locator('.admin-rail').evaluate((element) => { element.scrollTop = 0; });
      await page.locator('html').evaluate((element) => {
        element.ownerDocument.defaultView.scrollTo(0, 0);
        return element.ownerDocument.fonts.ready;
      });
      const geometry = await page.evaluate(() => {
        const main = document.getElementById('admin-content').getBoundingClientRect();
        const canvasElement = document.querySelector('.admin-stone');
        const canvas = canvasElement.getBoundingClientRect();
        // A side panel draws outside #admin-content; its controls count too.
        const controls = [...document.querySelectorAll(['#admin-content', '.admin-side-panel__box']
          .flatMap((scope) => ['input', 'select', 'textarea', 'button'].map((tag) => `${scope} ${tag}`)).join(', '))]
          .filter((control) => control.getClientRects().length > 0);
        return {
          canvasWidth: canvas.width, mainWidth: main.width,
          canvasLeft: canvas.left, mainLeft: main.left,
          viewportWidth: document.documentElement.getBoundingClientRect().width, pageWidth: document.documentElement.scrollWidth,
          cardsFit: [...document.querySelectorAll('#admin-content .admin-panel')]
            .filter((card) => card.getClientRects().length > 0)
            .every((card) => card.scrollWidth <= card.clientWidth + 1),
          controlsFitCards: controls.every((control) => {
            const card = control.closest('.admin-settings-row-card, .admin-panel');
            if (!card) return true;
            const box = control.getBoundingClientRect();
            const boundary = card.getBoundingClientRect();
            return box.left >= boundary.left - 1 && box.right <= boundary.right + 1;
          }),
          timeInputsReadable: controls.filter((control) => control.matches('input[type="time"]'))
            .every((control) => control.getBoundingClientRect().width >= 128),
          singleContentFieldUsesReadingWidth: [...document.querySelectorAll('.admin-content-fields > :only-child')]
            .every((field) => Math.abs(field.getBoundingClientRect().width - field.parentElement.getBoundingClientRect().width) <= 1),
          controlsInside: controls.every((control) => {
            const box = control.getBoundingClientRect();
            return box.left >= -1 && box.right <= document.documentElement.getBoundingClientRect().width + 1;
          }),
          // A side panel draws outside #admin-content, so its controls are
          // checked against the panel itself.
          panelControlsFit: [...document.querySelectorAll('.admin-side-panel__box')].every((panel) => {
            const boundary = panel.getBoundingClientRect();
            return [...panel.querySelectorAll('input, select, textarea, button')]
              .filter((control) => control.getClientRects().length > 0)
              .every((control) => {
                const box = control.getBoundingClientRect();
                return box.left >= boundary.left - 1 && box.right <= boundary.right + 1;
              });
          }),
        };
      });
      // Admin pages fill the workspace and set no maximum width
      // (docs/interface-guidelines.md, The admin surface).
      expect(Math.abs(geometry.canvasWidth - geometry.mainWidth), `${task.name} fills the workspace`).toBeLessThanOrEqual(1);
      expect(Math.abs(geometry.canvasLeft - geometry.mainLeft), `${task.name} keeps its leading grid edge`).toBeLessThanOrEqual(1);
      expect(geometry.pageWidth, `${task.name} page overflow at ${viewport.width}`).toBeLessThanOrEqual(geometry.viewportWidth + 1);
      expect(geometry.cardsFit, `${task.name} cards contain their content at ${viewport.width}`).toBe(true);
      expect(geometry.controlsFitCards, `${task.name} controls fit their cards at ${viewport.width}`).toBe(true);
      expect(geometry.timeInputsReadable, `${task.name} native time controls remain readable at ${viewport.width}`).toBe(true);
      expect(geometry.singleContentFieldUsesReadingWidth, `${task.name} single content fields use their reading width at ${viewport.width}`).toBe(true);
      expect(geometry.controlsInside, `${task.name} controls fit at ${viewport.width}`).toBe(true);
      expect(geometry.panelControlsFit, `${task.name} side panel controls fit at ${viewport.width}`).toBe(true);
      await page.screenshot({ path: path.join(evidenceDir, `${task.name}-${viewport.name}-${viewport.width}.png`), fullPage: true, animations: 'disabled' });
    }
  }
});

test('the phone menu shows the full name of a long current destination', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/admin/unpublished');
  const name = 'Unpublished changes';
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  const endTour = page.getByRole('button', { name: 'End tour', exact: true });
  if (await endTour.isVisible()) await endTour.click();

  const evidenceDir = path.resolve('test-results/admin-visual-evidence');
  await fs.mkdir(evidenceDir, { recursive: true });
  await page.screenshot({ path: path.join(evidenceDir, 'menu-destination-desktop.png'), animations: 'disabled' });

  const summary = page.locator('.admin-mobile-docket__toggle');
  const label = summary.getByText(name, { exact: true });
  const sheet = page.locator('#admin-docket');
  for (const profile of [{ width: 320 }, { width: 720, rootSize: 32 }]) {
    await setReflowProfile(page, profile);
    await expect(summary).toHaveAccessibleName(/, open menu$/);
    await expectControlFits(summary);
    const fit = await label.evaluate(async (element) => {
      await element.ownerDocument.fonts.ready;
      const bounds = element.getBoundingClientRect();
      const trigger = element.closest('button').getBoundingClientRect();
      return {
        inlineOverflow: element.scrollWidth - element.clientWidth,
        insideTrigger: bounds.top >= trigger.top && bounds.bottom <= trigger.bottom,
      };
    });
    expect(fit.inlineOverflow, `the full label fits at ${profile.width}px`).toBeLessThanOrEqual(1);
    expect(fit.insideTrigger, 'the label stays inside the trigger when it wraps').toBe(true);
    await expectNoOverlap(label, summary.locator('svg'));
    await expectPageFits(page);
    await page.screenshot({ path: path.join(evidenceDir, `menu-destination-${profile.width}.png`), animations: 'disabled' });

    await summary.press('Enter');
    await expect(summary).toHaveAccessibleName(/, close menu$/);
    const current = sheet.getByRole('link', { name, exact: true });
    await expect(current).toHaveAttribute('aria-current', 'page');
    await expectNoOverlap(summary, sheet);
    await current.press('Escape');
    await expect(summary).toHaveAccessibleName(/, open menu$/);
    await expect(summary).toBeFocused();
  }
});

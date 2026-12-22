// The Events section of an organization site's admin (#685), in the browser:
// staff add an event with the keyboard and publish it, a visitor sees it, the
// row control makes it the flagship event, and the organizer profile saves
// straight to the site. Layout shift is measured on Slow 4G with the cache off.
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, adminDb, signIn } from './helpers.mjs';

const EVIDENCE = 'test-results/admin-visual-evidence';
const ID = 'e2e-records-clinic';
const DAY = `${new Date().getUTCFullYear() + 1}-03-10`;
const doc = (path) => adminDb().doc(path);
const saved = {};

function watchShift() {
  globalThis.__shift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
}

test.describe.serial('the events admin', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test.beforeAll(async () => {
    for (const path of ['config/features', 'config/organizer']) saved[path] = (await doc(path).get()).data();
    await doc('config/features').set({ events: true }, { merge: true });
  });

  test.afterAll(async () => {
    for (const [path, data] of Object.entries(saved)) await (data ? doc(path).set(data) : doc(path).delete());
    for (const name of ['cmsEvents', 'cmsEvents_drafts']) await doc(`${name}/${ID}`).delete();
  });

  test('staff add an event with the keyboard, publish it, and make it the flagship', async ({ page, browser }) => {
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/events');
    await page.getByRole('link', { name: 'Add an event' }).first().press('Enter');
    const panel = page.getByRole('dialog', { name: 'New event' });
    await panel.getByLabel('Title', { exact: true }).fill('E2E records clinic');
    await expect(panel.getByLabel('Page address')).toHaveValue(ID);
    // Publishing needs a date, so the press goes to the date field.
    await panel.getByRole('button', { name: 'Publish', exact: true }).press('Enter');
    await expect(panel.getByRole('group', { name: 'Start' }).getByLabel('Date')).toBeFocused();
    const start = panel.getByRole('group', { name: 'Start' });
    await start.getByLabel('Date').fill(DAY);
    await start.getByLabel('Time').fill('14:00');
    await expect(panel.getByRole('group', { name: 'End' }).getByLabel('Time')).toHaveValue('15:00');
    await page.screenshot({ path: `${EVIDENCE}/events-editor-1440.png` });
    await panel.getByRole('button', { name: 'Publish', exact: true }).press('Enter');
    await expect(page).toHaveURL(new RegExp(`/admin/events/${ID}$`));
    const editor = page.getByRole('dialog', { name: 'E2E records clinic' });
    await expect(editor.getByText('Published.')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);

    const flagship = page.getByRole('button', { name: 'Flagship: E2E records clinic' });
    await flagship.press('Enter');
    await expect(page.locator('.admin-action-feedback')).toHaveText('E2E records clinic is a flagship event.');
    await expect(flagship).toHaveAttribute('aria-pressed', 'true');
    await expect(flagship).toBeFocused();

    const visitor = await browser.newPage();
    await visitor.goto('/');
    await expect(visitor.getByRole('heading', { level: 2 }).first()).toHaveText('E2E records clinic');
    await visitor.close();
  });

  test('typing goes on in the title when the description editor loads late', async ({ page }) => {
    let load;
    const typed = new Promise((resolve) => { load = resolve; });
    await page.route(/\/RichTextEditor[^/]*\.js/, async (route) => { await typed; await route.continue(); });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/events/new/event');
    const panel = page.getByRole('dialog', { name: 'New event' });
    const title = panel.getByLabel('Title', { exact: true });
    await title.click();
    await page.keyboard.type('Records ');
    load();
    await expect(panel.getByRole('textbox', { name: 'Description' })).toBeVisible();
    await page.keyboard.type('clinic');
    await expect(title).toBeFocused();
    await expect(title).toHaveValue('Records clinic');
    await expect(panel.getByLabel('Page address')).toHaveValue('records-clinic');
  });

  test('the organizer profile saves straight to the site', async ({ page }) => {
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/events');
    const heading = page.getByRole('heading', { level: 1, name: 'Events' });
    const top = async () => (await heading.boundingBox()).y;
    const edit = page.getByRole('link', { name: 'Edit organizer profile' });
    await expect(edit).toBeVisible();
    // The tour stands above the page on a first visit; a drawer hides it and keeps its room.
    const endTour = page.getByRole('button', { name: 'End tour' });
    await expect(endTour).toBeVisible();
    const withTour = await top();
    await edit.click();
    const panel = page.getByRole('dialog', { name: 'Organizer profile' });
    await expect(panel).toBeVisible();
    expect(await top()).toBe(withTour);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await endTour.click();
    const withoutTour = await top();
    await edit.click();
    await expect(panel).toBeVisible();
    expect(await top()).toBe(withoutTour);
    await panel.getByLabel('Name', { exact: true }).fill('E2E Press Club');
    await panel.getByRole('button', { name: 'Add a link' }).click();
    await expect(panel.getByLabel('Link 1 label')).toBeFocused();
    await page.keyboard.type('Newsletter');
    await panel.getByLabel('Link 1 address').fill('https://club.example.org/news');
    await panel.getByRole('button', { name: 'Save and publish' }).click();
    await expect(panel.getByText('Published. The site shows it within a minute.')).toBeVisible();
    await page.screenshot({ path: `${EVIDENCE}/events-profile-1440.png` });
    expect((await doc('config/organizer').get()).data()).toMatchObject({ name: 'E2E Press Club', links: [{ label: 'Newsletter', url: 'https://club.example.org/news' }] });
  });

  for (const [width, height] of [[390, 844], [1440, 900]]) {
    test(`the list loads with no layout shift at ${width} pixels`, async ({ page }) => {
      test.slow();
      await page.setViewportSize({ width, height });
      await signIn(page, ADMIN_EMAIL);
      await page.addInitScript(watchShift);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
      });
      await page.goto('/admin/events', { timeout: 90_000 });
      await expect(page.getByRole('button', { name: 'Flagship: E2E records clinic' })).toBeVisible({ timeout: 90_000 });
      expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
      const shift = await page.evaluate(() => globalThis.__shift);
      console.log(`events list layout shift at ${width}: ${shift.toFixed(4)}`);
      expect(shift).toBeLessThan(0.005);
      const endTour = page.getByRole('button', { name: 'End tour' });
      if (await endTour.isVisible()) await endTour.click();
      await page.screenshot({ path: `${EVIDENCE}/events-list-${width}.png` });
      await page.getByRole('button', { name: 'E2E records clinic' }).and(page.locator(':not([aria-pressed])')).first().click();
      await expect(page.getByLabel('Title', { exact: true })).toBeVisible({ timeout: 90_000 });
      await page.screenshot({ path: `${EVIDENCE}/events-edit-${width}.png` });
    });
  }
});

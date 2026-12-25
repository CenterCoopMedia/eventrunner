/* global window, document */
// A site notice lies over the end of the window (#2431): it moves nothing,
// and it covers neither the page's last line nor Back to top.
import { test, expect } from './fixtures.mjs';
import { adminIdToken, callFunction } from './helpers.mjs';

test.use({ bundled: true, viewport: { width: 390, height: 844 } });

const message = `The afternoon sessions moved to the second floor ${Date.now()}`;
let id;

test.beforeAll(async () => {
  const announcement = {
    message, level: 'urgent', link: null,
    startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2099-01-01T00:00:00.000Z',
  };
  const saved = await callFunction('saveAnnouncement', { announcement }, await adminIdToken());
  expect(saved.status).toBe(200);
  id = saved.body.id;
});

test.afterAll(async () => {
  if (id) await callFunction('deleteAnnouncement', { id }, await adminIdToken());
});

test('a site notice keeps clear of Back to top and the footer', async ({ page }) => {
  await page.goto('/schedule');
  const notices = page.locator('.window-notices');
  await expect(notices).toContainText(message);
  const top = async (locator) => (await locator.boundingBox()).y;
  const end = async (locator) => { const box = await locator.boundingBox(); return box.y + box.height; };

  await page.evaluate(() => window.scrollTo(0, window.innerHeight * 1.5));
  const backToTop = page.locator('.fixed.bottom-md').filter({ hasText: 'Back to top' });
  await expect(backToTop).toBeVisible();
  expect(await end(backToTop)).toBeLessThanOrEqual(await top(notices));

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(async () => await end(page.locator('footer').last()) - await top(notices)).toBeLessThanOrEqual(1);

  // An urgent notice fills its band, and the focus ring shows on it.
  const urgent = notices.locator('.notice-bar').filter({ hasText: message });
  const dismiss = urgent.getByRole('button');
  await dismiss.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(dismiss).toBeFocused();
  const [band, ring, words, ground] = await dismiss.evaluate((button) => {
    const style = (node) => window.getComputedStyle(node);
    return [style(button.closest('.notice-bar')).backgroundColor, style(button).outlineColor, style(button).color, style(document.body).backgroundColor];
  });
  expect(band).not.toBe(ground);
  expect(ring).toBe(ground);
  expect(words).toBe(ground);
  await dismiss.click();
  await expect(notices.filter({ hasText: message })).toHaveCount(0);
  await expect(page.locator('#main-content')).toBeFocused();
});

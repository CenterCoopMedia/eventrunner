// The sign-in page when the emailed code is slow to be sent (#2606): the
// code step is taller than the email step, and nothing under it may move.
/* global window, document, requestAnimationFrame */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminDb, clearSignInRateLimits } from './helpers.mjs';

// The built app, so the slow connection counts for the reader's requests and not for each source file.
test.use({ bundled: true });

const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const SEND = { en: 'Email me a code', es: 'Enviarme un código por correo' };

let savedEvent;
test.beforeAll(async () => {
  const event = adminDb().doc('config/event');
  savedEvent = (await event.get()).data();
  await event.set({ contentLanguages: { default: 'en', available: ['en', 'es'] } }, { merge: true });
});
test.afterAll(async () => { await adminDb().doc('config/event').set(savedEvent); });

// Google sign-in adds a button and a line above the form.
for (const width of [390, 1440]) for (const [language, google] of [['en', false], ['es', false], ['es', true]]) {
  const name = `${width}-${language}${google ? '-google' : ''}`;
  test(`the code step moves nothing under it: ${name}`, async ({ page }) => {
    test.setTimeout(120_000);
    await adminDb().doc('config/event').set({ auth: { googleProviderEnabled: google } }, { merge: true });
    await clearSignInRateLimits();
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(() => {
      window.shifts = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 80)) });
      }).observe({ type: 'layout-shift', buffered: true });
    });
    // Chrome DevTools "Slow 4G".
    const network = await page.context().newCDPSession(page);
    await network.send('Network.enable');
    await network.send('Network.emulateNetworkConditions', { offline: false, latency: 562.5, downloadThroughput: 180_000, uploadThroughput: 84_375 });
    await page.goto(`/signin?lang=${language}`);
    const send = page.getByRole('button', { name: SEND[language], exact: true });
    await expect(send).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Continuar con Google' })).toHaveCount(google ? 1 : 0);
    await page.locator('#signin-email').fill(`slow-${name}-${Date.now()}@example.test`);
    await page.evaluate(() => document.fonts.ready);
    // From the top of the panel, so a late line in the header does not count.
    const places = () => page.evaluate(() => {
      const panel = document.querySelector('form').parentElement.getBoundingClientRect();
      return { footer: Math.round(document.querySelector('footer').getBoundingClientRect().top - panel.top), panel: Math.round(panel.height) };
    });
    const before = await places();
    await fs.mkdir(EVIDENCE, { recursive: true });
    await page.screenshot({ path: path.join(EVIDENCE, `sign-in-email-${name}.png`) });
    await page.evaluate(() => { window.shifts = []; });
    const pressed = Date.now();
    await send.click();
    await expect(page.locator('#signin-code')).toBeFocused({ timeout: 30_000 });
    const waited = Date.now() - pressed;
    // Two frames, so the move of the last one is recorded.
    await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
    const after = await places();
    const shifts = await page.evaluate(() => window.shifts);
    const moved = shifts.reduce((sum, { value }) => sum + value, 0);
    await page.screenshot({ path: path.join(EVIDENCE, `sign-in-code-${name}.png`) });
    await fs.writeFile(path.join(EVIDENCE, `sign-in-${name}.txt`), JSON.stringify({ waited, before, after, moved }));
    // A browser counts no movement in the half second after a press.
    expect(waited).toBeGreaterThan(500);
    expect(moved, JSON.stringify(shifts)).toBeLessThan(0.005);
    expect(after.footer).toBe(before.footer);
  });
}

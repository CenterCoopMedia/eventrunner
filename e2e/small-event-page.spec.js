// One small event's page (#682): the reader's own time, the calendar choices
// and the share control, by keyboard and on a phone. Layout shift is measured
// on Slow 4G with the cache off. The event and the features are restored.
import { test, expect } from './fixtures.mjs';
import { adminDb } from './helpers.mjs';

// The built bundle, as visitors get it. This reader is in Los Angeles.
test.use({ bundled: true, timezoneId: 'America/Los_Angeles' });

const ID = 'e2e-event-page';
const doc = (path) => adminDb().doc(path);
let savedFeatures;

test.beforeAll(async () => {
  savedFeatures = (await doc('config/features').get()).data();
  await doc('config/features').set({ events: true }, { merge: true });
  await doc(`cmsEvents/${ID}`).set({
    title: 'Budget clinic', subtitle: 'Bring a page of your own budget.', image: null, alt: null,
    startsAt: '2030-01-17T19:00:00.000Z', endsAt: '2030-01-17T20:30:00.000Z', timezone: 'America/New_York',
    format: 'hybrid', venueName: 'Library Hall', venueAddress: '1 Example Street\nExampletown', eventType: 'Workshop',
    description: '<p>We read a city budget together and find the numbers that changed.</p>',
    people: [], cancelled: false, linkUrl: null, flagship: false, color: null, visible: true,
  });
});

test.afterAll(async () => {
  await (savedFeatures ? doc('config/features').set(savedFeatures) : doc('config/features').delete());
  await doc(`cmsEvents/${ID}`).delete();
});

for (const [width, height] of [[390, 844], [1440, 900]]) {
  test(`the event page has the reader's time, calendars and a share link at ${width} pixels`, async ({ page }) => {
    // The dev server sends every module by itself, about 80 s of loading on Slow 4G.
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => {
      globalThis.__shift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
      }).observe({ type: 'layout-shift', buffered: true });
      // Without a native share sheet, on every platform, the control copies.
      Object.defineProperty(navigator, 'share', { value: undefined });
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
    });
    await page.goto(`/events/${ID}`, { timeout: 150_000 });
    await expect(page.getByText(/2:00\s–\s3:30\sPM EST/)).toBeVisible({ timeout: 150_000 });
    await expect(page.getByText(/Your time: Thursday, 11:00\sAM\s–\s12:30\sPM PST/)).toBeVisible();
    // Late fonts get time to land. The page never goes idle: it listens for changes.
    await page.waitForTimeout(4000);
    const shift = await page.evaluate(() => globalThis.__shift);
    console.log(`small event page layout shift at ${width}: ${shift.toFixed(4)}`);
    expect(shift).toBeLessThan(0.005);
    const evidence = (name) => page.screenshot({ path: `test-results/admin-visual-evidence/small-event-${name}-${width}.png`, fullPage: true });
    await evidence('closed');

    const calendar = page.getByRole('button', { name: 'Add to calendar' });
    await calendar.focus();
    await page.keyboard.press('Enter');
    await expect(calendar).toHaveAttribute('aria-expanded', 'true');
    await evidence('open');
    expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
    await page.keyboard.press('Tab');
    const file = page.getByRole('button', { name: 'Calendar file (.ics)' });
    await expect(file).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: /Google Calendar/ })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: /Outlook/ })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(calendar).toBeFocused();
    await expect(file).toHaveCount(0);
    await page.keyboard.press('Enter');
    const saved = page.waitForEvent('download');
    await file.press('Enter');
    expect((await saved).suggestedFilename()).toBe('budget-clinic.ics');
    await expect(calendar).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Copy event link' })).toBeFocused();
  });
}

// Layout shift on the communication pages when a Preview is refused at
// its fields (issues #2001 and #2012) or an audience is empty (issue #2009), on Slow 4G with the cache off, at desktop and
// phone width. The page load is scored without recent input; the field
// messages appear after a press, which the browser scores as input.
import { editAsAgent, test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, signIn } from './helpers.mjs';

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

function watchShift() {
  globalThis.__shift = { load: 0, input: 0 };
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.hadRecentInput) globalThis.__shift.input += entry.value;
      else globalThis.__shift.load += entry.value;
    }
  }).observe({ type: 'layout-shift', buffered: true });
}

async function slowNetwork(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  // Chrome DevTools "Slow 4G".
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
  });
}

const shift = (page) => page.evaluate(() => globalThis.__shift);
const shown = (value) => Number(value.toFixed(2));
// The app shell loads for most of a minute on Slow 4G with the cache off.
const SLOW_LOAD = { timeout: 90_000 };

for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
  test(`an empty announcement preview names its fields without moving the page at ${name} width`, async ({ page, context }) => {
    await editAsAgent(context);
    test.setTimeout(200_000);
    await page.setViewportSize(viewport);
    await signIn(page, ADMIN_EMAIL);
    await page.addInitScript(watchShift);
    await slowNetwork(context, page);
    await page.goto('/admin/announcements');
    await page.getByRole('tab', { name: 'Email', exact: true }).click();
    const subject = page.getByLabel('Subject', { exact: true });
    await expect(subject).toBeVisible(SLOW_LOAD);
    const loaded = await shift(page);
    console.log(`announcement email ${name} load CLS ${loaded.load.toFixed(4)}`);
    expect(shown(loaded.load)).toBe(0);

    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    // The linked summary takes the focus and names the fields (issue 2616).
    await expect(page.getByRole('alert').filter({ hasText: 'before previewing' })).toBeFocused();
    await expect(subject).toHaveAttribute('aria-invalid', 'true');
    const after = await shift(page);
    console.log(`announcement email ${name} CLS after Preview: load ${after.load.toFixed(4)}, input ${after.input.toFixed(4)}`);
    expect(shown(after.load)).toBe(0);
  });

  test(`the scheduled reminders page loads and previews without moving the page at ${name} width`, async ({ page, context }) => {
    await editAsAgent(context);
    test.setTimeout(200_000);
    await page.setViewportSize(viewport);
    await signIn(page, ADMIN_EMAIL);
    await page.addInitScript(watchShift);
    await slowNetwork(context, page);
    await page.goto('/admin/reminders/scheduled');
    const speakers = page.locator('section.admin-panel').filter({ has: page.getByRole('heading', { level: 2, name: 'Speakers' }) });
    const preview = speakers.getByRole('button', { name: 'Preview', exact: true });
    await expect(preview).toBeVisible(SLOW_LOAD);
    await expect(page.getByRole('heading', { level: 2, name: 'Attendees' })).toBeVisible(SLOW_LOAD);
    const loaded = await shift(page);
    console.log(`scheduled reminders ${name} load CLS ${loaded.load.toFixed(4)}`);
    expect(shown(loaded.load)).toBe(0);

    // Another spec may have set a due date; either answer is read-only.
    await preview.click();
    await expect(speakers.getByText('Set a due date to preview the reminders.')
      .or(speakers.getByRole('heading', { name: /-day reminder$/ }).first())).toBeVisible(SLOW_LOAD);
    const after = await shift(page);
    console.log(`scheduled reminders ${name} CLS after Preview: load ${after.load.toFixed(4)}, input ${after.input.toFixed(4)}`);
    expect(shown(after.load)).toBe(0);
  });

  test(`the speaker reminder list loads and changes its filter without moving the page at ${name} width`, async ({ page, context }) => {
    await editAsAgent(context);
    test.setTimeout(200_000);
    await page.setViewportSize(viewport);
    await signIn(page, ADMIN_EMAIL);
    await page.addInitScript(watchShift);
    await slowNetwork(context, page);
    await page.goto('/admin/speakers/reminders/send');
    const preview = page.getByRole('button', { name: 'Preview reminders', exact: true });
    await expect(preview).toBeVisible(SLOW_LOAD);
    const loaded = await shift(page);
    console.log(`speaker reminders ${name} load CLS ${loaded.load.toFixed(4)}`);
    expect(shown(loaded.load)).toBe(0);

    // Whatever speakers the emulator holds, one of the two filters shows the list and the other may be empty.
    await page.getByLabel('Show', { exact: true }).selectOption('materialsPending');
    await page.getByLabel('Show', { exact: true }).selectOption('all');
    await expect(preview).toBeVisible();
    const after = await shift(page);
    console.log(`speaker reminders ${name} CLS after the filter changes: load ${after.load.toFixed(4)}, input ${after.input.toFixed(4)}`);
    expect(shown(after.load)).toBe(0);
  });
}

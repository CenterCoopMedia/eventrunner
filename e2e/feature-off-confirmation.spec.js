// The confirmation before a switch turns a feature off: layout shift on
// Slow 4G with the cache off, on load and after the switch is pressed, at
// desktop and phone width. The admin has one (light) palette and does not
// follow the system color scheme, so there is no dark run. Each run closes the dialog with
// Go back, so no feature changes for other specs. The public schedule is on
// in every new site (init-event), and no spec turns it off.
import { editAsAgent, test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, signIn } from './helpers.mjs';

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
const SLOW_LOAD = { timeout: 90_000 };
const EVIDENCE = 'test-results/admin-visual-evidence';

for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
  test(`turning a feature off asks first without moving the page at ${name} width`, async ({ page, context }) => {
    await editAsAgent(context);
    test.setTimeout(200_000);
    await page.setViewportSize(viewport);
    await signIn(page, ADMIN_EMAIL);
    await page.addInitScript(watchShift);
    await slowNetwork(context, page);
    await page.goto('/admin/features');
    const schedule = page.getByRole('switch', { name: 'Public schedule', exact: true });
    await expect(schedule).toBeChecked(SLOW_LOAD);
    const loaded = await shift(page);
    console.log(`features ${name} load CLS ${loaded.load.toFixed(4)}`);
    expect(shown(loaded.load)).toBe(0);

    await schedule.setChecked(false);
    await page.getByRole('region', { name: 'Unsaved changes' }).getByRole('button', { name: 'Save changes' }).click();
    const dialog = page.getByRole('dialog', { name: 'Turn off Public schedule?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Public schedule turns off for everyone on the event site as soon as you confirm.')).toBeVisible();
    const after = await shift(page);
    console.log(`features ${name} CLS after the dialog opens: load ${after.load.toFixed(4)}, input ${after.input.toFixed(4)}`);
    expect(shown(after.load)).toBe(0);
    await page.screenshot({ path: `${EVIDENCE}/feature-off-confirmation-${name}.png`, animations: 'disabled' });

    await dialog.getByRole('button', { name: 'Go back' }).click();
    await expect(dialog).toBeHidden();
    expect((await adminDb().doc('config/features').get()).data().schedule).toBe(true);
  });
}

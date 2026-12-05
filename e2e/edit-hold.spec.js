// One editor at a time (#1708) on the real surface, with two signed-in
// browsers. The seeded operator (no display name, so "Another organizer")
// opens a seeded update and holds it. A staff member with a made-up display
// name opens the same update and reads it, its fields disabled, and the hold
// line does not move the page (layout shift 0 on a slow network with no
// cache, at desktop and phone width). The staff member asks; the operator
// gives it, keeping the words they typed on screen unsaved. The operator
// asks back, the staff member keeps editing, and the operator takes it over
// now. Closing the editor ends the hold.
//
// config/bootstrap is restored when the file is done.
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

const STAFF_EMAIL = 'e2e-hold-staff@example.test';
const STAFF_NAME = 'Quinn Ash';
const NO_NAME = 'Another organizer';
const EDITING = 'You are editing this. Anyone else who opens it can only read it.';

// Layout shift since the page started: without recent input (load) and with it.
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
// The target is 0.00 at the two places a layout-shift score is read to.
const shown = (value) => Number(value.toFixed(2));
const line = (page, text) => page.locator('.admin-edit-hold').filter({ hasText: text });
// The app shell loads for most of a minute on Slow 4G with the cache off.
const SLOW_LOAD = { timeout: 90_000 };

test.describe.serial('one editor at a time', () => {
  let seededBootstrap;
  let updatePath;
  let holdRef;
  let operator;
  let staff;

  test.beforeAll(async ({ browser }) => {
    const config = adminDb().collection('config');
    seededBootstrap = (await config.doc('bootstrap').get()).data();
    await config.doc('bootstrap').set({
      ...seededBootstrap,
      staffEmails: [...(seededBootstrap.staffEmails ?? []), STAFF_EMAIL],
    });
    // An account only this file uses, so the name changes no other spec.
    await adminAuth().updateUser(await ensureUser(STAFF_EMAIL), { displayName: STAFF_NAME });
    const updates = await adminDb().collection('cmsUpdates').limit(1).get();
    const updateId = updates.docs[0].id;
    updatePath = `/admin/updates/${encodeURIComponent(updateId)}`;
    holdRef = adminDb().collection('edit_holds').doc(`cmsUpdates__${updateId}`);
    // An earlier spec's browser closed before its release could land.
    await holdRef.delete();

    operator = await browser.newContext();
    staff = await browser.newContext();
    await signIn(await operator.newPage(), ADMIN_EMAIL);
    await signIn(await staff.newPage(), STAFF_EMAIL);
  });

  test.afterAll(async () => {
    if (seededBootstrap) await adminDb().collection('config').doc('bootstrap').set(seededBootstrap);
    await holdRef?.delete();
    await operator?.close();
    await staff?.close();
  });

  test('a reader asks, the holder gives it or keeps it, and a reader who asked can take it over now', async () => {
    test.setTimeout(240_000);
    const first = operator.pages()[0];
    await first.goto(updatePath);
    await expect(line(first, EDITING)).toBeVisible();
    const firstTitle = first.getByRole('textbox', { name: 'Title' });
    await firstTitle.fill('Words the operator has not saved');

    const second = staff.pages()[0];
    await second.setViewportSize({ width: 1280, height: 800 });
    await second.addInitScript(watchShift);
    await slowNetwork(staff, second);
    await second.goto(updatePath);
    await expect(second.getByRole('status').filter({ hasText: `${NO_NAME} has been editing this since` })).toBeVisible(SLOW_LOAD);
    const secondTitle = second.getByRole('textbox', { name: 'Title' });
    await expect(secondTitle).toBeDisabled();
    await expect(second.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    const loaded = await shift(second);
    console.log(`edit hold desktop load CLS ${loaded.load.toFixed(4)}`);
    expect(shown(loaded.load)).toBe(0);

    // Ask, and the holder gives it.
    await second.getByRole('button', { name: 'Ask to edit' }).click();
    await expect(line(second, `Waiting for ${NO_NAME} to answer.`)).toBeVisible();
    await expect(second.getByRole('button', { name: 'Take over now' })).toBeVisible();
    await expect(first.getByRole('alert').filter({ hasText: `${STAFF_NAME} wants to edit this.` })).toBeVisible();
    await first.getByRole('button', { name: `Give it to ${STAFF_NAME}` }).click();
    await expect(line(second, EDITING)).toBeVisible();
    await expect(secondTitle).toBeEnabled();
    await expect(first.getByRole('alert')).toContainText(`You gave this to ${STAFF_NAME}. Your changes are not saved; copy any you need.`);
    await expect(firstTitle).toHaveValue('Words the operator has not saved');
    await expect(first.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    expect((await holdRef.get()).data()).toMatchObject({ name: STAFF_NAME, handedOver: true });

    // Ask back; the new holder keeps it; take it over now.
    await first.getByRole('button', { name: 'Ask to edit' }).click();
    await expect(second.getByRole('alert').filter({ hasText: `${NO_NAME} wants to edit this.` })).toBeVisible();
    await second.getByRole('button', { name: 'Keep editing' }).click();
    await expect(line(first, `${STAFF_NAME} is still editing this.`)).toBeVisible();
    await first.getByRole('button', { name: 'Take over now' }).click();
    await expect(line(first, EDITING)).toBeVisible();
    await expect(second.getByRole('alert')).toContainText(`${NO_NAME} took over editing at`);
    const taken = (await holdRef.get()).data();
    expect(taken).toMatchObject({ takenFromName: STAFF_NAME });
    expect(taken).not.toHaveProperty('name');

    const after = await shift(second);
    console.log(`edit hold desktop CLS after the clicks: load ${after.load.toFixed(4)}, input ${after.input.toFixed(4)}`);
    expect(shown(after.load + after.input)).toBe(0);

    await first.getByRole('button', { name: 'Close' }).click();
    await first.getByRole('button', { name: 'Discard changes' }).click();
    await expect.poll(async () => (await holdRef.get()).exists).toBe(false);
  });

  test('the hold line keeps its place at phone width on a slow network', async () => {
    test.setTimeout(180_000);
    const phone = await staff.newPage();
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.addInitScript(watchShift);
    await slowNetwork(staff, phone);
    await phone.goto(updatePath);
    await expect(line(phone, EDITING)).toBeVisible(SLOW_LOAD);
    const loaded = await shift(phone);
    console.log(`edit hold phone load CLS ${loaded.load.toFixed(4)}`);
    expect(shown(loaded.load)).toBe(0);
    await phone.getByRole('button', { name: 'Close' }).click();
    await expect.poll(async () => (await holdRef.get()).exists).toBe(false);
  });
});

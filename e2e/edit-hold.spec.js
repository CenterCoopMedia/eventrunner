// One editor at a time (#1708, #1902) on the real surface, with two
// signed-in browsers. The seeded operator has no display name, so the hold
// bar names them by their account. They open a seeded update and hold it. A
// staff member with a made-up display name opens the same update and reads
// it: the bar says who has it, its fields are disabled, a press on one moves
// focus to the bar, and the page does not move (layout shift 0 on a slow
// network with no cache). The staff member asks; the operator gives it,
// keeping the words they typed on screen unsaved, then takes it back after
// the confirmation. A hold left by a browser that closed without letting go
// is taken over in one step at phone width. On a full page, the holder is
// asked and keeps the record, and the reader takes it over. An ask for a
// record held in a hidden part of the page shows in the admin shell (#1910).
// Closing the editor ends the hold.
//
// config/bootstrap is restored when the file is done.
import { editAsAgent, test, expect } from './fixtures.mjs';
import { Timestamp } from 'firebase-admin/firestore';
import { ADMIN_EMAIL, adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

const STAFF_EMAIL = 'e2e-hold-staff@example.test';
const STAFF_NAME = 'Quinn Ash';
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
const bar = (page) => page.locator('.admin-hold-bar');
// The app shell loads for most of a minute on Slow 4G with the cache off.
const SLOW_LOAD = { timeout: 90_000 };

// The bar's words and buttons are whole and on screen.
async function expectUnclipped(page) {
  // Measured where the bar comes to rest, after it and the panel around it slide in.
  await page.evaluate(() => Promise.allSettled(globalThis.document.getAnimations()
    .filter((animation) => animation.effect.getComputedTiming().endTime !== Infinity).map((animation) => animation.finished)));
  const box = await bar(page).evaluate((element) => {
    const text = element.querySelector('.admin-hold-bar__text');
    const rect = element.getBoundingClientRect();
    return {
      textFits: text.scrollHeight <= text.clientHeight + 1 && text.scrollWidth <= text.clientWidth + 1,
      inView: rect.top >= 0 && rect.left >= 0 && rect.bottom <= globalThis.innerHeight + 1 && rect.right <= globalThis.innerWidth + 1,
      buttonsInside: [...element.querySelectorAll('button')].every((button) => {
        const b = button.getBoundingClientRect();
        return b.left >= rect.left - 1 && b.right <= rect.right + 1 && b.top >= rect.top - 1 && b.bottom <= rect.bottom + 1;
      }),
    };
  });
  expect(box).toEqual({ textFits: true, inView: true, buttonsInside: true });
}

// The holds the hidden-ask test opens. A page that closes may not release
// its hold before the next spec edits the home page, so they go by hand.
async function clearBrandingHolds() {
  const holds = adminDb().collection('edit_holds');
  await Promise.all(['cmsContent__hero', 'config__theme', 'cmsPages__home'].map((id) => holds.doc(id).delete()));
}

test.describe.serial('one editor at a time', () => {
  let seededBootstrap;
  let updatePath;
  let holdRef;
  let operator;
  let staff;
  let operatorUid;
  let staffUid;

  test.beforeAll(async ({ browser }) => {
    const config = adminDb().collection('config');
    seededBootstrap = (await config.doc('bootstrap').get()).data();
    await config.doc('bootstrap').set({
      ...seededBootstrap,
      staffEmails: [...(seededBootstrap.staffEmails ?? []), STAFF_EMAIL],
    });
    // An account only this file uses, so the name changes no other spec.
    staffUid = await ensureUser(STAFF_EMAIL);
    await adminAuth().updateUser(staffUid, { displayName: STAFF_NAME });
    operatorUid = await ensureUser(ADMIN_EMAIL);
    const updates = await adminDb().collection('cmsUpdates').limit(1).get();
    const updateId = updates.docs[0].id;
    updatePath = `/admin/updates/${encodeURIComponent(updateId)}`;
    holdRef = adminDb().collection('edit_holds').doc(`cmsUpdates__${updateId}`);
    // An earlier spec's browser closed before its release could land.
    await holdRef.delete();

    operator = await browser.newContext();
    staff = await browser.newContext();
    await editAsAgent(operator);
    await editAsAgent(staff);
    await signIn(await operator.newPage(), ADMIN_EMAIL);
    await signIn(await staff.newPage(), STAFF_EMAIL);
  });

  test.afterAll(async () => {
    if (seededBootstrap) await adminDb().collection('config').doc('bootstrap').set(seededBootstrap);
    await holdRef?.delete();
    await clearBrandingHolds();
    await operator?.close();
    await staff?.close();
  });

  test('a reader sees who has it, a press says why, and the record moves by ask, give and take over', async () => {
    test.setTimeout(240_000);
    const first = operator.pages()[0];
    await first.goto(updatePath);
    await expect(line(first, EDITING)).toBeVisible();
    const firstTitle = first.getByRole('textbox', { name: 'Title' });
    await firstTitle.fill('Words the operator has not saved');

    const second = staff.pages()[0];
    await second.setViewportSize({ width: 1440, height: 900 });
    await second.addInitScript(watchShift);
    await slowNetwork(staff, second);
    await second.goto(updatePath);
    // No display name: the account's address, as the admin's people records show it.
    await expect(second.getByRole('region', { name: `${ADMIN_EMAIL} is editing this.` })).toBeVisible(SLOW_LOAD);
    await expect(bar(second).getByRole('status')).toContainText('You can read it but not change it. They have had it open since');
    await expect(line(second, `Read only. ${ADMIN_EMAIL} is editing this.`)).toBeVisible();
    const secondTitle = second.getByRole('textbox', { name: 'Title' });
    await expect(secondTitle).toBeDisabled();
    await expectUnclipped(second);
    const loaded = await shift(second);
    console.log(`edit hold desktop load CLS ${loaded.load.toFixed(4)}`);
    expect(shown(loaded.load)).toBe(0);

    // A press on a disabled field brings focus to the reason.
    const box = await secondTitle.boundingBox();
    await second.mouse.click(box.x + 20, box.y + box.height / 2);
    await expect(bar(second).getByRole('status')).toBeFocused();
    await expect(bar(second)).toHaveAttribute('data-nudge', '1');

    // Ask, and the holder gives it.
    await second.getByRole('button', { name: 'Ask to edit' }).click();
    await expect(bar(second).getByRole('status')).toContainText(`You asked to edit. Waiting for ${ADMIN_EMAIL} to answer.`);
    await expect(first.getByRole('alert').filter({ hasText: `${STAFF_NAME} wants to edit this.` })).toBeVisible();
    await first.getByRole('button', { name: `Give it to ${STAFF_NAME}` }).click();
    await expect(line(second, EDITING)).toBeVisible();
    await expect(secondTitle).toBeEnabled();
    await expect(first.getByRole('alert')).toContainText(`You gave this to ${STAFF_NAME}. Your changes here are not saved. Copy anything you need.`);
    await expect(firstTitle).toHaveValue('Words the operator has not saved');
    await expect(first.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    expect((await holdRef.get()).data()).toMatchObject({ name: STAFF_NAME, handedOver: true });

    // Take it back in one step, after the confirmation.
    await first.getByRole('button', { name: 'Take over', exact: true }).click();
    await expect(bar(first).getByRole('status')).toHaveText(
      `Take over from ${STAFF_NAME}? ${STAFF_NAME}’s editor stops saving at once. Anything they typed and did not save stays on their screen for them to copy.`,
    );
    await first.getByRole('button', { name: 'Take over', exact: true }).click();
    await expect(line(first, EDITING)).toBeVisible();
    await expect(second.getByRole('alert')).toContainText(`${ADMIN_EMAIL} took over editing at`);
    const taken = (await holdRef.get()).data();
    expect(taken).toMatchObject({ uid: operatorUid, takenFromName: STAFF_NAME });
    expect(taken).not.toHaveProperty('name');
    await expectUnclipped(second);

    const after = await shift(second);
    console.log(`edit hold desktop CLS after the clicks: load ${after.load.toFixed(4)}, input ${after.input.toFixed(4)}`);
    expect(shown(after.load + after.input)).toBe(0);

    await second.getByRole('button', { name: 'Close', exact: true }).first().click();
    await first.getByRole('button', { name: 'Close' }).click();
    await first.getByRole('button', { name: 'Discard changes' }).click();
    await expect.poll(async () => (await holdRef.get()).exists).toBe(false);
  });

  test('a hold left by a browser that closed is taken over in one step at phone width, and nothing moves', async () => {
    test.setTimeout(180_000);
    // The operator's browser closed on Dec. 10 without letting go.
    await holdRef.set({ uid: operatorUid, tab: 'closed-tab', instance: 'closed-editor', since: Timestamp.fromDate(new Date('2026-12-10T21:49:00-05:00')) });
    const phone = await staff.newPage();
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.addInitScript(watchShift);
    await slowNetwork(staff, phone);
    await phone.goto(updatePath);
    await expect(phone.getByRole('region', { name: `${ADMIN_EMAIL} is editing this.` })).toBeVisible(SLOW_LOAD);
    // In the browser's own time zone, as the bar shows it.
    const since = await phone.evaluate(() => new Date('2026-12-10T21:49:00-05:00').toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
    await expect(bar(phone).getByRole('status')).toContainText(`They have had it open since ${since}.`);
    await expectUnclipped(phone);
    const loaded = await shift(phone);
    console.log(`edit hold phone load CLS ${loaded.load.toFixed(4)}`);
    expect(shown(loaded.load)).toBe(0);

    await phone.getByRole('button', { name: 'Take over', exact: true }).click();
    await expectUnclipped(phone);
    await phone.getByRole('button', { name: 'Take over', exact: true }).click();
    await expect(line(phone, EDITING)).toBeVisible();
    await expect(line(phone, EDITING).locator('p')).toBeFocused();
    expect((await holdRef.get()).data()).toMatchObject({ uid: staffUid, takenFromUid: operatorUid });

    await phone.getByRole('button', { name: 'Close' }).click();
    await expect.poll(async () => (await holdRef.get()).exists).toBe(false);
  });

  test('a hold whose browser is gone passes on by itself, goes back if that tab returns, and an open tab keeps its own (issue 2582)', async () => {
    test.setTimeout(240_000);
    // An open tab answers the check.
    await holdRef.delete();
    const first = await operator.newPage();
    await first.goto(updatePath);
    await expect(line(first, EDITING)).toBeVisible(SLOW_LOAD);
    let checks = 0;
    const stop = holdRef.onSnapshot((snapshot) => { if (snapshot.data()?.check) checks += 1; });
    const phone = await staff.newPage();
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.goto(updatePath);
    await expect(phone.getByRole('region', { name: `${ADMIN_EMAIL} is editing this.` })).toBeVisible(SLOW_LOAD);
    await expect.poll(() => checks, SLOW_LOAD).toBe(1);
    await expect.poll(async () => 'check' in (await holdRef.get()).data()).toBe(false);
    stop();
    await expect(line(first, EDITING)).toBeVisible();
    await phone.goto('/admin');

    // The operator's tab loses its connection, so it cannot answer.
    await operator.setOffline(true);
    await phone.addInitScript(watchShift);
    await phone.goto(updatePath);
    await expect(phone.getByRole('region', { name: `${ADMIN_EMAIL} is editing this.` })).toContainText('Checking if they are still here', SLOW_LOAD);
    await expectUnclipped(phone);
    await expect(phone.getByRole('textbox', { name: 'Title' })).toBeDisabled();
    await expect(line(phone, EDITING)).toBeVisible({ timeout: 40_000 });
    expect((await holdRef.get()).data()).toMatchObject({ uid: staffUid, takenFromUid: operatorUid, unanswered: true });
    const passed = await shift(phone);
    console.log(`edit hold phone CLS from load to a passed hold ${passed.load.toFixed(4)}`);
    expect(shown(passed.load)).toBe(0);

    // It returns before the staff member changed anything, and has the record again.
    await operator.setOffline(false);
    await expect.poll(async () => (await holdRef.get()).data().uid, SLOW_LOAD).toBe(operatorUid);
    await expect(line(first, EDITING)).toBeVisible();
    await expect(phone.getByRole('region', { name: `${ADMIN_EMAIL} is editing this.` })).toBeVisible();
    await first.close();
    await phone.close();
    await holdRef.delete();
  });

  test('on a full page, the bar floats clear of the page, and the holder keeps the record when asked', async () => {
    test.setTimeout(180_000);
    const settingsHold = adminDb().collection('edit_holds').doc('config__event');
    await settingsHold.delete();
    const first = await operator.newPage();
    await first.goto('/admin/settings');
    await expect(line(first, EDITING)).toBeVisible(SLOW_LOAD);
    const second = await staff.newPage();
    await second.setViewportSize({ width: 1440, height: 900 });
    await second.goto('/admin/settings');
    await expect(second.getByRole('region', { name: `${ADMIN_EMAIL} is editing this.` })).toBeVisible(SLOW_LOAD);
    await expectUnclipped(second);

    // A click lands only on a bar that nothing covers.
    await second.getByRole('button', { name: 'Ask to edit' }).click();
    await expect(first.getByRole('alert').filter({ hasText: `${STAFF_NAME} wants to edit this.` })).toBeVisible();
    await first.getByRole('button', { name: 'Keep editing' }).click();
    await expect(bar(second).getByRole('status')).toContainText(`${ADMIN_EMAIL} is still editing.`);
    expect((await settingsHold.get()).data()).toMatchObject({ uid: operatorUid, answer: 'keep' });

    await second.getByRole('button', { name: 'Take over', exact: true }).click();
    await second.getByRole('button', { name: 'Take over', exact: true }).click();
    await expect(line(second, EDITING)).toBeVisible();
    await expect(first.getByRole('alert')).toContainText(`${STAFF_NAME} took over editing at`);
    await first.close();
    await second.close();
    await settingsHold.delete();
  });

  test('the holder of a record in a hidden part of the page sees an ask for it, at phone and desktop width', async () => {
    test.setTimeout(240_000);
    const heroHold = adminDb().collection('edit_holds').doc('cmsContent__hero');
    await clearBrandingHolds();
    // The operator holds the home page image from Branding, then turns to another task.
    const first = await operator.newPage();
    await first.setViewportSize({ width: 390, height: 844 });
    await first.goto('/admin/branding');
    await expect.poll(async () => (await heroHold.get()).data()?.uid, SLOW_LOAD).toBe(operatorUid);
    await first.getByRole('button', { name: 'Page style', exact: true }).click();
    const request = first.getByRole('region', { name: 'Edit request' });

    const second = await staff.newPage();
    // With no image yet, the image editor sits in the hero section itself.
    const heroPath = '/admin/pages/home?section=hero';
    for (const [width, height, answer] of [[390, 844, 'Keep editing'], [1440, 900, `Give it to ${STAFF_NAME}`]]) {
      await first.setViewportSize({ width, height });
      await second.goto(heroPath);
      await second.getByRole('button', { name: 'Ask to edit' }).click();
      await expect(request).toContainText(`${STAFF_NAME} wants to edit the home page image.`);
      await expect(request).toBeInViewport({ ratio: 1 });
      await request.getByRole('button', { name: answer }).click();
      await expect(request).toHaveCount(0);
    }
    await expect(bar(second).getByRole('status')).toHaveCount(0);
    expect((await heroHold.get()).data()).toMatchObject({ uid: staffUid, handedOver: true });
    await first.close();
    await second.close();
    await clearBrandingHolds();
  });

  test('a holder whose tab is hidden shows as away, and one who loads another page lets the record go', async () => {
    await holdRef.delete();
    const first = await operator.newPage();
    await first.goto(updatePath);
    await expect.poll(async () => (await holdRef.get()).data()?.uid, SLOW_LOAD).toBe(operatorUid);

    const setVisibility = (state) => first.evaluate((value) => {
      const page = globalThis.document;
      Object.defineProperty(page, 'visibilityState', { configurable: true, get: () => value });
      page.dispatchEvent(new Event('visibilitychange'));
    }, state);
    await setVisibility('hidden');
    await expect.poll(async () => (await holdRef.get()).data()?.away, SLOW_LOAD).toBe(true);
    const second = await staff.newPage();
    await second.goto(updatePath);
    await expect(bar(second).getByRole('status')).toContainText(`${ADMIN_EMAIL} is away.`, SLOW_LOAD);
    await setVisibility('visible');
    await expect.poll(async () => (await holdRef.get()).data()?.away, SLOW_LOAD).toBeUndefined();

    // A full page load ends the page before a Firestore write could land.
    await first.goto('/');
    await expect.poll(async () => (await holdRef.get()).exists, SLOW_LOAD).toBe(false);
    await expect(bar(second).getByRole('status')).toContainText('No one is editing this now.', SLOW_LOAD);
    await first.close();
    await second.close();
  });
});

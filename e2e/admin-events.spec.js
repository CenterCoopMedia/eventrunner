// The Events section of an organization site's admin (#685), in the browser:
// staff add an event with the keyboard and publish it, a visitor sees it, the
// row control makes it the flagship event, and the organizer profile saves
// straight to the site. Layout shift is measured on Slow 4G with the cache off.
import { createRequire } from 'node:module';
import { FieldValue } from 'firebase-admin/firestore';
import { editAsAgent, test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminAuth, adminDb, adminIdToken, callFunction, ensureUser, signIn } from './helpers.mjs';

const { newsKey } = createRequire(import.meta.url)('../functions/src/events/eventEmail.cjs');

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

const EVIDENCE = 'test-results/admin-visual-evidence';
const ID = 'e2e-records-clinic';
const DAY = `${new Date().getUTCFullYear() + 1}-03-10`;
const COPY = `${ID}-2`;
const doc = (path) => adminDb().doc(path);
const saved = {};

function watchShift() {
  globalThis.__shift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
}

async function slowNetwork(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
  });
}

test.describe.serial('the events admin', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test.beforeAll(async () => {
    for (const path of ['config/features', 'config/organizer', 'config/theme']) saved[path] = (await doc(path).get()).data();
    await doc('config/features').set({ events: true }, { merge: true });
    await doc('config/theme').set({ mode: 'system' }, { merge: true });
  });

  test.afterAll(async () => {
    for (const [path, data] of Object.entries(saved)) await (data ? doc(path).set(data) : doc(path).delete());
    for (const name of ['cmsEvents', 'cmsEvents_drafts', 'event_private', 'event_signup_totals']) for (const id of [ID, COPY]) await doc(`${name}/${id}`).delete();
    await doc('config/event').update({ signupDeletionSince: FieldValue.delete() });
    await doc(`retention_notices/${ID}`).delete();
    for (const { ref } of (await adminDb().collection('event_signups').where('eventId', '==', ID).get()).docs) await ref.delete();
    // The app counts a draft in the write that changes it, so a draft deleted here must be counted again.
    expect((await callFunction('cmsEnsurePendingCounts', { force: true }, await adminIdToken())).status).toBe(200);
  });

  test('staff add an event with the keyboard, publish it, and make it the flagship', async ({ page, context, browser }) => {
    await editAsAgent(context);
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

  test('staff delete the account of a person who asks for it', async ({ page, context }) => {
    test.setTimeout(240_000);
    await editAsAgent(context);
    await signIn(page, ADMIN_EMAIL);
    for (const width of [1440, 390]) {
      const name = `Rae Okonkwo ${width}`;
      const uid = await ensureUser(`e2e-account-${width}@example.test`);
      const user = doc(`users/${uid}`);
      await expect.poll(async () => (await user.get()).exists, { timeout: 30_000 }).toBe(true);
      await user.set({ displayName: name }, { merge: true });

      await page.setViewportSize({ width, height: 900 });
      const slow = await context.newPage();
      await slow.setViewportSize({ width, height: 900 });
      await slow.addInitScript(watchShift);
      await slowNetwork(slow);
      await slow.goto('/admin/attendees', { timeout: 120_000 });
      await expect(slow.getByText(name).filter({ visible: true })).toBeVisible({ timeout: 120_000 });
      expect(await slow.evaluate(() => globalThis.__shift)).toBeLessThanOrEqual(0.005);
      await slow.close();

      await page.goto('/admin/attendees');
      await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible();
      await page.getByLabel('Search accounts', { exact: true }).fill(name);
      await page.screenshot({ path: `${EVIDENCE}/accounts-${width}.png` });
      await page.getByRole('button', { name: new RegExp(`^${name}`) }).filter({ visible: true }).click();
      const panel = page.getByRole('dialog', { name });
      await panel.getByRole('button', { name: 'Delete account' }).click();
      await page.screenshot({ path: `${EVIDENCE}/accounts-delete-${width}.png` });
      await panel.getByRole('button', { name: 'Delete this account' }).click();
      await expect(page.getByText(`Deleted the account for ${name}.`)).toBeFocused();
      expect((await user.get()).exists).toBe(false);
      await expect(adminAuth().getUser(uid)).rejects.toMatchObject({ code: 'auth/user-not-found' });
    }
  });

  test('a new event takes its meeting link at once, and a link in the description moves there', async ({ page, context }) => {
    await editAsAgent(context);
    await signIn(page, ADMIN_EMAIL);
    for (const width of [390, 1280]) {
      const id = `e2e-online-class-${width}`;
      const join = `https://us02web.zoom.us/j/${width}?pwd=e2e`;
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/admin/events/new/event');
      const panel = page.getByRole('dialog', { name: 'New event' });
      await panel.getByLabel('Title', { exact: true }).fill(`E2E online class ${width}`);
      const description = panel.getByRole('textbox', { name: 'Description' });
      await description.click();
      await page.keyboard.type(`Bring a laptop. ${join}`);
      const move = panel.getByRole('button', { name: 'Move it to Meeting link' });
      await move.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${EVIDENCE}/events-public-link-${width}.png` });
      await move.press('Enter');
      const meeting = panel.getByRole('region', { name: 'Meeting link' });
      await expect(meeting.getByLabel('Link', { exact: true })).toHaveValue(join);
      await expect(meeting.getByLabel('Link', { exact: true })).toBeFocused();
      await expect(description).toHaveText(/^Bring a laptop\.\s*$/);
      await expect(move).toHaveCount(0);
      await meeting.getByText(/^Nobody gets this link/).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${EVIDENCE}/events-new-meeting-${width}.png` });
      await panel.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/admin/events/${id}$`));
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      expect((await doc(`event_private/${id}`).get()).data()).toMatchObject({ joinUrl: join });
      expect(JSON.stringify((await doc(`cmsEvents_drafts/${id}`).get()).data())).not.toContain('zoom.us');
      for (const name of ['cmsEvents_drafts', 'event_private']) await doc(`${name}/${id}`).delete();
    }
  });

  test('an event type keeps its words whole in the list', async ({ page }) => {
    // A full row, so the columns compete for the width.
    const { status: _status, ...live } = (await doc(`cmsEvents/${ID}`).get()).data();
    const full = { ...live, title: 'Budget workshop for new reporters and editors', eventType: 'Networking', visible: false };
    const WORDS = `${ID}-words`;
    await doc(`cmsEvents/${WORDS}`).set(full);
    await doc(`cmsEvents_drafts/${WORDS}`).set({ ...full, status: 'dirty' });
    try {
      await signIn(page, ADMIN_EMAIL);
      for (const width of [768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/admin/events');
        const type = page.getByRole('table', { name: 'Events' }).getByText('Networking', { exact: true });
        await expect(type).toBeVisible();
        expect(await type.evaluate((node) => {
          const range = node.ownerDocument.createRange();
          range.selectNodeContents(node);
          return range.getClientRects().length;
        }), `lines at ${width}px`).toBe(1);
      }
    } finally {
      for (const name of ['cmsEvents', 'cmsEvents_drafts']) await doc(`${name}/${WORDS}`).delete();
    }
  });

  test('typing goes on in the title when the description editor loads late', async ({ page, context }) => {
    await editAsAgent(context);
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

  test('the organizer profile saves straight to the site', async ({ page, context }) => {
    await editAsAgent(context);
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

  test('sign-up, the meeting link and the email question work with the keyboard', async ({ page, context }) => {
    await editAsAgent(context);
    await signIn(page, ADMIN_EMAIL);
    await page.goto(`/admin/events/${ID}`);
    const editor = page.getByRole('dialog', { name: 'E2E records clinic' });
    const box = editor.getByLabel('People can sign up on the event’s page');
    await box.press('Space');
    await editor.getByLabel('Places').fill('30');
    await editor.getByRole('button', { name: 'Publish', exact: true }).press('Enter');
    await expect(editor.getByText('Published.')).toBeVisible();
    const meeting = editor.getByRole('region', { name: 'Meeting link' });
    // Sign-up is open and no link is stored: the panel and the list say so.
    const lacking = meeting.getByText('No meeting link is stored. People who sign up get an email without one.');
    await expect(lacking).toBeVisible();
    for (const [width, height, colorScheme] of [[390, 844, 'light'], [1440, 900, 'light'], [1440, 900, 'dark']]) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      await expect(page.locator('html')).toHaveAttribute('data-mode', colorScheme);
      await lacking.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${EVIDENCE}/events-no-link-panel-${width}-${colorScheme}.png` });
      await editor.getByRole('button', { name: 'Close' }).click();
      await expect(page.getByText('No meeting link', { exact: true }).filter({ visible: true })).toHaveCount(1);
      await page.screenshot({ path: `${EVIDENCE}/events-no-link-list-${width}-${colorScheme}.png` });
      await page.goto(`/admin/events/${ID}`);
      await expect(lacking).toBeVisible();
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await meeting.getByLabel('Link', { exact: true }).fill('https://meet.example.org/clinic');
    await page.keyboard.press('Enter');
    await expect(meeting.getByText('Meeting details saved.')).toBeVisible();
    await expect(lacking).toHaveCount(0);
    await meeting.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${EVIDENCE}/events-meeting-1440.png` });
    expect((await doc(`event_private/${ID}`).get()).data()).toMatchObject({ joinUrl: 'https://meet.example.org/clinic' });

    // Three people hold a place, and one cancelled. Each was told what the
    // event says now, as the sign-up itself stores it.
    const [event, link] = await adminDb().getAll(doc(`cmsEvents/${ID}`), doc(`event_private/${ID}`));
    const told = newsKey(event.data(), link.data(), Date.now());
    for (const [index, name] of ['Ada Lin', 'Bo Reyes', 'Cy Park', 'Dee Osei'].entries()) {
      const at = new Date(Date.UTC(2026, 11, 1 + index, 15));
      await doc(`event_signups/${String(index).repeat(64)}`).set({
        eventId: ID, name, email: `person${index}@example.org`, registeredAt: at, submissions: [`e2e-key-${index}`],
        told, noticeKey: `e2e-notice-${index}`, noticeTries: 0,
        ...(index === 3 ? { status: 'cancelled', cancelledAt: at } : { status: 'registered', cancelledAt: null }),
      });
    }
    await doc(`event_signup_totals/${ID}`).set({ registered: 3 });
    await editor.getByRole('group', { name: 'Start' }).getByLabel('Time').fill('16:00');
    const publish = editor.getByRole('button', { name: 'Publish', exact: true });
    await publish.press('Enter');
    const question = page.getByRole('alertdialog', { name: 'People have signed up' });
    const email = question.getByLabel('Email the 3 people who signed up about this change');
    await expect(email).toBeChecked();
    for (const [width, height] of [[390, 844], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      await page.screenshot({ path: `${EVIDENCE}/events-email-question-${width}.png` });
    }
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(editor.getByText('Nothing was published.')).toBeVisible();
    await publish.press('Enter');
    await expect(question).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(email).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(editor.getByText('Published.')).toBeVisible();
    expect((await doc(`event_private/${ID}`).get()).data().quietEvents).toHaveLength(1);
    await editor.getByRole('link', { name: 'See who signed up' }).press('Enter');
    await expect(page.getByRole('heading', { name: 'E2E records clinic: 3 of 30 places taken' })).toBeVisible();
  });

  test('staff copy an event with the keyboard and preview the draft, which a visitor cannot open', async ({ page, context, browser }) => {
    await editAsAgent(context);
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/events');
    await page.getByRole('link', { name: 'Duplicate: E2E records clinic' }).press('Enter');
    const panel = page.getByRole('dialog', { name: 'New event' });
    await expect(panel.getByLabel('Page address')).toHaveValue(COPY);
    await expect(panel.getByRole('group', { name: 'Start' }).getByLabel('Date')).toHaveValue('');
    await expect(panel.getByLabel('Places')).toHaveValue('30');
    expect((await doc(`cmsEvents_drafts/${COPY}`).get()).exists).toBe(false);
    await page.screenshot({ path: `${EVIDENCE}/events-copy-1440.png` });
    await panel.getByRole('button', { name: 'Save', exact: true }).press('Enter');
    await expect(page).toHaveURL(new RegExp(`/admin/events/${COPY}$`));
    const opened = context.waitForEvent('page');
    await page.getByRole('link', { name: /Preview draft/ }).press('Enter');
    const preview = await opened;
    await expect(preview.getByText('This is a preview of the saved draft.')).toBeVisible();
    await expect(preview.getByText('No date yet')).toBeVisible();
    // Nothing in the form or the share controls takes the keyboard.
    await preview.getByRole('link', { name: 'All events' }).focus();
    await preview.keyboard.press('Tab');
    await expect(preview.locator('#site-footer a').first()).toBeFocused();
    await preview.close();

    const visitor = await browser.newPage();
    await visitor.goto(`/events/${COPY}?preview=1`);
    await expect(visitor.getByRole('heading', { name: 'This event is not available' })).toBeVisible();
    await visitor.close();
  });

  for (const [width, height] of [[390, 844], [1440, 900]]) {
    test(`the preview of a draft loads with no layout shift at ${width} pixels`, async ({ page }) => {
      // The dev server sends every module by itself, about 80 s of loading on Slow 4G.
      test.setTimeout(240_000);
      await page.setViewportSize({ width, height });
      await signIn(page, ADMIN_EMAIL);
      await page.addInitScript(watchShift);
      await slowNetwork(page);
      await page.goto(`/events/${COPY}?preview=1`, { timeout: 150_000 });
      await expect(page.getByText('This is a preview of the saved draft.')).toBeVisible({ timeout: 150_000 });
      await page.waitForTimeout(4000);
      expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
      const shift = await page.evaluate(() => globalThis.__shift);
      console.log(`draft preview layout shift at ${width}: ${shift.toFixed(4)}`);
      await page.screenshot({ path: `${EVIDENCE}/events-preview-${width}.png`, fullPage: true });
      expect(shift).toBeLessThan(0.005);
      // The copy has the same title, so the list tests below would find two events.
      if (width === 1440) await doc(`cmsEvents_drafts/${COPY}`).delete();
    });
  }

  test('the sign-up list says why a deletion waits and leads to the Owners', async ({ page, context }) => {
    await editAsAgent(context);
    await doc('config/event').update({ signupDeletionSince: '2026-01-01T00:00:00.000Z' });
    await doc(`retention_notices/${ID}`).set({
      endsAt: (await doc(`cmsEvents/${ID}`).get()).data().endsAt, told: [], waiting: { since: '2026-12-15T12:00:00.000Z' },
    });
    await signIn(page, ADMIN_EMAIL);
    await page.goto(`/admin/events/${ID}/signups`);
    const waiting = page.getByText('The deletion of this list has waited since Dec 15, 2026');
    await expect(waiting).toContainText(`did not reach ${ADMIN_EMAIL}`);
    const endTour = page.getByRole('button', { name: 'End tour' });
    if (await endTour.isVisible()) await endTour.click();
    for (const [width, height] of [[390, 844], [1280, 800], [1920, 1080]]) for (const colorScheme of ['light', 'dark']) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      await expect(page.locator('html')).toHaveAttribute('data-mode', colorScheme);
      await page.screenshot({ path: `${EVIDENCE}/events-signups-waiting-${width}-${colorScheme}.png` });
    }
    await page.getByRole('link', { name: 'Open Access' }).press('Enter');
    await expect(page).toHaveURL(/\/admin\/access$/);
  });

  for (const [width, height] of [[390, 844], [1440, 900]]) {
    test(`the sign-up list loads with no layout shift at ${width} pixels`, async ({ page }) => {
      // The dev server sends every module by itself, about 80 s of loading on Slow 4G.
      test.setTimeout(240_000);
      await page.setViewportSize({ width, height });
      await signIn(page, ADMIN_EMAIL);
      await page.addInitScript(watchShift);
      await slowNetwork(page);
      await page.goto(`/admin/events/${ID}/signups`, { timeout: 150_000 });
      await expect(page.getByRole('heading', { name: /^E2E records clinic: \d of 30 places taken$/ })).toBeVisible({ timeout: 150_000 });
      await expect(page.getByText('The deletion of this list has waited since')).toBeVisible();
      expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
      const shift = await page.evaluate(() => globalThis.__shift);
      console.log(`sign-up list layout shift at ${width}: ${shift.toFixed(4)}`);
      expect(shift).toBeLessThan(0.005);
      const endTour = page.getByRole('button', { name: 'End tour' });
      if (await endTour.isVisible()) await endTour.click();
      await page.screenshot({ path: `${EVIDENCE}/events-signups-${width}.png` });
      if (width === 390) {
        await page.getByRole('button', { name: 'Delete Ada Lin' }).press('Enter');
        await page.screenshot({ path: `${EVIDENCE}/events-signup-delete-${width}.png` });
        await page.getByRole('button', { name: 'Delete this person' }).press('Enter');
        await expect(page.getByText('Ada Lin was deleted from the list.')).toBeVisible();
        await expect(page.getByRole('heading', { name: 'E2E records clinic: 2 of 30 places taken' })).toBeVisible();
      } else {
        const waiting = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download the list' }).press('Enter');
        expect((await waiting).suggestedFilename()).toMatch(new RegExp(`^signups-${ID}-`));
      }
    });
  }

  for (const [width, height] of [[390, 844], [1440, 900]]) {
    test(`the list loads with no layout shift at ${width} pixels`, async ({ page }) => {
      // The dev server sends every module by itself, about 80 s of loading on Slow 4G.
      test.setTimeout(240_000);
      await page.setViewportSize({ width, height });
      await signIn(page, ADMIN_EMAIL);
      await page.addInitScript(watchShift);
      await slowNetwork(page);
      await page.goto('/admin/events', { timeout: 150_000 });
      await expect(page.getByRole('button', { name: 'Flagship: E2E records clinic' })).toBeVisible({ timeout: 150_000 });
      expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
      // The clinic holds 30 places; the phone's card says it in words.
      await expect(page.getByText(width === 390 ? / · \d of 30 signed up$/ : /^\d of 30$/).filter({ visible: true })).toHaveCount(1);
      const shift = await page.evaluate(() => globalThis.__shift);
      console.log(`events list layout shift at ${width}: ${shift.toFixed(4)}`);
      expect(shift).toBeLessThan(0.005);
      const endTour = page.getByRole('button', { name: 'End tour' });
      if (await endTour.isVisible()) await endTour.click();
      await page.screenshot({ path: `${EVIDENCE}/events-list-${width}.png` });
      await page.getByRole('button', { name: 'E2E records clinic' }).and(page.locator(':not([aria-pressed])')).first().click();
      await expect(page.getByLabel('Title', { exact: true })).toBeVisible({ timeout: 150_000 });
      await page.screenshot({ path: `${EVIDENCE}/events-edit-${width}.png` });
    });
  }
});

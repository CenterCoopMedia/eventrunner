// The event email list of an organization site (#2212), end to end: a visitor
// asks on the home page, confirms from the email, staff see the person and can
// email the list, and the unsubscribe link takes the person off it. Layout
// shift is measured on Slow 4G with the cache off. The console provider writes
// mail to a file, so no email leaves. What the test stores is removed at the end.
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, FUNCTIONS_ORIGIN, adminDb, endTourAt, mailFileSize, signIn, waitForTaggedMail } from './helpers.mjs';

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

const doc = (path) => adminDb().doc(path);
const restore = (path, saved) => (saved ? doc(path).set(saved) : doc(path).delete());
const evidence = (page, name) => page.screenshot({ path: `test-results/admin-visual-evidence/event-emails-${name}.png`, fullPage: true });
const VISITOR = 'visitor@example.test';
const saved = {};
const DOCS = ['config/event', 'config/features', 'config/organizer', 'config/theme'];
const COLLECTIONS = ['event_email_subscribers', 'event_email_requests', 'event_email_rate_limits', 'email_suppressions'];

test.describe.serial('the event email list', () => {
  test.beforeAll(async () => {
    for (const path of DOCS) saved[path] = (await doc(path).get()).data();
    await doc('config/features').set({ events: true, eventEmails: true }, { merge: true });
    // Follow the browser's mode, so one page draws light and dark.
    await doc('config/theme').set({ mode: 'system' }, { merge: true });
    await doc('config/organizer').set({
      name: 'Example Press Club', logo: null, summary: 'We train local reporters and bring them together.', description: null, website: null, links: [], contactEmail: null,
    });
    const day = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
    for (const [id, days] of [['e2e-mail-next', 10], ['e2e-mail-past', -10]]) {
      await doc(`cmsEvents/${id}`).set({
        title: days > 0 ? 'Records clinic' : 'Budget workshop', subtitle: null, image: null, alt: null, startsAt: day(days), endsAt: day(days + 0.05), timezone: 'America/New_York', format: 'online',
        venueName: null, venueAddress: null, description: null, people: [], cancelled: false, linkUrl: null, flagship: false, eventType: 'Webinar', color: null, visible: true,
      });
    }
  });

  test.afterAll(async () => {
    for (const path of DOCS) await restore(path, saved[path]);
    for (const id of ['e2e-mail-next', 'e2e-mail-past']) await doc(`cmsEvents/${id}`).delete();
    for (const name of COLLECTIONS) for (const { ref } of (await adminDb().collection(name).get()).docs) await ref.delete();
  });

  for (const [width, height] of [[390, 844], [1440, 900]]) {
    for (const [place, path] of [['home', '/'], ['events', '/events']]) {
      test(`the form on the ${place} page has no layout shift at ${width} pixels, and asks once`, async ({ page }) => {
        // The page takes about 80 s to load on Slow 4G.
        test.setTimeout(240_000);
        const settled = async (state) => {
          await page.waitForTimeout(3000);
          const shift = await page.evaluate(() => globalThis.__shift);
          console.log(`event emails ${place} ${state} layout shift at ${width}: ${shift.toFixed(4)}`);
          expect(shift).toBeLessThan(0.005);
        };
        await page.setViewportSize({ width, height });
        await page.addInitScript(() => {
          globalThis.__shift = 0;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
          }).observe({ type: 'layout-shift', buffered: true });
        });
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 209_715, uploadThroughput: 96_000 });
        await page.goto(path, { timeout: 150_000 });
        const email = page.getByLabel('Email', { exact: true });
        await expect(email).toBeVisible({ timeout: 150_000 });
        await expect(page.getByText('Send me emails from Example Press Club about its events. I can unsubscribe at any time.')).toBeVisible();
        await settled('open');
        for (const colorScheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme });
          await evidence(page, `${place}-${width}-${colorScheme}`);
        }
        expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
        await email.focus();
        await page.keyboard.type('not an address');
        await page.keyboard.press('Enter');
        await expect(email).toHaveAttribute('aria-invalid', 'true');
        await expect(email).toBeFocused();
        await email.fill(`${place}-${width}@example.test`);
        await page.keyboard.press('Enter');
        await expect(page.getByText(/^Check your email\./)).toBeFocused({ timeout: 30_000 });
        await settled('done');
        await evidence(page, `${place}-${width}-done`);
      });
    }
  }

  test('a visitor confirms from the email, staff email the list, and unsubscribing takes the visitor off it', async ({ page }) => {
    test.setTimeout(180_000);
    const since = mailFileSize();
    await page.goto('/');
    await page.getByLabel('Email', { exact: true }).fill(VISITOR);
    await page.getByRole('button', { name: 'Get event emails' }).click();
    await expect(page.getByText(/^Check your email\./)).toBeVisible({ timeout: 30_000 });
    expect((await adminDb().collection('event_email_subscribers').get()).size).toBe(0);
    const mail = await waitForTaggedMail(since, VISITOR, 'event.email_confirmation');
    const [, query] = mail.text.match(/\/tickets\/confirm-emails(\?r=[0-9a-f]{64}&t=[0-9a-f]{64})/);
    // Hosting sends that address to this function (firebase.json).
    await page.goto(`${FUNCTIONS_ORIGIN}/confirmEventEmails${query}`);
    await page.getByRole('button', { name: 'Get event emails' }).click();
    await expect(page.getByText('You are on the list').first()).toBeVisible();

    await signIn(page, ADMIN_EMAIL);
    await endTourAt(page, '/admin/event-emails');
    await expect(page.getByRole('heading', { name: '1 person on the list' })).toBeVisible();
    await expect(page.getByText(VISITOR).first()).toBeVisible();
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width, height });
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await evidence(page, `staff-${width}-${colorScheme}`);
      }
      expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
    }
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download the list' }).click();
    expect((await download).suggestedFilename()).toMatch(/^event-email-list-.+\.csv$/);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/admin/announcements');
    await page.getByRole('tab', { name: 'Email' }).click();
    await page.getByLabel('Audience', { exact: true }).selectOption({ label: 'Event email list' });
    await page.getByLabel('Subject', { exact: true }).fill('A new clinic');
    await page.getByLabel('Email message', { exact: true }).fill('Join us next week.');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await evidence(page, 'announcement');
    const beforeSend = mailFileSize();
    await page.getByRole('button', { name: 'Send to 1 recipient' }).click();
    const confirm = page.getByRole('heading', { name: 'Send this email to 1 recipient?' });
    await page.locator('section', { has: confirm }).getByRole('button', { name: 'Send to 1 recipient' }).click();
    const sent = await waitForTaggedMail(beforeSend, VISITOR, 'announcement.email');
    const { search } = new URL(sent.headers['List-Unsubscribe'].slice(1, -1));
    await page.goto(`${FUNCTIONS_ORIGIN}/emailUnsubscribe${search}`);
    await page.getByRole('button', { name: 'Unsubscribe' }).click();
    await expect.poll(async () => (await adminDb().collection('event_email_subscribers').get()).size).toBe(0);
  });

  test('a block that stays is said to the person and to staff, and a restore asks first', async ({ page }) => {
    test.setTimeout(180_000);
    const person = async (n, emailBlock, language) => {
      const [id, token] = [String(n).repeat(64), 'a'.repeat(64)];
      await doc(`event_email_subscribers/${id}`).set({
        email: `person-${n}@example.test`, language, consent: 'Yes', token, requestedAt: new Date(), confirmedAt: new Date(), emailBlock,
      });
      return `${FUNCTIONS_ORIGIN}/confirmEventEmails?r=${id}&t=${token}`;
    };
    const links = [];
    for (const [n, [block, language]] of [['refused', 'en'], ['refused', 'es'], ['unknown', 'en'], ['unknown', 'es']].entries()) {
      links.push([await person(n + 1, block, language), `${block}-${language}`]);
    }
    for (const [link, name] of links) {
      await page.goto(link);
      for (const [width, height] of [[1440, 900], [390, 844]]) {
        await page.setViewportSize({ width, height });
        await evidence(page, `page-${name}-${width}`);
        expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
      }
    }
    // The console provider keeps no block, so another try finds none. By keyboard.
    await page.goto(links[2][0]);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'You are on the list', exact: true })).toBeVisible();

    await signIn(page, ADMIN_EMAIL);
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width, height });
      if (width === 1440) await endTourAt(page, '/admin/event-emails');
      else await page.goto('/admin/event-emails');
      await expect(page.getByText('Emails blocked', { exact: true }).filter({ visible: true })).toHaveCount(2);
      await expect(page.getByText('Delivery not checked', { exact: true }).filter({ visible: true })).toHaveCount(1);
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await evidence(page, `blocked-${width}-${colorScheme}`);
      }
      expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
      await page.goto('/admin/announcements');
      await page.getByRole('tab', { name: 'Email' }).click();
      const field = page.getByRole('textbox', { name: 'Restore an unsubscribed address' });
      await field.fill('person-2@example.test');
      await page.keyboard.press('Enter');
      const question = page.getByRole('heading', { name: 'Send announcements to person-2@example.test again?' });
      await expect(question).toBeFocused();
      await question.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `test-results/admin-visual-evidence/event-emails-restore-${width}.png` });
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name: 'Restore this address' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByText('This address was not unsubscribed. Nothing changed.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Restore address' })).toBeFocused();
    }
  });
});

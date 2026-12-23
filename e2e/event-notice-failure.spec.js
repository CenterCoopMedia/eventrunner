// An email about a small event that the mail provider refuses (#2446), end to
// end: the event is cancelled, one of two people cannot be reached, the
// sign-up list says so, and staff send the email again. The emulator's mail
// provider refuses refused.example.test and writes other mail to a file, so
// no email leaves. What the test stores is removed at the end.
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, endTourAt, mailFileSize, signIn, waitForTaggedMail } from './helpers.mjs';

const ID = 'e2e-notice-failure';
const [ADA, BO] = ['a', 'b'].map((letter) => letter.repeat(64));
const doc = (path) => adminDb().doc(path);
const saved = {};

test.describe.serial('an event email that fails', () => {
  test.beforeAll(async () => {
    for (const path of ['config/features', 'config/theme']) saved[path] = (await doc(path).get()).data();
    await doc('config/features').set({ events: true }, { merge: true });
    await doc('config/theme').set({ mode: 'system' }, { merge: true });
    const day = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
    await doc(`cmsEvents/${ID}`).set({
      title: 'E2E budget workshop', subtitle: null, image: null, alt: null, startsAt: day(10), endsAt: day(10.05), timezone: 'America/New_York', format: 'online',
      venueName: null, venueAddress: null, description: null, people: [], cancelled: false, signup: true, capacity: null, linkUrl: null, flagship: false, eventType: 'Webinar', color: null, visible: true,
    });
    const person = (name, email) => ({
      eventId: ID, name, email, language: 'en', status: 'registered', submissions: [], cancelToken: 'c'.repeat(64), registeredAt: new Date(), cancelledAt: null,
      // Two passes tried already, so the next refusal is the last one.
      told: 'planned:earlier:earlier', noticeKey: `key-${name}`, noticeTries: 2,
    });
    await doc(`event_signups/${ADA}`).set(person('Ada Lin', 'ada@refused.example.test'));
    await doc(`event_signups/${BO}`).set(person('Bo Reyes', 'bo-notice@example.test'));
    await doc(`event_signup_totals/${ID}`).set({ registered: 2 });
  });

  test.afterAll(async () => {
    for (const [path, data] of Object.entries(saved)) await (data ? doc(path).set(data) : doc(path).delete());
    for (const path of [`event_signups/${ADA}`, `event_signups/${BO}`, `event_signup_totals/${ID}`, `cmsEvents/${ID}`]) await doc(path).delete();
  });

  test('staff see who did not get the cancellation, and send it again', async ({ page }) => {
    test.setTimeout(180_000);
    const since = mailFileSize();
    await doc(`cmsEvents/${ID}`).update({ cancelled: true });
    await waitForTaggedMail(since, 'bo-notice@example.test', 'event.cancelled', 60_000);
    await expect.poll(async () => (await doc(`event_signups/${ADA}`).get()).data().missed?.unknown, { timeout: 60_000 }).toBe(false);

    await signIn(page, ADMIN_EMAIL);
    await endTourAt(page, `/admin/events/${ID}/signups`);
    const mark = page.getByText('Did not get the email about the cancellation').filter({ visible: true });
    for (const [width, height] of [[390, 844], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      await expect(page.getByText(/^1 person did not get the last email about this event/)).toBeVisible();
      await expect(mark).toHaveCount(1);
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: `test-results/admin-visual-evidence/event-notice-failed-${width}-${colorScheme}.png`, fullPage: true });
      }
      expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
    }

    const again = page.getByRole('button', { name: 'Send again to Ada Lin' }).filter({ visible: true });
    await again.press('Enter');
    await expect(page.getByText(/^The email to Ada Lin was refused again\./)).toBeVisible({ timeout: 30_000 });
    await expect(mark).toHaveCount(1);

    await doc(`event_signups/${ADA}`).update({ email: 'ada-notice@example.test' });
    const before = mailFileSize();
    await again.press('Enter');
    await expect(page.getByText('The email to Ada Lin was sent.')).toBeVisible({ timeout: 30_000 });
    const mail = await waitForTaggedMail(before, 'ada-notice@example.test', 'event.cancelled');
    expect(mail.subject).toContain('E2E budget workshop');
    await expect(mark).toHaveCount(0);
    await expect(again).toHaveCount(0);
  });
});

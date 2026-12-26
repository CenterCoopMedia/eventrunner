// An approval email that the mail provider refuses (#2446), end to end: staff
// approve a person, the attendee list says that the email did not go out, and
// staff send it again. The emulator's mail provider refuses
// refused.example.test and writes other mail to a file, so no email leaves.
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminAuth, adminDb, endTourAt, ensureUser, mailFileSize, signIn, taggedMailSince, waitForTaggedMail } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

const stamp = Date.now();
const NAME = `Ines Marlow ${stamp}`;
const EMAIL = `ines-${stamp}@example.test`;
let account;

test.beforeAll(async () => {
  const uid = await ensureUser(`ines-${stamp}@refused.example.test`);
  account = adminDb().doc(`users/${uid}`);
  await expect.poll(async () => (await account.get()).exists, { timeout: 20_000 }).toBe(true);
  await account.set({ displayName: NAME, registrationStatus: 'pending', approvalSource: null }, { merge: true });
});

test.afterAll(async () => {
  if (!account) return;
  await adminAuth().deleteUser(account.id);
  await account.delete();
});

test('staff see that the approval email failed, and send it again', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, ADMIN_EMAIL);
  await endTourAt(page, '/admin/attendees');
  await page.getByRole('searchbox', { name: 'Search attendees' }).fill(NAME);
  await page.getByRole('button', { name: `Approve ${NAME}` }).filter({ visible: true }).click();
  await page.getByRole('dialog', { name: `Approve ${NAME}?` }).getByRole('button', { name: 'Confirm approval' }).click();
  await expect(page.getByText(`${NAME} is approved, but the email that tells them did not go out. Use Send again in the list.`)).toBeVisible({ timeout: 30_000 });

  const mark = page.getByText('Did not get the approval email').filter({ visible: true });
  const again = page.getByRole('button', { name: /^Send again to / }).filter({ visible: true });
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await expect(mark).toHaveCount(1);
    await expect(again).toHaveCount(1);
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: `test-results/admin-visual-evidence/approval-email-failed-${width}-${colorScheme}.png`, fullPage: true });
    }
    expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
  }

  await again.press('Enter');
  await expect(page.getByText(/^The approval email to .+ was refused again\./)).toBeVisible({ timeout: 30_000 });
  await expect(mark).toHaveCount(1);

  await account.update({ email: EMAIL });
  await expect(again).toHaveAccessibleName(`Send again to ${EMAIL}`);
  const before = mailFileSize();
  await again.press('Enter');
  await expect(page.getByText(`The approval email to ${EMAIL} was sent.`)).toBeVisible({ timeout: 30_000 });
  await waitForTaggedMail(before, EMAIL, 'attendee.approved');
  expect(taggedMailSince(before, EMAIL, 'attendee.approved')).toHaveLength(1);
  await expect(mark).toHaveCount(0);
  await expect(again).toHaveCount(0);
});

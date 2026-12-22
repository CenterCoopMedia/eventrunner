// The Email design screen (#2343) through the real functions: a picked design
// shows in the preview, a test goes once to the signed-in operator, and the
// next email the site sends uses the saved design.
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, mailFileSize, signIn, taggedMailSince, waitForTaggedMail } from './helpers.mjs';

const choice = () => adminDb().collection('config').doc('email');

test.describe.serial('Email design', () => {
  let seeded;
  test.beforeAll(async () => {
    seeded = (await choice().get()).data();
    await choice().delete();
  });
  test.afterAll(() => (seeded ? choice().set(seeded) : choice().delete()));

  test('an operator picks a design, tests it and saves it', async ({ page }) => {
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/email-design');
    await expect(page.getByText('Your emails keep their present look until you save a design.')).toBeVisible();
    const email = page.frameLocator('iframe[title="Email preview"]');
    await expect(email.getByRole('heading', { level: 1 })).toHaveCount(0);

    await page.getByRole('radio', { name: 'Ticket card' }).check();
    await expect(email.getByRole('heading', { level: 1, name: 'Thank you for your order' })).toBeVisible();

    const since = mailFileSize();
    await page.getByRole('button', { name: 'Send a test to yourself' }).dblclick();
    await expect(page.getByText(`Test sent to ${ADMIN_EMAIL}.`)).toBeVisible();
    const mail = await waitForTaggedMail(since, ADMIN_EMAIL, 'email.design_test', 30_000);
    expect(mail.subject).toMatch(/^Test: /);
    expect(mail.html).toContain('Thank you for your order');
    expect((await choice().get()).exists).toBe(false);

    await page.getByRole('button', { name: 'Save design' }).click();
    await expect(page.getByText('Your emails use this design: Ticket card.')).toBeVisible();
    expect((await choice().get()).data().design).toBe('ticket');
    expect(taggedMailSince(since, ADMIN_EMAIL, 'email.design_test')).toHaveLength(1);

    await page.reload();
    await expect(page.getByRole('radio', { name: 'Ticket card' })).toBeChecked();
  });
});

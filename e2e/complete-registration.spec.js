// Complete your registration (ADR 0008 §5) on the emulators: a signed-in
// ticket holder sees the dashboard reminder, answers the questions in the
// steps, sees them on Review, and the dashboard card says that they answered.
import { expect } from './fixtures.mjs';
import { settingsTag, test } from './browser-text-settings.mjs';
import { adminDb, ensureUser, signIn } from './helpers.mjs';
import { expectControlFits, expectNoOverlap, expectPageFits, expectTextFits, setReflowProfile } from './reflow.mjs';

test('a ticket holder answers the registration questions from the dashboard reminder', settingsTag, async ({ page, checkReflow, textSettings }) => {
  const db = adminDb();
  const stamp = Date.now();
  const email = `complete-${stamp}@example.test`;
  const uid = await ensureUser(email);
  const ticketId = `e2e-complete-${stamp}`;
  const formRef = db.collection('config').doc('registration_form');
  await formRef.set({
    revision: 1,
    standard: { organization: { enabled: true, required: true }, phone: { enabled: true, required: true }, photoConsent: { enabled: true, required: false } },
    custom: [{ id: 'q_track', kind: 'one_choice', label: 'Which track interests you most?', help: '', choices: ['Revenue', 'Audience'], required: true }],
  });
  await db.collection('tickets').doc(ticketId).set({
    externalId: ticketId, provider: 'manual', status: 'valid', email, firstName: 'Ada', lastName: 'Complete', ticketClass: 'General', claimedByUid: uid, claimedAt: new Date(),
  });
  try {
    await signIn(page, email);
    await page.goto('/dashboard');
    const reminder = page.getByRole('region', { name: 'Complete your registration' });
    await expect(reminder).toBeVisible({ timeout: 20_000 });
    await reminder.getByRole('link', { name: 'Answer the questions' }).click();

    await expect(page.getByRole('heading', { level: 2, name: 'Your answers' })).toBeVisible();
    // The shared check names a missing answer before anything is sent.
    const next = page.getByRole('button', { name: 'Next: Review' });
    await next.press('Enter');
    const validation = page.getByText('Answer this question.').first();
    await expect(validation).toBeVisible();
    const organization = page.getByLabel('Organization (required)');
    await expect(organization).toBeFocused();
    const viewport = page.viewportSize();
    await checkReflow(validation, async ({ minimumTarget }) => {
      await expectTextFits(page.getByText('Which track interests you most?', { exact: false }));
      await expectTextFits(validation);
      await expectControlFits(next, minimumTarget);
      await expectTextFits(next);
      await expectNoOverlap(validation, next);
      await expectPageFits(page);
    }, next);
    if (textSettings) return;
    await setReflowProfile(page, viewport);
    await organization.fill('Example News');
    const phone = page.getByLabel('Phone number (required)');
    await expect(phone).toHaveAttribute('type', 'tel');
    await expect(phone).toHaveAttribute('autocomplete', 'tel');
    await phone.fill('+44 20 7946 0958');
    await page.getByRole('radio', { name: 'Audience' }).check();
    await page.getByRole('radio', { name: 'Yes' }).check();
    await page.getByRole('button', { name: 'Next: Review' }).click();

    await expect(page.getByRole('heading', { level: 2, name: 'Review' })).toBeVisible();
    await expect(page.getByText('Your answers are saved. You can change them until registration closes.')).toBeVisible();
    await expect(page.getByText('Example News')).toBeVisible();
    await expect(page.getByText('+44 20 7946 0958', { exact: true })).toBeVisible();
    const stored = (await db.collection('ticket_answers').doc(ticketId).get()).data();
    expect(stored).toMatchObject({ uid, formRevision: 1, answers: { organization: 'Example News', phone: { entered: '+44 20 7946 0958', normalized: '+442079460958' }, q_track: 'Audience', photoConsent: true } });

    await page.getByRole('link', { name: 'Back to your dashboard' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Your registration' })).toContainText('You answered the organizers’ questions.');
    await expect(page.getByRole('region', { name: 'Complete your registration' })).toHaveCount(0);
  } finally {
    await Promise.all([formRef.delete(), db.collection('tickets').doc(ticketId).delete(), db.collection('ticket_answers').doc(ticketId).delete()]);
  }
});

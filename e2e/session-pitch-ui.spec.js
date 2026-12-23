// Real emulator and browser contracts. Synthetic records only; navigate
// through accessible element references, with Chromium's sandbox enabled.
/* global window, document */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminDb, adminIdToken, callFunction, ensureUser, idTokenFor, signIn, mailFileSize, waitForOtpCode, waitForTaggedMail, taggedMailSince } from './helpers.mjs';

const email = 'pitch-ui@example.test';
const fixture = { title: 'Reporting together', description: 'A practical workshop on shared local reporting. Learn to plan a project, share evidence, and reach new readers.', organization: 'Example newsroom', format: 'Workshop' };
const evidence = process.env.PITCH_EVIDENCE_DIR;
let originalCall;
test.beforeAll(async () => {
  const ref = adminDb().collection('config').doc('pitch_call');
  originalCall = await ref.get();
  await ref.set({ enabled: true, closesAt: '2030-11-30T23:59:59Z' });
});
test.afterAll(async () => {
  const ref = adminDb().collection('config').doc('pitch_call');
  if (originalCall.exists) await ref.set(originalCall.data()); else await ref.delete();
});

async function shot(page, name) {
  if (!evidence) return;
  await fs.mkdir(evidence, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(evidence, name + '.png'), animations: 'disabled' });
}

async function nextStep(page, heading) {
  await page.getByRole('button', { name: /^Next:/ }).click();
  await expect(page.getByRole('heading', { level: 2, name: heading, exact: true })).toBeFocused();
}

test('pitch entries survive the steps, sign-in, keyboard validation, a lost response, and reload', async ({ page }) => {
  page.on('pageerror', (err) => console.error('Browser error:', err.message));
  const db = adminDb();
  await ensureUser(email);
  await page.goto('/pitch');
  await expect(page.getByRole('heading', { name: 'Pitch a session' })).toBeVisible();
  await expect(page.getByText('Submissions are open', { exact: true })).toBeVisible();
  await expect(page.getByText('Step 1 of 5')).toBeVisible();

  // Next checks the open step only, and keeps the reader on it.
  await page.getByRole('button', { name: /^Next:/ }).click();
  await expect(page.getByLabel('Session title', { exact: true })).toBeFocused();
  await expect(page).toHaveURL(/\/pitch$/);
  await page.getByLabel('Session title', { exact: true }).fill(fixture.title);
  await page.getByLabel('Session description', { exact: true }).fill(fixture.description);
  await nextStep(page, 'Format');
  await expect(page).toHaveURL(/\/pitch\/format$/);
  await page.getByLabel('Format (optional)', { exact: true }).fill(fixture.format);
  await nextStep(page, 'Presenters');
  await page.getByLabel('Your name', { exact: true }).fill('Synthetic presenter');
  await page.getByLabel('Your organization (optional)', { exact: true }).fill(fixture.organization);
  await nextStep(page, 'Accessibility and notes');
  await nextStep(page, 'Review and submit');

  // A reload keeps the answers and the step.
  await page.reload();
  await expect(page).toHaveURL(/\/pitch\/review$/);
  await expect(page.getByText(fixture.description)).toBeVisible();

  // Sign-in on the Review step keeps every answer.
  await page.getByRole('checkbox', { name: /I agree that organizers/ }).check();
  const since = mailFileSize();
  await page.getByLabel('Email address', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Email me a code', exact: true }).click();
  await page.getByLabel('Six-digit code', { exact: true }).fill(await waitForOtpCode(since, email));
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Submit pitch' })).toBeEnabled();
  await expect(page.getByText(`Submitting as ${email}`)).toBeVisible();
  await expect(page.getByText(fixture.title, { exact: true })).toBeVisible();

  for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
    await page.setViewportSize(viewport);
    await shot(page, 'form-after-' + name);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // One committed request loses its answer. The client's retry with the
  // same key is told it already ran, and sending again with a new key
  // answers with the stored pitch, so the visitor sees the success.
  const receiptSince = mailFileSize();
  await page.route('**/submitSessionPitch', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch();
    await route.abort('failed');
    await page.unroute('**/submitSessionPitch');
  });
  await page.getByRole('button', { name: 'Submit pitch' }).click();
  await expect(page.getByRole('heading', { name: 'Your pitch is saved' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your pitch is saved' }).locator('..')).toBeFocused();
  const submitted = await db.collection('session_pitches').where('email', '==', email).get();
  expect(submitted.size).toBe(1);
  expect(submitted.docs[0].data()).toMatchObject({
    ...fixture,
    status: 'new',
    consent: { version: 'session-pitch-review-v1', language: 'en', words: 'I agree that organizers may store my pitch and sign-in email to review this proposal and contact me about it.' },
    presenters: [{ name: 'Synthetic presenter', email, organization: fixture.organization, role: null, lead: true }],
  });
  // Issue #324: one receipt for the stored pitch, although the form sent it twice.
  const receipt = await waitForTaggedMail(receiptSince, email, 'pitch.receipt');
  expect(receipt.text).toContain(`We received “${fixture.title}”.`);
  expect(taggedMailSince(receiptSince, email, 'pitch.receipt')).toHaveLength(1);
  expect(submitted.docs[0].data().notices.receipt).toMatchObject({ state: 'sent', attempt: 1 });
  const token = await idTokenFor(await ensureUser(email));
  expect((await callFunction('convertSessionPitch', {}, token)).status).toBe(403);
  expect((await callFunction('importSessionPitches', {}, token)).status).toBe(403);
  await page.getByRole('button', { name: 'Pitch another session' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Your session', exact: true })).toBeFocused();
  await expect(page.getByLabel('Session title', { exact: true })).toHaveValue('');
  await db.collection('session_pitches').doc(submitted.docs[0].id).delete();
});

test('staff reviews conflicts, exports without private notes, and converts accepted pitches once', async ({ page }) => {
  const db = adminDb();
  const id = 'pitch-ui-review';
  const ref = db.collection('session_pitches').doc(id);
  await ref.set({ ...fixture, email, uid: null, status: 'new', reviewRevision: 0, privateNotes: null, consent: { version: 'source-form' } });
  try {
    await signIn(page, 'e2e-admin@example.test');
    await page.goto('/admin/pitches');
    await expect(page.getByRole('heading', { name: 'Session pitches', exact: true })).toBeVisible();
    if (await page.getByRole('button', { name: 'End tour', exact: true }).isVisible()) await page.getByRole('button', { name: 'End tour', exact: true }).click();
    // The title band's count; the list's result sentence says the same.
    await expect(page.locator('.admin-job-line').getByText('1 pitch', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: fixture.title, exact: false }).first().click();
    await expect(page).toHaveURL(new RegExp(`/admin/pitches/${id}$`));
    await expect(page.getByRole('dialog')).toBeVisible();
    for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
      await page.setViewportSize(viewport);
      await shot(page, 'queue-after-' + name);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    const longRef = db.collection('session_pitches').doc('pitch-ui-long-title');
    await longRef.set({ ...fixture, title: 'X'.repeat(160), email, status: 'new', reviewRevision: 0 });
    await page.goto('/admin/pitches/pitch-ui-long-title');
    await expect(page.getByRole('heading', { level: 2, name: 'X'.repeat(160), exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await longRef.delete();
    await page.goto(`/admin/pitches/${id}`);
    await page.getByLabel('Add a note', { exact: true }).fill('PRIVATE-STAFF-NOTE');
    await ref.update({ reviewRevision: 1, privateNotes: 'Other reviewer note' });
    await expect(page.getByText(/Someone else changed this pitch while you had it open/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Accept', exact: true })).toBeDisabled();
    // A note never conflicts: the older note shows live, and a new one still saves.
    await expect(page.getByText('Other reviewer note')).toBeVisible();
    await page.getByRole('button', { name: 'Add note' }).click();
    await expect(page.getByText('Note added.')).toBeVisible();
    await page.getByRole('button', { name: 'Load the current version' }).click();
    // A staff correction keeps the submitted copy and sends nothing.
    await page.getByRole('button', { name: 'Edit pitch' }).click();
    await expect(page.getByText('You are editing this. Anyone else who opens it can only read it.', { exact: true })).toBeVisible();
    const presenterName = page.getByLabel('Lead presenter name', { exact: true });
    await presenterName.fill('Example Presenter');
    await page.getByLabel('Title', { exact: true }).fill(`${fixture.title} (edited)`);
    await expect(presenterName).toHaveValue('Example Presenter');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Changes saved. The submitted copy is kept. No email was sent.')).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: `${fixture.title} (edited)` })).toBeVisible();
    expect((await ref.get()).data()).toMatchObject({
      title: `${fixture.title} (edited)`,
      presenters: [{ name: 'Example Presenter', email, lead: true }],
      submitted: { title: fixture.title },
    });
    await page.getByLabel('Title', { exact: true }).waitFor({ state: 'detached' });
    const decisionSince = mailFileSize();
    await page.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(page.getByText('Accepted. No email was sent.')).toBeVisible();
    // Issue #324: a decision sends nothing until staff preview and confirm its email.
    await expect(page.getByText('No email was sent for this pitch.')).toBeVisible();
    expect(taggedMailSince(decisionSince, email, 'pitch.accepted')).toHaveLength(0);
    await page.getByText('Prepare the acceptance email', { exact: true }).click();
    await page.getByLabel('Note to the submitter (optional)', { exact: true }).fill('Plan for 45 minutes.');
    await page.getByRole('button', { name: 'Preview the acceptance email' }).click();
    const preview = page.getByRole('region', { name: 'Preview of the acceptance email' });
    await expect(preview).toBeFocused();
    await expect(preview).toContainText('Plan for 45 minutes.');
    await expect(preview).not.toContainText('PRIVATE-STAFF-NOTE');
    // The fixture has no Firebase identity, like an imported pitch.
    await expect(preview).toContainText('This address came from an imported CSV. Nobody verified it.');
    await expect(page.getByRole('button', { name: 'Send the acceptance email' })).toBeDisabled();
    await page.getByRole('checkbox', { name: `I reviewed this email. Send it to ${email}.` }).check();
    await page.getByRole('button', { name: 'Send the acceptance email' }).click();
    await expect(page.getByText(`Acceptance email sent to ${email}.`)).toBeVisible();
    await expect(page.getByText('Sent', { exact: true })).toBeVisible();
    const accepted = await waitForTaggedMail(decisionSince, email, 'pitch.accepted');
    expect(accepted.text).toContain('Plan for 45 minutes.');
    expect(`${accepted.subject} ${accepted.text} ${accepted.html}`).not.toContain('PRIVATE-STAFF-NOTE');
    await expect(page.getByText('Prepare the acceptance email', { exact: true })).toHaveCount(0);
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Session pitches', exact: true })).toBeVisible();
    await page.getByRole('group', { name: 'Show pitches' }).getByRole('button', { name: /^Accepted/ }).click();
    const row = page.getByRole('button', { name: `${fixture.title} (edited)`, exact: false }).first();
    await expect(row).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Download pitches' }).click();
    const file = await download;
    const text = await fs.readFile(await file.path(), 'utf8');
    expect(text).toContain(fixture.title);
    expect(text).not.toMatch(/PRIVATE-STAFF-NOTE|privateNotes|uid|reviewedBy/);
    await row.click();
    await expect(page.getByRole('heading', { name: 'Create session and speaker drafts' })).toBeVisible();
    await expect(page.getByLabel('Lead presenter first name', { exact: true })).not.toHaveValue('');
    await page.getByLabel('Lead presenter first name', { exact: true }).fill('Example');
    await page.getByLabel('Lead presenter last name', { exact: true }).fill('Presenter');
    await expect(page.getByRole('checkbox', { name: 'Invite the presenters now' })).toBeChecked();
    const inviteSince = mailFileSize();
    const dayId = (await db.collection('config').doc('event').get()).data().days[0].id;
    await page.getByLabel('Event day', { exact: true }).selectOption(dayId);
    await page.getByLabel('Start time', { exact: true }).fill('10:00');
    await page.getByLabel('End time', { exact: true }).fill('11:00');
    await page.getByRole('checkbox', { name: /I reviewed the proposal/ }).check();
    await page.getByRole('button', { name: 'Create drafts', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Review session draft' })).toBeVisible();
    await expect(page.getByText(`Invite sent to ${email}.`, { exact: false })).toBeVisible();
    const invite = await waitForTaggedMail(inviteSince, email, 'speaker.invite');
    expect(invite.text).toContain('/speaker/accept');
    const converted = (await ref.get()).data().conversion;
    expect(converted).toMatchObject({ speakerIds: [converted.speakerId], createdSpeakerIds: [converted.speakerId] });
    expect((await db.collection('cmsSchedule').doc(converted.sessionId).get()).exists).toBe(false);
    expect((await db.collection('cmsSchedule_drafts').doc(converted.sessionId).get()).data()).toMatchObject({ visible: false, status: 'dirty', speakerIds: [converted.speakerId] });
    expect((await db.collection('speakers').doc(converted.speakerId).get()).data()).toMatchObject({ firstName: 'Example', lastName: 'Presenter', status: 'invited', uid: null });
    expect((await db.collection('speakers_public').doc(converted.speakerId).get()).exists).toBe(false);
    await page.getByLabel('Add a note', { exact: true }).fill('Post-conversion review');
    await page.getByRole('button', { name: 'Add note' }).click();
    await expect(page.getByText('Note added.')).toBeVisible();
    const afterNotes = (await ref.get()).data();
    expect(afterNotes.reviewNotes.at(-1)).toMatchObject({ text: 'Post-conversion review' });
    await ref.update({ reviewRevision: afterNotes.reviewRevision + 1, privateNotes: 'Another reviewer after conversion' });
    await expect(page.getByText(/Someone else changed this pitch while you had it open/)).toBeVisible();
    await expect(page.getByText('Post-conversion review')).toBeVisible();
    const token = await adminIdToken();
    const retry = await callFunction('convertSessionPitch', { id, expectedRevision: converted.revision - 1, firstName: 'Example', lastName: 'Presenter', dayId, startTime: '10:00', endTime: '11:00' }, token);
    expect(retry).toMatchObject({ status: 200, body: { ...converted, replayed: true, invites: [] } });
    const denied = await callFunction('convertSessionPitch', { id: 'missing', expectedRevision: 0, firstName: 'Example', lastName: 'Presenter', dayId, startTime: '10:00', endTime: '11:00' }, token);
    expect(denied.status).toBe(404);
  } finally {
    const invites = await db.collection('speaker_invites').where('speakerId', '==', 'pitch-' + id).get();
    await Promise.all(invites.docs.map((doc) => doc.ref.delete()));
    await Promise.all(['session_pitches/' + id, 'session_pitches/pitch-ui-long-title', 'cmsSchedule_drafts/pitch-' + id, 'speakers/pitch-' + id, 'speaker_slugs/pitch-' + id].map((name) => db.doc(name).delete()));
    await callFunction('cmsEnsurePendingCounts', { force: true }, await adminIdToken());
  }
});

test('an Airtable grid CSV previews mapped answers and updates a pitch by source ID', async ({ page }) => {
  const token = await adminIdToken();
  const source = 'airtable-grid';
  const firstRow = {
    externalId: 'recDemoPitch001', email: 'external-pitch@example.test', title: 'Reporting, together',
    description: 'Share a plan and collect evidence.\nDiscuss "what comes next" with readers.',
    organization: 'Example newsroom', format: 'Workshop', consent: true, track: 'Audience, Data',
    accessNeeds: 'Access plan.pdf (https://files.example.test/access-plan.pdf)', notes: '10/19/2026 9:00am',
  };
  expect((await callFunction('importSessionPitches', { source, rows: [{ ...firstRow, consent: false }] }, token)).status).toBe(400);
  await signIn(page, 'e2e-admin@example.test');
  await page.goto('/admin/pitches/import');
  await expect(page.getByRole('heading', { name: 'Import proposals from CSV' })).toBeVisible();
  await expect(page.getByText('Using Airtable? Download your view as CSV and upload it here.')).toBeVisible();
  await page.getByLabel('Source name', { exact: true }).fill(source);
  const buffer = await fs.readFile(new URL('./fixtures/airtable-pitches.csv', import.meta.url));
  await page.getByLabel('Proposal CSV', { exact: true }).setInputFiles({ name: 'airtable-pitches.csv', mimeType: 'text/csv', buffer });
  const columns = page.getByRole('region', { name: 'Match proposal columns' });
  await expect(columns).toBeVisible();
  await page.getByRole('button', { name: 'Other proposal answers', exact: true }).click();
  for (const [label, header] of [
    ['Source ID (required)', 'Record identifier'], ['Email (required)', 'Presenter contact'],
    ['Proposal title (required)', 'Working title'], ['Description (required)', 'Proposal text'],
    ['Organization', 'Host organization'], ['Format', 'Session format'], ['Consent (required)', 'Permission'],
    ['Track', 'Track selections'], ['Accessibility needs', 'Access plan'], ['Notes', 'Available from'],
  ]) {
    await columns.getByLabel(label, { exact: true }).selectOption(header);
  }
  await page.getByRole('button', { name: 'Review proposals', exact: true }).click();
  await expect(page.getByText('2 proposals ready for review.')).toBeVisible();
  await expect(page.getByText(firstRow.description, { exact: true })).toBeVisible();
  await expect(page.getByText(`Track — ${firstRow.track}`, { exact: true })).toBeVisible();
  await expect(page.getByText(`Accessibility needs — ${firstRow.accessNeeds}`, { exact: true })).toBeVisible();
  await expect(page.getByText('Notes — 2026-10-20 14:30', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import reviewed proposals' })).toBeDisabled();
  const pitches = adminDb().collection('session_pitches').where('source', '==', source);
  try {
    await page.getByRole('checkbox', { name: /I reviewed these proposals/ }).check();
    await page.getByRole('button', { name: 'Import reviewed proposals' }).click();
    await expect(page.getByText('Added 2. Updated 0. Unchanged 0. No emails were sent.')).toBeVisible();
    const stored = await pitches.get();
    expect(stored.size).toBe(2);
    const original = stored.docs.find((doc) => doc.data().externalId === firstRow.externalId);
    expect(original?.data()).toMatchObject({ ...firstRow, consent: { version: 'source-form' } });
    expect(await callFunction('importSessionPitches', { source, rows: [firstRow] }, token)).toMatchObject({ status: 200, body: { imported: 0, updated: 0, unchanged: 1 } });
    const changed = { ...firstRow, title: 'Reporting together, revised' };
    expect(await callFunction('importSessionPitches', { source, rows: [changed] }, token)).toMatchObject({ status: 200, body: { imported: 0, updated: 1, unchanged: 0 } });
    expect((await original.ref.get()).data()).toMatchObject({ title: changed.title, reviewRevision: 1 });
    expect((await pitches.get()).size).toBe(2);
    await page.getByRole('link', { name: 'Back to the queue' }).click();
    // The queue is a table at this width; its phone cards are hidden.
    const updated = page.getByRole('row').filter({ hasText: changed.title });
    await expect(updated.getByText('Updated from source')).toBeVisible();
  } finally {
    await Promise.all((await pitches.get()).docs.map((doc) => doc.ref.delete()));
  }
});

test('closed call retains entries and six themes work in both modes', async ({ page }) => {
  page.on('pageerror', (err) => console.error('Browser error:', err.message));
  const themeRef = adminDb().collection('config').doc('theme');
  const themeBefore = (await themeRef.get()).data();
  try {
  await page.goto('/pitch');
  await page.getByLabel('Session title', { exact: true }).fill('Keep my idea');
  await adminDb().collection('config').doc('pitch_call').set({ enabled: true, closesAt: '2000-01-01T00:00:00Z' });
  await expect(page.getByText('Submissions are closed', { exact: true })).toBeVisible();
  await expect(page.getByText('Submissions are closed. You cannot submit a pitch now.', { exact: false })).toBeVisible();
  await expect(page.getByLabel('Session title', { exact: true })).toHaveValue('Keep my idea');
  // Use the live theme owner so each preset and mode reaches the form.
  for (const style of ['civic', 'newsroom', 'broadsheet', 'atlas', 'field-guide', 'zine']) {
    for (const mode of ['light', 'dark']) {
      await adminDb().collection('config').doc('theme').update({ preset: style, mode });
      await page.goto('/pitch');
      await expect(page.locator('html')).toHaveAttribute('data-theme', style);
      await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
      await expect(page.getByRole('heading', { name: 'Pitch a session' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  }
  } finally { await themeRef.set(themeBefore); }
});

test('an external form call links out from the home page and /pitch, then leaves when closed', async ({ page }) => {
  page.on('pageerror', (err) => console.error('Browser error:', err.message));
  const ref = adminDb().collection('config').doc('pitch_call');
  const form = 'https://airtable.com/appExample/shrExample';
  await ref.set({ enabled: true, closesAt: '2030-11-30T23:59:59Z', externalFormUrl: form });
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const action = page.getByRole('link', { name: 'Pitch a session' });
    await expect(action).toBeVisible();
    await shot(page, `external-home-${viewport.width}`);
    await action.click();
    await expect(page).toHaveURL(/\/pitch$/);
    const link = page.getByRole('link', { name: /Open the pitch form/ });
    await expect(link).toHaveAttribute('href', form);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(page.getByLabel('Session title', { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(page, `external-pitch-${viewport.width}`);
  }
  await ref.set({ enabled: true, closesAt: '2000-01-01T00:00:00Z', externalFormUrl: form });
  await expect(page.getByText('Submissions are closed', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /Open the pitch form/ })).toHaveCount(0);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Pitch a session' })).toHaveCount(0);
  await ref.set({ enabled: true, closesAt: '2030-11-30T23:59:59Z' });
});

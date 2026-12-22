// Change requests (issue #188), on the real surface.
//
// The done line crosses the flag, the footer, the endpoint, the rules, the
// audit trail and the admin page, so only the emulators prove it. A visitor
// signs in through the real sign-in page. With the flag off (the seeded
// default) the footer offers nothing and the endpoint refuses a direct POST.
// With the flag on, the visitor sends a request from the footer by keyboard,
// and a staff account finds it on the admin page, moves it on, and removes
// it; every step leaves its admin_logs row, read back with the Admin SDK.
// The rate limit is driven against the real endpoint with the visitor's own
// token. Turning the flag off again refuses the very next request, and once
// staff delete the visitor's account, its still-valid token is refused.
//
// Issue #330: with an operator's email settings on, the visitor gets an
// acknowledgement, follows the request on their own page, and gets one
// outcome email when staff mark it done; staff write a reply and a checked
// result link, and the visitor reads both. The requester's read never holds
// another requester's request or any identity.
//
// config/bootstrap and config/features are restored when the file is done,
// because later specs sign in as the seeded operator and read the flags.
import { test, expect } from './fixtures.mjs';
import {
  APP_BASE_URL, adminDb, adminIdToken, callFunction, ensureUser, idTokenFor, mailFileSize, signIn,
  taggedMailSince, waitForTaggedMail,
} from './helpers.mjs';

const VISITOR_EMAIL = 'e2e-change-visitor@example.test';
const STAFF_EMAIL = 'e2e-change-staff@example.test';

const footerButton = (page) =>
  page.locator('footer').getByRole('button', { name: 'Request a change' });

async function setFlag(on) {
  await adminDb().collection('config').doc('features').set({ changeRequests: on }, { merge: true });
}

test.describe.serial('change requests', () => {
  const stamp = Date.now();
  const message = `The travel page lists the wrong hotel (${stamp}).`;
  let seededBootstrap;
  let seededFeatures;
  let visitorUid;
  let visitorToken;
  let visitor;
  let staff;
  let requestId;

  test.beforeAll(async ({ browser }) => {
    // Two sign-ins through the real page, each waiting on an emailed code.
    test.setTimeout(120_000);
    const config = adminDb().collection('config');
    seededBootstrap = (await config.doc('bootstrap').get()).data();
    seededFeatures = (await config.doc('features').get()).data();
    await config.doc('bootstrap').set({
      ...seededBootstrap,
      staffEmails: [...(seededBootstrap.staffEmails ?? []), STAFF_EMAIL],
    });

    // Sign in first: the sign-in creates the account, and an account made
    // beforehand would get a registration prompt that the code reader could
    // take for the code.
    visitor = await (await browser.newContext()).newPage();
    await signIn(visitor, VISITOR_EMAIL);
    staff = await (await browser.newContext()).newPage();
    await signIn(staff, STAFF_EMAIL);

    visitorUid = await ensureUser(VISITOR_EMAIL);
    visitorToken = await idTokenFor(visitorUid);
    // A retried run starts with a fresh rate-limit window.
    await adminDb().collection('change_request_rate_limits').doc(visitorUid).delete();
  });

  test.afterAll(async () => {
    await visitor?.context().close();
    await staff?.context().close();
    const db = adminDb();
    const config = db.collection('config');
    if (seededBootstrap) await config.doc('bootstrap').set(seededBootstrap);
    if (seededFeatures) await config.doc('features').set(seededFeatures);
    const left = await db.collection('change_requests').where('uid', '==', visitorUid ?? '').get();
    await Promise.all(left.docs.map((doc) => doc.ref.delete()));
    await db.collection('change_requests').doc(`staff${stamp}`).delete();
    await db.collection('change_request_settings').doc('notices').delete();
    if (visitorUid) await db.collection('change_request_rate_limits').doc(visitorUid).delete();
  });

  test('no form is reachable with the flag off', async () => {
    // New sites start with change requests on; an operator can turn them off.
    await setFlag(false);

    // The public footer offers nothing to a signed-in visitor.
    await visitor.goto('/');
    await expect(visitor.locator('footer')).toBeVisible();
    await expect(footerButton(visitor)).toHaveCount(0);

    // The admin page states the flag and draws no form.
    await staff.goto('/admin/change-requests');
    await expect(staff.getByRole('heading', { level: 1, name: 'Change requests' })).toBeVisible();
    await expect(staff.getByText('Change requests: Off. Only an operator can change this setting.')).toBeVisible();
    await expect(staff.getByRole('button', { name: 'Send request' })).toHaveCount(0);
    await expect(staff.getByLabel('What should change?')).toHaveCount(0);

    // A direct POST is refused by the server, and nothing is written.
    const refused = await callFunction('submitChangeRequest', { message: 'Direct.', submissionKey: `direct${stamp}` }, visitorToken);
    expect(refused.status).toBe(404);
    expect(refused.body.error.code).toBe('not-found');
    expect((await adminDb().collection('change_requests').doc(`direct${stamp}`).get()).exists).toBe(false);
    expect((await adminDb().collection('change_request_rate_limits').doc(visitorUid).get()).exists).toBe(false);
  });

  test('a visitor sends a request from the footer by keyboard, and it writes an audit row', async () => {
    await setFlag(true);
    await visitor.setViewportSize({ width: 390, height: 640 });
    await visitor.goto('/faq');
    const button = footerButton(visitor);
    await expect(button).toBeVisible();

    await button.focus();
    await visitor.keyboard.press('Enter');
    await expect(visitor.getByRole('dialog', { name: 'Request a change' })).toBeVisible();
    // The heading, and so the dialog's name, becomes "Request sent" after a send.
    const dialog = visitor.getByRole('dialog');
    const field = dialog.getByLabel('What should change?');
    await expect(field).toBeFocused();
    await visitor.keyboard.type(message);
    await dialog.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
    });
    const bounds = await dialog.boundingBox();
    expect(Math.round(bounds.x)).toBe(0);
    expect(Math.round(bounds.width)).toBe(390);
    expect(Math.round(bounds.y + bounds.height)).toBe(640);
    const close = dialog.getByRole('button', { name: 'Close', exact: true });
    expect((await close.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await close.click();
    await expect(dialog.getByText('Discard your draft?')).toBeVisible();
    await dialog.getByRole('button', { name: 'Keep writing' }).click();
    await expect(field).toHaveValue(message);
    await expect(field).toBeFocused();
    await visitor.keyboard.press('Tab');
    const pageField = dialog.getByLabel('Page (optional)');
    await expect(pageField).toBeFocused();
    await expect(pageField).toHaveValue('/faq');
    await visitor.keyboard.press('Tab');
    await expect(dialog.getByLabel('Screenshots (optional)')).toBeFocused();
    await visitor.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await visitor.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Send request' })).toBeFocused();
    await visitor.keyboard.press('Enter');

    await expect(visitor.getByRole('dialog', { name: 'Request sent' })).toBeVisible();
    await expect(dialog.getByRole('status')).toHaveText('We got your request. The event team will read it.');
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
    await visitor.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeFocused();

    // The store holds the token's identity and the text; the audit row holds neither text.
    const stored = await adminDb().collection('change_requests').where('uid', '==', visitorUid).get();
    expect(stored.size).toBe(1);
    requestId = stored.docs[0].id;
    expect(stored.docs[0].data()).toMatchObject({
      message, page: '/faq', status: 'new', uid: visitorUid, email: VISITOR_EMAIL,
    });
    const rows = await adminDb().collection('admin_logs').where('docPath', '==', `change_requests/${requestId}`).get();
    expect(rows.docs.map((doc) => doc.data())).toEqual([
      expect.objectContaining({ action: 'submitChangeRequest', uid: visitorUid, email: VISITOR_EMAIL }),
    ]);
    expect(JSON.stringify(rows.docs.map((doc) => doc.data()))).not.toContain(String(stamp));
  });

  test('staff find it on the admin page, move it on, and remove it outright; each step writes a row', async () => {
    await staff.goto('/admin/change-requests');
    await expect(staff.getByRole('button', { name: 'Send request' })).toBeVisible();
    const row = staff.getByRole('listitem').filter({ hasText: message });
    await expect(row).toBeVisible();
    await expect(row).toContainText('New');
    await expect(row.getByRole('link', { name: VISITOR_EMAIL })).toHaveAttribute('href', `mailto:${VISITOR_EMAIL}`);
    await expect(row).toContainText('/faq');

    await row.getByRole('button', { name: 'Mark in progress' }).click();
    await expect(row.getByRole('button', { name: 'Mark done' })).toBeVisible();
    await expect(row).toContainText('In progress');
    const ref = adminDb().collection('change_requests').doc(requestId);
    await expect.poll(async () => (await ref.get()).data()?.status).toBe('in_progress');
    expect((await ref.get()).data().updatedBy).toBe(STAFF_EMAIL);

    await row.getByRole('button', { name: 'Remove' }).click();
    await expect(row.getByText('The request and its text are deleted. The admin log keeps who sent it and when. This cannot be undone.')).toBeVisible();
    await row.getByRole('button', { name: 'Remove this request' }).click();
    await expect(staff.getByText('Request removed.')).toBeVisible();
    await expect(staff.getByRole('listitem').filter({ hasText: message })).toHaveCount(0);
    await expect(staff.getByRole('heading', { level: 2, name: 'Requests', exact: true })).toBeFocused();
    await expect.poll(async () => (await ref.get()).exists).toBe(false);

    const rows = await adminDb().collection('admin_logs').where('docPath', '==', `change_requests/${requestId}`).get();
    const actions = rows.docs.map((doc) => doc.data());
    expect(actions).toHaveLength(3);
    expect(actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'submitChangeRequest', email: VISITOR_EMAIL }),
      expect.objectContaining({ action: 'updateChangeRequestStatus', email: STAFF_EMAIL }),
      expect.objectContaining({ action: 'deleteChangeRequest', email: STAFF_EMAIL }),
    ]));
    // The removal left no copy of the text anywhere in the log.
    expect(JSON.stringify(actions)).not.toContain(String(stamp));
  });

  test('the public path is rate limited: the sixth request in 15 minutes is refused', async () => {
    // One request in this window already: the footer send above.
    for (let i = 1; i < 5; i += 1) {
      const sent = await callFunction('submitChangeRequest', { message: `Burst ${i}.`, submissionKey: `burst${stamp}${i}` }, visitorToken);
      expect(sent.status, `request ${i + 1}`).toBe(201);
    }
    const limited = await callFunction('submitChangeRequest', { message: 'One too many.', submissionKey: `burst${stamp}6` }, visitorToken);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('rate-limited');
    expect(limited.body.error.retryAfterSeconds).toBeGreaterThan(0);
    // The wait the reader sees is the server's window, in whole minutes, rounded up.
    const minutes = Math.ceil(limited.body.error.retryAfterSeconds / 60);
    expect(limited.body.error.message).toBe(
      `Too many change requests. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
    );
    expect((await adminDb().collection('change_requests').doc(`burst${stamp}6`).get()).exists).toBe(false);
    const logged = await adminDb().collection('admin_logs').where('docPath', '==', `change_requests/burst${stamp}6`).get();
    expect(logged.size).toBe(0);

    // The footer states the refusal in the server's words.
    await visitor.goto('/');
    await footerButton(visitor).click();
    const dialog = visitor.getByRole('dialog', { name: 'Request a change' });
    await dialog.getByLabel('What should change?').fill('Still one too many.');
    await dialog.getByRole('button', { name: 'Send request' }).click();
    await expect(dialog.getByRole('alert')).toHaveText(/^Too many change requests\. Try again in \d+ minutes?\.$/);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  });

  test('turning the flag off takes the footer control away and refuses the next request at once', async () => {
    await setFlag(false);
    await expect(footerButton(visitor)).toHaveCount(0);
    await adminDb().collection('change_request_rate_limits').doc(visitorUid).delete();
    const refused = await callFunction('submitChangeRequest', { message: 'After the flag.', submissionKey: `after${stamp}` }, visitorToken);
    expect(refused.status).toBe(404);
    expect((await adminDb().collection('change_requests').doc(`after${stamp}`).get()).exists).toBe(false);
  });

  test('the requester follows progress on their own page and gets one email per step', async () => {
    test.setTimeout(120_000);
    await setFlag(true);
    const followMessage = `Please fix the parking map (${stamp}).`;
    const requestsUrl = `${APP_BASE_URL}/profile/change-requests`;
    const resultUrl = `${APP_BASE_URL}/faq`;

    // An operator turns both emails on through the real endpoint.
    const operatorToken = await adminIdToken();
    const current = await adminDb().collection('change_request_settings').doc('notices').get();
    const saved = await callFunction('saveChangeRequestNoticeSettings', {
      acknowledgement: 'automatic', outcome: 'automatic', expectedRevision: current.exists ? current.data().revision : 0,
    }, operatorToken);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const since = mailFileSize();

    // The visitor sends a request and gets the acknowledgement. It links to
    // their own page and quotes nothing of the request.
    await visitor.goto('/faq');
    await footerButton(visitor).click();
    const dialog = visitor.getByRole('dialog', { name: 'Request a change' });
    await dialog.getByLabel('What should change?').fill(followMessage);
    await dialog.getByRole('button', { name: 'Send request' }).click();
    await expect(visitor.getByRole('dialog', { name: 'Request sent' })).toBeVisible();
    const received = await waitForTaggedMail(since, VISITOR_EMAIL, 'changeRequest.received');
    const linkLine = received.text.split('\n').find((line) => line.startsWith('http'));
    expect(linkLine).toBe(requestsUrl);
    expect(`${received.subject} ${received.text} ${received.html}`).not.toContain(String(stamp));

    // The dialog's link opens the visitor's page, which shows the request.
    await visitor.getByRole('link', { name: 'See your change requests' }).click();
    await expect(visitor).toHaveURL(requestsUrl);
    await expect(visitor.getByRole('dialog')).toHaveCount(0);
    const item = visitor.getByRole('listitem').filter({ has: visitor.getByRole('heading', { level: 2 }) }).filter({ hasText: followMessage });
    await expect(item).toContainText('Status: Received');

    // Staff move it on and mark it done: one outcome email.
    const stored = await adminDb().collection('change_requests').where('uid', '==', visitorUid).where('message', '==', followMessage).get();
    expect(stored.size).toBe(1);
    const id = stored.docs[0].id;
    await staff.goto('/admin/change-requests?status=all');
    await expect(staff.getByText('The acknowledgement email is on. The outcome email is on.')).toBeVisible();
    const row = staff.getByRole('listitem').filter({ hasText: followMessage }).first();
    await row.getByRole('button', { name: 'Mark in progress' }).click();
    await row.getByRole('button', { name: 'Mark done' }).click();
    await expect(row.getByRole('button', { name: 'Reopen' })).toBeVisible();
    const done = await waitForTaggedMail(since, VISITOR_EMAIL, 'changeRequest.done');
    expect(done.subject).toMatch(/is marked done$/);
    expect(done.text.split('\n').find((line) => line.startsWith('http'))).toBe(requestsUrl);
    await expect(row.getByRole('list', { name: 'Emails to the requester' })).toContainText('Done email');

    // Staff write a reply and a result link they checked on this site.
    await row.getByRole('button', { name: 'Reply and result link' }).click();
    await row.getByLabel('Reply to the requester (optional)', { exact: true }).fill('We fixed the parking map.');
    await row.getByLabel('Result link (optional)', { exact: true }).fill(resultUrl);
    await row.getByLabel('I opened this link and it shows the change.', { exact: true }).check();
    await row.getByRole('button', { name: 'Save the reply and link' }).click();
    await expect(row.getByText('Reply and link saved.')).toBeVisible();

    // The visitor reads the outcome, the reply, the link and the history.
    await visitor.getByRole('button', { name: 'Refresh' }).click();
    await expect(item).toContainText('Status: Done');
    await expect(item.getByText('We fixed the parking map.')).toBeVisible();
    await expect(item.getByRole('link', { name: 'See the result' })).toHaveAttribute('href', resultUrl);
    await expect(item.getByRole('list', { name: 'History' }).getByRole('listitem')).toHaveCount(3);

    // One email per step, whatever else happened.
    expect(taggedMailSince(since, VISITOR_EMAIL, 'changeRequest.received')).toHaveLength(1);
    expect(taggedMailSince(since, VISITOR_EMAIL, 'changeRequest.done')).toHaveLength(1);

    // Isolation: a staff member's own request stays out of the visitor's
    // read, and the read holds no address, uid or staff field.
    const staffToken = await idTokenFor(await ensureUser(STAFF_EMAIL));
    const staffSent = await callFunction('submitChangeRequest', { message: `Staff request (${stamp}).`, submissionKey: `staff${stamp}` }, staffToken);
    expect(staffSent.status).toBe(201);
    const mine = await callFunction('listMyChangeRequests', {}, visitorToken);
    expect(mine.status).toBe(200);
    expect(mine.body.requests.map((request) => request.id)).toContain(id);
    expect(mine.body.requests.map((request) => request.id)).not.toContain(`staff${stamp}`);
    const text = JSON.stringify(mine.body);
    for (const secret of [VISITOR_EMAIL, STAFF_EMAIL, visitorUid, 'notices', 'resultCheckedBy']) {
      expect(text).not.toContain(secret);
    }
    await adminDb().collection('change_request_settings').doc('notices').delete();
    await setFlag(false);
  });

  // Review finding 6: deleting an account removes its change requests, so
  // the deleted person's open session, whose token is still valid, must not
  // store a new one. The Auth emulator refuses a deleted user's token even
  // without the revocation check, so this pins the surface; the unit test in
  // changeRequests.test.cjs pins that the endpoint asks for the check.
  test('a deleted account’s open session cannot send a request', async () => {
    await setFlag(true);
    const staffToken = await idTokenFor(await ensureUser(STAFF_EMAIL));
    const { registrationStatus = null, approvalSource = null } = (await adminDb().doc(`users/${visitorUid}`).get()).data();
    const deleted = await callFunction('deleteAttendee', { uid: visitorUid, expected: { registrationStatus, approvalSource } }, staffToken);
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);

    const refused = await callFunction('submitChangeRequest', { message: 'After the delete.', submissionKey: `gone${stamp}` }, visitorToken);
    expect(refused.status).toBe(401);
    expect((await adminDb().collection('change_requests').doc(`gone${stamp}`).get()).exists).toBe(false);
    const left = await adminDb().collection('change_requests').where('uid', '==', visitorUid).get();
    expect(left.size).toBe(0);
    await setFlag(false);
  });
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb: makeBareFakeDb } = require('../cms/firestoreFake.cjs');

// requireAdmin reads config/bootstrap LIVE from the db it is handed (issue
// #186 review: it fails closed on an absent document), so every fake this
// file builds carries the document the file's getConfig describes.
const BOOTSTRAP_DOC = { adminEmails: ['admin@example.com'], staffEmails: ['staff@example.com'] };
const makeFakeDb = (seed = {}) => makeBareFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC, ...seed });
const approval = require('./approval.cjs');
const { createEmailCore } = require('../email/send.cjs');

const QUIET = { warn() {}, error() {}, info() {} };
const T0 = new Date('2026-08-20T10:00:00.000Z');
const ADMIN = 'admin@example.com';

function makeRes() {
  const res = {
    statusCode: null, body: null, headers: {},
    set(n, v) { res.headers[n] = v; return res; },
    status(c) { res.statusCode = c; return res; },
    json(p) { res.body = p; return res; },
  };
  return res;
}

const auth = {
  async verifyIdToken(token) {
    const table = {
      admin: { uid: 'admin-1', email: ADMIN, email_verified: true },
      ada: { uid: 'uid-ada', email: 'attendee@example.com', email_verified: true },
      'admin-unverified': { uid: 'admin-1', email: ADMIN, email_verified: false },
    };
    if (!table[token]) throw new Error('invalid token');
    return table[token];
  },
};

const getConfig = async () => ({ bootstrap: { adminEmails: [ADMIN] }, features: {} });

const req = (token, body = { uid: 'uid-ada' }, method = 'POST') => ({
  method,
  headers: token ? { authorization: `Bearer ${token}` } : {},
  body,
});

function seeded(overrides = {}) {
  return makeFakeDb({
    'users/uid-ada': {
      uid: 'uid-ada', registrationStatus: 'pending', approvalSource: null, ...overrides,
    },
  });
}

/** A handler, called from an up-to-date list unless the body says what the list showed. */
const fromCurrentList = (create) => (deps) => (request, res) => {
  const stored = deps.db.read('users', 'uid-ada');
  const expected = { registrationStatus: stored?.registrationStatus ?? null, approvalSource: stored?.approvalSource ?? null };
  return create(deps)({ ...request, body: { expected, ...request.body } }, res);
};
const createApproveUserHandler = fromCurrentList(approval.createApproveUserHandler);
const createRevokeUserHandler = fromCurrentList(approval.createRevokeUserHandler);
const approve = (db) => createApproveUserHandler({ db, auth, getConfig, now: () => T0, log: QUIET });
const revoke = (db) => createRevokeUserHandler({ db, auth, getConfig, now: () => T0, log: QUIET });

function adminLogs(db) {
  return db.ids('admin_logs').map((id) => db.read('admin_logs', id));
}

// ---------------------------------------------------------------------------
// The gate.
// ---------------------------------------------------------------------------

test('both endpoints refuse anyone who is not an admin', async () => {
  for (const handler of [approve, revoke]) {
    const db = seeded();
    const anon = makeRes();
    await handler(db)(req(null), anon);
    assert.equal(anon.statusCode, 401);

    const attendee = makeRes();
    await handler(db)(req('ada'), attendee);
    assert.equal(attendee.statusCode, 403);

    const unverified = makeRes();
    await handler(db)(req('admin-unverified'), unverified);
    assert.equal(unverified.statusCode, 403);

    assert.equal(db.read('users', 'uid-ada').registrationStatus, 'pending');
    assert.deepEqual(adminLogs(db), []);
  }
});

test('both endpoints are POST-only and require a uid', async () => {
  const db = seeded();
  const wrongMethod = makeRes();
  await approve(db)(req('admin', { uid: 'uid-ada' }, 'GET'), wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);

  const noUid = makeRes();
  await revoke(db)(req('admin', {}), noUid);
  assert.equal(noUid.statusCode, 400);
});

test('an unknown account is a 404, not a created one', async () => {
  const db = seeded();
  const res = makeRes();
  await approve(db)(req('admin', { uid: 'uid-nobody' }), res);
  assert.equal(res.statusCode, 404);
  assert.equal(db.read('users', 'uid-nobody'), undefined);
});

// ---------------------------------------------------------------------------
// approveUser — the §3.4 admin edges.
// ---------------------------------------------------------------------------

test('approveUser takes pending → approved with approvalSource "admin"', async () => {
  const db = seeded();
  const res = makeRes();

  await approve(db)(req('admin'), res);

  assert.equal(res.statusCode, 200);
  const { approvalId, ...response } = res.body;
  assert.match(approvalId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(response, {
    ok: true, uid: 'uid-ada', changed: true,
    registrationStatus: 'approved', approvalSource: 'admin',
    // The seeded account has no email address, so nothing was sent.
    emailed: false, emailProblem: null,
  });
  const stored = db.read('users', 'uid-ada');
  assert.equal(stored.registrationStatus, 'approved');
  assert.equal(stored.approvalSource, 'admin');
  assert.deepEqual(stored.updatedAt, T0);
});

test('Undo restores the exact earlier registration, once even with concurrent requests', async () => {
  for (const previous of [
    { registrationStatus: 'pending', approvalSource: null },
    { registrationStatus: 'ticketed', approvalSource: null },
    { registrationStatus: 'approved', approvalSource: 'ticket' },
    { registrationStatus: 'revoked', approvalSource: null, revocationReason: 'admin_revocation' },
  ]) {
    const db = seeded(previous);
    if (previous.registrationStatus === 'ticketed') {
      await db.collection('tickets').doc('seat').set({ status: 'valid', claimedByUid: 'uid-ada' });
    }
    const approvalResult = makeRes();
    await approve(db)(req('admin'), approvalResult);
    // A profile edit is safe to keep alongside the restored access.
    await db.collection('users').doc('uid-ada').update({ bio: 'New bio', updatedAt: new Date('2026-08-21T10:00:00.000Z') });
    const undo = approval.createUndoApprovalHandler({ db, auth, getConfig, now: () => T0, log: QUIET });
    const request = req('admin', { uid: 'uid-ada', approvalId: approvalResult.body.approvalId });
    const replies = [makeRes(), makeRes()];
    await Promise.all(replies.map((reply) => undo(request, reply)));
    assert.deepEqual(replies.map((reply) => reply.statusCode), [200, 200]);
    assert.equal(replies.filter((reply) => reply.body.changed).length, 1);
    for (const [field, value] of Object.entries(previous)) assert.equal(db.read('users', 'uid-ada')[field], value);
    assert.equal(db.read('users', 'uid-ada').bio, 'New bio');
  }
});

test('Undo refuses a later access decision and a new ticket behind an admin approval', async () => {
  for (const change of [
    async (db) => {
      await revoke(db)(req('admin'), makeRes());
      await approve(db)(req('admin'), makeRes());
    },
    (db) => db.collection('tickets').doc('new-seat').set({ status: 'valid', claimedByUid: 'uid-ada' }),
    (db) => db.collection('ticket_access_grants').doc('uid-ada').set({ revision: 2 }),
    (db) => db.collection('users').doc('uid-ada').update({ removedSpeakerId: 'speaker-example' }),
  ]) {
    const db = seeded();
    const approvalResult = makeRes();
    await approve(db)(req('admin'), approvalResult);
    await change(db);
    const res = makeRes();
    await approval.createUndoApprovalHandler({ db, auth, getConfig, log: QUIET })(
      req('admin', { uid: 'uid-ada', approvalId: approvalResult.body.approvalId }), res,
    );
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.error.code, 'edit-conflict');
    assert.equal(db.read('users', 'uid-ada').registrationStatus, 'approved');
  }
});

test('approveUser takes ticketed → approved', async () => {
  const db = seeded({ registrationStatus: 'ticketed' });
  const res = makeRes();
  await approve(db)(req('admin'), res);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'approved');
});

test('approveUser takes revoked → approved (admin_reapproval)', async () => {
  const db = seeded({ registrationStatus: 'revoked' });
  const res = makeRes();
  await approve(db)(req('admin'), res);
  assert.equal(res.statusCode, 200);
  const stored = db.read('users', 'uid-ada');
  assert.equal(stored.registrationStatus, 'approved');
  assert.equal(stored.approvalSource, 'admin');
});

test('approving an auto-approved account re-pins approvalSource to admin, so a refund cannot reverse it', async () => {
  const db = seeded({ registrationStatus: 'approved', approvalSource: 'ticket' });
  const res = makeRes();

  await approve(db)(req('admin'), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.changed, true);
  assert.equal(db.read('users', 'uid-ada').approvalSource, 'admin');
});

test('approving an already admin-approved account is an unchanged no-op', async () => {
  const db = seeded({ registrationStatus: 'approved', approvalSource: 'admin' });
  const res = makeRes();

  await approve(db)(req('admin'), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.changed, false);
  // Still audited: an admin pressed the button.
  assert.equal(adminLogs(db).length, 1);
});

// ---------------------------------------------------------------------------
// revokeUser.
// ---------------------------------------------------------------------------

test('revokeUser takes approved → revoked and CLEARS approvalSource (§3.4)', async () => {
  const db = seeded({ registrationStatus: 'approved', approvalSource: 'admin' });
  await db.collection('ticket_access_grants').doc('uid-ada').set({ policyRevision: 1, resources: { directory: true } });
  const res = makeRes();

  await revoke(db)(req('admin'), res);

  assert.equal(res.statusCode, 200);
  const stored = db.read('users', 'uid-ada');
  assert.equal(stored.registrationStatus, 'revoked');
  assert.equal(stored.approvalSource, null);
  assert.equal(db.read('ticket_access_grants', 'uid-ada'), undefined);
});

test('revokeUser takes ticketed → revoked', async () => {
  const db = seeded({ registrationStatus: 'ticketed' });
  const res = makeRes();
  await revoke(db)(req('admin'), res);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'revoked');
});

test('revoking a pending account is refused — the table has no such edge', async () => {
  const db = seeded({ registrationStatus: 'pending' });
  const res = makeRes();

  await revoke(db)(req('admin'), res);

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'invalid-transition');
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'pending');
});

test('staff decline a request to attend without approving it, and no email goes out', async () => {
  const requests = async () => ({ ...(await getConfig()), event: { registration: { registerAt: 'site' } } });
  const handler = (db, config, emails = []) => fromCurrentList(approval.createRevokeUserHandler)({
    db, auth, getConfig: config, sendEmail: async (message) => { emails.push(message); return { status: 'sent' }; }, now: () => T0, log: QUIET,
  });
  const db = seeded({ speakerId: null });
  const emails = [];
  const res = makeRes();
  await handler(db, requests, emails)(req('admin'), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.changed, true);
  const account = db.read('users', 'uid-ada');
  assert.deepEqual([account.registrationStatus, account.revocationReason, account.approvalSource], ['revoked', 'declined', null]);
  assert.deepEqual(emails, []);

  // Staff can still change their mind.
  const again = makeRes();
  await approve(db)(req('admin'), again);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'approved');

  // A speaker's account is not a request, and neither is one on an organization site.
  for (const [overrides, config] of [
    [{ speakerId: 'spk-1' }, requests],
    [{ speakerId: null }, async () => ({ ...(await requests()), features: { events: true } })],
  ]) {
    const other = seeded(overrides);
    const refused = makeRes();
    await handler(other, config)(req('admin'), refused);
    assert.equal(refused.statusCode, 409);
    assert.equal(other.read('users', 'uid-ada').registrationStatus, 'pending');
  }
});

test('a pending removed speaker can be revoked without being approved first', async () => {
  const db = seeded({ registrationStatus: 'pending', removedSpeakerId: 'spk-1' });
  const res = makeRes();

  await revoke(db)(req('admin'), res);

  assert.equal(res.statusCode, 200);
  const account = db.read('users', 'uid-ada');
  assert.equal(account.registrationStatus, 'revoked');
  assert.equal(account.revocationReason, 'admin_revocation');
});

test('revoking an already revoked account is an unchanged no-op', async () => {
  const db = seeded({ registrationStatus: 'revoked' });
  const res = makeRes();
  await revoke(db)(req('admin'), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.changed, false);
});

test('an admin can make an entitlement-loss revocation explicit before another purchase', async () => {
  const db = seeded({ registrationStatus: 'revoked', revocationReason: 'entitlement_lost' });
  const res = makeRes();
  await revoke(db)(req('admin'), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.changed, true);
  assert.equal(db.read('users', 'uid-ada').revocationReason, 'admin_revocation');
});

test('an account carrying an unknown status is refused by both endpoints', async () => {
  // The reference implementation's legacy vocabulary (`registered`,
  // `confirmed`, `ticket_only`) does not exist in v1 — a document carrying
  // one is not a state this table can transition out of.
  for (const handler of [approve, revoke]) {
    const db = seeded({ registrationStatus: 'ticket_only' });
    const res = makeRes();
    await handler(db)(req('admin'), res);
    assert.equal(res.statusCode, 409);
    assert.equal(db.read('users', 'uid-ada').registrationStatus, 'ticket_only');
  }
});

// ---------------------------------------------------------------------------
// Audit.
// ---------------------------------------------------------------------------

test('each accepted action writes one admin_logs row naming the actor and the account', async () => {
  const db = seeded();
  await approve(db)(req('admin'), makeRes());
  await revoke(db)(req('admin'), makeRes());

  const logs = adminLogs(db);
  assert.deepEqual(logs.map((row) => row.action).sort(), ['approveUser', 'revokeUser']);
  for (const row of logs) {
    assert.equal(row.docPath, 'users/uid-ada');
    assert.equal(row.uid, 'admin-1');
    assert.equal(row.email, ADMIN);
  }
});

test('a refused transition writes no audit row and no state', async () => {
  const db = seeded({ registrationStatus: 'pending' });
  await revoke(db)(req('admin'), makeRes());
  assert.deepEqual(adminLogs(db), []);
});

// ------------------------------------------------------- the two tiers (#186)

test('a staff admin may approve and revoke — attendees are staff work', async () => {
  const STAFF = 'staff@example.com';
  const staffAuth = {
    async verifyIdToken(token) {
      if (token === 'staff') return { uid: 'staff-1', email: STAFF, email_verified: true };
      throw new Error('invalid token');
    },
  };
  const tiered = async () => ({ bootstrap: { adminEmails: [ADMIN], staffEmails: [STAFF] }, features: {} });
  const db = seeded();
  const res = makeRes();
  await createApproveUserHandler({ db, auth: staffAuth, getConfig: tiered, now: () => T0, log: QUIET })(req('staff'), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'approved');
  assert.equal(adminLogs(db)[0].email, STAFF);
});

// ------------------------------------------------ attendee.approved (ADR 0008 §5)

const MAIL_CONFIG = {
  bootstrap: { adminEmails: [ADMIN] }, features: {},
  event: { name: 'Example Summit 2027' },
  tierA: { publicUrl: 'https://summit.example.org/' },
};
const NO_QUESTIONS = { revision: 1, standard: { organization: { enabled: false }, dietary: { enabled: false }, directoryListing: { enabled: false } }, custom: [] };
const ONE_QUESTION = { revision: 2, standard: { organization: { enabled: true } } };

async function approveWithMail(db, sendResult = { status: 'sent' }) {
  const sent = [];
  const res = makeRes();
  const sendEmail = async (message) => {
    sent.push(message);
    if (sendResult instanceof Error) throw sendResult;
    return sendResult;
  };
  await createApproveUserHandler({ db, auth, getConfig: async () => MAIL_CONFIG, sendEmail, now: () => T0, log: QUIET })(req('admin'), res);
  return { res, sent };
}
const withEmail = (form, user = {}) => makeFakeDb({
  'config/event': { name: 'Example Summit 2027', historicalDemo: false },
  'users/uid-ada': { uid: 'uid-ada', email: 'ada@example.org', displayName: 'Ada Lovelace', registrationStatus: 'pending', approvalSource: null, ...user },
  ...(form ? { 'config/registration_form': form } : {}),
});

test('an approval sends the attendee one attendee.approved email, once per account', async () => {
  const db = withEmail(ONE_QUESTION);
  const { res, sent } = await approveWithMail(db);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.emailed, true);
  assert.equal(sent.length, 1);
  const [mail] = sent;
  assert.equal(mail.to, 'ada@example.org');
  assert.equal(mail.tag, 'attendee.approved');
  assert.equal(mail.onceKey, 'attendee-approved:uid-ada');
  assert.equal(mail.subject, 'You are registered for Example Summit 2027');
  assert.match(mail.text, /https:\/\/summit\.example\.org\/dashboard/);
  assert.match(mail.text, /registration questions yet, answer them here:\nhttps:\/\/summit\.example\.org\/registration/);
  assert.match(mail.html, /<a href="https:\/\/summit\.example\.org\/registration">answer them here<\/a>/);
  assert.match(mail.html, /href="https:\/\/summit\.example\.org\/dashboard"/);
  // A second press is a no-op and sends nothing.
  const again = await approveWithMail(db);
  assert.equal(again.res.body.changed, false);
  assert.equal(again.sent.length, 0);
});

test('the registration line is left out when the form asks no questions', async () => {
  for (const form of [NO_QUESTIONS, null]) {
    const { sent } = await approveWithMail(withEmail(form));
    assert.equal(sent.length, 1);
    assert.doesNotMatch(sent[0].text, /registration questions/);
    assert.doesNotMatch(sent[0].html, /registration questions/);
  }
});

test('approval uses the stored locale and keeps its send-once key', async () => {
  const db = withEmail(ONE_QUESTION, { registrationLanguage: 'es' });
  const { res, sent } = await approveWithMail(db);
  assert.equal(res.statusCode, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].onceKey, 'attendee-approved:uid-ada');
  assert.match(sent[0].subject, /registro para Example Summit 2027/);
  assert.match(sent[0].html, /<html lang="es">/);
  assert.match(sent[0].text, /https:\/\/summit\.example\.org\/registration\?lang=es/);
  assert.equal((await approveWithMail(db)).sent.length, 0);
});

test('a failed email never fails the approval', async () => {
  const db = withEmail(ONE_QUESTION);
  const { res } = await approveWithMail(db, new Error('provider down'));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.emailed, false);
  assert.equal(res.body.emailProblem, 'unknown', 'a throw does not say whether it arrived');
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'approved');
  assert.deepEqual(db.read('users', 'uid-ada').approvalEmail, { state: 'unknown', round: 0 });
});

/** A site whose real email core sends through a provider that answers `answer`. */
function mailSite(user) {
  const db = withEmail(ONE_QUESTION, user);
  const site = { db, sent: [], answer: { status: 'failed', providerStatus: 422, error: 'refused' } };
  const provider = { name: 'test', async send(message) {
    site.sent.push(message);
    if (site.answer instanceof Error) throw site.answer;
    return site.answer;
  } };
  const getMailConfig = async () => ({ ...MAIL_CONFIG, ...site.config });
  const sendEmail = createEmailCore({ db, provider, getConfig: getMailConfig, log: QUIET }).send;
  const call = async (create, body) => {
    const res = makeRes();
    await create({ db, auth, getConfig: getMailConfig, sendEmail: site.sendEmail ?? sendEmail, now: () => T0, log: QUIET })(req('admin', { uid: 'uid-ada', ...body }), res);
    return res;
  };
  site.approve = async () => (await call(createApproveUserHandler)).body;
  site.revoke = async () => (await call(createRevokeUserHandler)).body;
  site.resend = async (seenRound, confirmed) => { const { body } = await call(approval.createResendApprovalEmailHandler, { seenRound, confirmed }); return body.outcome ?? body.error.code; };
  site.stored = () => db.read('users', 'uid-ada').approvalEmail;
  return site;
}

test('a refused approval email stays on the account, and staff send it again once', async () => {
  const site = mailSite();
  assert.deepEqual([(await site.approve()).emailProblem, site.stored()], ['refused', { state: 'refused', round: 0 }]);
  assert.equal(await site.resend(0), 'refused');
  assert.deepEqual(site.stored(), { state: 'refused', round: 1 });

  site.answer = { status: 'sent', providerMessageId: 'm' };
  assert.deepEqual((await Promise.all([site.resend(1), site.resend(1)])).sort(), ['resend-nothing', 'sent']);
  assert.equal(site.sent.length, 3);
  assert.deepEqual(site.stored(), { state: 'sent', round: 2 });
  assert.equal(await site.resend(2), 'resend-nothing');

  // A later approval of the same person sends nothing and reports no failure.
  await site.revoke();
  assert.equal(await site.resend(2), 'resend-nothing');
  assert.equal((await site.approve()).emailProblem, null);
  assert.equal(site.sent.length, 3);
  assert.deepEqual(adminLogs(site.db).filter(({ action }) => action === 'resendApprovalEmail').map(({ details }) => details.outcome), ['refused', 'sent']);
});

test('an approval email that may have arrived is sent again only when staff confirm', async () => {
  const site = mailSite();
  site.answer = new Error('timeout');
  assert.equal((await site.approve()).emailProblem, 'unknown');
  site.answer = { status: 'sent', providerMessageId: 'm' };
  assert.equal(await site.resend(0), 'resend-confirm');
  assert.equal(site.sent.length, 1);
  assert.equal(await site.resend(0, true), 'sent');
  assert.equal(site.sent.length, 2);
});

test('a refusal does not take back that an earlier approval email may have arrived', async () => {
  const site = mailSite();
  const refused = site.answer;
  site.answer = new Error('timeout');
  await site.approve();
  site.answer = refused;
  assert.equal(await site.resend(0, true), 'refused');
  assert.deepEqual(site.stored(), { state: 'unknown', round: 1 });
  assert.equal(await site.resend(1), 'resend-confirm');
  assert.equal(site.sent.length, 2);
});

test('a person approved again after a failed email still shows the failure', async () => {
  const site = mailSite();
  await site.approve();
  await site.revoke();
  assert.equal(await site.resend(0), 'resend-nothing', 'nobody tells a revoked person that they are approved');
  assert.equal((await site.approve()).emailProblem, 'refused');
  assert.equal(site.sent.length, 1);
});

test('a send again that stops half way, or that the site cannot make, leaves the mark', async () => {
  const site = mailSite();
  await site.approve();
  site.config = { features: { events: true } };
  assert.equal(await site.resend(0), 'resend-cannot-send');
  assert.deepEqual(site.stored(), { state: 'refused', round: 0 });
  site.config = null;
  site.sendEmail = async () => { throw new Error('the server stopped'); };
  assert.equal(await site.resend(0), 'internal');
  assert.deepEqual(site.stored(), { state: 'unknown', round: 1 });
});

test('only staff send an approval email again', async () => {
  const site = mailSite();
  await site.approve();
  const res = makeRes();
  await approval.createResendApprovalEmailHandler({ db: site.db, auth, getConfig, sendEmail: async () => assert.fail('sent'), log: QUIET })(req('ada', { uid: 'uid-ada', seenRound: 0 }), res);
  assert.equal(res.statusCode, 403);
});

test('an account without an email address is approved and sent nothing', async () => {
  const db = withEmail(ONE_QUESTION, { email: null });
  const { res, sent } = await approveWithMail(db);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.emailed, false);
  assert.equal(sent.length, 0);
});

test('a decision made from a list that showed another status changes nothing and names the status now', async () => {
  const db = seeded({ registrationStatus: 'revoked', approvalSource: null });
  const old = makeRes();
  await approve(db)(req('admin', { uid: 'uid-ada', expected: { registrationStatus: 'pending', approvalSource: null } }), old);
  assert.equal(old.statusCode, 409);
  assert.equal(old.body.error.message, 'Someone changed this since you opened it, so nothing was changed. This person’s access is revoked now.');
  const unsaid = makeRes();
  await approve(db)(req('admin', { uid: 'uid-ada', expected: undefined }), unsaid);
  assert.equal(unsaid.statusCode, 409);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'revoked');
  assert.deepEqual(adminLogs(db), []);

  const bought = seeded({ registrationStatus: 'approved', approvalSource: 'ticket' });
  const revokeOld = makeRes();
  await revoke(bought)(req('admin', { uid: 'uid-ada', expected: { registrationStatus: 'approved', approvalSource: 'admin' } }), revokeOld);
  assert.equal(revokeOld.statusCode, 409);
  assert.match(revokeOld.body.error.message, /approved through a ticket now/);
});

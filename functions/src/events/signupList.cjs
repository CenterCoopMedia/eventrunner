'use strict';

/**
 * The people signed up for one small event, for staff.
 *
 *   getEventSignups     POST { eventId } → { signups, cannotEmail, deletedAt,
 *                       deletedPeople, waiting }, oldest first, with the
 *                       ones who cancelled. deletedAt and deletedPeople say
 *                       when the site deleted the sign-ups of an old event,
 *                       and how many people held a place, or null. waiting
 *                       says why a deletion that is due waits, or null
 *                       (maintenance/signupRetention.cjs). Each sign-up has
 *                       a `notice` when its person did not get the last
 *                       email about the event (notices.cjs), and
 *                       `cannotEmail` says that this site cannot send any.
 *   exportEventSignups  POST { eventId } → { filename, csv, rowCount }.
 *   deleteEventSignup   POST { eventId, signupId } → { ok }: remove one
 *                       person's name and address, for a person who asks.
 *   resendEventNotice   POST { eventId, signupId, confirmed } → { outcome }:
 *                       send that last email again. `confirmed` is needed when
 *                       the first one may have arrived.
 *
 * WHAT LEAVES. Each answer names its fields, so a field added to the record
 * later stays private until it is added here. The cancel token acts for the
 * person, and the request keys are internal: neither goes to staff.
 *
 * THE FILE. An admin_logs row is written before the file leaves, and there is
 * no file without it (the rule in users/export.cjs).
 *
 * DELETING a person who holds a place gives the place back in the same
 * transaction. The accepted request keys stay under the record's id, with no
 * name, address or event, so a late copy of an old request cannot bring the
 * person back (signup.cjs). A new sign-up by that person works as any other.
 * Deleting again changes nothing. It sends no email, and the
 * audit row holds the record's id and never the name or address. The email
 * log keeps the address until its own sweep, 90 days after each email.
 */

const { requireAdmin } = require('../core/auth.cjs');
const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const { sendError, badRequest, methodNotAllowed, internal } = require('../core/errors.cjs');
const { eventClock } = require('../admin/exportRecords.cjs');
const { draftCollectionFor } = require('../cms/blockTypes.cjs');
const { internals: { escapeCell } } = require('../users/export.cjs');
const { SMALL_EVENTS_COLLECTION, smallEventSlugError } = require('shared/smallEvent');
const { SIGNUPS, TOTALS } = require('./signup.cjs');
const { EVENT_PRIVATE } = require('./meeting.cjs');
const { eventEmailProblem } = require('./eventEmail.cjs');
const { noticeStatus, resendNotice } = require('./notices.cjs');
const { NOTICES, readWaiting } = require('../maintenance/signupRetention.cjs');

const ADMIN_LOGS = 'admin_logs';
const FIELDS = ['name', 'email', 'status', 'registeredAt', 'cancelledAt', 'told', 'missed'];
const SIGNUP_ID_RE = /^[0-9a-f]{64}$/;

const isoOf = (value) => (value ? (value.toDate?.() ?? value).toISOString() : null);

/** @param {(signup: object) => object|null} [noticeOf] */
async function readSignups(db, eventId, noticeOf = () => null) {
  const snap = await db.collection(SIGNUPS).where('eventId', '==', eventId).select(...FIELDS).get();
  return snap.docs.map((doc) => {
    const { name, email, status, registeredAt, cancelledAt } = doc.data();
    return { id: doc.id, name, email, status, registeredAt: isoOf(registeredAt), cancelledAt: isoOf(cancelledAt), notice: noticeOf(doc.data()) };
  }).sort((a, b) => a.registeredAt.localeCompare(b.registeredAt) || a.id.localeCompare(b.id));
}

const columnsOn = ({ zone, at }) => [
  ['Name', ({ name }) => name],
  ['Email', ({ email }) => email],
  ['Status', ({ status }) => (status === 'registered' ? 'Signed up' : 'Cancelled')],
  [`Signed up at (${zone})`, ({ registeredAt }) => at(registeredAt)],
  [`Cancelled at (${zone})`, ({ cancelledAt }) => at(cancelledAt) ?? ''],
];

function csvOf(signups, clock) {
  const columns = columnsOn(clock);
  return csvFile([columns.map(([header]) => header), ...signups.map((signup) => columns.map(([, value]) => value(signup)))]);
}

/** @param {string[][]} lines the header row and one row for each person */
function csvFile(lines) {
  return `\uFEFF${lines.map((cells) => cells.map(escapeCell).join(',')).join('\r\n')}\r\n`;
}

/** The method, staff and event checks that all three share. */
function staffHandler({ db, auth, getConfig, log = console }, failed, run, { view = false } = {}) {
  return async (req, res) => {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff', view });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    const { eventId } = req.body ?? {};
    if (smallEventSlugError(eventId)) return badRequest(res, 'eventId: must be an event address.');
    res.set('Cache-Control', 'no-store');
    try {
      return await run({ req, res, gate, eventId });
    } catch (err) {
      log.error('event sign-up list request failed', { eventId, error: String(err?.message || err) });
      return internal(res, failed);
    }
  };
}

/** @param {{ db, auth, getConfig, log?: Console }} deps */
function createGetEventSignupsHandler({ now = Date.now, ...deps }) {
  const { db, getConfig } = deps;
  return staffHandler(deps, 'The sign-ups could not be read. Try again.', async ({ res, eventId }) => {
    const [config, record, eventSnap, meetingSnap] = await Promise.all([
      getConfig(), ...[NOTICES, SMALL_EVENTS_COLLECTION, EVENT_PRIVATE].map((name) => db.collection(name).doc(eventId).get()),
    ]);
    const [event, meeting] = [eventSnap.data() ?? null, meetingSnap.data() ?? null];
    const [signups, waiting] = await Promise.all([
      readSignups(db, eventId, (signup) => event && noticeStatus(signup, event, meeting, now())),
      readWaiting({ db, eventId, bootstrap: config?.bootstrap }),
    ]);
    const cannotEmail = Date.parse(event?.endsAt) > now() && eventEmailProblem(config) !== null;
    const { deletedAt = null, people = null } = record.data() ?? {};
    return res.status(200).json({ signups, cannotEmail, deletedAt, deletedPeople: deletedAt ? people : null, waiting: signups.length > 0 ? waiting : null });
  }, { view: true });
}

/** @param {{ db, auth, getConfig, now?: () => number, log?: Console }} deps */
function createExportEventSignupsHandler({ now = Date.now, ...deps }) {
  return staffHandler(deps, 'The file could not be made. Try again.', async ({ res, gate, eventId }) => {
    const [signups, config, live, draft] = await Promise.all([
      readSignups(deps.db, eventId), deps.getConfig(),
      ...[SMALL_EVENTS_COLLECTION, draftCollectionFor(SMALL_EVENTS_COLLECTION)].map((name) => deps.db.collection(name).doc(eventId).get()),
    ]);
    const clock = eventClock({ timezone: (live.data() ?? draft.data())?.timezone || config?.event?.timezone });
    const at = new Date(now());
    await deps.db.collection(ADMIN_LOGS).doc().set({
      action: 'export-event-signups', docPath: `${SMALL_EVENTS_COLLECTION}/${eventId}`, uid: gate.uid, email: gate.email, at,
      details: { rowCount: signups.length },
    });
    return res.status(200).json({
      filename: `signups-${eventId}-${at.toISOString().slice(0, 10)}.csv`, csv: csvOf(signups, clock), rowCount: signups.length,
    });
  });
}

/** @param {{ db, auth, getConfig, now?: () => number, log?: Console }} deps */
function createDeleteEventSignupHandler({ now = Date.now, ...deps }) {
  const { db } = deps;
  return staffHandler(deps, 'The sign-up was not deleted. Try again.', async ({ req, res, gate, eventId }) => {
    const { signupId } = req.body;
    if (typeof signupId !== 'string' || !SIGNUP_ID_RE.test(signupId)) return badRequest(res, 'signupId: must be the id of a sign-up.');
    const ref = db.collection(SIGNUPS).doc(signupId);
    const totalRef = db.collection(TOTALS).doc(eventId);
    await db.runTransaction(async (tx) => {
      const [snap, total] = await Promise.all([tx.get(ref), tx.get(totalRef)]);
      if (!snap.exists || snap.data().eventId !== eventId) return;
      tx.set(ref, { status: 'deleted', submissions: snap.data().submissions, deletedAt: new Date(now()) });
      if (snap.data().status === 'registered') tx.set(totalRef, { registered: Math.max(0, (total.data()?.registered ?? 0) - 1) });
      tx.set(db.collection(ADMIN_LOGS).doc(), {
        action: 'delete-event-signup', docPath: `${SIGNUPS}/${signupId}`, uid: gate.uid, email: gate.email, at: new Date(now()),
        details: { eventId },
      });
    });
    return res.status(200).json({ ok: true });
  });
}

const RESEND_REFUSALS = Object.freeze({
  nothing: 'There is no email to send again. It was sent since this list was read, or it is no longer needed.',
  confirm: 'This email may have arrived. Confirm that you want to send it again.',
  'cannot-send': 'This site cannot send email about its events yet. Contact support for help.',
});

/** @param {{ db, auth, getConfig, sendEmail: Function, canAttach?: boolean, now?: () => number, log?: Console }} deps */
function createResendEventNoticeHandler({ now = Date.now, ...deps }) {
  const { db, getConfig, sendEmail, canAttach, log } = deps;
  return staffHandler(deps, 'The email was not sent yet. Reload the list to see if it left.', async ({ req, res, gate, eventId }) => {
    const { signupId, confirmed } = req.body;
    if (typeof signupId !== 'string' || !SIGNUP_ID_RE.test(signupId)) return badRequest(res, 'signupId: must be the id of a sign-up.');
    const policy = await checkDemoWrites({ db });
    if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);
    const outcome = await resendNotice({ db, getConfig, sendEmail, canAttach, now, log }, { eventId, signupId, confirmed: confirmed === true });
    if (RESEND_REFUSALS[outcome]) return sendError(res, 409, `resend-${outcome}`, RESEND_REFUSALS[outcome]);
    await logAdminAction({
      db, action: 'resend-event-notice', docPath: `${SIGNUPS}/${signupId}`, actor: { uid: gate.uid, email: gate.email }, details: { eventId, outcome }, now, log,
    });
    return res.status(200).json({ outcome });
  });
}

/** Deployable exports. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { withEventCors } = require('../core/http.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const { defineSecret } = require('firebase-functions/params');
  const { createEmailCore, internals: { SEND_SECRETS_BY_PROVIDER } } = require('../email/send.cjs');
  const mailDeps = ({ db, getConfig }) => {
    const provider = require('../email/providers/index.cjs').getEmailProvider({ env: process.env });
    return { sendEmail: createEmailCore({ db, provider, getConfig }).send, canAttach: provider.capabilities?.attachments === true };
  };
  const secrets = (SEND_SECRETS_BY_PROVIDER[(process.env.EVENT_EMAIL_PROVIDER || '').trim()] || []).map(defineSecret);
  const deploy = (create, { mails = false } = {}) => onRequest({ region, ...(mails ? { secrets } : {}) }, withEventCors(async (req, res) => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    const getConfig = () => getEventConfig({ db });
    await create({ db, auth: getAuth(), getConfig, ...(mails ? mailDeps({ db, getConfig }) : {}) })(req, res);
  }, ['POST']));
  return {
    getEventSignups: deploy(createGetEventSignupsHandler),
    exportEventSignups: deploy(createExportEventSignupsHandler),
    deleteEventSignup: deploy(createDeleteEventSignupHandler),
    resendEventNotice: deploy(createResendEventNoticeHandler, { mails: true }),
  };
}

module.exports = {
  get handlers() { return buildHandlers(); },
  createGetEventSignupsHandler,
  createExportEventSignupsHandler,
  createDeleteEventSignupHandler,
  createResendEventNoticeHandler,
  internals: { csvFile, isoOf },
};

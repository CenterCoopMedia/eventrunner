'use strict';

/**
 * The people signed up for one small event, for staff.
 *
 *   getEventSignups     POST { eventId } → { signups, deletedAt,
 *                       deletedPeople }, oldest first, with the ones who
 *                       cancelled. The last two say when the site deleted
 *                       the sign-ups of an old event, and how many people
 *                       held a place (maintenance/signupRetention.cjs), or
 *                       null.
 *   exportEventSignups  POST { eventId } → { filename, csv, rowCount }.
 *   deleteEventSignup   POST { eventId, signupId } → { ok }: remove one
 *                       person's name and address, for a person who asks.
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
const { sendError, badRequest, methodNotAllowed, internal } = require('../core/errors.cjs');
const { internals: { escapeCell } } = require('../users/export.cjs');
const { SMALL_EVENTS_COLLECTION, smallEventSlugError } = require('shared/smallEvent');
const { SIGNUPS, TOTALS } = require('./signup.cjs');
const { NOTICES } = require('../maintenance/signupRetention.cjs');

const ADMIN_LOGS = 'admin_logs';
const FIELDS = ['name', 'email', 'status', 'registeredAt', 'cancelledAt'];

const isoOf = (value) => (value ? (value.toDate?.() ?? value).toISOString() : null);

async function readSignups(db, eventId) {
  const snap = await db.collection(SIGNUPS).where('eventId', '==', eventId).select(...FIELDS).get();
  return snap.docs.map((doc) => {
    const { name, email, status, registeredAt, cancelledAt } = doc.data();
    return { id: doc.id, name, email, status, registeredAt: isoOf(registeredAt), cancelledAt: isoOf(cancelledAt) };
  }).sort((a, b) => a.registeredAt.localeCompare(b.registeredAt) || a.id.localeCompare(b.id));
}

const COLUMNS = Object.freeze([
  ['Name', ({ name }) => name],
  ['Email', ({ email }) => email],
  ['Status', ({ status }) => (status === 'registered' ? 'Signed up' : 'Cancelled')],
  ['Signed up at (UTC)', ({ registeredAt }) => registeredAt],
  ['Cancelled at (UTC)', ({ cancelledAt }) => cancelledAt ?? ''],
]);

const csvOf = (signups) => csvFile([COLUMNS.map(([header]) => header), ...signups.map((signup) => COLUMNS.map(([, value]) => value(signup)))]);

/** @param {string[][]} lines the header row and one row for each person */
function csvFile(lines) {
  return `\uFEFF${lines.map((cells) => cells.map(escapeCell).join(',')).join('\r\n')}\r\n`;
}

/** The method, staff and event checks that all three share. */
function staffHandler({ db, auth, getConfig, log = console }, failed, run) {
  return async (req, res) => {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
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
function createGetEventSignupsHandler(deps) {
  return staffHandler(deps, 'The sign-ups could not be read. Try again.', async ({ res, eventId }) => {
    const [signups, record] = await Promise.all([readSignups(deps.db, eventId), deps.db.collection(NOTICES).doc(eventId).get()]);
    const { deletedAt = null, people = null } = record.data() ?? {};
    return res.status(200).json({ signups, deletedAt, deletedPeople: deletedAt ? people : null });
  });
}

/** @param {{ db, auth, getConfig, now?: () => number, log?: Console }} deps */
function createExportEventSignupsHandler({ now = Date.now, ...deps }) {
  return staffHandler(deps, 'The file could not be made. Try again.', async ({ res, gate, eventId }) => {
    const signups = await readSignups(deps.db, eventId);
    const at = new Date(now());
    await deps.db.collection(ADMIN_LOGS).doc().set({
      action: 'export-event-signups', docPath: `${SMALL_EVENTS_COLLECTION}/${eventId}`, uid: gate.uid, email: gate.email, at,
      details: { rowCount: signups.length },
    });
    return res.status(200).json({
      filename: `signups-${eventId}-${at.toISOString().slice(0, 10)}.csv`, csv: csvOf(signups), rowCount: signups.length,
    });
  });
}

/** @param {{ db, auth, getConfig, now?: () => number, log?: Console }} deps */
function createDeleteEventSignupHandler({ now = Date.now, ...deps }) {
  const { db } = deps;
  return staffHandler(deps, 'The sign-up was not deleted. Try again.', async ({ req, res, gate, eventId }) => {
    const { signupId } = req.body;
    if (typeof signupId !== 'string' || !/^[0-9a-f]{64}$/.test(signupId)) return badRequest(res, 'signupId: must be the id of a sign-up.');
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

/** Deployable exports. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { withEventCors } = require('../core/http.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const deploy = (create) => onRequest({ region }, withEventCors(async (req, res) => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    await create({ db, auth: getAuth(), getConfig: () => getEventConfig({ db }) })(req, res);
  }, ['POST']));
  return {
    getEventSignups: deploy(createGetEventSignupsHandler),
    exportEventSignups: deploy(createExportEventSignupsHandler),
    deleteEventSignup: deploy(createDeleteEventSignupHandler),
  };
}

module.exports = {
  get handlers() { return buildHandlers(); },
  createGetEventSignupsHandler,
  createExportEventSignupsHandler,
  createDeleteEventSignupHandler,
  internals: { csvFile, isoOf },
};

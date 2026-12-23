'use strict';

/**
 * Attendee and order data of a conference, a year after its last day (issue
 * #675).
 *
 * THE COUNT (countConference) writes nothing. scripts/retention-dry-run.cjs
 * prints it. It asks Firestore for the fields that decide and for no name. The account
 * address is read to tell staff from attendees, and never leaves here. It is
 * the profile's address: the sign-in address, which also protects staff from
 * the deletion, is in Firebase Authentication, and this command has only
 * Firestore.
 *
 * THE JOB (runConferenceRetention) emails the Owners 30 and 7 days before the
 * date (deletionNotices.cjs), and deletes on the date
 * (conferenceDeletion.cjs). Off until `config/event.conferenceDeletionSince`
 * is set. Only scripts/set-data-retention.cjs sets it. A conference that ended before that time is never touched. A
 * read-only site gets the emails too, because that is how a finished event is
 * closed.
 */

const { requireAdmin } = require('../core/auth.cjs');
const { sendError, methodNotAllowed, internal } = require('../core/errors.cjs');
const { conferenceEnd, conferenceDeletionSince } = require('shared/config/dataDeletion');
const {
  NOTICES, CONFERENCE, nextStep, dueMsOf, giveNotice, alertFailure, closeAlerts, waitingOf,
} = require('./deletionNotices.cjs');
const { deleteConference } = require('./conferenceDeletion.cjs');
const { refusalFor } = require('../users/records.cjs');
const { isOrderSettled, SETTLED_BY } = require('../ticketing/orderNames.cjs');

/**
 * @param {{ db: object }} args
 * @returns {Promise<{ accounts: { go: number, staff: number, speakers: number },
 *   orders: { go: number, wait: number, done: number },
 *   admissions: Array<{ type: string, status: string, count: number }> }>}
 */
async function countConference({ db }) {
  const read = async (name, ...fields) => (await db.collection(name).select(...fields).get()).docs.map((doc) => doc.data());
  const [bootstrap, users, orders, tickets] = await Promise.all([
    db.collection('config').doc('bootstrap').get().then((snap) => snap.data() ?? null),
    read('users', 'email', 'speakerId'),
    read('ticket_orders', 'namesDeletedAt', ...SETTLED_BY),
    read('tickets', 'ticketClass', 'status', 'quantity'),
  ]);
  const accounts = { go: 0, staff: 0, speakers: 0 };
  for (const user of users) {
    const code = refusalFor({ bootstrap, user })?.code;
    accounts[{ 'admin-account': 'staff', 'speaker-linked': 'speakers' }[code] ?? 'go'] += 1;
  }
  const money = { go: 0, wait: 0, done: 0 };
  for (const order of orders) money[order.namesDeletedAt ? 'done' : isOrderSettled(order) ? 'go' : 'wait'] += 1;
  const admissions = new Map();
  for (const { ticketClass, status, quantity } of tickets) {
    const key = JSON.stringify([ticketClass ?? 'No ticket type', status]);
    admissions.set(key, (admissions.get(key) ?? 0) + (quantity ?? 1));
  }
  return {
    accounts,
    orders: money,
    admissions: [...admissions].map(([key, count]) => {
      const [type, status] = JSON.parse(key);
      return { type, status, count };
    }).sort((a, b) => a.type.localeCompare(b.type) || a.status.localeCompare(b.status)),
  };
}

/** The counts as lines an operator reads. */
function formatConference({ accounts, orders, admissions }) {
  return [
    '',
    'A deletion after this conference would do this with the records of today:',
    `  Accounts: ${accounts.go} would go. ${accounts.staff} would stay for people who run the site, and ${accounts.speakers} for speakers.`,
    '    This goes by the address on each profile. A person who signs in with an address on the team list stays too, whatever the profile says.',
    `  Orders: ${orders.go} would lose their names. ${orders.wait} would wait until a payment, refund or dispute is settled. ${orders.done} have no names already.`,
    `  Admissions: ${admissions.reduce((sum, { count }) => sum + count, 0)} would go, and these numbers would stay:`,
    ...admissions.map(({ type, status, count }) => `    ${type}, ${status}: ${count}`),
  ];
}

const CLAIM = 'conference-deletion';

const eventRef = (db) => db.collection('config').doc('event');

/**
 * One pass of the hourly job.
 *
 * @param {{ db, auth, getBucket: () => object, getConfig, sendEmail: Function, deadlineMs: number, now?: () => number, log?: Console }} deps
 */
async function runConferenceRetention({ db, auth, getBucket, getConfig, sendEmail, deadlineMs, now = Date.now, log = console }) {
  const event = (await eventRef(db).get()).data();
  const sinceMs = conferenceDeletionSince(event);
  const nowMs = now();
  const failed = new Set();
  const endsAt = conferenceEnd(event)?.endsAt;
  if (sinceMs !== null && endsAt) {
    const subject = {
      key: CONFERENCE, endsAt, timezone: event.timezone, claim: CLAIM, what: 'the attendee and order data',
      templateId: 'admin.conference_deletion',
      path: '/admin/data-export',
      tokens: (export_url, delete_date) => ({ export_url, delete_date }),
    };
    try {
      const record = (await db.collection(NOTICES).doc(CONFERENCE).get()).data();
      const next = nextStep({ sinceMs, endsAt, record, nowMs });
      if (next?.step === 'delete') {
        const { failed: incomplete } = await deleteConference({ db, auth, getBucket, now, deadlineMs, log, count: countConference }, subject);
        if (incomplete) {
          failed.add(CONFERENCE);
          await alertFailure({ db, nowMs }, subject);
        }
      } else if (next) await giveNotice({ db, sendEmail, config: await getConfig(), log, nowMs }, subject, next, record);
    } catch (err) {
      log.error('conference retention failed', { error: String(err?.message || err) });
      failed.add(CONFERENCE);
      await alertFailure({ db, nowMs }, subject);
    }
  }
  await closeAlerts({
    db, nowMs, claim: CLAIM, sinceMs, failed,
    endOf: async (tx) => conferenceEnd((await tx.get(eventRef(db))).data())?.endsAt,
  });
  return { outcome: sinceMs === null ? 'off' : 'done' };
}

/**
 * getConferenceDeletion: POST → { deleteAfter, waiting, deleted }, for staff,
 * on the Data export page. `deleteAfter` is the instant the data goes, as far
 * as is known now, and `waiting` says why it waits, or null. Both are null
 * while the deletion is off, and for a conference that ended before it was
 * turned on. `deleted` is null until the deletion begins. Then it holds
 * `startedAt`, `finishedAt` (null until the last order is done) and `counts`,
 * also after the switch was turned off.
 */
function createGetConferenceDeletionHandler({ db, auth, getConfig, log = console }) {
  return async (req, res) => {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    res.set('Cache-Control', 'no-store');
    try {
      const [event, record, bootstrap] = (await db.getAll(
        eventRef(db), db.collection(NOTICES).doc(CONFERENCE), db.collection('config').doc('bootstrap'),
      )).map((snap) => snap.data());
      const sinceMs = conferenceDeletionSince(event);
      const endsAt = conferenceEnd(event)?.endsAt;
      const deleted = endsAt && record?.endsAt === endsAt && record.startedAt
        ? { startedAt: record.startedAt, finishedAt: record.deletedAt ?? null, counts: record.counts ?? null } : null;
      if (sinceMs === null || !(Date.parse(endsAt) >= sinceMs)) return res.status(200).json({ deleteAfter: null, waiting: null, deleted });
      return res.status(200).json({
        deleted,
        deleteAfter: new Date(dueMsOf(record, endsAt)).toISOString(), waiting: waitingOf({ sinceMs, endsAt, record, bootstrap }),
      });
    } catch (err) {
      log.error('the conference deletion could not be read', { error: String(err?.message || err) });
      return internal(res, 'The deletion date could not be read. Try again.');
    }
  };
}

/** Deployable export: getConferenceDeletion. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { withEventCors } = require('../core/http.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  return {
    getConferenceDeletion: onRequest({ region }, withEventCors(async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getEventConfig } = require('../core/config.cjs');
      const { getAuth } = require('firebase-admin/auth');
      const db = getDb();
      await createGetConferenceDeletionHandler({ db, auth: getAuth(), getConfig: () => getEventConfig({ db }) })(req, res);
    })),
  };
}

module.exports = {
  countConference,
  formatConference,
  runConferenceRetention,
  createGetConferenceDeletionHandler,
  get handlers() {
    return buildHandlers();
  },
};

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
 *
 * TWO EVENTS ON ONE SITE. The deletion takes every attendee of the site, so it
 * cannot take one event and leave the other. The job therefore notes the end
 * of a conference in `retention_notices/_ended` when it passes, also while the
 * switch is off. When the event days then name a later end, the job emails
 * nobody and deletes nothing, and one alert asks for a decision by hand:
 * `--both-events` in scripts/set-data-retention.cjs. Unlike the rest, a note
 * needs no switch: without it, a switch that is turned on later could not know
 * about the first event.
 */

const { requireAdmin } = require('../core/auth.cjs');
const { sendError, methodNotAllowed, internal } = require('../core/errors.cjs');
const { conferenceEnd, conferenceDeletionSince } = require('shared/config/dataDeletion');
const {
  NOTICES, CONFERENCE, ENDED, TWO_EVENTS, covers, ownersOf, nextStep, dueMsOf, giveNotice, raiseAlert, alertFailure, closeAlerts, waitingOf,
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

const endedRef = (db) => db.collection(NOTICES).doc(ENDED);
/** Whether a conference ended here before the one that the event days name now. */
const heldEarlier = (ended, endsAt) => Date.parse(ended?.endsAt) < Date.parse(endsAt);

/** Note an end that passed, unless its data is gone. Answers whether an earlier conference is noted. */
function noteEnd({ db, nowMs }) {
  return db.runTransaction(async (tx) => {
    const [event, record, ended] = (await Promise.all([
      tx.get(eventRef(db)), tx.get(db.collection(NOTICES).doc(CONFERENCE)), tx.get(endedRef(db)),
    ])).map((snap) => snap.data());
    const endsAt = conferenceEnd(event)?.endsAt;
    if (!endsAt) return false;
    if (heldEarlier(ended, endsAt)) return true;
    const gone = record?.endsAt === endsAt && record.deletedAt;
    if (Date.parse(endsAt) <= nowMs && !gone && ended?.endsAt !== endsAt) tx.set(endedRef(db), { endsAt });
    return false;
  });
}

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
  const twoEvents = await noteEnd({ db, nowMs });
  const endsAt = conferenceEnd(event)?.endsAt;
  if (sinceMs !== null && endsAt) {
    const subject = {
      key: CONFERENCE, endsAt, timezone: event.timezone, claim: CLAIM, what: 'the attendee and order data',
      templateId: 'admin.conference_deletion',
      path: '/admin/data-export',
      tokens: (export_url, delete_date) => ({ export_url, delete_date }),
    };
    try {
      const [record, bootstrap] = (await db.getAll(db.collection(NOTICES).doc(CONFERENCE), db.collection('config').doc('bootstrap'))).map((snap) => snap.data());
      const next = nextStep({ sinceMs, endsAt, record, nowMs, owners: ownersOf(bootstrap) });
      if (twoEvents) {
        if (covers(sinceMs, endsAt)) {
          await raiseAlert({ db, nowMs }, subject, TWO_EVENTS, 'This site held two events. The deletion a year after an event would take the attendees and orders of both, so it does nothing. Decide by hand what goes and when.');
        }
      } else if (next?.step === 'delete') {
        const { failed: incomplete, cutOff } = await deleteConference({ db, auth, getBucket, now, deadlineMs, log, count: countConference }, subject);
        if (incomplete || cutOff) failed.add(CONFERENCE);
        if (incomplete) {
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
    db, nowMs, claim: CLAIM, sinceMs, failed, twoEvents,
    endOf: async (tx) => conferenceEnd((await tx.get(eventRef(db))).data())?.endsAt,
  });
  return { outcome: sinceMs === null ? 'off' : 'done' };
}

/**
 * getConferenceDeletion: POST → { deleteAfter, waiting, deleted }, for staff,
 * on the Data export page. `deleteAfter` is the instant the data goes, as far
 * as is known now, and `waiting` says why it waits, or null. Both are null
 * while the deletion is off, and for a conference that ended before it was
 * turned on. `waiting.earlierEvent` says that the site held two events, so
 * there is no date. `deleted` is null until the deletion begins. Then it holds
 * `startedAt`, `finishedAt` (null until the last order is done) and `counts`,
 * also after the switch was turned off.
 */
function createGetConferenceDeletionHandler({ db, auth, getConfig, log = console }) {
  return async (req, res) => {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff', view: true });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    res.set('Cache-Control', 'no-store');
    try {
      const [event, record, bootstrap, ended] = (await db.getAll(
        eventRef(db), db.collection(NOTICES).doc(CONFERENCE), db.collection('config').doc('bootstrap'), endedRef(db),
      )).map((snap) => snap.data());
      const sinceMs = conferenceDeletionSince(event);
      const endsAt = conferenceEnd(event)?.endsAt;
      const deleted = endsAt && record?.endsAt === endsAt && record.startedAt
        ? { startedAt: record.startedAt, finishedAt: record.deletedAt ?? null, counts: record.counts ?? null } : null;
      if (sinceMs === null || !(Date.parse(endsAt) >= sinceMs)) return res.status(200).json({ deleteAfter: null, waiting: null, deleted });
      if (heldEarlier(ended, endsAt)) return res.status(200).json({ deleteAfter: null, waiting: { earlierEvent: true }, deleted });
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

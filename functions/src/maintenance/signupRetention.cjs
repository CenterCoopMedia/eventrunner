'use strict';

/**
 * Deletes the sign-ups of a small event 365 days after the event ended
 * (issue #675). It cannot be undone.
 *
 * OFF UNTIL SET. `config/retention` holds `since`, the time it was turned on.
 * Only scripts/set-data-retention.cjs writes it. With no such record nothing
 * is read, sent or deleted here. An event that ended before `since` is never
 * touched: those need a decision of their own.
 *
 * The two emails to the Owners, the date, and what happens when an email is
 * refused are in deletionNotices.cjs.
 *
 * A READ-ONLY SITE (`historicalDemo`, how a finished event is closed) still
 * gets its emails and its deletion: this job does not check that switch.
 *
 * Each batch of deletes reads the setting, the event and the record in its
 * own transaction, so a change to any of them stops the rest.
 *
 * WHAT STAYS. The number of people who held a place, as `people` in the
 * record. It leaves `event_signup_totals` with the people, because that number
 * holds places: an event that staff give a new date must not start full.
 * What staff deleted by hand left request keys with a date
 * (events/signupList.cjs), and those go after the same number of days. The
 * limits on requests hold hashed addresses for one day (events/signup.cjs)
 * and go after two.
 */

const { SMALL_EVENTS_COLLECTION } = require('shared/smallEvent');
const { SIGNUPS, RATE_LIMITS } = require('../events/signup.cjs');
const { TOTALS } = require('../events/noticeChoice.cjs');
const {
  NOTICES, FIRST_NOTICE_MS, DAY_MS, RETENTION_DAYS, ownersOf, nextStep, giveNotice, alertFailure, closeAlerts, waitingOf,
} = require('./deletionNotices.cjs');

const CLAIM = 'signup-deletion';
const BATCH = 200;

const retentionRef = (db) => db.collection('config').doc('retention');
const bootstrapRef = (db) => db.collection('config').doc('bootstrap');

/** When deletion was turned on, or null when it is off. A record that cannot be read is off. */
function readSince(data) {
  const sinceMs = Date.parse(data?.since);
  return Number.isFinite(sinceMs) ? sinceMs : null;
}

/** What deletionNotices.cjs needs to know about one event. */
const subjectOf = (eventId, event) => ({
  key: eventId, endsAt: event.endsAt, timezone: event.timezone, claim: CLAIM,
  what: `the sign-ups for the event ${eventId}`,
  templateId: 'admin.signup_deletion',
  path: `/admin/events/${eventId}/signups`,
  tokens: (signups_url, delete_date) => ({ event_title: event.title, signups_url, delete_date }),
});

/** Delete every sign-up of one event, and record it. */
async function deleteSignups({ db, now, deadlineMs }, eventId) {
  const eventRef = db.collection(SMALL_EVENTS_COLLECTION).doc(eventId);
  const recordRef = db.collection(NOTICES).doc(eventId);
  const totalRef = db.collection(TOTALS).doc(eventId);
  const signups = db.collection(SIGNUPS).where('eventId', '==', eventId).limit(BATCH);
  while (now() < deadlineMs) {
    const more = await db.runTransaction(async (tx) => {
      const [setting, event, record, total, batch, bootstrap] = await Promise.all([
        tx.get(retentionRef(db)), tx.get(eventRef), tx.get(recordRef), tx.get(totalRef), tx.get(signups), tx.get(bootstrapRef(db)),
      ]);
      const next = nextStep({ sinceMs: readSince(setting.data()), endsAt: event.data()?.endsAt, record: record.data(), nowMs: now(), owners: ownersOf(bootstrap.data()) });
      if (next?.step !== 'delete') return false;
      for (const { ref } of batch.docs) tx.delete(ref);
      const people = batch.docs.filter((doc) => doc.data().status === 'registered').length;
      if (people > 0) tx.set(totalRef, { registered: Math.max(0, (total.data()?.registered ?? 0) - people) });
      // A row for each batch: the event can move before the next one.
      if (!batch.empty) {
        tx.set(db.collection('admin_logs').doc(), {
          action: 'delete-old-event-signups', docPath: `${SMALL_EVENTS_COLLECTION}/${eventId}`, uid: null, email: null, at: new Date(now()), details: { deleted: batch.size, people },
        });
      }
      tx.update(recordRef, {
        people: (record.data().people ?? 0) + people,
        ...(batch.size < BATCH ? { deletedAt: new Date(now()).toISOString() } : {}),
      });
      return batch.size === BATCH;
    });
    if (!more) return;
  }
}

/**
 * Delete what a query finds, a batch at a time. The transaction keeps a
 * record that changed meanwhile: a person can sign up again on the record
 * that a delete by staff left, and a request can start a new limit.
 */
async function deleteAll({ db, now, deadlineMs }, query) {
  let size = BATCH;
  while (size === BATCH && now() < deadlineMs) {
    size = await db.runTransaction(async (tx) => {
      const found = await tx.get(query.limit(BATCH));
      for (const { ref } of found.docs) tx.delete(ref);
      return found.size;
    });
  }
}

/**
 * One pass over the events that ended.
 *
 * @param {{ db, getConfig, sendEmail: Function, deadlineMs: number, now?: () => number, log?: Console }} deps
 */
async function runSignupRetention({ db, getConfig, sendEmail, deadlineMs, now = Date.now, log = console }) {
  const sinceMs = readSince((await retentionRef(db).get()).data());
  const nowMs = now();
  const alerts = {
    db, nowMs, claim: CLAIM, sinceMs,
    endOf: async (tx, eventId) => (await tx.get(db.collection(SMALL_EVENTS_COLLECTION).doc(eventId))).data()?.endsAt,
  };
  if (sinceMs === null) {
    await closeAlerts(alerts);
    return { outcome: 'off' };
  }
  const deps = { db, now, deadlineMs };
  const ended = await db.collection(SMALL_EVENTS_COLLECTION)
    .where('endsAt', '>=', new Date(sinceMs).toISOString())
    .where('endsAt', '<=', new Date(nowMs - RETENTION_DAYS * DAY_MS + FIRST_NOTICE_MS).toISOString())
    .orderBy('endsAt').get();
  const owners = ownersOf((await bootstrapRef(db).get()).data());
  let config = null;
  const failed = new Set();
  let reachedAll = true;
  for (const doc of ended.docs) {
    const { id: eventId, ref } = doc;
    if (now() >= deadlineMs) {
      reachedAll = false;
      break;
    }
    try {
      const recordRef = db.collection(NOTICES).doc(eventId);
      const [event, record] = (await db.getAll(ref, recordRef)).map((snap) => (snap.exists ? snap.data() : null));
      const next = nextStep({ sinceMs, endsAt: event?.endsAt, record, nowMs, owners });
      if (!next) continue;
      if (next.step === 'delete') {
        await deleteSignups(deps, eventId);
        continue;
      }
      if ((await db.collection(SIGNUPS).where('eventId', '==', eventId).limit(1).get()).empty) {
        // Staff deleted the last person, so nothing waits any more.
        if (record?.waiting) {
          const { waiting: _waiting, ...rest } = record;
          await recordRef.set(rest);
        }
        continue;
      }
      config ??= await getConfig();
      await giveNotice({ db, sendEmail, config, log, nowMs }, subjectOf(eventId, event), next, record);
    } catch (err) {
      log.error('sign-up retention failed', { eventId, error: String(err?.message || err) });
      failed.add(eventId);
      await alertFailure({ db, nowMs }, subjectOf(eventId, doc.data()));
    }
  }
  // A pass that ran out of time cannot say that a failure is over.
  if (reachedAll) await closeAlerts({ ...alerts, failed });
  await deleteAll(deps, db.collection(SIGNUPS).where('deletedAt', '<', new Date(nowMs - RETENTION_DAYS * DAY_MS)));
  await deleteAll(deps, db.collection(RATE_LIMITS).where('updatedAt', '<', new Date(nowMs - 2 * DAY_MS)));
  return { outcome: 'done' };
}

/** Why the deletion of one event's sign-ups waits (deletionNotices.cjs waitingOf), for the sign-ups page. */
async function readWaiting({ db, eventId, bootstrap }) {
  const [setting, event, record] = (await db.getAll(
    retentionRef(db), db.collection(SMALL_EVENTS_COLLECTION).doc(eventId), db.collection(NOTICES).doc(eventId),
  )).map((snap) => snap.data());
  return waitingOf({ sinceMs: readSince(setting), endsAt: event?.endsAt, record, bootstrap });
}

module.exports = { runSignupRetention, readWaiting, NOTICES };

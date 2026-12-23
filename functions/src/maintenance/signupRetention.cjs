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
 * THREE STEPS for each event, one at a time, on the hourly job
 * (reminders/run.cjs):
 *
 *   first    30 days before the date, an email to the site's Owners with a
 *            link to the page that downloads the list
 *   second   7 days before the date, the same email again
 *   delete   on the date, every sign-up of the event
 *
 * A late email moves the date and never shortens the notice: the date is at
 * least 30 days after the first email and 7 days after the second.
 * `deleteAfter` keeps the date the Owners were told.
 *
 * NO EMAIL, NO DELETE. A step counts only when the mail provider accepted
 * the email to every Owner. `told` keeps the Owners it accepted, hashed, and
 * the others are tried again the next day.
 *
 * NEVER SILENT. A step that is due and refused puts `waiting` on the record,
 * which the sign-ups page shows, and opens one row in `system_errors`, which
 * raises one alert. The step that goes through clears both.
 *
 * A READ-ONLY SITE (`historicalDemo`, how a finished event is closed) still
 * gets its emails and its deletion: this job does not check that switch.
 *
 * THE RECORD. `retention_notices/{event id}` holds what was done, for the
 * `endsAt` it was done for. An event whose end moved starts again. Each
 * batch of deletes reads the setting, the event and this record in its own
 * transaction, so a change to any of them stops the rest.
 *
 * WHAT STAYS. The number of people who held a place, as `people` in this
 * record. It leaves `event_signup_totals` with the people, because that number
 * holds places: an event that staff give a new date must not start full.
 * What staff deleted by hand left request keys with a date
 * (events/signupList.cjs), and those go after the same number of days. The
 * limits on requests hold hashed addresses for one day (events/signup.cjs)
 * and go after two.
 */

const crypto = require('node:crypto');
const { SMALL_EVENTS_COLLECTION } = require('shared/smallEvent');
const { eventPageUrl } = require('../core/config.cjs');
const { SIGNUPS, RATE_LIMITS } = require('../events/signup.cjs');
const { TOTALS } = require('../events/noticeChoice.cjs');
const { transactionalStream } = require('../email/stream.cjs');
const { render } = require('../email/render.cjs');
const { getDefaultTemplate } = require('../email/templates.cjs');
const { RETENTION_DAYS } = require('./retention.cjs');

const NOTICES = 'retention_notices';
const TEMPLATE_ID = 'admin.signup_deletion';
const DAY_MS = 86_400_000;
const FIRST_NOTICE_MS = 30 * DAY_MS;
const SECOND_NOTICE_MS = 7 * DAY_MS;
const BATCH = 200;

const retentionRef = (db) => db.collection('config').doc('retention');

/** When deletion was turned on, or null when it is off. A record that cannot be read is off. */
function readSince(data) {
  const sinceMs = Date.parse(data?.since);
  return Number.isFinite(sinceMs) ? sinceMs : null;
}

/**
 * What one event needs now.
 *
 * @returns {{ step: 'first'|'second'|'delete', deleteAfterMs: number }|null}
 */
function nextStep({ sinceMs, event, record, nowMs }) {
  const endedMs = Date.parse(event?.endsAt);
  if (sinceMs === null || !(endedMs >= sinceMs) || endedMs > nowMs) return null;
  const done = record?.endsAt === event.endsAt ? record : {};
  if (done.deletedAt) return null;
  const dueMs = Math.max(endedMs + RETENTION_DAYS * DAY_MS, Date.parse(done.deleteAfter) || 0);
  if (!done.firstNoticeAt) {
    return nowMs >= dueMs - FIRST_NOTICE_MS ? { step: 'first', deleteAfterMs: Math.max(dueMs, nowMs + FIRST_NOTICE_MS) } : null;
  }
  if (!done.secondNoticeAt) {
    return nowMs >= dueMs - SECOND_NOTICE_MS ? { step: 'second', deleteAfterMs: Math.max(dueMs, nowMs + SECOND_NOTICE_MS) } : null;
  }
  return nowMs >= dueMs ? { step: 'delete', deleteAfterMs: dueMs } : null;
}

/** The site's Owners, without the people who support the site. */
function ownersOf(bootstrap) {
  const listOf = (value) => (Array.isArray(value) ? value : [])
    .filter((email) => typeof email === 'string').map((email) => email.trim().toLowerCase()).filter(Boolean);
  const support = new Set(listOf(bootstrap?.supportAdminEmails));
  return [...new Set(listOf(bootstrap?.adminEmails))].filter((email) => !support.has(email));
}

const hashOwner = (email) => crypto.createHash('sha256').update(email).digest('hex').slice(0, 16);

/**
 * Email the Owners who are not in `told`.
 *
 * @returns {Promise<{ told: string[], owners: string[], refused: boolean }>}
 *   the Owners the provider accepted so far, and every Owner, both hashed.
 *   `refused` is false while another pass is still sending.
 */
async function tellOwners({ sendEmail, config, log, nowMs }, { eventId, event, step, deleteAfterMs, told }) {
  const channel = transactionalStream(config);
  const url = eventPageUrl(config, `/admin/events/${eventId}/signups`);
  const owners = ownersOf(config?.bootstrap);
  if (!channel.ok || !url || owners.length === 0) {
    log.error('sign-up deletion notice cannot be sent', { eventId, reason: !channel.ok ? 'transactional-stream' : !url ? 'no-site-url' : 'no-owner' });
    return { told: [], owners: [], refused: true };
  }
  const rendered = render({
    template: getDefaultTemplate(TEMPLATE_ID), override: null, config, now: () => new Date(nowMs),
    tokenValues: {
      event_title: event.title,
      signups_url: url,
      delete_date: new Intl.DateTimeFormat('en-US', { timeZone: event.timezone, dateStyle: 'long' }).format(new Date(deleteAfterMs)),
    },
  });
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const accepted = new Set(told);
  let refused = false;
  for (const to of owners) {
    const owner = hashOwner(to);
    if (accepted.has(owner)) continue;
    const sent = await sendEmail({
      ...rendered,
      subject: rendered.subject.replace(/\s+/g, ' ').trim(),
      to,
      tag: TEMPLATE_ID,
      source: 'data-retention',
      // One try a day for each Owner, whatever two passes do.
      onceKey: `signup-deletion:${eventId}:${event.endsAt}:${step}:${day}:${owner}`,
      ...(channel.stream ? { messageStream: channel.stream } : {}),
    }, { reportPreviousFailure: true, onReadOnlySite: true });
    if (sent?.status === 'sent' && sent.accepted !== false) accepted.add(owner);
    else if (sent?.status !== 'sent') {
      refused = true;
      log.warn('sign-up deletion notice was not accepted', { eventId, step });
    }
  }
  return { told: [...accepted], owners: owners.map(hashOwner), refused };
}

const ALERT = 'data-retention-waiting';
/** One alert for each step of an event. telemetry/systemErrors.cjs sends it when the row is made. */
const alertRefFor = (db, eventId, endsAt, step) => db.collection('system_errors')
  .doc(crypto.createHash('sha256').update(`signup-deletion:${eventId}:${endsAt}:${step}`).digest('hex'));
const alertRow = (eventId, step, at, message) => ({
  kind: ALERT, eventId, step, message, stack: null, url: null, userAgent: null, context: `${NOTICES}/${eventId}`,
  ipHash: null, resolved: false, alertedAt: null, createdAt: at,
});

/**
 * Close each alert whose reason is gone: the email went through, staff emptied
 * the list, the event has a new date, or a pass that failed now works.
 * `failed` holds the events that failed in this pass.
 */
async function closeAlerts({ db, nowMs, failed = new Set(), off = false }) {
  const open = await db.collection('system_errors').where('kind', '==', ALERT).where('resolved', '==', false).get();
  for (const { ref } of open.docs) {
    await db.runTransaction(async (tx) => {
      const alert = (await tx.get(ref)).data();
      if (alert?.resolved !== false) return;
      const [event, record] = (await Promise.all([
        tx.get(db.collection(SMALL_EVENTS_COLLECTION).doc(alert.eventId)), tx.get(db.collection(NOTICES).doc(alert.eventId)),
      ])).map((snap) => snap.data());
      const holds = alert.step === 'failed' ? failed.has(alert.eventId) : Boolean(record?.waiting) && record.endsAt === event?.endsAt;
      if (off || !holds) tx.update(ref, { resolved: true, resolvedAt: new Date(nowMs), resolvedBy: 'data-retention' });
    });
  }
}

/** Add what one pass sent to the record. Two passes can each have reached some of the Owners. */
function recordNotice(db, recordRef, { endsAt, step, deleteAfterMs, told, owners, refused, nowMs }) {
  const alertRef = alertRefFor(db, recordRef.id, endsAt, step);
  return db.runTransaction(async (tx) => {
    const [stored, alert] = (await Promise.all([tx.get(recordRef), tx.get(alertRef)])).map((snap) => snap.data());
    const record = stored?.endsAt === endsAt ? stored : { endsAt };
    if (record[`${step}NoticeAt`]) return;
    const all = new Set([...(record.told ?? []), ...told]);
    const done = owners.length > 0 && owners.every((owner) => all.has(owner));
    if (!done && !refused && told.length === 0) return;
    const at = new Date(nowMs);
    if (refused && !done && !alert) {
      const why = owners.length === 0 ? 'the site cannot email its Owners' : 'the email to an Owner was not accepted';
      tx.set(alertRef, alertRow(recordRef.id, step, at, `The deletion of the sign-ups for the event ${recordRef.id} waits: ${why}. The site tries again each day.`));
    }
    const { waiting, ...rest } = record;
    tx.set(recordRef, {
      ...rest,
      ...(done || !(refused || waiting) ? {} : { waiting: waiting ?? { since: at.toISOString() } }),
      // Nobody was told a date yet, so there is none to keep.
      ...(all.size === 0 ? {} : { deleteAfter: new Date(Math.max(deleteAfterMs, Date.parse(record.deleteAfter) || 0)).toISOString() }),
      // The next step starts with nobody told.
      told: done ? [] : [...all],
      ...(done ? { [`${step}NoticeAt`]: at.toISOString() } : {}),
    });
  });
}

/** Delete every sign-up of one event, and record it. */
async function deleteSignups({ db, now, deadlineMs }, eventId) {
  const eventRef = db.collection(SMALL_EVENTS_COLLECTION).doc(eventId);
  const recordRef = db.collection(NOTICES).doc(eventId);
  const totalRef = db.collection(TOTALS).doc(eventId);
  const signups = db.collection(SIGNUPS).where('eventId', '==', eventId).limit(BATCH);
  while (now() < deadlineMs) {
    const more = await db.runTransaction(async (tx) => {
      const [setting, event, record, total, batch] = await Promise.all([
        tx.get(retentionRef(db)), tx.get(eventRef), tx.get(recordRef), tx.get(totalRef), tx.get(signups),
      ]);
      const next = nextStep({ sinceMs: readSince(setting.data()), event: event.data(), record: record.data(), nowMs: now() });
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
  if (sinceMs === null) {
    await closeAlerts({ db, nowMs, off: true });
    return { outcome: 'off' };
  }
  const deps = { db, now, deadlineMs };
  const ended = await db.collection(SMALL_EVENTS_COLLECTION)
    .where('endsAt', '>=', new Date(sinceMs).toISOString())
    .where('endsAt', '<=', new Date(nowMs - RETENTION_DAYS * DAY_MS + FIRST_NOTICE_MS).toISOString())
    .orderBy('endsAt').get();
  let config = null;
  const failed = new Set();
  let reachedAll = true;
  for (const doc of ended.docs) {
    const { id: eventId, ref } = doc;
    const { endsAt } = doc.data();
    if (now() >= deadlineMs) {
      reachedAll = false;
      break;
    }
    try {
      const recordRef = db.collection(NOTICES).doc(eventId);
      const [event, record] = (await db.getAll(ref, recordRef)).map((snap) => (snap.exists ? snap.data() : null));
      const next = nextStep({ sinceMs, event, record, nowMs });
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
      const told = record?.endsAt === event.endsAt ? record.told ?? [] : [];
      const answer = await tellOwners({ sendEmail, config, log, nowMs }, { eventId, event, ...next, told });
      await recordNotice(db, recordRef, { endsAt: event.endsAt, ...next, ...answer, nowMs });
    } catch (err) {
      log.error('sign-up retention failed', { eventId, error: String(err?.message || err) });
      failed.add(eventId);
      const alert = alertRow(eventId, 'failed', new Date(nowMs), `The deletion of the sign-ups for the event ${eventId} failed. The site tries again each hour. The function log has the reason.`);
      const alertRef = alertRefFor(db, eventId, endsAt, 'failed');
      // A second failure after a pass that worked opens the same row again.
      await alertRef.create(alert).catch(() => alertRef.update({ resolved: false })).catch(() => {});
    }
  }
  // A pass that ran out of time cannot say that a failure is over.
  if (reachedAll) await closeAlerts({ db, nowMs, failed });
  await deleteAll(deps, db.collection(SIGNUPS).where('deletedAt', '<', new Date(nowMs - RETENTION_DAYS * DAY_MS)));
  await deleteAll(deps, db.collection(RATE_LIMITS).where('updatedAt', '<', new Date(nowMs - 2 * DAY_MS)));
  return { outcome: 'done' };
}

/**
 * Why the deletion of one event's sign-ups waits, for the sign-ups page, or null.
 *
 * @returns {Promise<{ since: string, owners: string[] }|null>} `owners` are
 *   the addresses that did not accept the email; empty when the site has none
 */
async function readWaiting({ db, eventId, bootstrap }) {
  const [setting, event, record] = (await db.getAll(
    retentionRef(db), db.collection(SMALL_EVENTS_COLLECTION).doc(eventId), db.collection(NOTICES).doc(eventId),
  )).map((snap) => snap.data());
  if (readSince(setting) === null || !record?.waiting || record.endsAt !== event?.endsAt) return null;
  return { since: record.waiting.since, owners: ownersOf(bootstrap).filter((email) => !record.told.includes(hashOwner(email))) };
}

module.exports = { runSignupRetention, readWaiting, NOTICES };

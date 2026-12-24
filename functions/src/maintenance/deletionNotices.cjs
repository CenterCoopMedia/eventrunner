'use strict';

/**
 * The two emails to a site's Owners before it deletes personal data (issue
 * #675). signupRetention.cjs uses it for the sign-ups of a small event, and
 * conferenceRetention.cjs for the attendees and orders of a conference.
 *
 * THREE STEPS, one at a time, on the hourly job (reminders/run.cjs):
 *
 *   first    30 days before the date, an email to every Owner with a link to
 *            the page that downloads the data
 *   second   7 days before the date, the same email again
 *   delete   on the date, 365 days after the end
 *
 * A late email moves the date and never shortens the notice: the date is at
 * least 30 days after the first email and 7 days after the second.
 * `deleteAfter` keeps the date the Owners were told.
 *
 * NO EMAIL, NO DELETE. A step counts only when the mail provider accepted
 * the email to every Owner. `told` keeps the Owners it accepted, hashed, and
 * the others are tried again the next day. An Owner who was added after the
 * second email gets it too, and the date moves to 7 days later at least.
 *
 * NEVER SILENT. A step that is due and refused puts `waiting` on the record,
 * which the Owner's page shows, and opens one row in `system_errors`, which
 * raises one alert. The step that goes through clears both.
 *
 * THE RECORD. `retention_notices/{key}` holds what was done, for the `endsAt`
 * it was done for. An event whose end moved starts again. The key is the id
 * of the small event, or CONFERENCE, which no event can have.
 *
 * A SUBJECT says what is deleted: `{ key, endsAt, timezone, claim, what,
 * templateId, path, tokens }`. `claim` starts the send-once key and tells the
 * two jobs' alerts apart. `tokens` gets the page's address and the date.
 */

const crypto = require('node:crypto');
const { RETENTION_DAYS, deletionDue } = require('shared/config/dataDeletion');
const { eventPageUrl } = require('../core/config.cjs');
const { transactionalStream } = require('../email/stream.cjs');
const { render } = require('../email/render.cjs');
const { getDefaultTemplate } = require('../email/templates.cjs');

const NOTICES = 'retention_notices';
const CONFERENCE = '_conference';
/** The first conference end that passed on this site while its data was still here (conferenceRetention.cjs). */
const ENDED = '_ended';
const DAY_MS = 86_400_000;
const FIRST_NOTICE_MS = 30 * DAY_MS;
const SECOND_NOTICE_MS = 7 * DAY_MS;
/** A send-once claim older than this belongs to a run that was cut off: a run lasts nine minutes at most. */
const CLAIM_LIVE_MS = 15 * 60_000;

/** Whether the job covers something that ended then. An end before the switch needs a decision of its own. */
const covers = (sinceMs, endsAt) => sinceMs !== null && Date.parse(endsAt) >= sinceMs;

/** The record of this end, or an empty one: an event whose end moved starts again. */
const recordFor = (record, endsAt) => (record && record.endsAt === endsAt ? record : {});

/** The instant the data goes, as far as is known now. */
const dueMsOf = (record, endsAt) => Math.max(Date.parse(endsAt) + RETENTION_DAYS * DAY_MS, Date.parse(recordFor(record, endsAt).deleteAfter) || 0);

/**
 * What one subject needs now. `owners` are the addresses of today, needed
 * until the deletion began.
 *
 * @returns {{ step: 'first'|'second'|'delete', deleteAfterMs: number }|null}
 */
function nextStep({ sinceMs, endsAt, record, nowMs, owners }) {
  if (!covers(sinceMs, endsAt) || Date.parse(endsAt) > nowMs) return null;
  const done = recordFor(record, endsAt);
  if (done.deletedAt) return null;
  const dueMs = dueMsOf(record, endsAt);
  if (!done.firstNoticeAt) {
    return nowMs >= dueMs - FIRST_NOTICE_MS ? { step: 'first', deleteAfterMs: Math.max(dueMs, nowMs + FIRST_NOTICE_MS) } : null;
  }
  const begun = Boolean(done.startedAt) || done.people !== undefined;
  const late = !begun && Boolean(done.secondNoticeAt) && owners.some((email) => !done.told.includes(hashOwner(email)));
  if (!done.secondNoticeAt || late) {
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
async function tellOwners({ sendEmail, config, log, nowMs }, subject, { step, deleteAfterMs, told }) {
  const { key, endsAt, claim, templateId } = subject;
  const channel = transactionalStream(config);
  const url = eventPageUrl(config, subject.path);
  const owners = ownersOf(config?.bootstrap);
  if (!channel.ok || !url || owners.length === 0) {
    log.error('deletion notice cannot be sent', { key, reason: !channel.ok ? 'transactional-stream' : !url ? 'no-site-url' : 'no-owner' });
    return { told: [], owners: [], refused: true };
  }
  const rendered = render({
    template: getDefaultTemplate(templateId), override: null, config, now: () => new Date(nowMs),
    tokenValues: subject.tokens(url, new Intl.DateTimeFormat('en-US', { timeZone: subject.timezone, dateStyle: 'long' }).format(new Date(deleteAfterMs))),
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
      tag: templateId,
      source: 'data-retention',
      // One try a day for each Owner, whatever two passes do.
      onceKey: `${claim}:${key}:${endsAt}:${step}:${day}:${owner}`,
      ...(channel.stream ? { messageStream: channel.stream } : {}),
    }, { reportPreviousFailure: true, onReadOnlySite: true });
    if (sent?.status === 'sent' && sent.accepted !== false) accepted.add(owner);
    // Another pass holds the claim. While it can still be sending, there is nothing to say.
    else if (sent?.status !== 'sent' || nowMs - sent.claimedAtMs > CLAIM_LIVE_MS) {
      refused = true;
      log.warn('deletion notice was not accepted', { key, step });
    }
  }
  return { told: [...accepted], owners: owners.map(hashOwner), refused };
}

const ALERT = 'data-retention-waiting';
const CLOSER = 'data-retention';
const TWO_EVENTS = 'two-events';
/** One alert for each step. telemetry/systemErrors.cjs sends it when the row is made. */
const alertRefFor = (db, { claim, key, endsAt }, step) => db.collection('system_errors')
  .doc(crypto.createHash('sha256').update(`${claim}:${key}:${endsAt}:${step}`).digest('hex'));
const alertRow = ({ claim, key, endsAt }, step, at, message) => ({
  kind: ALERT, claim, key, endsAt, step, message, stack: null, url: null, userAgent: null, context: `${NOTICES}/${key}`,
  ipHash: null, resolved: false, alertedAt: null, createdAt: at,
});

/** Open one alert, or the same one again. */
async function raiseAlert({ db, nowMs }, subject, step, message) {
  const ref = alertRefFor(db, subject, step);
  await ref.create(alertRow(subject, step, new Date(nowMs), message)).catch(() => ref.update({ resolved: false })).catch(() => {});
}

/** One alert for a pass that failed. A second failure after a pass that worked opens the same row again. */
const alertFailure = (deps, subject) => raiseAlert(deps, subject, 'failed',
  `The deletion of ${subject.what} failed. The site tries again each hour. The function log has the reason.`);

/**
 * Close each alert of one job whose reason is gone: the email went through,
 * staff emptied the list, the event has a new date, the switch was turned off
 * or on again, or a pass that failed now works.
 *
 * @param {{ db, nowMs: number, claim: string, sinceMs: number|null, failed?: Set<string>,
 *           twoEvents?: boolean, endOf: (tx: object, key: string) => Promise<string|undefined> }} args
 *   `failed` holds the keys that failed in this pass, and `twoEvents` says
 *   that the site held an earlier conference (conferenceRetention.cjs)
 */
async function closeAlerts({ db, nowMs, claim, sinceMs, failed = new Set(), twoEvents = false, endOf }) {
  const open = await db.collection('system_errors').where('kind', '==', ALERT).where('claim', '==', claim).where('resolved', '==', false).get();
  for (const { ref } of open.docs) {
    await db.runTransaction(async (tx) => {
      const alert = (await tx.get(ref)).data();
      if (alert?.resolved !== false) return;
      const [endsAt, record] = await Promise.all([endOf(tx, alert.key), tx.get(db.collection(NOTICES).doc(alert.key)).then((snap) => snap.data())]);
      const holds = { failed: failed.has(alert.key), [TWO_EVENTS]: twoEvents }[alert.step] ?? Boolean(recordFor(record, endsAt).waiting);
      // An alert of an earlier date names a deletion that is no longer planned.
      if (alert.endsAt !== endsAt || !covers(sinceMs, endsAt) || !holds) tx.update(ref, { resolved: true, resolvedAt: new Date(nowMs), resolvedBy: CLOSER });
    });
  }
}

/** Add what one pass sent to the record. Two passes can each have reached some of the Owners. */
function recordNotice(db, subject, { step, deleteAfterMs, told, owners, refused, nowMs }) {
  const { key, endsAt } = subject;
  const recordRef = db.collection(NOTICES).doc(key);
  const alertRef = alertRefFor(db, subject, step);
  return db.runTransaction(async (tx) => {
    const [stored, alert] = (await Promise.all([tx.get(recordRef), tx.get(alertRef)])).map((snap) => snap.data());
    const record = stored?.endsAt === endsAt ? stored : { endsAt };
    // Another pass recorded this step, and no Owner came after it.
    if (record[`${step}NoticeAt`] && (step === 'first' || owners.every((owner) => record.told.includes(owner)))) return;
    const all = new Set([...(record.told ?? []), ...told]);
    const done = owners.length > 0 && owners.every((owner) => all.has(owner));
    if (!done && !refused && told.length === 0) return;
    const at = new Date(nowMs);
    if (refused && !done && alert?.resolvedBy === CLOSER) tx.update(alertRef, { resolved: false, resolvedBy: null });
    if (refused && !done && !alert) {
      const why = owners.length === 0 ? 'the site cannot email its Owners' : 'the email to an Owner was not accepted';
      tx.set(alertRef, alertRow(subject, step, at, `The deletion of ${subject.what} waits: ${why}. The site tries again each day.`));
    }
    const { waiting, ...rest } = record;
    tx.set(recordRef, {
      ...rest,
      ...(done || !(refused || waiting) ? {} : { waiting: waiting ?? { since: at.toISOString() } }),
      // Nobody was told a date yet, so there is none to keep.
      ...(all.size === 0 ? {} : { deleteAfter: new Date(Math.max(deleteAfterMs, Date.parse(record.deleteAfter) || 0)).toISOString() }),
      // The second step starts with nobody told. Its own list stays, to find an Owner who came later.
      told: done && step === 'first' ? [] : [...all],
      ...(done ? { [`${step}NoticeAt`]: at.toISOString() } : {}),
    });
  });
}

/** Send the email of one step to the Owners who do not have it, and record it. */
async function giveNotice({ db, sendEmail, config, log, nowMs }, subject, next, record) {
  const told = recordFor(record, subject.endsAt).told ?? [];
  const answer = await tellOwners({ sendEmail, config, log, nowMs }, subject, { ...next, told });
  await recordNotice(db, subject, { ...next, ...answer, nowMs });
}

/**
 * Why a deletion waits, for the Owner's page, or null.
 *
 * @returns {{ since: string, owners: string[] } | { since: string, orders: number } | null}
 *   `owners` are the addresses that did not accept the email; empty when the
 *   site has none. `orders` counts the orders whose money is not settled
 *   (conferenceDeletion.cjs).
 */
function waitingOf({ sinceMs, endsAt, record, bootstrap }) {
  const { waiting, told } = recordFor(record, endsAt);
  if (!waiting || !covers(sinceMs, endsAt)) return null;
  if (waiting.orders) return waiting;
  return { since: waiting.since, owners: ownersOf(bootstrap).filter((email) => !told.includes(hashOwner(email))) };
}

module.exports = {
  NOTICES, CONFERENCE, ENDED, TWO_EVENTS, FIRST_NOTICE_MS, DAY_MS, RETENTION_DAYS, deletionDue,
  covers, ownersOf, nextStep, dueMsOf, giveNotice, raiseAlert, alertFailure, closeAlerts, waitingOf,
};

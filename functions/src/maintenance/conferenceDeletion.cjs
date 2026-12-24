'use strict';

/**
 * Deletes the attendee and order data of a conference (issue #675). It cannot
 * be undone. conferenceRetention.cjs calls it when the date has come and both
 * emails reached every Owner.
 *
 * CLOSE FIRST. The first transaction sets `config/event.accountsDeletedOn`.
 * From then on the site stores no new account, ticket or import
 * (core/demoWrites.cjs), so nothing comes back behind the deletion.
 *
 * STEPS. A run can stop at any point: at its deadline, or on a fault. Each
 * step is safe to repeat, and `done` in the record names the finished ones, so
 * the next hourly run goes on with the rest. One failed step does not stop the
 * others. A finished step does not run again: a message that a visitor sends
 * after the deletion stays. Each batch reads the event and the record in its
 * own transaction, so a new event date or the switch stops the rest, and a
 * slower run stops a step that another run finished.
 *
 * ORDERS THAT WAIT. An order with an open refund, dispute or payment keeps its
 * names and its tickets until that is settled (orderNames.cjs). The record
 * then has `waiting.orders`, one alert opens, and each run tries again. The
 * rest of the data does not wait for it.
 *
 * WHO STAYS. A person on the team list, or linked to a speaker, keeps the
 * account, the profile and the photo (users/records.cjs refusalFor). Their
 * ticket, answers, notes, saved sessions and posts go as for anyone.
 *
 * WHAT STAYS. `counts` in the record, taken before the first delete: accounts,
 * orders, and admissions by ticket type and status. maintenance/retention.cjs
 * says why each other collection stays.
 */

const { conferenceEnd, conferenceDeletionSince } = require('shared/config/dataDeletion');
const { accountsDeletedOn } = require('shared/config/lifecycle');
const { SCREENSHOT_COLLECTION, MAX_SCREENSHOTS, screenshotRef } = require('shared/screenshots');
const { splitEventDateTime } = require('shared/eventDateTime');
const { NOTICES, CONFERENCE, ENDED, ownersOf, nextStep, raiseAlert } = require('./deletionNotices.cjs');
const { refusalFor } = require('../users/records.cjs');
const { orderWithoutNames, isOrderSettled, SETTLED_BY } = require('../ticketing/orderNames.cjs');

const BATCH = 200;
/** A screenshot holds up to 768 KiB, and the deleted records count in the 10 MiB of a transaction. */
const SCREENSHOTS_AT_ONCE = 8;
/** Accounts deleted side by side. */
const ACCOUNTS_AT_ONCE = 5;

/** Collections that go whole. */
const WHOLE = Object.freeze([
  'ticket_answers', 'ticket_answer_holds', 'ticket_access_grants', 'speaker_logistics',
  'session_pitches', 'organization_edit_requests', 'contact_messages',
  'schedule_shares', 'calendar_addresses', 'organization_representatives', 'profile_photo_uploads', 'request_replays',
  'social_posts', 'social_reports', 'custom_badge_reports',
  'change_request_rate_limits', 'custom_badge_report_rate_limits', 'session_pitch_rate_limits', 'social_post_rate_limits', 'ticketLookupBudgets',
  'feedback_rate_limits', 'contact_rate_limits', 'unsubscribe_rate_limits',
]);
/** One transaction takes 10 MiB, with the records it deletes and their index entries. */
const BATCH_BYTES = 4 * 1024 * 1024;

/** What a person sends with screenshots. */
const WITH_SCREENSHOTS = Object.freeze(['change_requests', 'feedback']);

/**
 * Personal data that another job deletes: cleanup.cjs and the sign-in sweep
 * after at most 90 days, and signupRetention.cjs for each small event. A year
 * after the conference they hold nothing about it.
 */
const ELSEWHERE = Object.freeze([
  'auth_challenges', 'auth_rate_limits', 'sent_emails', 'announcement_sends',
  'event_email_requests', 'event_email_rate_limits', 'event_signups', 'event_signup_rate_limits',
]);

/** Purchase limits by hashed address, beside the stock counts in `current`. */
const PURCHASE_LIMITS = Object.freeze(['purchaser_', 'free_budget_', 'free_recipient_', 'comp_claim_']);
/** Log entries that an attendee caused, so `email` is the attendee's. Every other entry names staff. */
const ATTENDEE_ACTIONS = Object.freeze([
  'submitChangeRequest', 'submitOrganizationEdit', 'withdrawOrganizationEdit', 'startOrganizationRepresentative',
]);
/** Records of one account, with how each names it. */
const BY_ACCOUNT = Object.freeze([
  ['users_public', ({ id }) => id],
  ['custom_badge_blocks', ({ id }) => id],
  ['custom_badge_decisions', (doc) => doc.data().uid],
]);
const PRIVATE_LISTS = Object.freeze(['bookmarks', 'sessionNotes', 'notifications']);
const PHOTOS = 'profile-photos';
const EMAIL_CLAIMS = 'email_claims';
const EMAIL_CLAIM_MS = 90 * 86_400_000;

const eventRef = (db) => db.collection('config').doc('event');
const recordRef = (db) => db.collection(NOTICES).doc(CONFERENCE);

/** The deletion may not go on: the event has a new date, or the switch is off. */
class Stopped extends Error {}
/** Another run finished this step. */
class StepDone extends Error {}
/** The run reached its deadline. The next one goes on. */
class OutOfTime extends Error {}

/** Read the event and the record in a transaction, and stop unless the deletion is still due. */
async function requireDue(tx, { db, now, step }) {
  const [event, record] = (await Promise.all([tx.get(eventRef(db)), tx.get(recordRef(db))])).map((snap) => snap.data());
  const owners = record?.startedAt ? [] : ownersOf((await tx.get(db.collection('config').doc('bootstrap'))).data());
  const next = nextStep({ sinceMs: conferenceDeletionSince(event), endsAt: conferenceEnd(event)?.endsAt, record, nowMs: now(), owners });
  if (next?.step !== 'delete') throw new Stopped();
  if (step && record.done?.includes(step)) throw new StepDone();
  return { event, record };
}

function requireTime({ now, deadlineMs }) {
  if (now() >= deadlineMs) throw new OutOfTime();
}

/** Change what a query finds, a batch at a time, until it finds nothing. `change` must take a record out of the query. */
async function eachBatch(deps, query, change, size = BATCH) {
  let more = true;
  while (more) {
    requireTime(deps);
    more = await deps.db.runTransaction(async (tx) => {
      await requireDue(tx, deps);
      const { docs } = await tx.get(query.limit(size));
      let bytes = 0;
      for (const [index, doc] of docs.entries()) {
        bytes += Buffer.byteLength(JSON.stringify(doc.data()));
        if (index > 0 && bytes > BATCH_BYTES) return true;
        change(tx, doc);
      }
      return docs.length === size;
    });
  }
}
const deleteAll = (deps, query, size) => eachBatch(deps, query, (tx, { ref }) => tx.delete(ref), size);

/** The records of a collection whose id starts with `prefix`. */
const withPrefix = (db, name, prefix) => db.collection(name).orderBy('__name__').startAt(prefix).endBefore(`${prefix}`);

/** Close the site to new people, and note the start. */
function close(deps) {
  const { db, now } = deps;
  return db.runTransaction(async (tx) => {
    const { event, record } = await requireDue(tx, deps);
    if (record.startedAt && accountsDeletedOn(event)) return;
    const at = new Date(now());
    tx.update(eventRef(db), { accountsDeletedOn: splitEventDateTime(at.toISOString(), event.timezone).date });
    tx.update(recordRef(db), { startedAt: at.toISOString() });
    tx.set(db.collection('admin_logs').doc(), {
      action: 'start-conference-deletion', docPath: `${NOTICES}/${CONFERENCE}`, uid: null, email: null, at,
    });
  });
}

/**
 * Take the names off every settled order, with its tickets and its payment
 * attempt in the same transaction.
 *
 * @returns {Promise<{ waiting: Set<string>, cleared: number }>} the ids of the
 *   orders that wait, and how many this run cleared
 */
async function clearOrders(deps) {
  const { db, now } = deps;
  const orders = await db.collection('ticket_orders').select('namesDeletedAt', ...SETTLED_BY).get();
  const named = orders.docs.filter((doc) => !doc.data().namesDeletedAt);
  // An order that waits costs no time here, however many there are.
  const waiting = new Set(named.filter((doc) => !isOrderSettled(doc.data())).map(({ id }) => id));
  const settled = named.filter((doc) => !waiting.has(doc.id));
  for (const { id, ref } of settled) {
    requireTime(deps);
    await db.runTransaction(async (tx) => {
      waiting.delete(id);
      await requireDue(tx, deps);
      const [order, tickets] = await Promise.all([tx.get(ref), tx.get(db.collection('tickets').where('orderId', '==', id))]);
      const data = order.data();
      if (!data || data.namesDeletedAt) return;
      if (!isOrderSettled(data)) {
        waiting.add(id);
        return;
      }
      tx.set(ref, orderWithoutNames(data, new Date(now())));
      for (const ticket of tickets.docs) tx.delete(ticket.ref);
      if (data.attemptId) tx.delete(db.collection('ticket_payment_attempts').doc(data.attemptId));
    });
  }
  return { waiting, cleared: settled.length };
}

/** Change known records, a batch at a time. */
async function eachRef(deps, refs, change, size = BATCH) {
  for (let from = 0; from < refs.length; from += size) {
    requireTime(deps);
    await deps.db.runTransaction(async (tx) => {
      await requireDue(tx, deps);
      for (const ref of refs.slice(from, from + size)) change(tx, ref);
    });
  }
}

/** Delete the records of a collection that belong to no order that waits. */
async function deleteUnlessWaiting(deps, name, waiting) {
  const all = await deps.db.collection(name).select('orderId').get();
  await eachRef(deps, all.docs.filter((doc) => !waiting.has(doc.data().orderId)).map(({ ref }) => ref), (tx, ref) => tx.delete(ref));
}

/**
 * Delete one account, or only what it saved when the person stays. The photo
 * goes after the record: staff can link the account to a speaker until then,
 * and a speaker keeps the photo. The sign-in goes last, so the next run finds
 * an account that a cut-off run left half deleted. `clearLeftovers` finds the
 * photo of one without a sign-in.
 */
async function clearAccount(deps, uid) {
  const { db, auth, getBucket } = deps;
  requireTime(deps);
  const signIn = await auth.getUser(uid).catch((err) => {
    if (err?.code === 'auth/user-not-found') return null;
    throw err;
  });
  const userRef = db.collection('users').doc(uid);
  const stays = async (tx) => {
    await requireDue(tx, deps);
    const [user, bootstrap] = await Promise.all([tx.get(userRef), tx.get(db.collection('config').doc('bootstrap'))]);
    return refusalFor({ bootstrap: bootstrap.data() ?? null, user: user.data() ?? {}, signInEmail: signIn?.email?.trim().toLowerCase() }) !== null;
  };
  const kept = await db.runTransaction(stays);
  // The count of each session stays, so the members go without lowering it.
  for (const list of PRIVATE_LISTS) await deleteAll(deps, userRef.collection(list));
  if (kept) return;
  const gone = await db.runTransaction(async (tx) => {
    if (await stays(tx)) return false;
    tx.delete(userRef);
    tx.delete(db.collection('users_public').doc(uid));
    return true;
  });
  if (!gone) return;
  await getBucket().deleteFiles({ prefix: `${PHOTOS}/${uid}/`, force: true });
  if (signIn) {
    await auth.deleteUser(uid).catch((err) => {
      if (err?.code !== 'auth/user-not-found') throw err;
    });
  }
}

/**
 * Every account: with a record, with only a sign-in, or with only saved
 * sessions left under a deleted record. `accountsPass` in the record says how
 * far the pass came, so many accounts that stay do not use up every run. A
 * pass with a failed account starts again.
 */
async function clearAccounts(deps) {
  const { db, auth } = deps;
  const uids = new Set((await db.collection('users').listDocuments()).map(({ id }) => id));
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    for (const { uid } of page.users) uids.add(uid);
    ({ pageToken } = page);
  } while (pageToken);
  const { accountsPass: pass = { number: 0, after: '', failed: false } } = (await recordRef(db).get()).data();
  // A run that is behind another one changes nothing.
  const savePass = (next) => save(deps, ({ accountsPass: stored = pass, ...rest }) => ({
    ...rest, accountsPass: stored.number === pass.number && stored.after <= next.after ? { ...next, failed: next.failed || stored.failed } : stored,
  }));
  const rest = [...uids].filter((uid) => uid > pass.after).sort();
  let failure = pass.failed ? new Error('an account failed in an earlier run') : null;
  for (let from = 0; from < rest.length; from += ACCOUNTS_AT_ONCE) {
    const group = rest.slice(from, from + ACCOUNTS_AT_ONCE);
    const results = await Promise.allSettled(group.map((uid) => clearAccount(deps, uid)));
    for (const { reason } of results.filter(({ status }) => status === 'rejected')) {
      if ([Stopped, StepDone, OutOfTime].some((kind) => reason instanceof kind)) throw reason;
      // One account that fails does not keep the others.
      failure = reason;
    }
    await savePass({ ...pass, after: group.at(-1), failed: failure !== null });
  }
  if (failure) {
    await save(deps, ({ accountsPass: stored = pass, ...record }) => ({
      ...record, accountsPass: stored.number === pass.number ? { number: pass.number + 1, after: '', failed: false } : stored,
    }));
    throw failure;
  }
  await clearLeftovers(deps);
}

/**
 * What belongs to an account that is gone. A badge that staff removed stays
 * removed for a person who stays. The accounts are read last, so a team member
 * who signs in and adds a photo meanwhile keeps it.
 */
async function clearLeftovers(deps) {
  const { db } = deps;
  const [files] = await deps.getBucket().getFiles({ prefix: `${PHOTOS}/` });
  const entries = [];
  for (const [name, uidOf] of BY_ACCOUNT) {
    const { docs } = await db.collection(name).select('uid').get();
    entries.push(...docs.map((entry) => ({ uid: uidOf(entry), ref: entry.ref })));
  }
  const kept = new Set((await db.collection('users').select().get()).docs.map(({ id }) => id));
  for (const file of files) {
    if (kept.has(file.name.split('/')[1])) continue;
    requireTime(deps);
    await file.delete({ ignoreNotFound: true });
  }
  await eachRef(deps, entries.filter(({ uid }) => !kept.has(uid)).map(({ ref }) => ref), (tx, ref) => tx.delete(ref));
}

/**
 * Each screenshot that belongs to no request or feedback. Its own step, after
 * those two: a failure here must not delete again what a person who keeps an
 * account sent since. It waits for them, because the screenshot of a request
 * that is still there stays.
 */
async function clearScreenshots(deps) {
  const { db } = deps;
  // Another run can have finished everything, which removes `done`. This stops then.
  const { record: { done = [] } } = await db.runTransaction((tx) => requireDue(tx, deps));
  if (!WITH_SCREENSHOTS.every((name) => done.includes(name))) throw new Error('the requests and the feedback are not deleted yet');
  // The screenshots first: one is stored in the same write as its request, so the second read finds that request.
  const shots = await db.collection(SCREENSHOT_COLLECTION).select().get();
  const kept = new Set();
  for (const name of WITH_SCREENSHOTS) {
    for (const { id } of (await db.collection(name).select().get()).docs) {
      for (let index = 0; index < MAX_SCREENSHOTS; index += 1) kept.add(screenshotRef(db, name, id, index).id);
    }
  }
  await eachRef(deps, shots.docs.filter(({ id }) => !kept.has(id)).map(({ ref }) => ref), (tx, ref) => tx.delete(ref), SCREENSHOTS_AT_ONCE);
}

/** Each reaction of an account. The totals of each session stay. */
async function clearReactions(deps) {
  for (const session of await deps.db.collection('sessionReactions').listDocuments()) await deleteAll(deps, session.collection('users'));
}

/** Take the attendees out of the admin log. The entries stay, with the staff member who acted. */
async function clearLog(deps) {
  const log = deps.db.collection('admin_logs');
  const sent = await log.where('action', 'in', ATTENDEE_ACTIONS).select('email').get();
  await eachRef(deps, sent.docs.filter((doc) => doc.data().email).map(({ ref }) => ref), (tx, ref) => tx.update(ref, { email: null }));
  // What staff wrote about an order, or about an imported ticket that has none, can name a person.
  for (const about of [log.where('orderId', '>', ''), log.where('docPath', '>=', 'tickets/').where('docPath', '<', 'tickets0')]) {
    const reasons = await about.select('reason').get();
    await eachRef(deps, reasons.docs.filter((doc) => doc.data().reason).map(({ ref }) => ref), (tx, ref) => tx.update(ref, { reason: null }));
  }
}

/**
 * Delete the old send-once marks, which can name an account. Newer ones still
 * stop a second email, and so do the marks of an order that waits and of its
 * tickets: a later payment change would send its emails again without them.
 */
async function clearEmailClaims(deps, waiting) {
  const { db, now } = deps;
  const keep = new Set(waiting);
  if (waiting.size > 0) {
    const tickets = await db.collection('tickets').select('orderId').get();
    for (const doc of tickets.docs) if (waiting.has(doc.data().orderId)) keep.add(doc.id);
  }
  const old = await db.collection(EMAIL_CLAIMS).where('createdAt', '<', new Date(now() - EMAIL_CLAIM_MS)).select('onceKey').get();
  const go = old.docs.filter((doc) => !String(doc.data().onceKey ?? '').split(':').some((part) => keep.has(part)));
  await eachRef(deps, go.map(({ ref }) => ref), (tx, ref) => tx.delete(ref));
}

/** Each step by its name in the record. `count` comes before every delete. */
const STEPS = Object.freeze([
  ['tickets', async (deps, waiting) => {
    await deleteUnlessWaiting(deps, 'tickets', waiting);
    await deleteUnlessWaiting(deps, 'ticket_payment_attempts', waiting);
  }],
  ['limits', async (deps) => {
    for (const prefix of PURCHASE_LIMITS) await deleteAll(deps, withPrefix(deps.db, 'ticket_inventory', prefix));
  }],
  ['imports', (deps) => deleteAll(deps, withPrefix(deps.db, 'record_imports', 'registrations__'))],
  ...[...WHOLE, ...WITH_SCREENSHOTS].map((name) => [name, (deps) => deleteAll(deps, deps.db.collection(name))]),
  [SCREENSHOT_COLLECTION, clearScreenshots],
  ['reactions', clearReactions],
  ['accounts', clearAccounts],
  ['log', clearLog],
  [EMAIL_CLAIMS, clearEmailClaims],
]);

/** Replace the record, if the deletion is still due. */
function save(deps, change) {
  return deps.db.runTransaction(async (tx) => {
    const { record } = await requireDue(tx, deps);
    tx.set(recordRef(deps.db), change(record));
  });
}

/**
 * One run of the deletion.
 *
 * @param {{ db, auth, getBucket: () => object, now: () => number, deadlineMs: number, log: Console, count: Function }} deps
 * @param {object} subject what deletionNotices.cjs needs for an alert
 * @returns {Promise<{ failed: boolean, cutOff: boolean }>} `cutOff` when the
 *   deadline came first, so this run cannot say that an earlier failure is over
 */
async function deleteConference(deps, subject) {
  const { db, now, log, count } = deps;
  let failed = false;
  try {
    await close(deps);
    const record = (await recordRef(db).get()).data();
    if (!record.counts) {
      const counts = await count({ db });
      // Another run can have saved them, and begun to delete, while this one counted.
      await save(deps, (stored) => ({ ...stored, counts: stored.counts ?? counts }));
    }
    const { waiting, cleared } = await clearOrders(deps);
    const done = new Set(record.done);
    for (const [name, run] of STEPS) {
      // An email of an order that was cleared just now can be on its way, so its marks go in the next run.
      if (done.has(name) || (name === EMAIL_CLAIMS && cleared > 0)) continue;
      try {
        await run({ ...deps, step: name }, waiting);
        // The marks of an order that waits go when it is settled.
        if (name === EMAIL_CLAIMS && waiting.size > 0) continue;
        await save(deps, (stored) => ({ ...stored, done: [...new Set([...(stored.done ?? []), name])] }));
      } catch (err) {
        if (err instanceof StepDone) continue;
        if (err instanceof Stopped || err instanceof OutOfTime) throw err;
        log.error('conference deletion step failed', { step: name, error: String(err?.message || err) });
        failed = true;
      }
    }
    if (waiting.size > 0) {
      const at = new Date(now());
      // Each time: turning the switch off closed the alert, and it can be on again.
      await raiseAlert({ db, nowMs: now() }, subject, 'orders', `The deletion of names on ${waiting.size} ${waiting.size === 1 ? 'order' : 'orders'} waits for an open payment, refund or dispute. The site tries again each hour.`);
      await save(deps, (stored) => ({ ...stored, waiting: { since: stored.waiting?.since ?? at.toISOString(), orders: waiting.size } }));
    } else {
      if (record.waiting) await save(deps, ({ waiting: _settled, ...stored }) => stored);
      if (!failed && cleared === 0) await finish(deps);
    }
  } catch (err) {
    // Nothing is left to try again: another run finished, or the date or the switch changed.
    if (err instanceof Stopped) return { failed: false, cutOff: false };
    if (err instanceof OutOfTime) return { failed, cutOff: true };
    throw err;
  }
  return { failed, cutOff: false };
}

/** Everything is gone. */
function finish(deps) {
  const { db, now } = deps;
  return db.runTransaction(async (tx) => {
    const { record } = await requireDue(tx, deps);
    const { done: _done, accountsPass: _pass, ...rest } = record;
    const at = new Date(now());
    tx.set(recordRef(db), { ...rest, deletedAt: at.toISOString() });
    // A later event on this site finds nothing of this one.
    tx.delete(db.collection(NOTICES).doc(ENDED));
    tx.set(db.collection('admin_logs').doc(), {
      action: 'finish-conference-deletion', docPath: `${NOTICES}/${CONFERENCE}`, uid: null, email: null, at,
      details: { accounts: record.counts.accounts.go, orders: record.counts.orders.go + record.counts.orders.wait },
    });
  });
}

module.exports = { deleteConference, internals: { WHOLE, WITH_SCREENSHOTS, ELSEWHERE, deleteAll, StepDone } };

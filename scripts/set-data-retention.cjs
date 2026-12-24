#!/usr/bin/env node
'use strict';

/**
 * Turn an automatic deletion on or off for one site (issue #675). Deletion
 * cannot be undone, so each one is off until this command runs, and nothing
 * else writes the settings. There are two, and one never turns on the other:
 *
 *   --on, --off                the sign-ups of small events
 *                              (functions/src/maintenance/signupRetention.cjs)
 *   --conference --on, --off   the attendee and order data of the conference
 *                              (functions/src/maintenance/conferenceRetention.cjs)
 *
 * Each covers events that end after it was turned on. Turning it on again
 * keeps that time. Turning it off and then on starts from now, except when
 * the deletion of this conference began: then on goes on with it.
 *
 * A site that held two conferences deletes nothing by itself, because the
 * deletion would take the data of both. `--conference --on --both-events` says
 * that this is right: everything goes a year after the later one.
 *
 * Credentials come from scripts/lib/firebase-init.cjs. The account needs
 * write access to Firestore. --actor names the operator in admin_logs.
 *
 * Exit codes: 0 done, 1 the setting could not be saved, 2 a usage error.
 */

const { parseArgv, unknownFlags } = require('./lib/args.cjs');
const { isBareEmailAddress } = require('../packages/shared/src/email.cjs');
const { RETENTION_DAYS, conferenceEnd, conferenceDeletionSince, signupDeletionSince, deletionDue } = require('../packages/shared/src/config/dataDeletion.cjs');
const { NOTICES, CONFERENCE, ENDED } = require('../functions/src/maintenance/deletionNotices.cjs');

const USAGE = 'Usage: EVENT_FIREBASE_PROJECT_ID=<project-id> node scripts/set-data-retention.cjs --actor <your email> [--conference] (--on [--both-events] | --off)';

/**
 * @param {string[]} argv
 * @returns {{ ok: true, help: true } | { ok: true, actor: string, conference: boolean, on: boolean, bothEvents: boolean } | { ok: false, message: string }}
 */
function readArgs(argv) {
  const args = parseArgv(argv, { withValue: ['actor'] });
  const unknown = unknownFlags(args, ['actor', 'conference', 'on', 'off', 'both-events', 'help']);
  if (unknown.length > 0) return { ok: false, message: `Unknown flag: ${unknown.map((flag) => `--${flag}`).join(', ')}` };
  if (args._.length > 0) return { ok: false, message: `Unexpected argument: ${args._.join(' ')}` };
  if (args.help) return { ok: true, help: true };
  const actor = typeof args.actor === 'string' ? args.actor.trim().toLowerCase() : '';
  if (!isBareEmailAddress(actor)) return { ok: false, message: '--actor needs your email address for the admin log.' };
  if ((args.on === true) === (args.off === true)) return { ok: false, message: 'Choose --on or --off.' };
  const bothEvents = args['both-events'] === true;
  if (bothEvents && !(args.conference && args.on)) return { ok: false, message: '--both-events goes with --conference --on.' };
  return { ok: true, actor, conference: args.conference === true, on: args.on === true, bothEvents };
}

/** Save the setting, a field of the event record, with its admin log row. Answers when it was turned on, or null for off. */
async function saveRetention({ db, actor, on, now }) {
  const ref = db.collection('config').doc('event');
  return db.runTransaction(async (tx) => {
    const event = (await tx.get(ref)).data();
    if (!event) throw new Error('the site has no event record');
    if ((signupDeletionSince(event) !== null) === on) return event.signupDeletionSince ?? null;
    // Off is a stored null: a page lays the live record over the copy from its last deploy, so a field that is gone stays on there.
    const since = on ? now.toISOString() : null;
    tx.set(ref, { ...event, signupDeletionSince: since });
    tx.set(db.collection('admin_logs').doc(), {
      action: 'set-data-retention', docPath: 'config/event', uid: null, email: actor, at: now, details: { via: 'script', on },
    });
    return since;
  });
}

/** The same for the conference. */
async function saveConference({ db, actor, on, bothEvents, now }) {
  const ref = db.collection('config').doc('event');
  const endedRef = db.collection(NOTICES).doc(ENDED);
  return db.runTransaction(async (tx) => {
    const [event, record, ended] = (await Promise.all([ref, db.collection(NOTICES).doc(CONFERENCE), endedRef].map((doc) => tx.get(doc)))).map((snap) => snap.data());
    const end = conferenceEnd(event);
    if (on && !end) throw new Error('the site has no event days with a date and a time zone');
    const twoEvents = !bothEvents && Date.parse(ended?.endsAt) < Date.parse(end?.endsAt);
    // A deletion that began has to end: the conference ended before now.
    const ours = record?.endsAt === end?.endsAt ? record : undefined;
    const began = Boolean(ours?.startedAt) && !ours.deletedAt;
    const same = (conferenceDeletionSince(event) !== null) === on;
    if (same && !(bothEvents && ended)) return { event, end, twoEvents, began: false };
    // Off is a stored null, as in saveRetention.
    const next = same ? event : { ...event, conferenceDeletionSince: on ? (began ? end.endsAt : now.toISOString()) : null };
    if (!same) tx.set(ref, next);
    // The hourly job notes an end when it passes. Here too, so days that change right after this command are seen.
    if (on && Date.parse(end.endsAt) <= now && !ours?.deletedAt && !twoEvents) tx.set(endedRef, { endsAt: end.endsAt });
    else if (bothEvents) tx.delete(endedRef);
    tx.set(db.collection('admin_logs').doc(), {
      action: 'set-conference-deletion', docPath: 'config/event', uid: null, email: actor, at: now, details: { via: 'script', on, ...(bothEvents ? { bothEvents } : {}) },
    });
    return { event: next, end, twoEvents, began };
  });
}

/** What the conference setting now does, in one line. */
function describeConference({ event, end, twoEvents, began }) {
  const sinceMs = conferenceDeletionSince(event);
  if (sinceMs === null) return `deletes no conference data.${began ? ' A deletion began and is not finished. Turn it on again to finish it.' : ''}`;
  if (Date.parse(end.endsAt) < sinceMs) return `deletes nothing of this conference, because it ended on ${end.lastDay}, before the deletion was turned on. A conference with a later date is covered.`;
  if (twoEvents) return 'deletes nothing by itself, because this site held two events and the deletion would take the data of both. To delete both a year after the later one, add --both-events.';
  return `deletes the attendee and order data of this conference on ${deletionDue(end.endsAt, event.timezone).on} at the earliest, after two emails to every Owner.`;
}

async function main(argv = process.argv.slice(2), {
  stdout = console.log, stderr = console.error, now = () => new Date(), init,
} = {}) {
  const args = readArgs(argv);
  if (!args.ok) {
    stderr(args.message);
    stderr(USAGE);
    return 2;
  }
  if (args.help) {
    stdout(USAGE);
    return 0;
  }
  const { db, projectId, mode } = (init ?? require('./lib/firebase-init.cjs').initFirebase)();
  if (args.conference) {
    stdout(`${projectId} (${mode}) ${describeConference(await saveConference({ db, actor: args.actor, on: args.on, bothEvents: args.bothEvents, now: now() }))}`);
    return 0;
  }
  const since = await saveRetention({ db, actor: args.actor, on: args.on, now: now() });
  stdout(since
    ? `${projectId} (${mode}) deletes sign-ups ${RETENTION_DAYS} days after an event ends, for events that end after ${since}.`
    : `${projectId} (${mode}) deletes no sign-ups.`);
  return 0;
}

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code;
  }, (err) => {
    console.error(`The setting was not saved: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { main, readArgs };

#!/usr/bin/env node
'use strict';

/**
 * Turn the automatic deletion of old sign-ups on or off for one site (issue
 * #675). Deletion cannot be undone, so it is off until this command runs,
 * and nothing else writes the setting. What it does with the number of days
 * is in functions/src/maintenance/signupRetention.cjs.
 *
 * It covers events that end after it was first turned on. A new number of
 * days keeps that time. Turning it off and on again starts from now.
 *
 * Credentials come from scripts/lib/firebase-init.cjs. The account needs
 * write access to Firestore. --actor names the operator in admin_logs.
 *
 * Exit codes: 0 done, 1 the setting could not be saved, 2 a usage error.
 */

const { parseArgv, unknownFlags } = require('./lib/args.cjs');
const { isBareEmailAddress } = require('../packages/shared/src/email.cjs');
const { MIN_DAYS } = require('../functions/src/maintenance/signupRetention.cjs');

const USAGE = `Usage: EVENT_FIREBASE_PROJECT_ID=<project-id> node scripts/set-data-retention.cjs --actor <your email> (--days <${MIN_DAYS} or more> | --off)`;

/**
 * @param {string[]} argv
 * @returns {{ ok: true, help: true } | { ok: true, actor: string, days: number|null } | { ok: false, message: string }}
 */
function readArgs(argv) {
  const args = parseArgv(argv, { withValue: ['days', 'actor'] });
  const unknown = unknownFlags(args, ['days', 'actor', 'off', 'help']);
  if (unknown.length > 0) return { ok: false, message: `Unknown flag: ${unknown.map((flag) => `--${flag}`).join(', ')}` };
  if (args._.length > 0) return { ok: false, message: `Unexpected argument: ${args._.join(' ')}` };
  if (args.help) return { ok: true, help: true };
  const actor = typeof args.actor === 'string' ? args.actor.trim().toLowerCase() : '';
  if (!isBareEmailAddress(actor)) return { ok: false, message: '--actor needs your email address for the admin log.' };
  if ((args.days === undefined) === (args.off === undefined) || (args.off !== undefined && args.off !== true)) {
    return { ok: false, message: 'Choose --days or --off.' };
  }
  if (args.off) return { ok: true, actor, days: null };
  if (!/^[1-9]\d{0,3}$/.test(String(args.days)) || Number(args.days) < MIN_DAYS) {
    return { ok: false, message: `--days needs a whole number from ${MIN_DAYS} to 9999.` };
  }
  return { ok: true, actor, days: Number(args.days) };
}

/** Save the setting with its admin log row. Answers the stored setting, or null for off. */
async function saveRetention({ db, actor, days, now }) {
  const ref = db.collection('config').doc('retention');
  return db.runTransaction(async (tx) => {
    const stored = (await tx.get(ref)).data() ?? null;
    if ((stored?.days ?? null) === days) return stored;
    const next = days === null ? null : { days, since: stored?.since ?? now.toISOString() };
    if (next) tx.set(ref, next);
    else tx.delete(ref);
    tx.set(db.collection('admin_logs').doc(), {
      action: 'set-data-retention', docPath: 'config/retention', uid: null, email: actor, at: now, details: { via: 'script', days },
    });
    return next;
  });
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
  const setting = await saveRetention({ db, actor: args.actor, days: args.days, now: now() });
  stdout(setting
    ? `${projectId} (${mode}) deletes sign-ups ${setting.days} days after an event ends, for events that end after ${setting.since}.`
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

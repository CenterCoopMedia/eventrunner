#!/usr/bin/env node
'use strict';

/**
 * Turn the automatic deletion of old sign-ups on or off for one site (issue
 * #675). Deletion cannot be undone, so it is off until this command runs,
 * and nothing else writes the setting. What it turns on, and the number of
 * days, is in functions/src/maintenance/signupRetention.cjs.
 *
 * It covers events that end after it was turned on. Turning it on again
 * keeps that time. Turning it off and then on starts from now.
 *
 * Credentials come from scripts/lib/firebase-init.cjs. The account needs
 * write access to Firestore. --actor names the operator in admin_logs.
 *
 * Exit codes: 0 done, 1 the setting could not be saved, 2 a usage error.
 */

const { parseArgv, unknownFlags } = require('./lib/args.cjs');
const { isBareEmailAddress } = require('../packages/shared/src/email.cjs');
const { RETENTION_DAYS } = require('../functions/src/maintenance/retention.cjs');

const USAGE = 'Usage: EVENT_FIREBASE_PROJECT_ID=<project-id> node scripts/set-data-retention.cjs --actor <your email> (--on | --off)';

/**
 * @param {string[]} argv
 * @returns {{ ok: true, help: true } | { ok: true, actor: string, on: boolean } | { ok: false, message: string }}
 */
function readArgs(argv) {
  const args = parseArgv(argv, { withValue: ['actor'] });
  const unknown = unknownFlags(args, ['actor', 'on', 'off', 'help']);
  if (unknown.length > 0) return { ok: false, message: `Unknown flag: ${unknown.map((flag) => `--${flag}`).join(', ')}` };
  if (args._.length > 0) return { ok: false, message: `Unexpected argument: ${args._.join(' ')}` };
  if (args.help) return { ok: true, help: true };
  const actor = typeof args.actor === 'string' ? args.actor.trim().toLowerCase() : '';
  if (!isBareEmailAddress(actor)) return { ok: false, message: '--actor needs your email address for the admin log.' };
  if ((args.on === true) === (args.off === true)) return { ok: false, message: 'Choose --on or --off.' };
  return { ok: true, actor, on: args.on === true };
}

/** Save the setting with its admin log row. Answers the stored setting, or null for off. */
async function saveRetention({ db, actor, on, now }) {
  const ref = db.collection('config').doc('retention');
  return db.runTransaction(async (tx) => {
    const stored = (await tx.get(ref)).data() ?? null;
    if (Boolean(stored) === on) return stored;
    const next = on ? { since: now.toISOString() } : null;
    if (next) tx.set(ref, next);
    else tx.delete(ref);
    tx.set(db.collection('admin_logs').doc(), {
      action: 'set-data-retention', docPath: 'config/retention', uid: null, email: actor, at: now, details: { via: 'script', on },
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
  const setting = await saveRetention({ db, actor: args.actor, on: args.on, now: now() });
  stdout(setting
    ? `${projectId} (${mode}) deletes sign-ups ${RETENTION_DAYS} days after an event ends, for events that end after ${setting.since}.`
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

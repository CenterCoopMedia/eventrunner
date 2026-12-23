#!/usr/bin/env node
'use strict';

/**
 * What a data retention window would cover on one site (issue #675).
 *
 * Prints numbers only. It reads config/event, the collection names and
 * Firestore's count aggregates. For a conference it also reads the few fields
 * that decide which accounts, orders and admissions would go
 * (conferenceRetention.cjs). It writes nothing, not even an admin_logs row. The collection list and the reason
 * for each entry are in functions/src/maintenance/retention.cjs.
 *
 * Credentials come from scripts/lib/firebase-init.cjs. Read access to
 * Firestore is enough.
 *
 * Usage:
 *   EVENT_FIREBASE_PROJECT_ID=… node scripts/retention-dry-run.cjs
 *
 * Exit codes: 0 done, 1 the counts could not be read or the site holds a
 * collection the list does not name, 2 a usage error.
 */

const { parseArgv, unknownFlags } = require('./lib/args.cjs');

const USAGE = 'Usage: EVENT_FIREBASE_PROJECT_ID=<project-id> node scripts/retention-dry-run.cjs';

/**
 * @param {string[]} argv
 * @returns {{ ok: true, help: boolean } | { ok: false, message: string }}
 */
function readArgs(argv) {
  const args = parseArgv(argv);
  const unknown = unknownFlags(args, ['help']);
  if (unknown.length > 0) return { ok: false, message: `Unknown flag: ${unknown.map((flag) => `--${flag}`).join(', ')}` };
  if (args._.length > 0) return { ok: false, message: `Unexpected argument: ${args._.join(' ')}` };
  return { ok: true, help: args.help === true };
}

/**
 * @param {string[]} [argv]
 * @param {{ stdout?: Function, stderr?: Function, now?: () => Date,
 *           init?: () => { db: object, projectId: string, mode: string } }} [io]
 *        `init` defaults to scripts/lib/firebase-init.cjs; a test passes a fake.
 */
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
  const { planRetention, formatPlan } = require('../functions/src/maintenance/retention.cjs');
  const { countConference, formatConference } = require('../functions/src/maintenance/conferenceRetention.cjs');
  const { db, projectId, mode } = (init ?? require('./lib/firebase-init.cjs').initFirebase)();
  stdout(`Reading project ${projectId} (${mode}).`);
  const plan = await planRetention({ db, now: now() });
  for (const line of formatPlan(plan)) stdout(line);
  // Only a conference has event days, and so a window.
  if (plan.window) for (const line of formatConference(await countConference({ db }))) stdout(line);
  if (plan.unlisted.length === 0) return 0;
  stderr(`This site holds collections the retention list does not name: ${plan.unlisted.join(', ')}.`);
  stderr('Add each one to functions/src/maintenance/retention.cjs. The counts above are incomplete until then.');
  return 1;
}

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code;
  }, (err) => {
    console.error(`The dry run failed: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { main, readArgs, USAGE };

'use strict';

const { teamSignsInWhenClosed } = require('shared/config/dataDeletion');
const { accountsDeletedOn, accountsDeletedSentence } = require('shared/config/lifecycle');

/**
 * Server-owned write policy for historical demos (issue #347).
 *
 * Read config/event directly at each side-effect boundary. The general
 * getEventConfig cache may still describe a writable event for five minutes
 * after an operator enables historicalDemo. A request body, Auth claim, or
 * build-time demo flag must never override this durable setting.
 *
 * `people: true` is for a write that stores an attendee or a ticket. It is
 * also refused after the site deleted its attendee accounts.
 */
async function checkDemoWrites({ db, transaction, people = false }) {
  const unavailable = {
    ok: false,
    status: 503,
    code: 'config-unavailable',
    message: 'Event configuration is unavailable. Try again later.',
  };
  let event;
  try {
    const ref = db.collection('config').doc('event');
    // Transactional callers include the policy in their read set so a demo
    // switch between validation and commit retries under the current policy.
    const snap = transaction ? await transaction.get(ref) : await ref.get();
    event = snap.exists ? snap.data() : null;
  } catch {
    return unavailable;
  }
  // Older client deployments omit the optional flag. A missing event doc
  // or malformed flag is different: we cannot establish the write policy.
  if (!event || typeof event !== 'object' || Array.isArray(event)
      || (event.historicalDemo !== undefined && typeof event.historicalDemo !== 'boolean')) {
    return unavailable;
  }
  if (event.historicalDemo === true) {
    return {
      ok: false,
      status: 403,
      code: 'read-only-demo',
      message: 'This historical demo is read-only. Account, feedback, and email actions are disabled.',
    };
  }
  return people ? accountsOpen(event) : { ok: true };
}

/** Whether the site still takes people: no after it deleted its attendee accounts (issue #675). */
function accountsOpen(event) {
  const on = accountsDeletedOn(event);
  return on === null ? { ok: true }
    : { ok: false, status: 403, code: 'accounts-deleted', message: accountsDeletedSentence(on) };
}

/** The same answer alone, for a path that a read-only site does not refuse. */
async function checkAccountsOpen({ db, transaction }) {
  const ref = db.collection('config').doc('event');
  return accountsOpen((transaction ? await transaction.get(ref) : await ref.get()).data());
}

/**
 * Whether a code can be emailed and used for a sign-in. Not on a read-only
 * demo. On a read-only site that deletes its data after the event, yes, and
 * `teamOnly` then holds the refusal for everyone who is not on the team. Give
 * it only after the code is verified: before that, it would tell a stranger
 * whose address is on the team.
 */
async function checkCodeSignIn({ db }) {
  const policy = await checkDemoWrites({ db });
  if (policy.code !== 'read-only-demo') return policy;
  const event = (await db.collection('config').doc('event').get()).data();
  if (!teamSignsInWhenClosed(event)) return policy;
  const open = accountsOpen(event);
  return { ok: true, teamOnly: open.ok ? { ok: false, status: 403, code: 'team-only', message: 'This event is over. Only the people who run this site can sign in.' } : open };
}

/** Background triggers retry unavailable policy reads, but skip demos. */
function throwIfDemoPolicyUnavailable(verdict) {
  if (verdict.code !== 'config-unavailable') return;
  const error = new Error(verdict.message);
  error.code = verdict.code;
  throw error;
}

module.exports = { checkDemoWrites, checkAccountsOpen, checkCodeSignIn, throwIfDemoPolicyUnavailable };

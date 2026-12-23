'use strict';

// One key per write intent (#1790). The server half is idempotency.cjs: it
// runs a key once and tells a repeat that it is still running or already ran.
//
// An intent is one call: its first try and the automatic retries of a lost
// answer share a key, and a second identical call made while the first is
// in flight on this page shares that call. The key is never kept after the
// call ends, so a later press is a new intent and can never be answered
// with an earlier result that a change in between has made untrue.
//
// CONSOLE_READ_ACTIONS is the one statement of which console calls only
// read, for the console client and its server, which never claims a read.
// The site's list is shared/siteReadCalls, kept apart so the console bundle
// does not carry it.

const IDEMPOTENCY_HEADER = 'Idempotency-Key';

// Pauses between automatic retries of an answer that did not arrive, or of
// a repeat the server reports as still running.
const RETRY_DELAYS_MS = Object.freeze([500, 1500, 4000]);

// The server's answers to a repeat of a keyed write (shared/idempotency).
const ALREADY_DONE = 'already-done';
const IN_PROGRESS = 'request-in-progress';
// The server could not check the sign-in, so nothing ran; the same key is
// tried again at the listed pauses.
const AUTH_UNAVAILABLE = 'auth-unavailable';

// A first try still running is checked again, quietly, at the last pause,
// this many times before the call gives up and reports it.
const IN_PROGRESS_CHECKS = 15;

// Console actions that only read.
const CONSOLE_READ_ACTIONS = new Set([
  'listOrganizations', 'getTeam', 'getApplication', 'listApplications',
  'checkWebAddress', 'listSignupLinks', 'getSignupLink', 'getInvite', 'getAgreement',
  'listApplicationsForReview', 'getApplicationForReview', 'getConsoleSettings',
  'listEventbriteEvents', 'stripeDisconnectContext',
  'listDeployments', 'deploymentHistory', 'listSiteErrors',
  'getProblemReportReceipts', 'readProblemReportScreenshot',
]);

const inFlight = new Map();

// getRandomValues, not randomUUID: some supported browsers lack randomUUID.
function newKey() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Run one write intent. `attempt(key)` sends the request with the key and
 * resolves to `{ result, retry, code }`: `retry` is true when no answer
 * arrived, and `code` is the server's error code, if any. A first try still
 * running is checked again quietly. A first try that already ran had its
 * answer lost, and the server keeps no copy. A caller whose workflow goes
 * on after the write passes `recover`, which gets the already-done answer
 * and reads the result back; its answer is the call's. Otherwise `onAlreadyDone` reloads the page so it
 * shows the result from the store. The call then settles as
 * `unconfirmed(result)`, the transport's lost-answer result, so a caller
 * whose page stays (a beforeunload guard the user answered with Stay) is
 * left with a write it can read back, not a call that never ends. A first
 * try still running after every check settles the same way: it may have
 * committed. A call for the same URL and body already in flight on this
 * page shares that call's result.
 *
 * @template T
 * @param {{ url: string, body?: object,
 *   attempt: (key: string) => Promise<{ result: T, retry: boolean }>,
 *   delays?: readonly number[], sleep?: (ms: number) => Promise<void>,
 *   signal?: AbortSignal, onAlreadyDone: () => void,
 *   unconfirmed: (result: T) => T,
 *   recover?: (result: T) => Promise<T>, scope?: string }} options
 * @returns {Promise<T>}
 */
async function runIntent({ url, body, attempt, delays = RETRY_DELAYS_MS, sleep = pause, signal, onAlreadyDone, unconfirmed, recover, scope = '' }) {
  // `scope` names the signed-in account, so another account's identical
  // write never shares this one.
  const id = `${scope}\n${url}\n${JSON.stringify(body ?? {})}`;
  const running = inFlight.get(id);
  if (running) return running;
  const run = (async () => {
    let outcome;
    try {
      const key = newKey();
      outcome = await attempt(key);
      const waits = [...delays, ...Array(IN_PROGRESS_CHECKS).fill(delays.at(-1) ?? 0)];
      for (let i = 0; i < waits.length; i += 1) {
        const waiting = outcome.code === IN_PROGRESS;
        const lost = outcome.retry || outcome.code === AUTH_UNAVAILABLE;
        if ((!lost && !waiting) || signal?.aborted) break;
        // A lost answer is retried at the listed pauses only.
        if (!waiting && i >= delays.length) break;
        await sleep(waits[i]);
        outcome = await attempt(key);
      }
    } finally {
      inFlight.delete(id);
    }
    if (outcome.code === ALREADY_DONE) {
      if (recover) return recover(outcome.result);
      onAlreadyDone();
      return unconfirmed(outcome.result);
    }
    if (outcome.code === IN_PROGRESS) return unconfirmed(outcome.result);
    return outcome.result;
  })();
  inFlight.set(id, run);
  return run;
}

module.exports = {
  ALREADY_DONE,
  AUTH_UNAVAILABLE,
  CONSOLE_READ_ACTIONS,
  IN_PROGRESS,
  IDEMPOTENCY_HEADER,
  RETRY_DELAYS_MS,
  newKey,
  runIntent,
};

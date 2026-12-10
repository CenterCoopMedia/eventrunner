'use strict';

// One key per write intent (#1790). The server half is idempotency.cjs: it
// stores the first 2xx answer under the key and replays it for a repeat.
//
// An intent is one call: its first try and the automatic retries of a lost
// answer share a key, and a second identical call made while the first is
// in flight on this page shares that call. The key is never kept after the
// call ends, so a later press is a new intent and can never be answered
// with an earlier result that a change in between has made untrue.
//
// CONSOLE_READ_ACTIONS is the one statement of which console calls only
// read, for the console client and its server, which never replays a read.
// The site's list is shared/siteReadCalls, kept apart so the console bundle
// does not carry it.

const IDEMPOTENCY_HEADER = 'Idempotency-Key';

// Pauses between automatic retries of an answer that did not arrive, or of
// a repeat the server reports as still running.
const RETRY_DELAYS_MS = Object.freeze([500, 1500, 4000]);

// Console actions that only read.
const CONSOLE_READ_ACTIONS = new Set([
  'listOrganizations', 'getTeam', 'getApplication', 'listApplications',
  'checkWebAddress', 'listSignupLinks', 'getSignupLink', 'getInvite', 'getAgreement',
  'listApplicationsForReview', 'getApplicationForReview', 'getConsoleSettings',
  'listEventbriteEvents', 'stripeDisconnectContext',
  'listDeployments', 'deploymentHistory',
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
 * resolves to `{ result, retry }`: `retry` is true when no answer arrived or
 * the server says the first try is still running. A call for the same URL
 * and body already in flight on this page shares that call's result.
 *
 * @template T
 * @param {{ url: string, body?: object,
 *   attempt: (key: string) => Promise<{ result: T, retry: boolean }>,
 *   delays?: readonly number[], sleep?: (ms: number) => Promise<void>,
 *   signal?: AbortSignal }} options
 * @returns {Promise<T>}
 */
async function runIntent({ url, body, attempt, delays = RETRY_DELAYS_MS, sleep = pause, signal }) {
  const id = `${url}\n${JSON.stringify(body ?? {})}`;
  const running = inFlight.get(id);
  if (running) return running;
  const run = (async () => {
    const key = newKey();
    let outcome = await attempt(key);
    for (const delay of delays) {
      if (!outcome.retry || signal?.aborted) break;
      await sleep(delay);
      outcome = await attempt(key);
    }
    return outcome.result;
  })();
  inFlight.set(id, run);
  try {
    return await run;
  } finally {
    inFlight.delete(id);
  }
}

module.exports = {
  CONSOLE_READ_ACTIONS,
  IDEMPOTENCY_HEADER,
  RETRY_DELAYS_MS,
  runIntent,
};

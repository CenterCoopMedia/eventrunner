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
// The read lists below are the one statement of which calls only read, for
// the clients and for the servers, which never replay a read.

const IDEMPOTENCY_HEADER = 'Idempotency-Key';

// Pauses between automatic retries of an answer that did not arrive, or of
// a repeat the server reports as still running.
const RETRY_DELAYS_MS = Object.freeze([500, 1500, 4000]);

// Site calls that only read: the servers' own read sets in
// ticketing/commerceAdmin.cjs, admin/invoices.cjs, announcements/messages.cjs,
// reminders/schedules.cjs, speakers/mailTemplates.cjs, speakers/reminders.cjs,
// admin/webAddress.cjs and cms/organizationRepresentatives.cjs. webAddress
// `check` is not one: it can store the connection state.
const SITE_READ_ENDPOINT = /^(get|list|read|preview|scan|export|cmsGet|ticketingList|webMcpCheck)/;
const SITE_READ_ACTIONS = new Set([
  'catalog', 'export', 'get', 'list', 'load', 'order', 'orders', 'preview', 'previewSend',
  'promoCodes', 'promoRedemptions', 'reviewCount', 'settings', 'status', 'template', 'templates', 'tickets',
]);

/**
 * True for a site call that only reads. A preview or dry run of a write
 * endpoint (sessions/pitchNotices.cjs `preview`, imports/recordImport.cjs
 * `dryRun`) sends and stores nothing.
 */
function isSiteReadCall(name, body) {
  return SITE_READ_ENDPOINT.test(String(name || '')) || SITE_READ_ACTIONS.has(body?.action)
    || body?.preview === true || body?.dryRun === true;
}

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
  isSiteReadCall,
  runIntent,
};

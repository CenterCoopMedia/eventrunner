'use strict';

const { createRequire } = require('node:module');
const { transportError } = require('../../console/functions/src/retryHttp.cjs');

// The one HTTP boundary for every Google API call the pinned firebase-tools makes:
// functions, Cloud Run invoker IAM, hosting, rules, indexes and the inventory
// reads in deploy-functions.cjs. apiv2 retries a status only when its caller lists
// it in retryCodes, so without this a single temporary 503 ends a deploy (#1950).

// #954: function updates and invoker policies exhausted write quotas in run 43486748816.
// Both Functions generations share a queue at 40 writes per minute or 67 per
// 100 seconds. Cloud Run has its own quota of 180 per minute, so allow 120.
const WRITE_INTERVAL_MS = 1500;
const RUN_WRITE_INTERVAL_MS = 500;
// A write-quota 429 pauses its queue for one full quota window (Functions v1
// uses 100 seconds) and gives up after the third answer, as measured in #954.
const QUOTA_WAIT_MS = 105_000;
const MAX_QUOTA_ATTEMPTS = 3;
// Any other 429 or 5xx from a Google API: five attempts with waits of 2, 4, 8 and
// 16 seconds (30 seconds in all), Google's truncated exponential backoff for
// temporary errors. Both failed deploys in #1950 (Dec. 11 and Dec. 13, 2026) lost
// to a single 503 on one call (invoker IAM, then the inventory read) after the
// deploy work itself had succeeded. A read whose connection breaks (ECONNRESET,
// EPIPE) got no answer, so it gets the same attempts: sending a read again is safe.
// A write that loses its connection may have landed, so it fails at once.
const MAX_ATTEMPTS = 5;
const FIRST_BACKOFF_MS = 2000;
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function backoff(attempt) {
  return FIRST_BACKOFF_MS * 2 ** (attempt - 1);
}

const GOOGLE_API_HOST = /(^|\.)googleapis\.com$/;

function temporary(status) {
  return status === 429 || status >= 500;
}

// A stream body is spent by the first attempt; apiv2 sends uploads that way.
function replayable(options) {
  const body = options?.body;
  return body === undefined || body === null || typeof body === 'string' || Buffer.isBuffer(body);
}

function writeQueue(fetch, interval, now, wait) {
  let previousStart = -Infinity;
  let resumeAt = 0;
  let turn = Promise.resolve();

  function dispatchPaced(resource, options) {
    let response;
    const next = turn.then(async () => {
      let remaining;
      while ((remaining = Math.max(previousStart + interval, resumeAt) - now()) > 0) {
        await wait(remaining);
      }
      previousStart = now();
      response = fetch(resource, options);
    });
    turn = next.catch(() => {});
    return next.then(() => response);
  }

  return {
    dispatch: dispatchPaced,
    pause() {
      resumeAt = Math.max(resumeAt, now() + QUOTA_WAIT_MS);
    },
  };
}

function createGoogleFetch(fetch, {
  functionsOrigins,
  runOrigin,
  now = () => performance.now(),
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  log = console,
} = {}) {
  const functionsWrites = writeQueue(fetch, WRITE_INTERVAL_MS, now, wait);
  const runWrites = writeQueue(fetch, RUN_WRITE_INTERVAL_MS, now, wait);
  const queues = new Map(functionsOrigins.map((origin) => [new URL(origin).origin, functionsWrites]));
  queues.set(new URL(runOrigin).origin, runWrites);

  return async function googleFetch(resource, options) {
    const url = new URL(typeof resource === 'string' || resource instanceof URL ? resource : resource.url);
    const method = (options?.method || resource.method || 'GET').toUpperCase();
    const queue = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? queues.get(url.origin) : null;
    const dispatch = queue?.dispatch || fetch;
    if (!GOOGLE_API_HOST.test(url.hostname) || !replayable(options)) return dispatch(resource, options);

    // Quota answers and other temporary answers each have their own count, so a
    // 503 before a 429 does not use up the quota retries.
    const attempts = { quota: 0, other: 0 };
    for (;;) {
      let response;
      try {
        response = await dispatch(resource, options);
      } catch (error) {
        if (!READ_METHODS.has(method) || !transportError(error) || options?.signal?.aborted) throw error;
        const attempt = ++attempts.other;
        const reason = error.cause?.code || error.name;
        if (attempt >= MAX_ATTEMPTS) {
          log.warn(`google api: no answer (${reason}) after ${attempt} attempts; giving up`);
          throw error;
        }
        log.warn(`google api: no answer (${reason}), retry ${attempt}/${MAX_ATTEMPTS - 1} in ${backoff(attempt) / 1000}s`);
        await wait(backoff(attempt));
        continue;
      }
      const quota = queue && response.status === 429;
      // Pause this provider's queued writes before the caller retries or gives up.
      if (quota) queue.pause();
      if (!temporary(response.status) || options?.signal?.aborted) return response;
      const attempt = quota ? ++attempts.quota : ++attempts.other;
      const limit = quota ? MAX_QUOTA_ATTEMPTS : MAX_ATTEMPTS;
      if (attempt >= limit) {
        // The final response goes back to firebase-tools, whose error names the status and Google's message.
        log.warn(`google api: ${response.status} after ${attempt} attempts; giving up`);
        return response;
      }
      // Consume the failed response without logging URLs, headers or bodies.
      await response.text().catch(() => {});
      if (quota) {
        log.warn(`google api: write quota 429, retry ${attempt}/${limit - 1}; pausing writes for ${QUOTA_WAIT_MS / 1000}s`);
      } else {
        log.warn(`google api: temporary ${response.status}, retry ${attempt}/${limit - 1} in ${backoff(attempt) / 1000}s`);
        await wait(backoff(attempt));
      }
    }
  };
}

/** Route this process's firebase-tools requests through createGoogleFetch. */
function installGoogleFetch() {
  const firebaseRequire = createRequire(require.resolve('firebase-tools/package.json'));
  const { functionsOrigin, functionsV2Origin, runOrigin } = firebaseRequire('./lib/api.js');
  // apiv2 calls the global fetch.
  globalThis.fetch = createGoogleFetch(globalThis.fetch, {
    functionsOrigins: [functionsOrigin(), functionsV2Origin()],
    runOrigin: runOrigin(),
  });
}

module.exports = {
  createGoogleFetch, installGoogleFetch,
  WRITE_INTERVAL_MS, QUOTA_WAIT_MS, MAX_QUOTA_ATTEMPTS, MAX_ATTEMPTS, FIRST_BACKOFF_MS,
};

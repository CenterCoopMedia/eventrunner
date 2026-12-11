'use strict';

const { setTimeout: delay } = require('node:timers/promises');

const transientStatus = (status) => status === 408 || status === 429 || (status >= 500 && status < 600);
const transportError = (err) => err instanceof TypeError || ['AbortError', 'TimeoutError'].includes(err?.name);
// GitHub answers a secondary rate limit with 403 and Retry-After; the request did not run.
// The caller's backoff, not Retry-After, sets the wait, so a retry stays inside the caller's deadline.
const rateLimited = (response) => response.status === 403 && Boolean(response.headers?.get?.('retry-after'));

/** Repeat a safe HTTP request after a provider outage or transport failure. */
async function retryHttp(request, {
  attempts = 3, sleep = delay, backoff = (attempt) => 1000 * attempt,
  retryStatus = transientStatus, retryError = transportError, onRetry,
} = {}) {
  for (let attempt = 1; ; attempt += 1) {
    let reason;
    try {
      const response = await request();
      if (attempt === attempts || !(rateLimited(response) || retryStatus(response.status))) return response;
      reason = `HTTP ${response.status}`;
      await response.body?.cancel().catch(() => {});
    } catch (err) {
      if (attempt === attempts || !retryError(err)) throw err;
      reason = 'No answer';
    }
    if (onRetry) await onRetry({ attempt: attempt + 1, attempts, reason });
    await sleep(backoff(attempt));
  }
}

module.exports = { retryHttp, transientStatus, transportError };

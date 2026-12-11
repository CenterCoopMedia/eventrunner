'use strict';

const { setTimeout: delay } = require('node:timers/promises');

const transientStatus = (status) => status === 408 || status === 429 || (status >= 500 && status < 600);
const transportError = (err) => err instanceof TypeError || ['AbortError', 'TimeoutError'].includes(err?.name);
// A rate limit with Retry-After (GitHub secondary limits answer 403 or 429) did not run the request.
const retryAfterSeconds = (response) => ([403, 429].includes(response.status) && Number(response.headers?.get?.('retry-after'))) || 0;

/** Repeat a safe HTTP request after a provider outage or transport failure. */
async function retryHttp(request, {
  attempts = 3, sleep = delay, backoff = (attempt) => 1000 * attempt,
  retryStatus = transientStatus, retryError = transportError, onRetry,
} = {}) {
  for (let attempt = 1; ; attempt += 1) {
    let reason;
    let wait = 0;
    try {
      const response = await request();
      wait = retryAfterSeconds(response) * 1000;
      if (attempt === attempts || !(wait || retryStatus(response.status))) return response;
      reason = `HTTP ${response.status}`;
      await response.body?.cancel().catch(() => {});
    } catch (err) {
      if (attempt === attempts || !retryError(err)) throw err;
      reason = 'No answer';
    }
    if (onRetry) await onRetry({ attempt: attempt + 1, attempts, reason });
    await sleep(Math.max(backoff(attempt), wait));
  }
}

module.exports = { retryHttp, transientStatus, transportError };

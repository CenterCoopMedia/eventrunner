'use strict';

const { setTimeout: delay } = require('node:timers/promises');

const transientStatus = (status) => status === 408 || status === 429 || (status >= 500 && status < 600);
const transportError = (err) => err instanceof TypeError || ['AbortError', 'TimeoutError'].includes(err?.name);
/**
 * Milliseconds until a rate-limited request may run again, or null when the response is no rate limit.
 * GitHub answers a rate limit with 403 or 429 and Retry-After (seconds or a date), or with
 * x-ratelimit-remaining 0 and x-ratelimit-reset (epoch seconds). A plain 403 is a permission error.
 */
function rateLimitWait(response, now = Date.now) {
  if (![403, 429].includes(response.status)) return null;
  const header = (name) => response.headers?.get?.(name);
  const after = header('retry-after')?.trim();
  if (after && /^\d+$/.test(after)) return Number(after) * 1000;
  const at = after ? Date.parse(after)
    : header('x-ratelimit-remaining') === '0' ? Number(header('x-ratelimit-reset')) * 1000 : NaN;
  return Number.isFinite(at) ? Math.max(0, at - now()) : null;
}

/** Repeat a safe HTTP request after a provider outage or transport failure. */
async function retryHttp(request, {
  attempts = 3, sleep = delay, backoff = (attempt) => 1000 * attempt,
  retryStatus = transientStatus, retryError = transportError, onRetry, now = Date.now,
} = {}) {
  for (let attempt = 1; ; attempt += 1) {
    let reason;
    let wait = 0;
    try {
      const response = await request();
      if (attempt === attempts) return response;
      const limit = rateLimitWait(response, now);
      if (limit === null) {
        if (!retryStatus(response.status)) return response;
      } else {
        // Never retry before the limit ends. A limit past the waits this caller already allows
        // ends the retries now, so the caller fails as exhausted inside its own deadline.
        let budget = 0;
        for (let next = attempt; next < attempts; next += 1) budget += backoff(next);
        if (limit > budget) return response;
        wait = limit;
      }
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

module.exports = { rateLimitWait, retryHttp, transientStatus, transportError };

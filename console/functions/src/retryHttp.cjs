'use strict';

const { setTimeout: delay } = require('node:timers/promises');

const transientStatus = (status) => status === 408 || status === 429 || (status >= 500 && status < 600);
const transportError = (err) => err instanceof TypeError || ['AbortError', 'TimeoutError'].includes(err?.name);

/** Repeat a safe HTTP request after a provider outage or transport failure. */
async function retryHttp(request, {
  attempts = 3, sleep = delay, backoff = (attempt) => 1000 * attempt,
  retryStatus = transientStatus, retryError = transportError,
} = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await request();
      if (attempt === attempts || !retryStatus(response.status)) return response;
      await response.body?.cancel().catch(() => {});
    } catch (err) {
      if (attempt === attempts || !retryError(err)) throw err;
    }
    await sleep(backoff(attempt));
  }
}

module.exports = { retryHttp, transientStatus, transportError };

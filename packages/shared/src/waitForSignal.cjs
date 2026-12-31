'use strict';

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Check a signal until it answers: a record you can read back, a query that
 * works, a page that loads.
 *
 * @template T
 * @param {(signal: AbortSignal) => T | Promise<T>} check returns the answer, or
 *   a falsy value while there is none. An error that it throws ends the wait.
 *   Pass `signal` to a request, so that the limit can end it.
 * @param {object} opts
 * @param {number} opts.everyMs the pause between two checks
 * @param {number} opts.limitMs the time after which the wait counts as hung. The
 *   last check starts at the limit, and gets everyMs to answer.
 * @param {() => Error} opts.limitError the error for a hung wait. Say what the last check saw.
 * @param {(ms: number) => Promise<void>} [opts.sleep]
 * @param {() => number} [opts.now]
 * @returns {Promise<T>} the first truthy answer. It never resolves without one.
 */
async function waitForSignal(check, { everyMs, limitMs, limitError, sleep = pause, now = Date.now }) {
  if (typeof check !== 'function' || typeof limitError !== 'function' || !(everyMs > 0) || !(limitMs > 0)) {
    throw new TypeError('waitForSignal needs a check, everyMs, limitMs and limitError');
  }
  const deadline = now() + limitMs;
  const controller = new AbortController();
  for (;;) {
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(limitError());
        controller.abort();
      }, deadline + everyMs - now());
    });
    let answer;
    try {
      answer = await Promise.race([check(controller.signal), limit]);
    } finally {
      clearTimeout(timer);
    }
    if (answer) return answer;
    const left = deadline - now();
    if (left <= 0) throw limitError();
    await sleep(Math.min(everyMs, left));
  }
}

module.exports = { waitForSignal };

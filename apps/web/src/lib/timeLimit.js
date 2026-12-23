/** The wait after which a request with no answer has failed. */
export const REQUEST_LIMIT_MS = 20_000;

/**
 * Run one request with a time limit. On a bad signal a request can connect
 * and never answer, and `fetch` itself waits without end. `run` gets the
 * signal that ends it, and covers the reading of the body too. A download
 * calls `restart` for each piece that arrives, so a slow one can finish.
 *
 * @template T
 * @param {(signal: AbortSignal, restart: () => void) => Promise<T>} run
 * @param {AbortSignal} [signal] the caller's own way to end it
 * @param {number} [limitMs]
 * @returns {Promise<T>}
 */
export async function withTimeLimit(run, signal, limitMs = REQUEST_LIMIT_MS) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });
  let timer = setTimeout(stop, limitMs);
  const restart = () => {
    clearTimeout(timer);
    timer = setTimeout(stop, limitMs);
  };
  try {
    return await run(controller.signal, restart);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

/**
 * Wait up to the time limit for work that cannot be ended. Firestore keeps a
 * write that has no answer and sends it when the signal is back, so the work
 * goes on after this gives up with code `waiting`.
 *
 * @template T
 * @param {Promise<T>} work
 * @returns {Promise<T>}
 */
export async function answerInTime(work) {
  let timer;
  const limit = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('No answer yet.'), { code: 'waiting' })), REQUEST_LIMIT_MS);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

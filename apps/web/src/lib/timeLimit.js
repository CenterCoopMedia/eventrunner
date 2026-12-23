/** The wait after which a request with no answer has failed. */
export const REQUEST_LIMIT_MS = 20_000;

/**
 * Run one request with a time limit. On a bad signal a request can connect
 * and never answer, and `fetch` itself waits without end. `run` gets the
 * signal that ends it, and covers the reading of the body too.
 *
 * @template T
 * @param {(signal: AbortSignal) => Promise<T>} run
 * @param {AbortSignal} [signal] the caller's own way to end it
 * @returns {Promise<T>}
 */
export async function withTimeLimit(run, signal) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, REQUEST_LIMIT_MS);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

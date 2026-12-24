// Shared retry wrapper for Firestore onSnapshot listeners (ADR 0001, decision 4).
//
// Per the Firestore SDK contract, once a listener's error callback fires the
// listener is terminated for good — it will not recover on its own. A public
// doc or collection rarely errors, but a tab left open all day (e.g. an
// attendee's schedule page) that hits one transient stream error would
// otherwise stop receiving updates for the rest of the session with no
// indication and no retry. This wraps any onSnapshot-shaped subscribe call so
// a listener error re-attaches a fresh listener after a delay instead of
// staying silently dead. Callers keep rendering their last-known values in
// the gap — onNext simply isn't called again until the retry succeeds.
export const RETRY_DELAY_MS = 15_000;

/**
 * @param {(onError: (error: unknown) => void) => (() => void)} attach
 *   Attaches one listener, wiring its error path to the given onError
 *   callback, and returns that listener's detach function.
 * @param {(error: unknown) => void} [onErrorLogged]
 *   Called with each error before scheduling the retry (e.g. to log it).
 * @param {number} [retryDelayMs]
 * @returns {() => void} Unsubscribe — detaches the live listener and cancels
 *   any pending retry.
 */
export function subscribeWithRetry(
  attach,
  onErrorLogged,
  retryDelayMs = RETRY_DELAY_MS,
) {
  let detachCurrent = null;
  let retryTimer = null;
  let stopped = false;

  function attachOnce() {
    detachCurrent = attach((error) => {
      onErrorLogged?.(error);
      if (stopped) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!stopped) attachOnce();
      }, retryDelayMs);
    });
  }

  attachOnce();

  return () => {
    stopped = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (typeof detachCurrent === 'function') detachCurrent();
  };
}

/**
 * A snapshot guard for a listener whose rows depend on a
 * server-private grant: rows cached for an earlier account must not show
 * before the server confirms this one, so cached snapshots wait for the
 * first server-confirmed snapshot of each attach. `onUnanswered` gets an
 * empty one, as in skipEmptyCache.
 *
 * @param {(snapshot: object) => void} onNext
 * @param {(snapshot: object) => void} [onUnanswered]
 * @returns {(snapshot: object) => void}
 */
export function afterServerConfirms(onNext, onUnanswered) {
  let confirmed = false;
  return (snapshot) => {
    if (!confirmed && snapshot?.metadata?.fromCache) {
      if (!snapshot.docs?.length) onUnanswered?.(snapshot);
      return;
    }
    confirmed = true;
    onNext(snapshot);
  };
}

/**
 * A snapshot guard for a listener whose answer replaces built or last-known
 * content (#1878). An offline client with an empty cache answers at once
 * with an empty result from the cache, which says nothing about what is
 * published, so that answer is dropped. An empty answer the server confirms
 * passes. Attach with SERVER_CONFIRMATION: without metadata changes, an
 * empty server answer after an empty cache answer fires no event.
 *
 * The SDK gives that empty cached answer only when it cannot reach the
 * server, so `onUnanswered` is the sign that no answer comes for now (#2504).
 *
 * @param {(snapshot: object) => void} onNext
 * @param {(snapshot: object) => void} [onUnanswered]
 * @returns {(snapshot: object) => void}
 */
export function skipEmptyCache(onNext, onUnanswered) {
  return (snapshot) => {
    const empty = typeof snapshot?.exists === 'function' ? !snapshot.exists() : !snapshot?.docs?.length;
    if (empty && snapshot?.metadata?.fromCache === true) {
      onUnanswered?.(snapshot);
      return;
    }
    onNext(snapshot);
  };
}

/** onSnapshot options for afterServerConfirms, skipEmptyCache and the fallback probe. */
export const SERVER_CONFIRMATION = Object.freeze({ includeMetadataChanges: true });

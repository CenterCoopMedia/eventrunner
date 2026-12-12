import { createContext, useContext, useLayoutEffect } from 'react';

/**
 * A route's loading attempt: { clock, open, committed, settled, result,
 * onSettle }. DeferredPage creates one per navigation; the admin passes its
 * own on through the same context.
 */
export const RouteLoadingContext = createContext(null);

export function createRouteAttempt(clock) {
  return { clock, open: 0, committed: false, settled: false, result: null, onSettle: null };
}

// Settles once the page has committed and no page-level wait is open. A wait
// that ends in the same commit as the next one starts (sign-in, then data)
// is checked after that commit, so the route stays open between them.
function settleRoute(attempt) {
  if (attempt.settled || !attempt.committed || attempt.open > 0) return;
  attempt.settled = true;
  attempt.onSettle?.(attempt);
}

/**
 * A page-level wait (LoadingState's `pageLoad`): while active it holds the
 * route open. Pass the returned attempt to useLoadingStage so the wait
 * continues the navigation's clock; once the route has settled, useLoadingStage
 * gives a later wait its own clock.
 */
export function useRouteWait(active) {
  const attempt = useContext(RouteLoadingContext);
  useLayoutEffect(() => {
    if (!attempt || !active || attempt.settled) return undefined;
    attempt.open += 1;
    return () => {
      attempt.open -= 1;
      queueMicrotask(() => settleRoute(attempt));
    };
  }, [attempt, active]);
  return attempt;
}

/**
 * What the route shows when it settles. `content` is true only when the page
 * shows what the reader came for, not a failure, a refusal, a sign-in panel
 * or a not-found page; only then does the route say it finished loading.
 * `words` replace the route's default line.
 *
 * @param {boolean} content
 * @param {string} [words]
 */
export function useRouteResult(content, words) {
  const attempt = useContext(RouteLoadingContext);
  useLayoutEffect(() => {
    if (attempt && !attempt.settled) attempt.result = content ? { words } : null;
  }, [attempt, content, words]);
}

/** Placed after the route's page: the page has committed. */
export function RouteLoadingSettle() {
  const attempt = useContext(RouteLoadingContext);
  useLayoutEffect(() => {
    if (!attempt) return;
    attempt.committed = true;
    settleRoute(attempt);
  }, [attempt]);
  return null;
}

// The admin's route blockers pass `ready`: false holds the route open, true
// settles it. Called with no argument, the hook only reads the attempt.
// Panel loaders use their own clocks.
export function useRouteLoadingAttempt(ready) {
  const attempt = useContext(RouteLoadingContext);
  useRouteWait(ready === false);
  useLayoutEffect(() => {
    if (attempt && ready) attempt.settled = true;
  }, [attempt, ready]);
  return attempt;
}

export function RouteLoadingReady({ children }) {
  useRouteLoadingAttempt(true);
  return children;
}

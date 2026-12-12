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

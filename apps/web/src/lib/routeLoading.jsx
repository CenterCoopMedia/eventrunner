import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';

/**
 * A route's loading attempt: { clock, open, committed, settled, result,
 * onSettle }. DeferredPage creates one per navigation; the admin passes its
 * own on through the same context.
 */
export const RouteLoadingContext = createContext(null);
// The route's own wait, drawn with a given status label (DeferredPage.jsx), so
// a wait before the page, such as the auth check, takes the route's boxes.
export const RouteWaitContext = createContext(null);

export function createRouteAttempt(clock) {
  return { clock, open: 0, committed: false, settled: false, result: null, signIn: null, speaker: null, lines: 0, onSettle: null };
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

/**
 * The route a page-level wait belongs to. A wait that was open while the route
 * was open owns the route's result until it ends, even if the route settles
 * first. A new wait starts unowned.
 */
export function useRouteOwner(route, active) {
  const owner = useRef(null);
  const wasActive = useRef(false);
  if (active && !wasActive.current) owner.current = null;
  if (active && route && !route.settled) owner.current = route;
  wasActive.current = active;
  return owner.current;
}

/**
 * An owned wait hands its completion words to the route, and the route says
 * one result when it settles. A wait whose own region wrote a waiting line
 * while the route was open (`spoke`, passed to LoadingAnnouncement's
 * `onAnnounce`) is the route's speaker: the reader heard the wait there, so
 * the result is said there. If several did, the last one says it. `said` is
 * the words this wait's region shows: undefined until the route tells it.
 */
export function useRouteSpeaker(owned, completion) {
  const [said, setSaid] = useState(null);
  // `line` orders the regions that spoke; the latest is the route's speaker.
  const speaker = useMemo(() => ({ line: 0, say: (words) => setSaid({ owned, words }) }), [owned]);
  useLayoutEffect(() => {
    if (owned && completion !== undefined && !owned.settled) owned.result = completion ? { words: completion } : null;
  }, [owned, completion]);
  const spoke = useCallback(() => {
    if (!owned || owned.settled) return;
    owned.lines += 1;
    speaker.line = owned.lines;
    owned.speaker = speaker;
  }, [owned, speaker]);
  // A region that is hidden (a Suspense fallback covers the page) or gone
  // cannot speak, so it gives the result back before the route can settle
  // (useRouteWait settles in a microtask after its layout cleanup). Shown
  // again, it takes it back unless a region spoke after it.
  useLayoutEffect(() => {
    if (owned && !owned.settled && speaker.line && speaker.line > (owned.speaker?.line ?? 0)) owned.speaker = speaker;
    return () => {
      if (owned?.speaker === speaker) owned.speaker = null;
    };
  }, [owned, speaker]);
  return { said: said?.owned === owned ? said.words : undefined, spoke };
}

// Kept apart from routeLoading.jsx, which the public entry loads: only the
// lazy pages call this, so it ships in their chunks.
import { useContext, useLayoutEffect } from 'react';
import { RouteLoadingContext } from './routeLoading.jsx';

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

/**
 * The route ends on a way to sign in: SignInPanel, or a page's "Sign in to …"
 * prompt. The reader waited and the page did not show what they came for,
 * so the route says what it offers instead (#957). A content result from
 * useRouteResult wins. `words` replace the route's default sign-in line.
 *
 * @param {boolean} active
 * @param {string} [words]
 */
export function useRouteSignIn(active, words) {
  const attempt = useContext(RouteLoadingContext);
  useLayoutEffect(() => {
    if (!attempt || attempt.settled) return undefined;
    if (!active) return undefined;
    const signIn = { words };
    attempt.signIn = signIn;
    return () => {
      if (attempt.signIn === signIn && !attempt.settled) attempt.signIn = null;
    };
  }, [attempt, active, words]);
}

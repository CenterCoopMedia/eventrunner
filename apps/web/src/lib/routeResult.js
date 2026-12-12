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

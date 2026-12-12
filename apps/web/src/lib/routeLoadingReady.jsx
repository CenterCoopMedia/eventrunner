// The admin's route hooks, kept apart from routeLoading.jsx so the public
// entry does not carry them.
import { useContext, useLayoutEffect } from 'react';
import { RouteLoadingContext, useRouteWait } from './routeLoading.jsx';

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

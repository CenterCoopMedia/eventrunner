import { useContext } from 'react';
import { useContent } from '../contexts/ContentContext.jsx';
import { RouteWaitContext } from '../lib/routeLoading.jsx';

// A page whose snapshot lacks what it shows waits for its live answer
// instead of drawing an empty or not-found state first (#1958). It draws the
// route's own wait, in the same frame as the chunk fallback, so nothing moves,
// and the wait holds the route's spoken result until the answers arrive.
// A stalled listener offers retry (#1405). Outside a route, it draws nothing.
export function useContentWait(...streams) {
  const { isPending, retry } = useContent();
  const wait = useContext(RouteWaitContext);
  if (!wait) return null;
  const pending = streams.filter(isPending);
  if (pending.length === 0) return null;
  return wait(null, { recover: true, onRetry: () => pending.forEach((stream) => retry(stream)) });
}

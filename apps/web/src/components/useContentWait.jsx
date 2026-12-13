import { useContext, useSyncExternalStore } from 'react';
import { useContent } from '../contexts/ContentContext.jsx';
import { RouteWaitContext } from '../lib/routeLoading.jsx';

// A page whose snapshot lacks what it shows waits for its live answer
// instead of drawing an empty or not-found state first (#1958). A wait is a
// route's page-level wait: it keeps the route's spoken result until the
// answer arrives, and a stalled listener offers retry (#1405). Outside a
// route nothing waits.

// A saved copy that goes offline stops waiting (contentSource.streamAnswers),
// so a waiting page reads its streams again when the connection changes.
const onConnectionChange = (change) => {
  globalThis.addEventListener('online', change);
  globalThis.addEventListener('offline', change);
  return () => {
    globalThis.removeEventListener('online', change);
    globalThis.removeEventListener('offline', change);
  };
};
const isOnline = () => globalThis.navigator?.onLine !== false;

/** Whether any of a page's streams is still waiting for its live answer. */
export function useContentPending(...streams) {
  const { isPending, retry } = useContent();
  useSyncExternalStore(onConnectionChange, isOnline, isOnline);
  const routed = Boolean(useContext(RouteWaitContext));
  const pending = routed ? streams.filter((stream) => isPending(stream)) : [];
  return { pending: pending.length > 0, onRetry: () => pending.forEach((stream) => retry(stream)) };
}

/**
 * For a page that has nothing else to show (a not-found state): the route's
 * own wait, in the same frame as the chunk fallback, so nothing moves. A page
 * with its own content around the list draws its wait in the list's slot
 * with useContentPending instead.
 */
export function useContentWait(...streams) {
  const wait = useContext(RouteWaitContext);
  const { pending, onRetry } = useContentPending(...streams);
  return pending ? wait(null, { recover: true, onRetry }) : null;
}

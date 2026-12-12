// The queue rows record each publish's progress and failure. Bulk publish
// controls listen to their own row while Recent publishes lists past runs.
//
// firestore.rules let either admin tier read cmsPublishQueue; a
// non-admin's listener errors, which is the fail-soft path.
import { collection, doc, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { db } from '../firebase.js';
import { SERVER_CONFIRMATION, subscribeWithRetry } from '../lib/retrySubscription.js';
import { listenWithRetry } from './pendingChangesSource.js';

/**
 * The row of one publish run. `onLost` hears that the listener lost the
 * server: an error, or a snapshot from the cache after the server confirmed
 * one. A caller waiting on the row's next server state stops waiting then.
 *
 * `onUnconfirmed(true)` hears a cache snapshot before the first server one,
 * and `onUnconfirmed(false)` the first server snapshot. Firestore raises a
 * listener's first snapshot from the cache only when the cache has the
 * document or earlier results for it, or the client is offline
 * (QueryListener.shouldRaiseInitialEvent, @firebase/firestore 4.17.2). A new
 * run's row is not cached when its listener starts, so an online listener
 * gives no such snapshot; one means offline. A resumed run's row may be
 * cached, and its server snapshot follows one round trip later (#1866).
 */
export function subscribePublishRun(id, onNext, onLost, onUnconfirmed) {
  return subscribeWithRetry(
    (onError) => {
      let confirmed = false;
      return onSnapshot(
        doc(db, 'cmsPublishQueue', id),
        SERVER_CONFIRMATION,
        (snapshot) => {
          const fromCache = Boolean(snapshot.metadata?.fromCache);
          if (!confirmed) {
            if (fromCache) {
              onUnconfirmed?.(true);
              return;
            }
            confirmed = true;
            onUnconfirmed?.(false);
          } else if (fromCache) {
            onLost?.();
          }
          if (snapshot.exists()) onNext(snapshot.data());
        },
        onError,
      );
    },
    (error) => {
      console.warn('cmsPublishQueue active admin subscription failed; retrying.', error);
      onLost?.();
    },
  );
}

/**
 * The most recent publish runs, newest first.
 *
 * @param {number} count
 * @param {(rows: Array<object>) => void} onNext
 * @param {(error: unknown) => void} [onError]
 * @returns {() => void} unsubscribe
 */
export function subscribeRecentPublishRuns(count, onNext, onError) {
  return listenWithRetry(
    'cmsPublishQueue recent',
    () => query(collection(db, 'cmsPublishQueue'), orderBy('requestedAt', 'desc'), limit(count)),
    onNext,
    onError,
  );
}

/**
 * The newest publish runs still marked failed, newest first, so a failed
 * run stays in view until it is resumed however many finished runs follow
 * it. Needs the (status, requestedAt desc) index in firestore.indexes.json.
 *
 * @param {number} count
 * @param {(rows: Array<object>) => void} onNext
 * @param {(error: unknown) => void} [onError]
 * @returns {() => void} unsubscribe
 */
export function subscribeFailedPublishRuns(count, onNext, onError) {
  return listenWithRetry(
    'cmsPublishQueue failed',
    () =>
      query(
        collection(db, 'cmsPublishQueue'),
        where('status', '==', 'failed'),
        orderBy('requestedAt', 'desc'),
        limit(count),
      ),
    onNext,
    onError,
  );
}

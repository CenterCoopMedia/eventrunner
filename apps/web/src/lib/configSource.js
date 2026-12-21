// Runtime config subscriptions (ADR 0001, decision 2).
//
// The config/{event,features,theme,badges} docs are anonymously readable
// (firestore.rules), so this attaches plain onSnapshot listeners — no auth
// gate. This is the one seam between EventConfigProvider and Firebase:
// tests mock this module instead of the SDK, and the provider itself stays
// free of Firestore types.
import { subscribeToFirebase } from './firebaseLoader.js';
import { subscribeWithRetry } from './retrySubscription.js';
import { recordPublicRead, readSavedPublicBuild } from './savedPublicBuild.js';
import { trackServerRead } from './serverReads.js';

/**
 * Subscribe to one config/{docId} document. Calls onNext(data) on every
 * snapshot where the doc exists; a missing doc leaves the committed
 * build-time snapshot in charge (fail soft — first paint already rendered
 * from it). A listener error also fails soft to the snapshot, then
 * re-attaches a fresh listener after a delay (subscribeWithRetry) so a
 * transient error doesn't permanently freeze runtime config for the rest of
 * the session. Returns the unsubscribe function, which also cancels any
 * pending retry.
 *
 * `onStatus` (optional) is told whether the values are current:
 * 'confirmed' for a snapshot the server returned, 'cached' for one served
 * from the local cache, and 'gone' when the document is missing or its
 * listener has failed. A consumer that must fail closed (the private
 * attendee feed, issue #788) trusts only 'confirmed'. The listener asks
 * for metadata changes, because the SDK reports a cached answer that the
 * server merely confirms only to such a listener, and each delivery reports
 * to lib/serverReads.js (#1821).
 */
export function subscribeConfigDoc(docId, onNext, onStatus, onSettled) {
  const read = trackServerRead();
  const stop = subscribeToFirebase(({ db, doc, onSnapshot }) => {
    const next = (snapshot) => {
      read.note(snapshot.metadata);
      const fromCache = snapshot.metadata?.fromCache;
      if (snapshot.exists()) {
        if (fromCache !== true || !readSavedPublicBuild()) onNext(snapshot.data());
        recordPublicRead(`config/${docId}`, fromCache === false ? 'server' : 'cache');
        onStatus?.(fromCache === false ? 'confirmed' : 'cached');
      } else {
        recordPublicRead(`config/${docId}`, 'cache');
        onStatus?.('gone');
      }
      if (fromCache === false) onSettled?.();
    };
    const ref = doc(db, 'config', docId);
    return subscribeWithRetry(
      (onError) => onSnapshot(ref, { includeMetadataChanges: true }, next, onError),
      (error) => {
        read.fail();
        recordPublicRead(`config/${docId}`, 'interrupted');
        onStatus?.('gone');
        onSettled?.();
        // Fail soft: the generated snapshot (or last-known overlay) keeps
        // rendering. The SDK has already torn this listener down, so
        // subscribeWithRetry schedules a fresh one rather than staying
        // silently dead.
        console.warn(
          `config/${docId} subscription failed; keeping snapshot values and retrying.`,
          error,
        );
      },
    );
  }, () => {
    read.fail();
    onStatus?.('gone');
    onSettled?.();
  });
  return () => {
    stop();
    read.stop();
  };
}

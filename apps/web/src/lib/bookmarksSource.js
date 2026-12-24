// Session bookmarks: the client's two seams to the backend (issue #16, spec
// §9 "Bookmarks"). All WRITES go through bookmarkSession — the
// firestore.rules for users/{uid}/bookmarks deny every client write, so
// there is no direct-write path to bypass. Reads of the caller's own
// bookmarks go straight to Firestore (rules: self-read only), the same
// "server writes, client reads its own docs" split contentSource.js and
// configSource.js use for their collections.
//
// This is the one module that talks to Firestore/fetch for bookmarks; tests
// mock this module rather than the SDK, matching lib/contentSource.js.
import { loadFirebase, subscribeToFirebase } from './firebaseLoader.js';
import { functionsOrigin } from './firebaseSettings.js';
import { SERVER_CONFIRMATION, skipEmptyCache, subscribeWithRetry } from './retrySubscription.js';
import { postAuthedOrThrow } from './authedWrite.js';

/**
 * Subscribe to the signed-in user's bookmarked session ids. Calls
 * onNext(Set<sessionId>, confirmed) on every snapshot; `confirmed` says that
 * the answer came from the server. Returns the unsubscribe function.
 *
 * A listener error (not signed in, rules-denied, offline) never touches
 * `onNext` — contentSource.js's "leave the last-known value in place" fail
 * soft pattern, which is safe THERE because ContentContext's `loading` is
 * always false (a committed build-time snapshot already renders). This
 * module has no such synchronous fallback: `useMyBookmarks`'s `loading`
 * starts true and is cleared only by `onNext`. Without a distinct error
 * signal, a listener that fails on its very FIRST attempt (a brand-new
 * account the users/{uid}/bookmarks subcollection was never created for,
 * or a genuinely and permanently rules-denied caller) would leave
 * `loading` stuck true forever, not just until the 15s retry — `onError`
 * exists so the caller can unblock `loading` while still leaving
 * `bookmarkedIds` itself untouched (the actual fail-soft part).
 *
 * @param {string} uid
 * @param {(ids: Set<string>, confirmed?: boolean) => void} onNext
 * @param {(error: unknown) => void} [onError]
 * @param {() => void} [onUnanswered] the server cannot be reached for now
 */
export function subscribeMyBookmarks(uid, onNext, onError, onUnanswered) {
  if (!uid) {
    onNext(new Set());
    return () => {};
  }
  return subscribeToFirebase(({ db, collection, onSnapshot }) => {
  return subscribeWithRetry(
    (onListenerError) =>
      onSnapshot(
        collection(db, `users/${uid}/bookmarks`),
        SERVER_CONFIRMATION,
        skipEmptyCache((snapshot) => onNext(new Set(snapshot.docs.map((d) => d.id)), snapshot.metadata?.fromCache === false), onUnanswered),
        onListenerError,
      ),
    (error) => {
      console.warn('users/{uid}/bookmarks subscription failed; keeping last-known set.', error);
      onError?.(error);
    },
  );
  }, onError);
}

/** An import must never infer private consent from an old local cache. */
export async function readBookmarkImportVisibility(uid) {
  const { db, doc, getDocFromServer } = await loadFirebase();
  const snapshot = await getDocFromServer(doc(db, `schedule_shares/${uid}`));
  const visibility = snapshot.data()?.scheduleVisibility;
  return ['public', 'attendees_only'].includes(visibility) ? visibility : 'private';
}

/** Thrown by {@link setSessionBookmarked} on any non-2xx response. */
export class BookmarkRequestError extends Error {
  constructor({ code, message, status }) {
    super(message);
    this.name = 'BookmarkRequestError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Toggle a session's bookmark to the desired state via the bookmarkSession
 * Cloud Function (functions/src/schedule/bookmarks.cjs). Idempotent on the
 * server, so a retried call after a network hiccup is safe.
 *
 * @param {{ user: import('firebase/auth').User, sessionId: string, bookmarked: boolean,
 *           expectedScheduleVisibility?: 'private'|'attendees_only'|'public' }} args
 * @returns {Promise<{ bookmarked: boolean, count: number }>}
 */
export async function setSessionBookmarked({ user, sessionId, bookmarked, expectedScheduleVisibility }) {
  if (!user) {
    throw new BookmarkRequestError({
      code: 'unauthorized',
      status: 401,
      message: 'Sign in to bookmark sessions.',
    });
  }
  const token = await user.getIdToken();
  return postAuthedOrThrow(`${functionsOrigin()}/bookmarkSession`, {
    token,
    body: { sessionId, bookmarked, expectedScheduleVisibility },
    toError: (fields) => new BookmarkRequestError(fields),
    refusal: 'The bookmark could not be saved. Try again.',
    unconfirmed: 'The server did not confirm the bookmark. It may be saved. Your schedule shows what is stored.',
    // Setting a bookmark to the same state again changes nothing, so a
    // write that already ran with its answer lost is sent again (#1790).
    alreadyDone: 'resend',
  });
}

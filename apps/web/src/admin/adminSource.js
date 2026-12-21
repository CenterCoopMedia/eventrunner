// Admin Firestore subscriptions — the admin area's one seam to Firebase
// (tests mock this module instead of the SDK, same convention as
// lib/contentSource.js and lib/configSource.js).
//
// Unlike the public content seam, these read collections UNFILTERED: an
// admin needs to see hidden pages and unpublished drafts, and
// firestore.rules already allow an admin to read both the live collection
// and its `_drafts` sibling (a non-admin's listener simply errors, which is
// the fail-soft path below). Errors do not blank the UI — the caller keeps
// its last-known rows and the retry wrapper re-attaches a fresh listener.
import { collection, doc, getDocFromServer, getDocs, limit, onSnapshot, orderBy, query, startAfter, where } from 'firebase/firestore';
import { db } from '../firebase.js';
import { subscribeWithRetry } from '../lib/retrySubscription.js';
import { trackServerRead } from '../lib/serverReads.js';

const VERSION_PAGE_SIZE = 25;

export async function readAdminPage(id) {
  const draft = await getDocFromServer(doc(db, 'cmsPages_drafts', id));
  if (draft.exists()) return { id, draft: { id, ...draft.data() }, live: null };
  const live = await getDocFromServer(doc(db, 'cmsPages', id));
  return live.exists() ? { id, draft: null, live: { id, ...live.data() } } : null;
}

/** Bound each read; a docPath-only cursor skips older versions already represented. */
export async function readAdminVersions(name, cursor = null) {
  const snapshot = await getDocs(query(collection(db, 'cmsVersionHistory'),
    where('docPath', '>=', `${name}/`), where('docPath', '<', `${name}0`),
    orderBy('docPath'), orderBy('revision', 'desc'),
    ...(cursor ? [startAfter(cursor)] : []), limit(VERSION_PAGE_SIZE + 1)));
  return {
    entries: snapshot.docs.slice(0, VERSION_PAGE_SIZE).map((entry) => entry.data()),
    // The first version for each docPath is its newest. Resume after the
    // whole final record rather than paging through its older revisions.
    nextCursor: snapshot.docs.length > VERSION_PAGE_SIZE ? snapshot.docs[VERSION_PAGE_SIZE - 1].data().docPath : null,
  };
}

/**
 * Subscribe to one admin-readable collection, unfiltered.
 *
 * @param {string} name e.g. 'cmsPages' or 'cmsPages_drafts'
 * @param {(docs: Array<object>, metadata: object) => void} onNext receives `{ id, ...data }` and snapshot metadata
 * @param {(error: unknown) => void} [onError] fail-soft notification
 * @returns {() => void} unsubscribe
 */
export function subscribeAdminCollection(name, onNext, onError) {
  const read = trackServerRead();
  const stop = subscribeWithRetry(
    (handleError) =>
      onSnapshot(
        collection(db, name),
        { includeMetadataChanges: true },
        (snapshot) => {
          read.note(snapshot.metadata);
          onNext(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })), snapshot.metadata);
        },
        handleError,
      ),
    (error) => {
      read.fail();
      // Fail soft: keep whatever rows the caller already has and surface a
      // non-blocking notice; subscribeWithRetry re-attaches later.
      console.warn(`${name} admin subscription failed; retrying.`, error);
      onError?.(error);
    },
  );
  return () => {
    stop();
    read.stop();
  };
}

// Feed `read` from a metadata listener on `ref`, for a listener that does not
// ask for metadata changes: only such a listener learns that the server
// confirmed a cached answer without changing it. The SDK shares one server
// target between listeners on the same document, so this adds no reads.
function watchServerRead(ref, read) {
  return onSnapshot(ref, { includeMetadataChanges: true }, (snapshot) => read.note(snapshot.metadata), () => read.fail());
}

/**
 * Subscribe to one admin-readable document. A missing document reads as
 * null.
 *
 * @param {string} path e.g. 'speaker_logistics/rae'
 * @param {(data: object|null) => void} onNext
 * @param {(error: unknown) => void} [onError] fail-soft notification
 * @returns {() => void} unsubscribe
 */
export function subscribeAdminDoc(path, onNext, onError) {
  const read = trackServerRead();
  const stop = subscribeWithRetry(
    (handleError) => {
      const ref = doc(db, path);
      const unwatch = watchServerRead(ref, read);
      const detach = onSnapshot(ref, (snapshot) => onNext(snapshot.exists() ? snapshot.data() : null), (error) => {
        // The retry attaches both listeners again.
        if (typeof unwatch === 'function') unwatch();
        handleError(error);
      });
      return () => {
        if (typeof detach === 'function') detach();
        if (typeof unwatch === 'function') unwatch();
      };
    },
    (error) => {
      read.fail();
      console.warn(`${path} admin subscription failed; retrying.`, error);
      onError?.(error);
    },
  );
  return () => {
    stop();
    read.stop();
  };
}

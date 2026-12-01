// Runtime content subscriptions (ADR 0001, decision 4).
//
// ContentProvider overlays the committed snapshot with the published cms
// collections. The published collection is queried with visible == true —
// firestore.rules only allow anonymous reads of visible docs, and Firestore
// queries must be provably within rules, so the clause is load-bearing, not
// a filter nicety. readSource 'draft' points at the `<name>_drafts` sibling
// (admin-only per rules; ?preview=1 is convenience, the rules are the
// control) with no visibility clause so preview can show hidden drafts'
// metadata — renderers still skip visible === false.
//
// This is the one seam between ContentProvider and Firebase: tests mock this
// module instead of the SDK, and the provider stays free of Firestore types.
import { subscribeToFirebase } from './firebaseLoader.js';
import { SERVER_CONFIRMATION, subscribeWithRetry } from './retrySubscription.js';
import { IS_DEMO } from './demoMode.js';
import { recordPublicRead, readSavedPublicBuild } from './savedPublicBuild.js';

// Static demo build: report local updates and keep other snapshots in charge.
//
// The overlay semantics ContentProvider documents are "any successful live
// result, INCLUDING an empty array, replaces the snapshot wholesale". In the
// demo there is no Firebase project and the Firestore client is offline
// (firebase.js), so every query here would be answered from an empty local
// cache — a successful, empty result that would blank the schedule, the
// speaker directory, and every CMS block the demo exists to show. Not
// attaching leaves the snapshot-backed slots null. Updates use local demo
// data from the demo fixture.
const NO_OVERLAY = () => {};

/**
 * Subscribe to `speakers_public`, the one-way projection of the canonical
 * speaker store (ADR 0001, decision 8).
 *
 * Its own function rather than a case in subscribeContentCollection,
 * because none of that function's shape applies: speakers are not under
 * the two-revision publish model, so there is no `_drafts` sibling and no
 * `visible` field to filter on. A speaker who is not `approved` simply has
 * no document here — the projection trigger deletes it — so the whole
 * collection is exactly the published set, and the query is unfiltered.
 *
 * That also means draft/preview mode reads the same documents: there is no
 * draft revision of a speaker to preview.
 *
 * @param {(docs: Array<object>) => void} onNext receives `{ id, ...data }`
 */
export function subscribeSpeakersPublic(onNext) {
  if (IS_DEMO) return NO_OVERLAY;
  const saved = Boolean(readSavedPublicBuild());
  return subscribeToFirebase(({ db, collection, onSnapshot }) => {
    const next = (snapshot) => {
      if (saved) recordPublicRead('speakers_public', snapshot.metadata?.fromCache === false ? 'server' : 'cache');
      if (saved && snapshot.metadata?.fromCache === true) return;
      onNext(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
    };
    const target = collection(db, 'speakers_public');
    return subscribeWithRetry(
      (onError) => saved
        ? onSnapshot(target, { includeMetadataChanges: true }, next, onError)
        : onSnapshot(target, next, onError),
      (error) => {
        if (saved) recordPublicRead('speakers_public', 'interrupted');
        console.warn('speakers_public subscription failed; keeping snapshot values and retrying.', error);
      },
    );
  });
}

/**
 * Subscribe to one published cms collection (or its _drafts sibling).
 * Calls onNext(docs) with an array of `{ id, ...data }`. An empty public
 * schedule snapshot needs server confirmation before replacing the overlay.
 * A listener error leaves the committed build-time snapshot (or last-known
 * live values) in charge (fail soft — first paint already rendered from it),
 * then re-attaches a fresh listener after a delay (subscribeWithRetry) so a
 * transient error doesn't permanently freeze content updates for the rest of
 * the session. Returns the unsubscribe function, which also cancels any
 * pending retry.
 *
 * @param {string} name       Publishable collection name, e.g. 'cmsContent'.
 * @param {'published'|'draft'} readSource
 * @param {(docs: Array<object>) => void} onNext
 * @param {(confirmed: boolean) => void} [onConfirmed]
 */
export function subscribeContentCollection(name, readSource, onNext, onConfirmed) {
  if (IS_DEMO) {
    if (name !== 'cmsUpdates') return NO_OVERLAY;
    let active = true;
    import('../../../../scripts/lib/demo-updates.json').then(({ default: updates }) => {
      if (active) onNext(updates);
    }, (error) => {
      if (active) console.warn('Demo updates could not load.', error);
    });
    return () => { active = false; };
  }
  const saved = readSource === 'published' && Boolean(readSavedPublicBuild());
  return subscribeToFirebase(({ db, collection, onSnapshot, query, where }) => {
    const publicSchedule = name === 'cmsSchedule' && readSource === 'published';
    const target =
      readSource === 'draft'
        ? collection(db, `${name}_drafts`)
        : query(collection(db, name), where('visible', '==', true));
    const next = (snapshot) => {
      const fromCache = snapshot.metadata?.fromCache;
      if (saved) recordPublicRead(name, fromCache === false ? 'server' : 'cache');
      if (publicSchedule && snapshot.docs.length === 0 && fromCache) return;
      if (!saved || fromCache !== true) onNext(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
      onConfirmed?.(fromCache === false);
    };
    return subscribeWithRetry(
      (onError) => onConfirmed || saved || publicSchedule
        ? onSnapshot(target, SERVER_CONFIRMATION, next, onError)
        : onSnapshot(target, next, onError),
      (error) => {
        if (saved) recordPublicRead(name, 'interrupted');
        onConfirmed?.(false);
        // Fail soft: the generated snapshot (or last-known live values) keeps
        // rendering. The SDK has already torn this listener down, so
        // subscribeWithRetry schedules a fresh one rather than staying
        // silently dead.
        console.warn(
          `${name} (${readSource}) subscription failed; keeping snapshot values and retrying.`,
          error,
        );
      },
    );
  });
}

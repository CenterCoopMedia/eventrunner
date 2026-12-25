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
import { SERVER_CONFIRMATION, skipEmptyCache, subscribeWithRetry } from './retrySubscription.js';
import { IS_DEMO } from './demoMode.js';
import { copyMayBeCurrent, watchContentVersion } from './contentVersions.js';
import { loadSpeakerSnapshot } from './speakerSnapshot.js';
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
 * Whether a live answer will arrive for this stream (ContentContext's
 * isPending). The demo build answers only cmsUpdates (below); every other
 * stream there keeps its snapshot. A saved copy drops cached answers
 * (below), so offline it gets none and reads its snapshot (ADR 0009).
 */
export const streamAnswers = (name) => (IS_DEMO
  ? name === 'cmsUpdates'
  : !(readSavedPublicBuild() && globalThis.navigator?.onLine === false));

/**
 * Read a published collection only when it changed after the page was built.
 * `onCurrent` says that the built-in copy is the published content; a caller
 * without it always reads the collection. A later change attaches the
 * collection for the rest of the subscription.
 */
function subscribeWhenChanged(name, attach, { onCurrent, onConfirmed, onSettled, load, saved }) {
  if (!onCurrent || !copyMayBeCurrent(name)) return attach();
  let active = true;
  let stop = null;
  const read = () => { if (active) stop ??= attach(); };
  const current = () => {
    if (!active || stop) return;
    if (saved) recordPublicRead(name, 'server');
    onCurrent();
    onConfirmed?.(true);
    onSettled?.();
  };
  const unwatch = watchContentVersion(name, {
    onCurrent: () => { if (load) load().then(current, read); else current(); },
    onChanged: read,
    onCached: () => {
      if (saved) recordPublicRead(name, 'cache');
      onConfirmed?.(false);
    },
  });
  return () => {
    active = false;
    unwatch();
    stop?.();
  };
}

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
 * @param {() => void} [onSettled]
 * @param {() => void} [onCurrent] see subscribeWhenChanged; the copy is loaded by then
 */
export function subscribeSpeakersPublic(onNext, onSettled, onCurrent) {
  if (IS_DEMO) return NO_OVERLAY;
  const saved = Boolean(readSavedPublicBuild());
  const attach = () => subscribeToFirebase(({ db, collection, onSnapshot }) => {
    // Every answer reports its read status; only the content is guarded.
    const deliver = skipEmptyCache((snapshot) => {
      if (saved && snapshot.metadata?.fromCache === true) return;
      onNext(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
    });
    const next = (snapshot) => {
      if (saved) recordPublicRead('speakers_public', snapshot.metadata?.fromCache === false ? 'server' : 'cache');
      deliver(snapshot);
      if (snapshot.metadata?.fromCache === false) onSettled?.();
    };
    const target = collection(db, 'speakers_public');
    return subscribeWithRetry(
      (onError) => onSnapshot(target, SERVER_CONFIRMATION, next, onError),
      (error) => {
        if (saved) recordPublicRead('speakers_public', 'interrupted');
        onSettled?.();
        console.warn('speakers_public subscription failed; keeping snapshot values and retrying.', error);
      },
    );
  }, onSettled);
  return subscribeWhenChanged('speakers_public', attach, { onCurrent, onSettled, load: loadSpeakerSnapshot, saved });
}

/**
 * Subscribe to one published cms collection (or its _drafts sibling).
 * Calls onNext(docs) with an array of `{ id, ...data }`. An empty result
 * replaces the overlay only once the server confirms it (skipEmptyCache).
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
 * @param {() => void} [onSettled]
 * @param {() => void} [onCurrent] see subscribeWhenChanged; published reads only
 */
export function subscribeContentCollection(name, readSource, onNext, onConfirmed, onSettled, onCurrent) {
  if (IS_DEMO) {
    if (!streamAnswers(name)) return NO_OVERLAY;
    let active = true;
    import('../../../../scripts/lib/demo-updates.json').then(({ default: updates }) => {
      if (active) {
        onNext(updates);
        onSettled?.();
      }
    }, (error) => {
      if (active) {
        onSettled?.();
        console.warn('Demo updates could not load.', error);
      }
    });
    return () => { active = false; };
  }
  const saved = readSource === 'published' && Boolean(readSavedPublicBuild());
  const attach = () => subscribeToFirebase(({ db, collection, onSnapshot, query, where }) => {
    const target =
      readSource === 'draft'
        ? collection(db, `${name}_drafts`)
        : query(collection(db, name), where('visible', '==', true));
    // Every answer reports its read status; only the content is guarded.
    // A dropped answer delays no automatic language choice: that also needs
    // live config, which a dropped config answer never gives (#1883 review).
    const deliver = skipEmptyCache((snapshot) => {
      if (!saved || snapshot.metadata?.fromCache !== true) onNext(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
    });
    const next = (snapshot) => {
      const fromCache = snapshot.metadata?.fromCache;
      if (saved) recordPublicRead(name, fromCache === false ? 'server' : 'cache');
      deliver(snapshot);
      onConfirmed?.(fromCache === false);
      if (fromCache === false) onSettled?.();
    };
    return subscribeWithRetry(
      (onError) => onSnapshot(target, SERVER_CONFIRMATION, next, onError),
      (error) => {
        if (saved) recordPublicRead(name, 'interrupted');
        onConfirmed?.(false);
        onSettled?.();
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
  }, onSettled);
  return readSource === 'published'
    ? subscribeWhenChanged(name, attach, { onCurrent, onConfirmed, onSettled, saved }) : attach();
}

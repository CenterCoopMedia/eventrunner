// Whether the content built into the page is still the published content.
//
// `config/content_versions` holds one version for each public collection,
// replaced in the same commit as every change to that collection
// (functions/src/cms/contentVersions.cjs). The build carries the versions its
// copy was read at. While the two are the same, the page needs no document of
// that collection, so it reads this one record instead. The listener stays
// open: a publish changes the record, and the page then reads the collection.
//
// A build with no versions (a site whose functions do not raise them yet, the
// committed snapshot) reads every collection at once, as does a failed listener.
import { contentVersions as copied } from '@generated/contentVersions.js';
import { subscribeToFirebase } from './firebaseLoader.js';
import { SERVER_CONFIRMATION } from './retrySubscription.js';

const same = (versions, name) => (versions[name] ?? '') === copied[name];

/** The versions the server put in a page whose copy is old (functions/src/public/oldCopy.cjs). */
function servedVersions() {
  try {
    return JSON.parse(globalThis.document?.querySelector('meta[name="eventrunner-content-versions"]')?.content ?? 'null');
  } catch {
    return null;
  }
}

/** False when the copy is known to be old, or when nothing can tell. */
export function copyMayBeCurrent(name) {
  if (copied?.[name] === undefined) return false;
  const served = servedVersions();
  return !served || same(served, name);
}

// One listener for every collection that waits on the record.
const watchers = new Set();
let detach = null;
let last = null;

function answer(watcher) {
  const current = last.versions && same(last.versions, watcher.name);
  // Offline, a version known to be newer still leads to the collection: the
  // device may hold its documents.
  if (last.fromCache && (current || !last.versions)) watcher.onCached();
  else if (current) watcher.onCurrent();
  else {
    watchers.delete(watcher);
    watcher.onChanged();
  }
}

function deliver(next) {
  last = next;
  for (const watcher of [...watchers]) if (watchers.has(watcher)) answer(watcher);
  stopWhenUnused();
}

function stopWhenUnused() {
  if (watchers.size > 0) return;
  detach?.();
  detach = null;
  last = null;
}

/**
 * Compare one collection with the record, now and at each change of it.
 * `onChanged` is called once and ends the watch: the caller then reads the
 * collection. `onCached` says the device lost the server and knows no newer version.
 *
 * @param {string} name
 * @param {{ onCurrent: () => void, onChanged: () => void, onCached: () => void }} handlers
 * @returns {() => void} unsubscribe
 */
export function watchContentVersion(name, handlers) {
  const watcher = { name, ...handlers };
  watchers.add(watcher);
  if (detach) {
    if (last) answer(watcher);
  } else {
    const failed = (error) => {
      console.warn('The content versions could not be read; reading the content.', error);
      deliver({ versions: null });
    };
    detach = subscribeToFirebase(({ db, doc, onSnapshot }) => onSnapshot(
      doc(db, 'config', 'content_versions'), SERVER_CONFIRMATION,
      (snapshot) => deliver({
        fromCache: snapshot.metadata?.fromCache === true,
        versions: snapshot.exists() ? snapshot.data() : null,
      }), failed,
    ), failed);
  }
  return () => {
    watchers.delete(watcher);
    stopWhenUnused();
  };
}

// Whether the live reads on screen have reached the server (#1821).
//
// A listener that cannot reach the server delivers rows from the local cache,
// or nothing, and a page built from them looks the same as a confirmed one.
// After an unconfirmed write the admin is told to check in a new tab, so the
// page has to say when what it shows has not come from the server. The
// shared listeners (admin/adminSource.js and lib/configSource.js) report each
// delivery here, and the admin shell names the state while any read on screen
// is unconfirmed. This module loads no Firebase code, so the public bundle
// can report to it.
//
// A read flags the page only after the server answered it and it then fell
// back to the cache or failed: what it shows may be stale. The admin keeps no
// cache between tabs, so before the server's first answer a cached delivery
// is either empty (the SDK gave up waiting on a slow network) or the server's
// own documents arriving before its answer is complete. Flagging those would
// flash the notice on every slow load. A fresh tab that cannot reach the
// server is therefore not flagged: it shows its loading state, or the build
// snapshot, as it does during any load.
import { useSyncExternalStore } from 'react';

const flagged = new Set();
const listeners = new Set();
let shown = false;

function update() {
  if (shown === flagged.size > 0) return;
  shown = !shown;
  for (const listener of listeners) listener();
}

/**
 * Start tracking one live read.
 *
 * @returns {{ note: (metadata: object|undefined) => void, fail: () => void, stop: () => void,
 *   until: (unsubscribe: () => void) => () => void }}
 *   `note` takes each delivery's snapshot metadata; `fail` marks a listener
 *   that failed; `stop` forgets the read when it detaches, and
 *   `until(unsubscribe)` returns an unsubscribe that does both.
 */
export function trackServerRead() {
  const key = {};
  let live = true;
  let answered = false;
  const flag = (on) => {
    if (!live) return;
    if (on) flagged.add(key);
    else flagged.delete(key);
    update();
  };
  return {
    note(metadata) {
      const confirmed = metadata?.fromCache === false;
      answered = answered || confirmed;
      flag(answered && !confirmed);
    },
    fail: () => flag(answered),
    stop() {
      flag(false);
      live = false;
    },
    /** Wrap a listener's unsubscribe so that it also stops this read. */
    until: (unsubscribe) => () => {
      unsubscribe();
      flag(false);
      live = false;
    },
  };
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True while any live read on screen has not come from the server. */
export function readsUnconfirmed() {
  return shown;
}

/** readsUnconfirmed(), re-rendering when it changes. */
export function useReadsUnconfirmed() {
  return useSyncExternalStore(subscribe, readsUnconfirmed, readsUnconfirmed);
}

/** For tests: forget every tracked read. */
export function resetServerReadsForTest() {
  flagged.clear();
  shown = false;
}

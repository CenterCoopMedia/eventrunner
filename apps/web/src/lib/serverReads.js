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
// A read that has delivered nothing yet counts as neither: its page shows
// its own loading state, and a notice on every first paint would be noise.
import { useSyncExternalStore } from 'react';

const WAITING = 'waiting';
const CONFIRMED = 'confirmed';
const UNCONFIRMED = 'unconfirmed';

const reads = new Map();
const listeners = new Set();
let unconfirmed = false;

function update() {
  const next = [...reads.values()].includes(UNCONFIRMED);
  if (next === unconfirmed) return;
  unconfirmed = next;
  for (const listener of listeners) listener();
}

/**
 * Start tracking one live read.
 *
 * @returns {{ note: (metadata: object|undefined) => void, fail: () => void, stop: () => void }}
 *   `note` takes each delivery's snapshot metadata; `fail` marks a read whose
 *   listener failed, so its rows on screen are no longer live; `stop` forgets
 *   the read when its listener detaches.
 */
export function trackServerRead() {
  const key = {};
  reads.set(key, WAITING);
  const set = (state) => {
    if (!reads.has(key)) return;
    reads.set(key, state);
    update();
  };
  return {
    note: (metadata) => set(metadata?.fromCache === false ? CONFIRMED : UNCONFIRMED),
    fail: () => set(UNCONFIRMED),
    stop: () => {
      reads.delete(key);
      update();
    },
  };
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True while any live read on screen has not come from the server. */
export function readsUnconfirmed() {
  return unconfirmed;
}

/** readsUnconfirmed(), re-rendering when it changes. */
export function useReadsUnconfirmed() {
  return useSyncExternalStore(subscribe, readsUnconfirmed, readsUnconfirmed);
}

/** For tests: forget every tracked read. */
export function resetServerReadsForTest() {
  reads.clear();
  unconfirmed = false;
}

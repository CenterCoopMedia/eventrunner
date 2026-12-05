// One clock orders the organizer's own writes and the admin's list reads
// (issue #1690). callAdminEndpoint stamps every successful write, so no page
// has to remember to; a list stamps each read the server answered. A list
// whose last server read is older than the last write may miss the
// organizer's change (useListenerFailureReport).
import { useSyncExternalStore } from 'react';

let clock = 0;
let lastWrite = 0;
const listeners = new Set();

/** A stamp for something that happens now: a read that starts, or a write. */
export function readStamp() {
  clock += 1;
  return clock;
}

/** Called by callAdminEndpoint after a write the server confirmed. */
export function noteAdminWrite() {
  lastWrite = readStamp();
  for (const listener of listeners) listener();
}

/** The stamp of the latest confirmed write, 0 before any. */
export function lastAdminWrite() {
  return lastWrite;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** lastAdminWrite(), re-rendering when a write lands. */
export function useLastAdminWrite() {
  return useSyncExternalStore(subscribe, lastAdminWrite, lastAdminWrite);
}

/** True when a listener delivery came from the server with nothing pending. */
export function isServerDelivery(metadata) {
  return metadata?.fromCache === false && metadata?.hasPendingWrites !== true;
}

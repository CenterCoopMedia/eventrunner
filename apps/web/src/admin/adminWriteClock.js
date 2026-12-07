// One clock orders the organizer's own writes and the admin's list reads
// (issue #1690). callAdminEndpoint stamps every successful write, so no page
// has to remember to; a list stamps each read the server answered. A list
// whose last server read is older than the last write may miss the
// organizer's change (useListenerFailureReport).
import { useCallback, useRef, useSyncExternalStore } from 'react';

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

/** A server record's stored timestamp, as milliseconds. */
export function storedVersion(value) {
  const at = typeof value?.toDate === 'function' ? value.toDate() : value;
  const millis = at instanceof Date ? at.getTime() : typeof at === 'string' ? Date.parse(at) : NaN;
  return Number.isFinite(millis) ? millis : null;
}

// Listener deliveries and HTTP replies can cross. Order them by the stamp
// from the write itself, independently of the local list catch-up clock.
export function useSnapshotOrder() {
  const latest = useRef(null);
  return useCallback((stamp) => {
    const version = storedVersion(stamp);
    if (latest.current !== null && (version === null || version < latest.current)) return false;
    latest.current = version;
    return true;
  }, []);
}

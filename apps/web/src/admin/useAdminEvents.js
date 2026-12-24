import { useEffect, useMemo, useState } from 'react';
import { subscribeAdminCollection } from './adminSource.js';
import { readStamp } from './adminWriteClock.js';
import { mergeSmallEventRevisions } from './smallEventDoc.js';
import { useListenerFailureReport } from './useListenerFailureReport.js';
import { useRevisionPair } from './useRevisionPair.js';

/** The events of an organization site, live and draft (#685). */
export function useAdminEvents() {
  const { live, drafts, ...pair } = useRevisionPair('cmsEvents', 'cmsEvents_drafts');
  const rows = useMemo(() => mergeSmallEventRevisions(live, drafts), [live, drafts]);
  return { ...pair, rows, findRow: (id) => rows.find((row) => row.id === id) ?? null };
}

/**
 * Which events have a meeting link (#2360). `ready` also after a failed read,
 * so the list still opens; then no event is said to lack one.
 */
export function useMeetingLinks() {
  const { docs, ready } = useServerDocs('event_private', 'event-meeting-links-listener');
  const linked = useMemo(() => docs && new Set(docs.filter((doc) => doc.joinUrl).map((doc) => doc.id)), [docs]);
  return { ready, lacksLink: (id) => linked !== null && !linked.has(id) };
}

/** How many people signed up for each event. After a failed read, `countOf` answers null and not 0. */
export function useSignupCounts() {
  const { docs, ready } = useServerDocs('event_signup_totals', 'event-signup-totals-listener');
  const counts = useMemo(() => docs && new Map(docs.map((doc) => [doc.id, doc.registered])), [docs]);
  return { ready, countOf: (id) => (counts ? counts.get(id) ?? 0 : null) };
}

/** One collection as the server last gave it. A lasting failure is reported as `source`, because the list shows nothing. */
function useServerDocs(name, source) {
  const [docs, setDocs] = useState(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState(null);
  const [lastServerRead, setLastServerRead] = useState(0);
  useEffect(() => subscribeAdminCollection(name, (next, metadata) => {
    if (metadata?.fromCache) return;
    setDocs(next);
    setError(null);
    setLastServerRead(readStamp());
  }, (failure) => {
    setFailed(true);
    setError(failure);
  }), [name]);
  useListenerFailureReport(source, { error, hasRows: true, lastServerRead });
  return { docs, ready: docs !== null || failed };
}

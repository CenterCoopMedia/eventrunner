import { useEffect, useMemo, useState } from 'react';
import { subscribeAdminCollection } from './adminSource.js';
import { mergeSmallEventRevisions } from './smallEventDoc.js';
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
  const [linked, setLinked] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => subscribeAdminCollection('event_private', (docs, metadata) => {
    if (metadata?.fromCache) return;
    setLinked(new Set(docs.filter((doc) => doc.joinUrl).map((doc) => doc.id)));
  }, () => setFailed(true)), []);
  return { ready: linked !== null || failed, lacksLink: (id) => linked !== null && !linked.has(id) };
}

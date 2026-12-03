import { useRevisionPair } from './useRevisionPair.js';
import { useMemo } from 'react';
import { mergeTimelineRevisions } from './timelineDoc.js';

/** The timeline entries, live and draft, in the order the History section lists them (issue #194). */
export function useAdminTimeline() {
  const { live, drafts, error, ready, lastServerRead, stale } = useRevisionPair('cmsTimeline', 'cmsTimeline_drafts');

  const rows = useMemo(() => mergeTimelineRevisions(live, drafts), [live, drafts]);


  return {
    rows,
    loading: !ready && !error,
    ready,
    error,
    lastServerRead,
    stale,
    findRow: (id) => rows.find((row) => row.id === id) ?? null,
  };
}

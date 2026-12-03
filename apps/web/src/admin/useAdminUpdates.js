// Live cmsUpdates + cmsUpdates_drafts for the admin's updates list and
// editor (issue #190), the same shape useAdminPages gives the page list.
//
// Both revisions are subscribed, so a save shows its state as soon as the
// draft listener reports the write back (save → server → listener → UI;
// nothing optimistic). Listener failures fail soft: `error` is set for a
// notice and the last known rows keep rendering.
import { useRevisionPair } from './useRevisionPair.js';
import { useMemo } from 'react';
import { mergeUpdateRevisions } from './updatesDoc.js';

export function useAdminUpdates() {
  const { live, drafts, error, ready, lastServerRead, stale } = useRevisionPair('cmsUpdates', 'cmsUpdates_drafts');

  const rows = useMemo(() => mergeUpdateRevisions(live, drafts), [live, drafts]);

  return {
    rows,
    // Both server snapshots must arrive before the list is trustworthy.
    // With only the live result in, a draft-only update reads as "no such update",
    // and with only the drafts in, a live update reads as a draft. An
    // errored listener ends the wait.
    loading: !ready && !error,
    // Both server snapshots have arrived. `loading` ends on an
    // error too, so the list can show the rows it has; the editor fills a
    // form only once this is true, so it never opens on one revision.
    ready,
    error,
    lastServerRead,
    stale,
    findRow: (id) => rows.find((row) => row.id === id) ?? null,
  };
}

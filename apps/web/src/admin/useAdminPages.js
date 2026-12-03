// Live cmsPages + cmsPages_drafts for the admin CMS.
//
// Both revisions are subscribed, so the list shows publish state without a
// reload and a save is reflected as soon as the draft listener reports the
// write back (save → server → listener → UI; nothing optimistic). Listener
// failures fail soft: `error` is set for a non-blocking notice and the last
// known rows keep rendering.
import { useRevisionPair } from './useRevisionPair.js';
import { useMemo } from 'react';
import { isNavigationLink } from 'shared/page';
import { mergePageRevisions } from './pageDoc.js';

export function useAdminPages({ includeNavigationLinks = false } = {}) {
  const { live, drafts, error, ready, lastServerRead, stale } = useRevisionPair('cmsPages', 'cmsPages_drafts');

  const rows = useMemo(() => {
    const merged = mergePageRevisions(live, drafts);
    return includeNavigationLinks ? merged : merged.filter((row) => !isNavigationLink(row.current));
  }, [live, drafts, includeNavigationLinks]);

  return {
    rows,
    // Both server snapshots must arrive before an editor adopts a revision.
    // Cached drafts can be empty even when a server draft exists.
    // An empty server array is a legitimate answer ("no pages"), but a
    // missing one is not:
    // with only the live result in, a draft-only page reads as "no such
    // page", and with only the drafts result in, a clean draft reads as
    // never published and Publish all would republish it. An errored
    // listener resolves the wait instead of spinning forever (fail soft: the
    // rows we do have keep rendering while the subscription retries).
    loading: !ready && !error,
    ready,
    error,
    lastServerRead,
    stale,
    findRow: (id) => rows.find((row) => row.id === id) ?? null,
  };
}

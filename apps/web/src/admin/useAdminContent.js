// Live cmsContent + cmsContent_drafts for the admin content-block editor
// (issue #61). Both server snapshots must arrive before initial editor
// adoption: a cached empty drafts query does not prove no draft exists.
// Later cache-only callbacks retain those confirmed rows. Both revisions
// stay subscribed so publish state shows without a reload; listener errors
// keep the last-known rows and carry a non-blocking notice.
//
// mergePageRevisions/publishStateOf (pageDoc.js) are written generically
// over `{ id, order, status, visible }` — nothing in them is page-specific
// — so they are reused here rather than re-implemented for cmsContent.
import { useRevisionPair } from './useRevisionPair.js';
import { useMemo } from 'react';
import { mergePageRevisions } from './pageDoc.js';

export function useAdminContent() {
  const { live, drafts, error, ready, lastServerRead, stale } = useRevisionPair('cmsContent', 'cmsContent_drafts');

  const rows = useMemo(() => mergePageRevisions(live, drafts), [live, drafts]);

  return {
    rows,
    // Both server snapshots must arrive before an editor adopts a revision.
    // A cached empty drafts query can otherwise make it adopt the published
    // value once and miss the real draft when the server answers.
    loading: !ready && !error,
    ready,
    error,
    lastServerRead,
    stale,
    findRow: (id) => rows.find((row) => row.id === id) ?? null,
    forSection: (sectionId) => rows.filter((row) => row.current?.section === sectionId),
  };
}

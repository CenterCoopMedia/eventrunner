// Live cmsContent + cmsContent_drafts for the admin content-block editor
// (issue #61). Both server snapshots must arrive before initial editor
// adoption: a cached empty drafts query does not prove no draft exists.
// Later cache-only callbacks retain those confirmed rows. Both revisions
// stay subscribed so publish state shows without a reload; listener errors
// keep the last-known rows and carry a non-blocking notice.
//
// mergePageRevisions (pageDoc.js) is written generically over
// `{ id, order, status, visible }` — nothing in it is page-specific — so it
// is reused here rather than re-implemented for cmsContent.
import { useRevisionPair } from './useRevisionPair.js';
import { useContext, useMemo } from 'react';
import { withSettings } from 'shared/settingsContent';
import EventConfigContext from '../contexts/EventConfigContext.jsx';
import { mergePageRevisions } from './pageDoc.js';

export function useAdminContent() {
  const { live, drafts, error, ready, lastServerRead, stale } = useRevisionPair('cmsContent', 'cmsContent_drafts');

  const eventConfig = useContext(EventConfigContext)?.eventConfig;

  // A block that reads the event settings shows here what visitors see.
  const rows = useMemo(() => {
    const read = (docs) => docs?.map((doc) => withSettings(doc, eventConfig));
    return mergePageRevisions(read(live), read(drafts));
  }, [live, drafts, eventConfig]);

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

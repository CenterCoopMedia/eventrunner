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
import { useEffect, useMemo, useState } from 'react';
import { subscribeAdminCollection } from './adminSource.js';
import { isServerDelivery, readStamp } from './adminWriteClock.js';
import { mergePageRevisions } from './pageDoc.js';

export function useAdminContent() {
  const [live, setLive] = useState(null);
  const [drafts, setDrafts] = useState(null);
  const [liveError, setLiveError] = useState(null);
  const [draftsError, setDraftsError] = useState(null);
  // When each collection last came from the server (adminWriteClock).
  const [liveRead, setLiveRead] = useState(undefined);
  const [draftsRead, setDraftsRead] = useState(undefined);

  useEffect(() => {
    const unsubscribers = [
      subscribeAdminCollection('cmsContent', (docs, metadata) => {
        if (metadata?.fromCache) return;
        setLive(docs);
        setLiveError(null);
        if (isServerDelivery(metadata)) setLiveRead(readStamp());
      }, setLiveError),
      subscribeAdminCollection('cmsContent_drafts', (docs, metadata) => {
        if (metadata?.fromCache) return;
        setDrafts(docs);
        setDraftsError(null);
        if (isServerDelivery(metadata)) setDraftsRead(readStamp());
      }, setDraftsError),
    ];
    return () => {
      for (const unsubscribe of unsubscribers) {
        if (typeof unsubscribe === 'function') unsubscribe();
      }
    };
  }, []);

  const rows = useMemo(() => mergePageRevisions(live, drafts), [live, drafts]);
  const error = liveError ?? draftsError ?? null;
  const ready = live !== null && drafts !== null;

  return {
    rows,
    // Both server snapshots must arrive before an editor adopts a revision.
    // A cached empty drafts query can otherwise make it adopt the published
    // value once and miss the real draft when the server answers.
    loading: !ready && !error,
    ready,
    error,
    // The older of the two collections' latest server reads: both must have
    // caught up with a write before the rows can show it.
    lastServerRead: liveRead !== undefined && draftsRead !== undefined ? Math.min(liveRead, draftsRead) : undefined,
    findRow: (id) => rows.find((row) => row.id === id) ?? null,
    forSection: (sectionId) => rows.filter((row) => row.current?.section === sectionId),
  };
}

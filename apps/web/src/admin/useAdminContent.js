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

/**
 * The server read the merged rows are as old as: the oldest last server read
 * among failed listeners, or the latest server read when none failed.
 * Undefined until a listener has come from the server.
 */
export function combinedServerRead(listeners) {
  const failed = listeners.filter(([, error]) => error).map(([read]) => read ?? 0);
  if (failed.length) return Math.min(...failed);
  const reads = listeners.map(([read]) => read).filter((read) => read !== undefined);
  return reads.length ? Math.max(...reads) : undefined;
}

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
    // A healthy listener delivers every change, so it is current; a failed
    // one is current again from its next server delivery. The rows are as
    // old as the oldest failed listener's last server read.
    lastServerRead: combinedServerRead([[liveRead, liveError], [draftsRead, draftsError]]),
    findRow: (id) => rows.find((row) => row.id === id) ?? null,
    forSection: (sectionId) => rows.filter((row) => row.current?.section === sectionId),
  };
}

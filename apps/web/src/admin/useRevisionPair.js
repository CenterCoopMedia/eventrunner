// The live and draft collections of one kind of CMS record, as every admin
// list reads them: one listener each, server snapshots only (a cached empty
// drafts query does not prove no draft exists), one error per listener so a
// delivery from one clears only its own, and when each last came from the
// server (adminWriteClock), for the catch-up warning.
import { useEffect, useState } from 'react';
import { subscribeAdminCollection } from './adminSource.js';
import { isServerDelivery, readStamp } from './adminWriteClock.js';

/**
 * The server read rows merged from several listeners are as old as: the
 * oldest last server read among failed listeners (a healthy listener sends
 * every change, so it is current), or the latest read when none failed.
 * Undefined until a listener has come from the server.
 *
 * @param {Array<[number | undefined, unknown]>} listeners [last server read, error] per listener
 */
export function combinedServerRead(listeners) {
  const failed = listeners.filter(([, error]) => error).map(([read]) => read ?? 0);
  if (failed.length) return Math.min(...failed);
  const reads = listeners.map(([read]) => read).filter((read) => read !== undefined);
  return reads.length ? Math.max(...reads) : undefined;
}

/**
 * @param {string} liveName the published collection, e.g. 'cmsTimeline'
 * @param {string} draftsName its drafts collection, e.g. 'cmsTimeline_drafts'
 */
export function useRevisionPair(liveName, draftsName) {
  const [live, setLive] = useState(null);
  const [drafts, setDrafts] = useState(null);
  const [liveError, setLiveError] = useState(null);
  const [draftsError, setDraftsError] = useState(null);
  const [liveRead, setLiveRead] = useState(undefined);
  const [draftsRead, setDraftsRead] = useState(undefined);

  useEffect(() => {
    const unsubscribers = [
      subscribeAdminCollection(liveName, (docs, metadata) => {
        if (metadata?.fromCache) return;
        setLive(docs);
        setLiveError(null);
        if (isServerDelivery(metadata)) setLiveRead(readStamp());
      }, setLiveError),
      subscribeAdminCollection(draftsName, (docs, metadata) => {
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
  }, [liveName, draftsName]);

  return {
    live,
    drafts,
    liveError,
    draftsError,
    error: liveError ?? draftsError ?? null,
    // Both server snapshots have arrived. An editor fills its form only then,
    // so it never opens on one revision and saves it over the other.
    ready: live !== null && drafts !== null,
    lastServerRead: combinedServerRead([[liveRead, liveError], [draftsRead, draftsError]]),
  };
}

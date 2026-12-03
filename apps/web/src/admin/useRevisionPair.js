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
 * oldest last server read among stale listeners, or the latest read when
 * none is stale. A listener is stale from its own failure until its own next
 * server delivery: a cached delivery, or another listener's, does not make
 * it current. A listener that never failed sends every change, so it is
 * current. Undefined until a listener has come from the server.
 *
 * @param {Array<[number | undefined, boolean]>} listeners [last server read, stale] per listener
 */
export function combinedServerRead(listeners) {
  const failed = listeners.filter(([, stale]) => stale).map(([read]) => read ?? 0);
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
  const [liveStale, setLiveStale] = useState(false);
  const [draftsStale, setDraftsStale] = useState(false);

  useEffect(() => {
    const unsubscribers = [
      subscribeAdminCollection(liveName, (docs, metadata) => {
        if (metadata?.fromCache) return;
        setLive(docs);
        setLiveError(null);
        if (isServerDelivery(metadata)) {
          setLiveRead(readStamp());
          setLiveStale(false);
        }
      }, (error) => { setLiveError(error); setLiveStale(true); }),
      subscribeAdminCollection(draftsName, (docs, metadata) => {
        if (metadata?.fromCache) return;
        setDrafts(docs);
        setDraftsError(null);
        if (isServerDelivery(metadata)) {
          setDraftsRead(readStamp());
          setDraftsStale(false);
        }
      }, (error) => { setDraftsError(error); setDraftsStale(true); }),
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
    lastServerRead: combinedServerRead([[liveRead, liveStale], [draftsRead, draftsStale]]),
    // True while either listener is stale: failed, and not yet back from the
    // server (a cached delivery does not count).
    stale: liveStale || draftsStale,
  };
}

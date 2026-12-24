// The public live-updates feed (issue #28).
// One listener per mount, account and audience list; `loading` covers only
// the brief window before the first snapshot arrives — a listener error
// leaves `updates` at its last-known value rather than blanking the card
// (fail soft).
//
// The audience list (issue #200) comes from the reader's own account, the
// same document firestore.rules read. The listener and the rows it holds
// are keyed by the signed-in uid AND that list. When either changes
// (sign-in, sign-out, a direct switch to another account, an approval) the
// hook listens again and drops the rows it held, so rows read for one
// account are never shown to the next.
//
// The profile only widens the list when it is the signed-in account's own
// document (profile.id is the users/{uid} doc id). On a direct account
// switch the profile context still holds the previous account's document
// until its own listener reports; until then the new account asks for
// `everyone` only. A wider list than the rules allow would fail the query,
// not leak a row, but it would also leave the card empty for no reason.
import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { readableAudiences } from '../lib/liveUpdateAudiences.js';

/**
 * @returns {{ updates: Array<object>, loading: boolean, failed: boolean }} `failed`: there are
 *   no rows to show because the server has not answered
 */
export function useLiveUpdates() {
  const { user, isAdmin } = useAuth();
  const { profile } = useProfile();
  const uid = user?.uid ?? null;
  const ownProfile = uid !== null && profile?.id === uid ? profile : null;
  const audiences = readableAudiences({ signedIn: uid !== null, profile: ownProfile, isAdmin: uid !== null && isAdmin });
  const audienceKey = audiences.join(',');
  const key = `${uid ?? ''}|${audienceKey}`;
  // The rows are kept with the key they were read for, so rows from an
  // earlier account or list are never shown under a later one.
  const [snapshot, setSnapshot] = useState({ key: null, docs: [], failed: false });

  // The listener's code and the feed's load with the first subscription,
  // outside the initial chunk (#1870). The feed's code is loaded before the
  // listener starts, so no row can arrive that the card cannot draw. Until
  // the listener reports, the card shows no feed.
  useEffect(() => {
    let live = true;
    let unsubscribe = () => {};
    const start = () => Promise.all([
      import('../lib/liveUpdatesSource.js'),
      import('../components/LiveUpdatesFeed.jsx'),
    ]).then(([{ subscribeLiveUpdates }]) => {
      if (live) unsubscribe = subscribeLiveUpdates(audienceKey.split(','), (docs, failed = false) => setSnapshot({ key, docs, failed }));
    }, (error) => {
      // With no signal the page goes without the feed, which starts when the
      // signal is back (#2433). Any other failure stays unhandled on purpose:
      // AsyncChunkRecovery loads the current build.
      if (navigator.onLine !== false) throw error;
      if (!live) return;
      setSnapshot({ key, docs: [], failed: true });
      globalThis.addEventListener('online', start, { once: true });
    });
    start();
    return () => {
      live = false;
      globalThis.removeEventListener('online', start);
      unsubscribe();
    };
  }, [key, audienceKey]);

  const current = snapshot.key === key;
  return { updates: current ? snapshot.docs : [], loading: !current, failed: current && snapshot.failed };
}

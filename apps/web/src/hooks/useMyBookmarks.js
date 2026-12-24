// The signed-in user's bookmarked session ids (issue #16). One
// listener per mount, shared by anything that needs to know "is this
// session bookmarked" — SessionCard's bookmark pill and the "my schedule"
// filter both use this instead of each owning a subscription.
import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { useKeptSchedule } from './useKeptSchedule.js';
import { keepSchedule } from '../lib/keptSchedule.js';
import { subscribeMyBookmarks } from '../lib/bookmarksSource.js';

/**
 * @returns {{ bookmarkedIds: Set<string>, loading: boolean, unread: boolean, unanswered: boolean }}
 *   `loading` is true only for the brief window before the first snapshot
 *   (or immediately-resolved empty set for a signed-out user) arrives —
 *   callers that gate a whole view on this should treat `loading` the same
 *   way ContentContext's `loading` is documented: rare, but real for this
 *   listener's first tick. `unanswered`: still loading, and the server cannot
 *   be reached for now.
 */
export function useMyBookmarks() {
  const { user } = useAuth();
  const [bookmarkedIds, setBookmarkedIds] = useState(new Set());
  const [loading, setLoading] = useState(Boolean(user));
  // The read failed before any answer, so an empty set says nothing.
  const [unread, setUnread] = useState(false);
  const [unanswered, setUnanswered] = useState(false);
  // The server's last answer: { uid, ids, at }.
  const [confirmed, setConfirmed] = useState(null);
  const { attendeeAccess, profileReady } = useProfile();
  const keep = useKeptSchedule()?.keep;

  /* eslint-disable react-hooks/exhaustive-deps -- re-subscribe only on a
   * real identity change (uid), not every AuthProvider re-render that hands
   * back a new `user` object reference for the same account. */
  useEffect(() => {
    // Drop the previous account's ids before the next snapshot arrives.
    // A callback after unsubscribe is ignored, so that account cannot
    // write its ids back. A listener error for the current account still
    // leaves this account's last-known set and only clears loading.
    let current = true;
    let answered = false;
    setUnread(false);
    setUnanswered(false);
    setBookmarkedIds(new Set());
    setLoading(Boolean(user));
    const unsubscribe = subscribeMyBookmarks(
      user?.uid,
      (ids, fromServer) => {
        if (!current) return;
        answered = true;
        setUnread(false);
        setBookmarkedIds(ids);
        if (fromServer) setConfirmed({ uid: user.uid, ids, at: Date.now() });
        setLoading(false);
      },
      () => {
        if (!current) return;
        setUnread(!answered);
        setLoading(false);
      },
      () => { if (current) setUnanswered(true); },
    );
    return () => {
      current = false;
      unsubscribe();
    };
  }, [user?.uid]);
  /* eslint-enable react-hooks/exhaustive-deps */

  // Where the reader said yes, this device keeps each answer of the server
  // for My schedule with no signal, and only while the account has access.
  useEffect(() => {
    if (keep && user?.uid && profileReady && attendeeAccess && confirmed?.uid === user.uid) keepSchedule(user.uid, confirmed.ids, confirmed.at);
  }, [keep, user?.uid, profileReady, attendeeAccess, confirmed]);

  return { bookmarkedIds, loading, unread, unanswered: loading && unanswered };
}

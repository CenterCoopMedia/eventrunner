// ProfileProvider — the signed-in user's own account document
// (issue #17). Sits inside AuthProvider: it subscribes to users/{uid} for the
// signed-in user and holds nothing at all when signed out.
//
// What it exposes and why:
//   profile          the users/{uid} doc, or null when signed out / not
//                    seeded yet.
//   status           'signed-out' | 'pending-account' | 'ready'.
//                    'pending-account' is the gap between first sign-in and
//                    the auth trigger seeding the document — a normal state
//                    of a few seconds, not an error.
//   attendeeAccess   hasAttendeeAccess() from packages/shared, the SAME
//                    predicate the server uses. UI convenience only: the
//                    Firestore rules are the authorization boundary, and
//                    this flag only decides which directory query the client
//                    asks for (a wrong guess fails the query, it does not
//                    leak a profile).
//   profileConfirmed  whether the server confirmed `profile`, rather than
//                    the local cache.
//   profileReady     this uid has received an existing profile from the
//                    server. Keeps its own schedule readable offline;
//                    resets on identity change or a missing profile.
//   profileFailed    the last read of this uid's profile failed, and a new
//                    one is due. What does not need the account must not
//                    wait for it.
//   needsProfileSetup  true once the account exists but has no display name
//                    or visibility choice yet — what routes the first
//                    sign-in into the profile flow.
//   saveProfile      writes the self-editable fields only.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { hasAttendeeAccess } from 'shared/registration';
import { useAuth } from './AuthContext.jsx';
import { dropKeptSchedule } from '../lib/keptSchedule.js';

// The account document is read only after Firebase reports a signed-in user,
// which is after first paint, so its source loads with that read.
const loadProfileSource = () => import('../lib/profileSource.js');

const ProfileContext = createContext(null);

const EMPTY_ACCOUNT = Object.freeze({ uid: null, profile: null, seeded: false, confirmed: false, ready: false, failed: false, complete: false });

export function ProfileProvider({ children }) {
  const { user, isAdmin, adminStatus, accountLinks, dropLinkedSpeaker } = useAuth();
  const uid = user?.uid ?? null;
  // The account document, kept WITH the uid it was read for. `profile` and
  // every verdict below are derived from it in render, so an account switch
  // hides the previous account's document in the very render that brings
  // the new uid, before the effect below has run (issue #788). A
  // document for any other uid reads as "not seeded yet".
  const [account, setAccount] = useState(EMPTY_ACCOUNT);

  useEffect(() => {
    setAccount(EMPTY_ACCOUNT);
    if (!uid) return undefined;
    let current = true;
    let unsubscribe = () => {};
    import('../lib/ownAccount.js').then(({ watchOwnAccount }) => {
      // A callback that lands after this subscription ended must not
      // overwrite the next account's document.
      if (current) unsubscribe = watchOwnAccount(uid, (update) => { if (current) setAccount(update); });
    });
    // A failed import stays unhandled on purpose: AsyncChunkRecovery reloads
    // onto the current build once and then shows its reload control.
    return () => {
      current = false;
      unsubscribe();
    };
  }, [uid]);

  const own = uid && account.uid === uid ? account : EMPTY_ACCOUNT;
  const profile = own.profile;
  const seeded = own.seeded;
  const profileConfirmed = own.confirmed;
  const profileReady = own.ready;
  const profileFailed = own.failed;
  // No document yet, and the read failed or the browser answered it from its
  // empty cache because the server cannot be reached (#2504).
  const profileUnanswered = own.uid !== null && !own.seeded && !own.confirmed;
  const profileComplete = own.complete;

  // Runs again when the sign-in answer lands after the document.
  const linkSuperseded = Boolean(profile?.speakerId && accountLinks?.speakerId);
  useEffect(() => { if (linkSuperseded) dropLinkedSpeaker(); }, [linkSuperseded, dropLinkedSpeaker]);

  const saveProfile = useCallback(
    (fields, options) => {
      if (!uid) {
        return Promise.reject(new Error('Sign in before saving a profile.'));
      }
      return loadProfileSource().then(({ saveOwnProfile }) => saveOwnProfile(uid, fields, options));
    },
    [uid],
  );

  const value = useMemo(() => {
    const status = !uid ? 'signed-out' : seeded ? 'ready' : 'pending-account';
    return {
      uid,
      profile,
      status,
      // isAdmin comes from AuthContext's rules probe, so an admin who is not
      // an attendee still sees the directory the rules already let them read.
      attendeeAccess: hasAttendeeAccess(
        profile ? { ...profile, role: isAdmin ? 'admin' : profile.role } : null,
      ) || (Boolean(uid) && isAdmin),
      needsProfileSetup: status === 'ready' && !profileComplete,
      // Whether the server confirmed `profile` (not a local cache answer).
      // The private attendee feed opens only on a confirmed grant.
      profileConfirmed,
      profileReady,
      profileFailed,
      profileUnanswered,
      saveProfile,
    };
  }, [uid, profile, seeded, profileConfirmed, profileReady, profileFailed, profileUnanswered, profileComplete, isAdmin, saveProfile]);

  // The server says that there is no account document, or no access: this
  // device keeps no schedule for the account, whatever page is open.
  const accessEnded = (profileConfirmed && !profile) || (profileReady && adminStatus !== 'unknown' && !value.attendeeAccess);
  useEffect(() => { if (accessEnded) dropKeptSchedule(); }, [accessEnded]);

  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}

export function useProfile() {
  const ctx = useContext(ProfileContext);
  if (!ctx) {
    throw new Error('useProfile must be used inside <ProfileProvider>.');
  }
  return ctx;
}

export default ProfileContext;

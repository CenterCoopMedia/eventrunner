// Attendee profile + directory Firestore access (issue #17).
//
// The one seam between the profile UI and Firebase: ProfileProvider and the
// directory pages import this module, tests mock it, and no page holds a
// Firestore type.
//
// Two collections, two very different rules (firestore.rules):
//   • users/{uid}      — the account. Self-read and a self-update limited to
//                        the profile field allowlist; speakerId and
//                        registrationStatus are server-owned and denied here,
//                        which is why saveOwnProfile filters its payload
//                        instead of passing whatever a caller hands it.
//                        Custom badges may only be removed directly; an
//                        added or changed label goes through the
//                        saveOwnCustomBadges function (ADR 0011).
//   • users_public/{uid} — the trigger-maintained projection, the only doc a
//                        client may read about somebody else.
//
// The directory query's visibility filter is load-bearing, not a nicety: a
// Firestore list succeeds only if every returned document satisfies a read
// rule, so asking for documents the requester may not read fails the whole
// query rather than dropping rows. `includeAttendeesOnly` therefore mirrors
// the requester's own access — the rules, not this filter, are the boundary.
import { SELF_EDITABLE_PROFILE_FIELDS, validateProfileBounds } from 'shared/profile';
import { loadFirebase, subscribeToFirebase } from './firebaseLoader.js';
import {
  afterServerConfirms,
  SERVER_CONFIRMATION,
  subscribeWithRetry,
} from './retrySubscription.js';
import { subscribeWithFallback } from './fallbackSubscription.js';
import { IS_DEMO } from './demoMode.js';
import { demoAttendees } from './demoCommunity.js';

const USERS = 'users';
const USERS_PUBLIC = 'users_public';

/**
 * Subscribe to the signed-in user's own account document.
 *
 * onNext(null) means "no account document yet" — the auth trigger seeds it
 * moments after first sign-in, so the profile flow shows a waiting state
 * rather than an error. A listener error fails soft the same way and
 * re-attaches after a delay (subscribeWithRetry).
 *
 * `onConfirmed` (optional) is told, after each snapshot, whether the server
 * confirmed it (true) or it came from the local cache (false). With it the
 * listener asks for metadata changes, so a cached answer the server merely
 * confirms is reported. The private attendee feed (issue #788) opens only
 * on a server-confirmed grant.
 *
 * @param {string} uid
 * @param {(profile: object | null) => void} onNext
 * @param {(confirmed: boolean) => void} [onConfirmed]
 * @param {() => void} [onFailed] a read failed; a retry follows
 * @returns {() => void} unsubscribe
 */
export function subscribeOwnProfile(uid, onNext, onConfirmed, onFailed) {
  const failed = (error) => {
    console.warn('own profile subscription failed; retrying.', error);
    onFailed?.();
  };
  return subscribeToFirebase(({ db, doc, onSnapshot }) => {
    const ref = doc(db, USERS, uid);
    const next = (snapshot) => {
      onNext(snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null);
      onConfirmed?.(snapshot.metadata?.fromCache === false);
    };
    return subscribeWithRetry(
      (onError) =>
        onConfirmed
          ? onSnapshot(ref, { includeMetadataChanges: true }, next, onError)
          : onSnapshot(ref, next, onError),
      failed,
    );
  }, failed);
}

/**
 * Prepare the account owner's editable profile fields.
 *
 * Only SELF_EDITABLE_PROFILE_FIELDS are sent: the rules reject a write that
 * touches anything else, so filtering here turns a caller mistake into a
 * dropped field instead of a rejected save.
 *
 * @param {object} fields
 * @returns {object}
 */
export function ownProfileFields(fields) {
  const payload = {};
  for (const key of SELF_EDITABLE_PROFILE_FIELDS) {
    if (key === 'updatedAt') continue;
    if (fields != null && Object.prototype.hasOwnProperty.call(fields, key)) {
      payload[key] = fields[key];
    }
  }
  validateProfileBounds(payload);
  return payload;
}

/**
 * Save the account owner's editable profile fields.
 *
 * `customBadges`, when present, is compared with `previousCustomBadges`
 * (what the form last saw stored). A removal or reorder is written directly
 * with the other fields, which the rules allow with the feature on or off.
 * Anything else goes to the server first, with `profileVisibility` when the
 * payload carries it, so the two commit together; a refusal throws
 * CustomBadgeSaveError and writes nothing.
 *
 * @param {string} uid
 * @param {object} fields
 * @param {{ user?: import('firebase/auth').User, previousCustomBadges?: string[] }} [options]
 */
export function saveOwnProfile(uid, fields, { user, previousCustomBadges } = {}) {
  // Bounds are checked before anything is sent, and throw synchronously.
  const payload = ownProfileFields(fields);
  return sendOwnProfile(uid, payload, user, previousCustomBadges);
}

async function sendOwnProfile(uid, payload, user, previousCustomBadges) {
  if (Object.hasOwn(payload, 'customBadges')) {
    // Loaded only for a save that carries custom badges, so the profile
    // seam every page loads stays small.
    const [{ reviewCustomBadgeChange }, { saveOwnCustomBadges }] = await Promise.all([
      import('shared/customBadgeSave'),
      import('./customBadgeSaveSource.js'),
    ]);
    const review = Array.isArray(previousCustomBadges)
      ? reviewCustomBadgeChange({ stored: previousCustomBadges, requested: payload.customBadges })
      : null;
    if (review?.removalOnly) {
      payload.customBadges = review.customBadges;
    } else {
      await saveOwnCustomBadges(user, payload.customBadges, { profileVisibility: payload.profileVisibility });
      delete payload.customBadges;
      delete payload.profileVisibility;
    }
  }
  if (Object.keys(payload).length === 0) return;
  const { db, serverTimestamp, updateDoc, doc } = await loadFirebase();
  payload.updatedAt = serverTimestamp();
  await updateDoc(doc(db, USERS, uid), payload);
}

/**
 * After a save whose answer was lost (#1525), read the account document
 * from the server and say whether it holds what was sent.
 *
 * A read that finds the sent values confirms the save. A read that does not
 * proves nothing: the lost request can still be running on the server and
 * commit after this read, so the answer stays unknown.
 *
 * @param {string} uid
 * @param {object} fields the fields the save sent (updatedAt is ignored)
 * @returns {Promise<'stored'|'unknown'>}
 */
export async function confirmOwnProfileSave(uid, fields) {
  let stored;
  try {
    const { db, doc, getDocFromServer } = await loadFirebase();
    const snapshot = await getDocFromServer(doc(db, USERS, uid));
    stored = snapshot.exists() ? snapshot.data() : {};
  } catch {
    return 'unknown';
  }
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  return Object.entries(fields)
    .every(([key, value]) => key === 'updatedAt' || same(stored[key], value)) ? 'stored' : 'unknown';
}

/**
 * Subscribe to the attendee directory.
 *
 * @param {{ includeAttendeesOnly: boolean }} options
 * @param {(profiles: Array<object> | null, refused: boolean) => void} onNext
 *   null clears the refused full snapshot while waiting for the public
 *   directory. `refused`: these are the public profiles in place of it.
 * @param {(error: unknown) => void} [onFail] called on every listener error,
 *   so the page can show "the directory is unavailable" instead of an empty
 *   directory that looks like nobody signed up.
 * @returns {() => void} unsubscribe
 */
export function subscribeDirectory({ includeAttendeesOnly }, onNext, onFail) {
  if (IS_DEMO) {
    onNext(demoAttendees);
    return () => {};
  }
  return subscribeToFirebase(({ db, collection, limit, onSnapshot, query, where }) => {
    const fullDirectory = (...constraints) => query(
      collection(db, USERS_PUBLIC),
      where('profileVisibility', 'in', ['public', 'attendees_only']),
      ...constraints,
    );
    const publicDirectory = query(collection(db, USERS_PUBLIC), where('profileVisibility', '==', 'public'));
    const emit = (refused) => ({ docs, metadata }) => {
      if (docs.length === 0 && metadata?.fromCache) return;
      onNext(docs.map((d) => ({ id: d.id, ...d.data() })), refused);
    };

    function attach(target, onSnapshotNext, onSnapshotError) {
      let active = true;
      const next = (snapshot) => {
        if (active) onSnapshotNext(snapshot);
      };
      const fail = (error) => {
        if (!active) return;
        active = false;
        onSnapshotError(error);
      };
      const detach = onSnapshot(target, SERVER_CONFIRMATION, next, fail);
      return () => {
        active = false;
        detach();
      };
    }

    // The full directory waits for the server (afterServerConfirms).
    const listen = (target, onRows, onRefused = null) => subscribeWithRetry(
      (onError) => attach(target, onRefused ? afterServerConfirms(onRows) : onRows, onError),
      (error) => {
        if (onRefused && error?.code === 'permission-denied') {
          onNext(null, true);
          onRefused();
          return;
        }
        console.warn('attendee directory subscription failed; retrying.', error);
        onFail?.(error);
      },
    );
    if (!includeAttendeesOnly) return listen(publicDirectory, emit(false));
    // After a ticket resource policy is published, an approved attendee whose
    // grant lacks `directory` may read only public profiles (issue 1004). The
    // grant is server-private, so a refused full directory shows the public
    // profiles until the full query is allowed again.
    return subscribeWithFallback({
      wide: (onRefused) => listen(fullDirectory(), emit(false), onRefused),
      narrow: () => listen(publicDirectory, emit(true)),
      probe: (onAllowed, onError) => attach(fullDirectory(limit(1)), onAllowed, onError),
    });
  }, onFail);
}

/**
 * Read one public profile. Resolves null both for a profile that does not
 * exist and for one the rules refuse — the page must not distinguish them,
 * or it becomes an oracle for "this person has a private profile". Other
 * failures reject so a recheck can keep the last server-confirmed profile.
 *
 * @param {string} uid
 * @returns {Promise<object | null>}
 */
export async function fetchPublicProfile(uid) {
  if (IS_DEMO) return demoAttendees.find((profile) => profile.id === uid) ?? null;
  try {
    // From the server only: a profile cached for an earlier account in this
    // tab must not reach a reader the rules refuse (issue 1004).
    const { db, doc, getDocFromServer } = await loadFirebase();
    const snapshot = await getDocFromServer(doc(db, USERS_PUBLIC, uid));
    return snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null;
  } catch (error) {
    if (error?.code === 'permission-denied' || error?.code === 'unauthenticated') return null;
    console.warn('public profile read failed.', error);
    throw error;
  }
}

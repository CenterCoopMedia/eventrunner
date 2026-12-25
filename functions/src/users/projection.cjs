'use strict';

/**
 * users → users_public projection (issue #17).
 *
 * `syncUserPublic` is a Firestore onWrite trigger over `users/{uid}`. It
 * maintains `users_public/{uid}`, the only attendee document any client
 * may read about somebody else — the read rules in firestore.rules branch
 * on its `profileVisibility`, and everything not on
 * PUBLIC_PROFILE_FIELDS (email, registrationStatus, approvalSource, role)
 * stays behind the server-only `users` doc. `refreshUserPublicBadges`
 * re-runs that projection for every account when config/badges changes, so
 * removed badges do not stay readable until each user edits their profile.
 * `refreshUserPublicFeatures` does the same for the two config/features
 * switches this projection reads.
 *
 * One direction only: nothing ever writes `users` from `users_public`, so
 * there is no cycle (§4.3 applies the same rule to speakers).
 *
 * Badge-set intersection (§4.5): rules cannot check list membership
 * against config/badges, so this trigger is where an unconfigured or
 * over-cap badge id stops being public — `users_public.badges` is
 * rewritten to the intersection with the configured set rather than
 * copied.
 *
 * Only an account with attendee access can be listed. Anyone can sign in with
 * Google, so the card of a pending or revoked account is forced to `private`
 * whatever the account chose. The card still exists because it names the
 * photo that photo cleanup compares against. Approval restores the chosen
 * visibility, because the approval write fires this trigger.
 *
 * `public` is projected as `attendees_only` while
 * config/features.publicAttendeeProfiles is off, so turning the feature off
 * closes the profiles people published while it was on. Their own choice stays
 * in `users` and returns with the feature.
 *
 * Idempotent and self-limiting: a write that leaves the projection
 * byte-identical (a `lastSeenAt` touch) writes nothing, so trigger retries
 * and unrelated account churn do not amplify into writes.
 *
 * A replaced profile photo is deleted only after that write. The directory
 * reads `users_public.photoPath`, so deleting the previous object any
 * sooner leaves a broken image. The delete is limited to
 * `profile-photos/{uid}/`: a stored path outside that prefix is not this
 * account's object.
 */

const { buildPublicProfile } = require('shared/publicProfile');
const { hasAttendeeAccess } = require('shared/registration');

const USERS = 'users';
const USERS_PUBLIC = 'users_public';
const BADGES_CONFIG = 'badges';
const FEATURES_CONFIG = 'features';
/** Private removal decisions (ADR 0011, admin/customBadges.cjs). */
const CUSTOM_BADGE_BLOCKS = 'custom_badge_blocks';
const REFRESH_CONCURRENCY = 25;

/**
 * The previous public photo, when this account owns it and the new
 * projection no longer names it. Anything else is left alone: another
 * account's object, a path with `..`, or the photo the directory still shows.
 *
 * @param {string} uid
 * @param {*} previous
 * @param {*} next
 * @returns {string|null}
 */
function replacedOwnPhoto(uid, previous, next) {
  if (typeof uid !== 'string' || uid.length === 0 || uid.includes('/')) return null;
  if (typeof previous !== 'string' || previous === next) return null;
  const prefix = `profile-photos/${uid}/`;
  if (!previous.startsWith(prefix) || previous.includes('..')) return null;
  return previous;
}

/** Shallow-equal over the projection payload (values are scalars, string
 * arrays, and a flat socialHandles map). */
function sameProjection(a, b) {
  if (!a || !b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    const left = a[key];
    const right = b[key];
    if (Array.isArray(left) || Array.isArray(right)) {
      if (!Array.isArray(left) || !Array.isArray(right)) return false;
      if (left.length !== right.length) return false;
      if (left.some((v, i) => v !== right[i])) return false;
      continue;
    }
    if (left && right && typeof left === 'object' && typeof right === 'object') {
      if (!sameProjection(left, right)) return false;
      continue;
    }
    if (left !== right) return false;
  }
  return true;
}

/**
 * Core of the trigger, driven directly by tests with a fake db.
 *
 * The event payload is NOT the input. Trigger deliveries are unordered and
 * may be retried, so projecting the `after` snapshot an event carries can
 * republish a stale state — a public→private edit whose older (public)
 * delivery lands last would put the profile back on the open web and leave
 * it there. Every run therefore re-reads `users/{uid}` inside a
 * transaction and projects whatever is current, with the projection write
 * in the same transaction: the event is a wake-up, not data. Out-of-order
 * and duplicate deliveries then converge on the same document, and the
 * last writer is by definition the one that read the newest source.
 *
 * @param {{ db: object, getBadgesConfig?: (tx: object) => Promise<object|null>,
 *           failClosedOnConfigError?: boolean,
 *           deleteReplacedPhoto?: (path: string) => Promise<void>,
 *           now?: () => Date, log?: { error: Function } }} deps
 * @returns {(change: { uid: string }) =>
 *   Promise<{ action: 'deleted'|'written'|'unchanged' }>}
 */
function createSyncUserPublic({
  db,
  getBadgesConfig,
  getFeaturesConfig,
  failClosedOnConfigError = true,
  deleteReplacedPhoto,
  now = () => new Date(),
  log = console,
}) {
  const badgesRef = db.collection('config').doc(BADGES_CONFIG);
  const featuresRef = db.collection('config').doc(FEATURES_CONFIG);
  const readBadgesConfig = getBadgesConfig ?? (async (tx) => {
    const snap = await tx.get(badgesRef);
    return snap.exists ? snap.data() : null;
  });
  const readFeaturesConfig = getFeaturesConfig ?? (async (tx) => {
    const snap = await tx.get(featuresRef);
    return snap.exists ? snap.data() : null;
  });

  return async function syncUserPublic({ uid }) {
    if (typeof uid !== 'string' || uid.length === 0) {
      log.error('syncUserPublic called without a uid');
      return { action: 'unchanged' };
    }

    const userRef = db.collection(USERS).doc(uid);
    const publicRef = db.collection(USERS_PUBLIC).doc(uid);

    const result = await db.runTransaction(async (tx) => {
      let badgesConfig = null;
      let featuresConfig = null;
      let badgesUnread = false;
      // Read both documents in the projection transaction. Config trigger
      // deliveries can arrive out of order, so an event snapshot or cached
      // config could let an older delivery restore a removed badge. Each has
      // its own guard: a badge failure must not hide a public profile.
      try {
        badgesConfig = await readBadgesConfig(tx);
      } catch (err) {
        if (!failClosedOnConfigError) throw err;
        // An unreadable config must not publish an unvalidated badge set, and
        // must not stop the rest of the profile from being projected.
        badgesUnread = true;
        log.error('syncUserPublic: badge settings unavailable; projecting no badges, no custom badges', err);
      }
      try {
        featuresConfig = await readFeaturesConfig(tx);
      } catch (err) {
        if (!failClosedOnConfigError) throw err;
        log.error('syncUserPublic: feature settings unavailable; projecting no custom badges and no public profile', err);
      }
      const [userSnap, publicSnap] = await Promise.all([tx.get(userRef), tx.get(publicRef)]);
      // The account's removal decisions, read in the same transaction so a
      // removed label cannot publish. Unreadable decisions publish no
      // custom badges (ADR 0011 section 5).
      let removedCustomBadges = null;
      try {
        const blocksSnap = await tx.get(db.collection(CUSTOM_BADGE_BLOCKS).doc(uid));
        const labels = blocksSnap.exists ? blocksSnap.data()?.labels : null;
        removedCustomBadges = Array.isArray(labels) ? labels.filter((label) => typeof label === 'string') : [];
      } catch (err) {
        if (!failClosedOnConfigError) throw err;
        log.error('syncUserPublic: custom badge decisions unavailable; projecting no custom badges', err);
      }

      // The account is gone: its public projection must go with it. A
      // delete of an already-absent doc is a no-op in Firestore, so this
      // needs no existence check. The account sweep removes the photo
      // objects; this trigger does not, because the user document is
      // already gone and is no longer the source of the path.
      if (!userSnap.exists) {
        tx.delete(publicRef);
        return { action: 'deleted' };
      }

      const previousPhoto = publicSnap.exists ? publicSnap.data()?.photoPath : null;
      // Without the block list no custom badge can be checked (ADR 0011, decision 5).
      const badgeFeatures = badgesUnread ? null : featuresConfig;
      const payload = buildPublicProfile(userSnap.data(), badgesConfig, badgeFeatures, uid, { removedCustomBadges });
      if (!hasAttendeeAccess(userSnap.data())) payload.profileVisibility = 'private';
      else if (payload.profileVisibility === 'public' && featuresConfig?.publicAttendeeProfiles !== true) payload.profileVisibility = 'attendees_only';
      if (publicSnap.exists && sameProjection(stripStamps(publicSnap.data()), payload)) {
        return { action: 'unchanged' };
      }
      tx.set(publicRef, { ...payload, uid, updatedAt: now() });
      return {
        action: 'written',
        replacedPhoto: replacedOwnPhoto(uid, previousPhoto, payload.photoPath),
      };
    });

    // After the public document names the new path. A failed delete leaves
    // the old object in place, which keeps the directory working on a retry
    // that finds the projection already current and therefore deletes nothing.
    if (result.replacedPhoto && typeof deleteReplacedPhoto === 'function') {
      try {
        await deleteReplacedPhoto(result.replacedPhoto);
      } catch (err) {
        log.error('syncUserPublic: replaced photo delete failed', err);
      }
    }
    return { action: result.action };
  };
}

/**
 * Re-run the current projection for every account after config/badges
 * changes. listDocuments returns references only; each bounded group then
 * reads the account, public projection, and CURRENT badge config through
 * createSyncUserPublic's transaction. A failed group rejects the trigger,
 * whose retry is safe because unchanged projections do not write.
 *
 * @param {{ db: object, syncUserPublic?: (change: { uid: string }) => Promise<object>,
 *           concurrency?: number, log?: { error: Function } }} deps
 * @returns {() => Promise<{ scanned: number }>}
 */
function createRefreshUserPublicBadges({
  db,
  syncUserPublic = createSyncUserPublic({ db, failClosedOnConfigError: false }),
  concurrency = REFRESH_CONCURRENCY,
  log = console,
}) {
  return async function refreshUserPublicBadges() {
    const refs = await db.collection(USERS).listDocuments();
    const failures = [];
    for (let start = 0; start < refs.length; start += concurrency) {
      const group = refs.slice(start, start + concurrency);
      const results = await Promise.allSettled(
        group.map((ref) => syncUserPublic({ uid: ref.id })),
      );
      for (const result of results) {
        if (result.status === 'rejected') failures.push(result.reason);
      }
    }
    if (failures.length > 0) {
      log.error(`refreshUserPublicBadges: ${failures.length} projection(s) failed`);
      throw new Error(`Could not refresh ${failures.length} public profile projection(s).`, {
        cause: failures[0],
      });
    }
    return { scanned: refs.length };
  };
}

/** The config/features switches this projection reads (`customBadges` through buildPublicProfile). */
const PROJECTED_FEATURES = Object.freeze(['customBadges', 'publicAttendeeProfiles']);
const projectedFeaturesChanged = (before, after) => PROJECTED_FEATURES
  .some((key) => (before?.[key] === true) !== (after?.[key] === true));

/** Drop the fields the projection stamps rather than derives. */
function stripStamps(data) {
  if (!data || typeof data !== 'object') return data;
  const { updatedAt: _updatedAt, uid: _uid, ...rest } = data;
  return rest;
}

/** Deployable exports: syncUserPublic and badge refresh. */
function buildHandlers() {
  const { onDocumentWritten } = require('firebase-functions/v2/firestore');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  return {
    syncUserPublic: onDocumentWritten({
      region,
      retry: true,
      document: 'users/{uid}',
    }, async (event) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getStorage } = require('firebase-admin/storage');
      const db = getDb();
      const handler = createSyncUserPublic({
        db,
        deleteReplacedPhoto: (path) => getStorage().bucket().file(path).delete({ ignoreNotFound: true }),
      });
      // The event's snapshots are deliberately unused — see
      // createSyncUserPublic: the handler re-reads the source document.
      await handler({ uid: event.params.uid });
    }),
    refreshUserPublicBadges: onDocumentWritten({
      region,
      retry: true,
      timeoutSeconds: 540,
      document: 'config/badges',
    }, async () => {
      const { getDb } = require('../core/firestore.cjs');
      const db = getDb();
      await createRefreshUserPublicBadges({ db })();
    }),
    refreshUserPublicFeatures: onDocumentWritten({
      region,
      retry: true,
      timeoutSeconds: 540,
      document: 'config/features',
    }, async (event) => {
      if (!projectedFeaturesChanged(event.data?.before?.data(), event.data?.after?.data())) return;
      const { getDb } = require('../core/firestore.cjs');
      await createRefreshUserPublicBadges({ db: getDb() })();
    }),
  };
}

module.exports = {
  createSyncUserPublic,
  createRefreshUserPublicBadges,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    sameProjection,
    replacedOwnPhoto,
    projectedFeaturesChanged,
    USERS,
    USERS_PUBLIC,
    BADGES_CONFIG,
    REFRESH_CONCURRENCY,
  },
};

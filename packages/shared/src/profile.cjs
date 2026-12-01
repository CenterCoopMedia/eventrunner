'use strict';

/**
 * Attendee profile vocabulary and the users → users_public projection
 * (spec §3.4, §4.1, §4.5).
 *
 * One definition of "which fields does the account owner control" and
 * "which fields are public-safe", shared by three consumers that must not
 * drift:
 *
 *   • firestore.rules — the self-update allowlist is hand-mirrored there
 *     (rules cannot import JavaScript), so SELF_EDITABLE_PROFILE_FIELDS is
 *     the list the rules block is kept in sync with.
 *   • functions/src/users/projection.cjs — the syncUserPublic trigger
 *     projects exactly PUBLIC_PROFILE_FIELDS and rewrites `badges` to the
 *     intersection with config/badges (§4.5).
 *   • apps/web — the profile setup form writes only self-editable fields.
 *
 * SERVER-OWNED, never in the self-editable list: `speakerId`,
 * `registrationStatus`, `approvalSource`, `role`, `email`, `createdAt`,
 * and `profileComplete` (derived by the maintainProfileComplete trigger
 * from the fields the owner does control).
 * `speakerId` and `registrationStatus` are written by the invite/approval
 * transactions alone (§3.4, §4.3); the rules deny them to the client, and
 * this module is the reason there is exactly one list to check that
 * against.
 */

const { validateBadgeSelection, validateCustomBadges } = require('./badges.cjs');

// Mirrored in firestore.rules. Bound both SDK writes and server projections.
const PROFILE_TEXT_LIMITS = Object.freeze({
  displayName: 160, pronouns: 80, bio: 2000, organization: 200, jobTitle: 200,
});
const MAX_PHOTO_PATH_LENGTH = 512;
const MAX_SOCIAL_HANDLES = 10;
const MAX_SOCIAL_KEY_LENGTH = 64;
const MAX_SOCIAL_VALUE_LENGTH = 512;

function validSocialEntry(key, value) {
  return key.length > 0 && key.length <= MAX_SOCIAL_KEY_LENGTH
    && typeof value === 'string' && value.length <= MAX_SOCIAL_VALUE_LENGTH;
}

/** Reject oversized edits before sending them; rules remain authoritative. */
function validateProfileBounds(fields) {
  for (const [field, max] of Object.entries(PROFILE_TEXT_LIMITS)) {
    if (Object.hasOwn(fields, field)
      && (typeof fields[field] !== 'string' || fields[field].length > max)) {
      throw new Error(`${field} must be text of at most ${max} characters.`);
    }
  }
  if (fields.photoPath != null
    && (typeof fields.photoPath !== 'string' || fields.photoPath.length > MAX_PHOTO_PATH_LENGTH)) {
    throw new Error('Profile photo path is too long.');
  }
  if (Object.hasOwn(fields, 'socialHandles')) {
    const handles = fields.socialHandles;
    if (!handles || typeof handles !== 'object' || Array.isArray(handles)
      || Object.keys(handles).length > MAX_SOCIAL_HANDLES
      || Object.entries(handles).some(([key, value]) => !validSocialEntry(key, value))) {
      throw new Error('Use at most 10 social handles with labels up to 64 and values up to 512 characters.');
    }
  }
}

/** Profile/directory visibility vocabulary (§4.1, renamed from scheduleVisibility). */
const PROFILE_VISIBILITIES = ['public', 'attendees_only', 'private'];

/**
 * Visibility a freshly created account gets. `attendees_only` — a new
 * account is not published to the open web by a default nobody chose.
 */
const DEFAULT_PROFILE_VISIBILITY = 'attendees_only';

/**
 * Fields the account owner may write to their own `users/{uid}` doc.
 * Mirrored by the `users` update rule in firestore.rules — changing one
 * without the other is the bug this constant exists to make obvious.
 */
const SELF_EDITABLE_PROFILE_FIELDS = Object.freeze([
  'displayName',
  'pronouns',
  'bio',
  'organization',
  'jobTitle',
  'photoPath',
  'socialHandles',
  'badges',
  'customBadges',
  'profileVisibility',
  'updatedAt',
]);

/**
 * Fields the projection copies into `users_public/{uid}`. Deliberately
 * excludes `email`, `registrationStatus`, `approvalSource`, and `role`:
 * `users_public` is readable by other attendees (and anonymously at
 * `public` visibility), so anything not on this list never leaves the
 * server-only document.
 */
const PUBLIC_PROFILE_FIELDS = Object.freeze([
  'displayName',
  'pronouns',
  'bio',
  'organization',
  'jobTitle',
  'photoPath',
  'socialHandles',
  'badges',
  'customBadges',
  'profileVisibility',
  'speakerId',
]);

/** @param {*} v @returns {boolean} */
function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * True when `v` is one of the three visibility values.
 *
 * @param {*} v
 * @returns {boolean}
 */
function isValidProfileVisibility(v) {
  return typeof v === 'string' && PROFILE_VISIBILITIES.includes(v);
}

const DEFAULT_AVATAR_PATHS = new Set([
  'default-avatars/avatar-01.svg',
  'default-avatars/avatar-02.svg',
  'default-avatars/avatar-03.svg',
  'default-avatars/avatar-04.svg',
  'default-avatars/avatar-05.svg',
  'default-avatars/avatar-06.svg',
]);

/**
 * A photoPath the directory may show for this account.
 *
 * An uploaded object must sit under `profile-photos/{uid}/`, one or two
 * segments deep, so a saved path cannot name another attendee's object.
 * The six bundled defaults are not bucket objects. Anything else,
 * including `..`, is not published. firestore.rules validPhotoPath mirrors
 * this check on the client write.
 *
 * @param {string} uid
 * @param {*} path
 * @returns {boolean}
 */
function isPublishablePhotoPath(uid, path) {
  if (typeof path !== 'string' || path.length > MAX_PHOTO_PATH_LENGTH || typeof uid !== 'string' || uid.length === 0 || uid.includes('/')) {
    return false;
  }
  if (DEFAULT_AVATAR_PATHS.has(path)) return true;
  const parts = path.split('/');
  if (parts.length < 3 || parts.length > 4) return false;
  if (parts[0] !== 'profile-photos' || parts[1] !== uid) return false;
  if (parts[2].length === 0 || parts[2] === '..') return false;
  if (parts.length === 4 && (parts[3].length === 0 || parts[3] === '..')) return false;
  return true;
}

/**
 * A profile is "complete" once it carries the two fields every directory
 * card and profile page renders — a display name and a chosen visibility.
 * Everything else is optional by design: an attendee who wants to be
 * listed with a name and nothing else is a supported outcome, not an
 * incomplete one.
 *
 * @param {object | null | undefined} user - a users/{uid} document
 * @returns {boolean}
 */
function isProfileComplete(user) {
  if (!user || typeof user !== 'object') return false;
  return isNonEmptyString(user.displayName) && isValidProfileVisibility(user.profileVisibility);
}

/**
 * Project a `users/{uid}` document down to its public-safe fields
 * (§4.1, §4.5).
 *
 * Total — never throws, whatever the stored doc looks like:
 *   • only PUBLIC_PROFILE_FIELDS are copied; unknown keys are dropped, so
 *     a field added to `users` is private until it is added here;
 *   • `badges` is rewritten to the intersection with the configured badge
 *     set (§4.5 — rules cannot check list membership, so this trigger is
 *     where an unconfigured badge id stops being public);
 *   • `profileVisibility` falls back to the default when missing or
 *     invalid, because the read rules branch on it: an unreadable value
 *     must fail closed to the non-public default, never to `public`;
 *   • `socialHandles` is copied only when it is a plain object.
 *
 * @param {object | null | undefined} user - the users/{uid} document data
 * @param {object | null | undefined} badgesConfig - the config/badges document
 * @param {object | null | undefined} [features] - the config/features document;
 *   custom badges project only when `features.customBadges` is exactly true
 * @param {string} [uid] - the account id. The document path wins; `user.uid`
 *   is the fallback for callers that hold the account document alone.
 * @param {{ removedCustomBadges?: string[] | null }} [options]
 *   `removedCustomBadges`: the folded labels staff removed from this account
 *   (ADR 0011 section 4). `null` means the decisions could not be read, and
 *   no custom badge is published.
 * @returns {object} the users_public/{uid} payload (no timestamps — the
 *   caller stamps `updatedAt` with a server value)
 */
function buildPublicProfile(user, badgesConfig, features = null, uid = null, { removedCustomBadges = [] } = {}) {
  const source = user && typeof user === 'object' ? user : {};
  const ownerId = typeof uid === 'string' && uid.length > 0
    ? uid
    : (typeof source.uid === 'string' ? source.uid : '');
  const out = {};
  for (const field of PUBLIC_PROFILE_FIELDS) {
    const value = source[field];
    if (value === undefined) continue;
    out[field] = value;
  }

  out.badges = validateBadgeSelection(
    Array.isArray(source.badges) ? source.badges : [],
    badgesConfig,
  ).valid;

  if (!isValidProfileVisibility(out.profileVisibility)) {
    out.profileVisibility = DEFAULT_PROFILE_VISIBILITY;
  }

  // Every text field is coerced to a string, and photoPath to a string or
  // null. The rules type-check these on the self-update path, but the
  // projection is what the directory renders: a map or array that reached
  // the account document another way (a hand-edited doc, a future
  // server-side writer) would otherwise be handed to React as a child and
  // crash the directory for every visitor. Belt and braces, cheap.
  for (const [field, max] of Object.entries(PROFILE_TEXT_LIMITS)) {
    if (typeof out[field] !== 'string') {
      if (out[field] === undefined && field !== 'displayName') continue;
      out[field] = '';
    }
    if (typeof out[field] === 'string') out[field] = out[field].slice(0, max);
  }
  if (typeof out.photoPath !== 'string') {
    if (out.photoPath !== undefined) out.photoPath = null;
  } else if (!isPublishablePhotoPath(ownerId, out.photoPath)) {
    out.photoPath = null;
  }
  // socialHandles is a flat label → handle map; non-string values are
  // dropped rather than published as objects.
  if (out.socialHandles == null || typeof out.socialHandles !== 'object'
    || Array.isArray(out.socialHandles)) {
    out.socialHandles = {};
  } else {
    out.socialHandles = Object.fromEntries(
      Object.entries(out.socialHandles)
        .filter(([key, value]) => validSocialEntry(key, value))
        .slice(0, MAX_SOCIAL_HANDLES),
    );
  }
  out.speakerId = typeof source.speakerId === 'string' && source.speakerId.length <= 128 && source.speakerId ? source.speakerId : null;

  // Free-text custom badges (issue #176, ADR 0011) are re-validated at
  // projection time against the CURRENT policy and the account's removal
  // decisions: a stored label publishes only if it passes both, and one that
  // fails stays on the account, hidden. A field the feature flag does not ask
  // for (features.customBadges off, or the flag document absent or
  // unreadable) is dropped entirely rather than published: fail closed. The
  // same holds when the policy or the decisions could not be read.
  if (features && typeof features === 'object' && features.customBadges === true
    && Array.isArray(removedCustomBadges)) {
    out.customBadges = validateCustomBadges(source.customBadges, {
      blockList: badgesConfig?.customBadgeBlockList,
      removed: removedCustomBadges,
    }).valid;
  } else {
    delete out.customBadges;
  }

  return out;
}

module.exports = {
  PROFILE_TEXT_LIMITS,
  MAX_PHOTO_PATH_LENGTH,
  MAX_SOCIAL_HANDLES,
  MAX_SOCIAL_KEY_LENGTH,
  MAX_SOCIAL_VALUE_LENGTH,
  validateProfileBounds,
  PROFILE_VISIBILITIES,
  DEFAULT_PROFILE_VISIBILITY,
  SELF_EDITABLE_PROFILE_FIELDS,
  PUBLIC_PROFILE_FIELDS,
  isValidProfileVisibility,
  isProfileComplete,
  buildPublicProfile,
  isPublishablePhotoPath,
};

'use strict';

/**
 * The users/{uid} → users_public/{uid} projection (spec §4.1, §4.5). Used
 * by the server projection and export only. Kept apart from profile.cjs so
 * the browser's profile helpers do not load the badge validators.
 */

const { validateBadgeSelection } = require('./badgeSelection.cjs');
const { validateCustomBadges } = require('./badges.cjs');
const {
  PUBLIC_PROFILE_FIELDS,
  PROFILE_TEXT_LIMITS,
  isPublishablePhotoPath,
  validSocialEntry,
  MAX_SOCIAL_HANDLES,
  DEFAULT_PROFILE_VISIBILITY,
  isValidProfileVisibility,
} = require('./profile.cjs');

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

module.exports = { buildPublicProfile };

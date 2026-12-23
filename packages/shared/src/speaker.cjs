'use strict';

/**
 * Canonical speaker vocabulary and the speakers → speakers_public
 * projection (ADR 0001, decision 8).
 *
 * `speakers/{speakerId}` is the single source of truth. There is no
 * `cmsSpeakers`, no `sessionInfo` map, no `_deletedSessions` archive, and
 * no name-based join: `cmsSchedule.speakerIds[]` is a foreign key of
 * document ids, and "which sessions does this speaker have" is the query
 * `cmsSchedule.where('speakerIds','array-contains', speakerId)`.
 *
 * One definition of "what is public about a speaker", shared by the four
 * consumers that must not drift:
 *
 *   • functions/src/speakers/projection.cjs — the onSpeakerWritten trigger
 *     writes exactly buildPublicSpeaker()'s output into speakers_public.
 *   • functions/src/speakers/profile.cjs — the admin CRUD validators.
 *   • scripts/lib/demo-event.cjs — the demo fixture, whose emitted
 *     snapshot must be the same shape the trigger would have produced.
 *   • apps/web — the public speakers page renders the projection.
 *
 * NEVER public: `email`, `uid`, `inviteToken`, `status`, `approvedAt`, and
 * the write stamps. `speakers_public` is anonymously readable, so a field
 * that is not on PUBLIC_SPEAKER_FIELDS never leaves the server-only
 * document — the same rule PUBLIC_PROFILE_FIELDS applies to attendees.
 */

const { generateSpeakerSlug } = require('./slug.cjs');
const { EMAIL_ADDRESS_RE, isEmailAddress } = require('./email.cjs');

/**
 * Pipeline state (§4.3). `draft` is an admin-created record that has not
 * been invited; `invited`/`accepted` belong to the invite pipeline;
 * `approved` is the one state that publishes; `removed` is the soft-delete
 * tombstone deleteSpeaker falls back to when a full unlink cannot fit in
 * one transaction.
 */
const SPEAKER_STATUSES = Object.freeze([
  'draft',
  'invited',
  'accepted',
  'approved',
  'removed',
]);

/**
 * Statuses an admin may set through the CRUD endpoints. `invited` and
 * `accepted` are deliberately excluded: they are meaningful only alongside
 * an `inviteToken`, which only the invite/acceptance transaction may
 * write, so hand-setting them would produce a speaker who looks invited
 * and holds no token.
 */
const ADMIN_SETTABLE_STATUSES = Object.freeze(['draft', 'approved', 'removed']);

/** The one status that publishes a projection. */
const PUBLISHED_SPEAKER_STATUSES = Object.freeze(['approved']);

/**
 * Every status move the code may make (owner decisions, 2026-11-08). Staff
 * may publish a draft with no account. A removed speaker goes back only to
 * draft, where staff choose to publish or invite again. A removed speaker
 * keeps `speakers.uid` (Joe, Dec. 17, 2026, #1815), so a staff "Draft" on one
 * whose account still exists relinks it and stores `accepted` (profile.cjs);
 * that mapping is the only way into `accepted` from `removed`. `invited` and
 * `accepted` are otherwise entered only by the invite and acceptance
 * transactions; a staff "Draft" on a linked speaker stores `accepted`.
 * Keeping the same status is always allowed.
 */
const SPEAKER_TRANSITIONS = Object.freeze({
  draft: Object.freeze(['invited', 'approved', 'removed']),
  invited: Object.freeze(['draft', 'accepted', 'approved', 'removed']),
  accepted: Object.freeze(['approved', 'removed']),
  approved: Object.freeze(['accepted', 'draft', 'removed']),
  removed: Object.freeze(['draft', 'accepted']),
});

/**
 * The signed-in account owns this speaker record: `speakers.uid` names it and
 * the speaker is not removed. A removed speaker keeps `uid` so staff can
 * restore the link, but holds no speaker self-service until then.
 */
function accountOwnsSpeaker(stored, uid) {
  return Boolean(stored)
    && typeof uid === 'string' && uid.length > 0
    && stored.uid === uid
    && stored.status !== 'removed';
}

/** Whether a speaker may move from `from` to `to`. */
function canMoveSpeaker(from, to) {
  if (!Object.hasOwn(SPEAKER_TRANSITIONS, from) || !Object.hasOwn(SPEAKER_TRANSITIONS, to)) return false;
  return from === to || SPEAKER_TRANSITIONS[from].includes(to);
}

/** Fields an admin may write through createSpeaker / updateSpeaker. */
const EDITABLE_SPEAKER_FIELDS = Object.freeze([
  'firstName',
  'lastName',
  'pronouns',
  'slug',
  'email',
  'bio',
  'headshotPath',
  'organization',
  'jobTitle',
  'socialHandles',
  'status',
]);

/**
 * The subset of EDITABLE_SPEAKER_FIELDS a speaker may write about
 * THEMSELVES through updateOwnSpeakerProfile (ADR 0001, decision 8;
 * issue #22). `slug` stays admin-only: it addresses the
 * public page, and a self-service name edit re-deriving it would move a URL
 * already shared (a programme page, a social post) out from under the
 * speaker without an admin's say-so. `email` and `status` stay admin-only
 * for the same reason profile.cjs's applyUpdateSpeaker treats them as
 * pipeline-sensitive: email is the invite/acceptance security boundary and
 * status is the publish gate, neither of which a speaker should move on
 * their own.
 */
const SELF_EDITABLE_SPEAKER_FIELDS = Object.freeze([
  'firstName',
  'lastName',
  'pronouns',
  'bio',
  'headshotPath',
  'organization',
  'jobTitle',
  'socialHandles',
]);

/**
 * Server-owned fields, rejected BY NAME when a payload carries them
 * (§4.3 rule 3): `uid` is one half of the users.speakerId ↔ speakers.uid
 * pair, which only the invite/acceptance transaction and deleteSpeaker may
 * write, and both halves move in the same commit. `inviteToken` and
 * `approvedAt` belong to the same pipeline.
 */
const SERVER_OWNED_SPEAKER_FIELDS = Object.freeze([
  'uid',
  'inviteToken',
  'approvedAt',
  // The rest of the invite pipeline's bookkeeping (issue #21): when the
  // invitation was accepted, which address accepted it, and the per-speaker
  // invite-mail send budget, plus the resend round count (#1790). All are
  // written only by functions/src/speakers/invites.cjs, so an admin payload
  // naming any of them is rejected by name rather than silently merged — the
  // same treatment `inviteToken` gets, for the same reason.
  'acceptedAt',
  'acceptedEmail',
  // The language of the speaker's emails: the page they accepted on, or last
  // sent their profile from (#2216).
  'emailLanguage',
  'inviteSends',
  'inviteResends',
  'createdAt',
  'updatedAt',
  'updatedBy',
  // Staged self-service edits (§4.3, issue #22 review finding P1-1). Once a
  // speaker is `approved`, a self-service save must not write straight onto
  // the fields onSpeakerWritten republishes — the wizard's own copy tells
  // the speaker an organizer reviews changes, and a direct write would
  // republish speakers_public before that review happens. The queued patch
  // and its stamps are written only by applyUpdateOwnSpeakerProfile (queuing)
  // and applySpeakerPendingEdits / applyDiscardSpeakerPendingEdits
  // (resolving) — never accepted in a client payload.
  'pendingEdits',
  'pendingEditsAt',
  'pendingEditsBy',
  // Stamped when the speaker submits the profile steps (ADR 0008 §3), by
  // functions/src/speakers/profileSteps.cjs only.
  'profileSubmittedAt',
]);

/**
 * Fields copied into `speakers_public/{speakerId}`. Deliberately excludes
 * `email`, `uid`, `inviteToken`, `status`, and `approvedAt`.
 */
const PUBLIC_SPEAKER_FIELDS = Object.freeze([
  'firstName',
  'lastName',
  'pronouns',
  'displayName',
  'slug',
  'bio',
  'headshotPath',
  'organization',
  'jobTitle',
  'socialHandles',
]);

const MAX_NAME_LENGTH = 120;
const MAX_SHORT_TEXT_LENGTH = 200;
const MAX_PRONOUNS_LENGTH = 80;
const MAX_BIO_LENGTH = 4000;
const MAX_SOCIAL_HANDLES = 12;
// Per-entry caps (issue #22 review finding P2-5): MAX_SOCIAL_HANDLES bounds
// the COUNT of entries, but nothing previously bounded any one entry's
// length — a self-service payload (or an admin one) could carry an
// arbitrarily long label or handle string straight into speakers_public,
// which is anonymously readable. A handle is a short "@name" or a URL, not
// a document, so the caps are generous for a legitimate value and small
// enough to cap the blast radius of an abusive one.
const MAX_SOCIAL_LABEL_LENGTH = 40;
const MAX_SOCIAL_HANDLE_LENGTH = 200;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
}

function asString(v) {
  return typeof v === 'string' ? v : '';
}

/**
 * The one place a speaker's rendered name is composed. Never a stored
 * field on the canonical doc — a stored copy of first + last is exactly
 * the kind of derived duplicate §4.3 exists to remove — but it IS stored
 * on the projection, so the public page renders one field instead of
 * re-deriving the join everywhere.
 *
 * @param {{ firstName?: string, lastName?: string } | null | undefined} speaker
 * @returns {string}
 */
function speakerDisplayName(speaker) {
  const source = isPlainObject(speaker) ? speaker : {};
  return `${asString(source.firstName).trim()} ${asString(source.lastName).trim()}`.trim();
}

/**
 * True when a speaker document should have a `speakers_public` projection.
 * Everything else — draft, invited, accepted, and the `removed`
 * soft-delete tombstone — has no public document at all, which is what
 * makes the soft delete "hide the speaker everywhere" (§4.3).
 *
 * @param {object | null | undefined} speaker
 * @returns {boolean}
 */
function isPubliclyVisibleSpeaker(speaker) {
  const status = asString(isPlainObject(speaker) ? speaker.status : '');
  return PUBLISHED_SPEAKER_STATUSES.includes(status);
}

/**
 * Project a `speakers/{speakerId}` document down to its public-safe
 * fields. Total — never throws, whatever the stored doc looks like, for
 * the same reason buildPublicProfile is: the projection is what the public
 * page renders, and a map that reached the canonical doc another way must
 * not be handed to React as a child.
 *
 * @param {object | null | undefined} speaker
 * @returns {object} the speakers_public payload, minus the caller's stamps
 */
function buildPublicSpeaker(speaker) {
  const source = isPlainObject(speaker) ? speaker : {};
  const out = {
    firstName: asString(source.firstName).trim(),
    lastName: asString(source.lastName).trim(),
    pronouns: asString(source.pronouns).trim(),
    displayName: speakerDisplayName(source),
    slug: asString(source.slug).trim(),
    bio: asString(source.bio),
    headshotPath: typeof source.headshotPath === 'string' && source.headshotPath
      ? source.headshotPath
      : null,
    organization: asString(source.organization),
    jobTitle: asString(source.jobTitle),
    socialHandles: isPlainObject(source.socialHandles)
      ? Object.fromEntries(
        Object.entries(source.socialHandles).filter(([, v]) => typeof v === 'string'),
      )
      : {},
  };
  if (!out.slug) out.slug = generateSpeakerSlug(out.firstName, out.lastName);
  return out;
}

/**
 * Validate an admin CRUD payload for `speakers/{id}`.
 *
 * Every message is `field: reason`, the shape apps/web's `fieldErrorsOf`
 * splits on, so a form can mark the offending input aria-invalid without
 * inventing copy.
 *
 * With `partial: true` (the update path) only the keys present are
 * checked; without it (create) firstName and lastName are required.
 *
 * `fieldsAllowed` narrows which of EDITABLE_SPEAKER_FIELDS the caller may
 * send — the admin CRUD in profile.cjs leaves it at the default (every
 * editable field); updateOwnSpeakerProfile passes
 * SELF_EDITABLE_SPEAKER_FIELDS, so a self-service payload naming `slug`,
 * `email`, or `status` is rejected by name with the SAME "not editable
 * here" treatment SERVER_OWNED_SPEAKER_FIELDS gets for "read-only" —
 * distinct wording because the field genuinely is editable, just not by
 * this caller.
 *
 * @param {unknown} payload
 * @param {{ partial?: boolean, fieldsAllowed?: readonly string[] }} [options]
 * @returns {{ ok: true, fields: object } | { ok: false, errors: string[] }}
 */
function validateSpeaker(payload, { partial = false, fieldsAllowed = EDITABLE_SPEAKER_FIELDS } = {}) {
  if (!isPlainObject(payload)) {
    return { ok: false, errors: ['speaker: must be an object'] };
  }

  const errors = [];
  for (const key of SERVER_OWNED_SPEAKER_FIELDS) {
    if (key in payload) {
      errors.push(
        key === 'uid'
          ? 'uid: read-only — the users.speakerId link is written only by the invite/acceptance transaction and deleteSpeaker'
          : `${key}: read-only — server-owned`,
      );
    }
  }
  for (const key of Object.keys(payload)) {
    if (SERVER_OWNED_SPEAKER_FIELDS.includes(key)) continue; // already reported above
    if (fieldsAllowed.includes(key)) continue;
    errors.push(
      EDITABLE_SPEAKER_FIELDS.includes(key)
        ? `${key}: not editable here`
        : `${key}: unknown speaker field`,
    );
  }
  if (errors.length > 0) return { ok: false, errors };

  const fields = {};
  const has = (key) => Object.prototype.hasOwnProperty.call(payload, key);

  for (const key of ['firstName', 'lastName']) {
    if (!has(key)) {
      if (!partial) errors.push(`${key}: required`);
      continue;
    }
    const value = payload[key];
    if (typeof value !== 'string' || value.trim().length === 0) {
      errors.push(`${key}: must be a non-empty string`);
    } else if (value.trim().length > MAX_NAME_LENGTH) {
      errors.push(`${key}: must be at most ${MAX_NAME_LENGTH} characters`);
    } else {
      fields[key] = value.trim();
    }
  }

  if (has('slug')) {
    const value = payload.slug;
    if (value === null || value === '') {
      // An explicitly cleared slug is re-derived from the name below.
      fields.slug = '';
    } else if (typeof value !== 'string' || !SLUG_RE.test(value)) {
      errors.push('slug: must be lowercase letters, digits, and single hyphens');
    } else {
      fields.slug = value;
    }
  }

  if (has('email')) {
    const value = payload.email;
    if (value === null || value === '') {
      fields.email = null;
    } else if (typeof value !== 'string' || !isEmailAddress(value.trim())) {
      errors.push('email: must be an email address');
    } else {
      fields.email = value.trim().toLowerCase();
    }
  }

  for (const [key, limit] of [
    // The same limit as an attendee's pronouns (shared/profile).
    ['pronouns', MAX_PRONOUNS_LENGTH],
    ['bio', MAX_BIO_LENGTH],
    ['organization', MAX_SHORT_TEXT_LENGTH],
    ['jobTitle', MAX_SHORT_TEXT_LENGTH],
  ]) {
    if (!has(key)) continue;
    const value = payload[key];
    if (typeof value !== 'string') {
      errors.push(`${key}: must be a string`);
    } else if (value.length > limit) {
      errors.push(`${key}: must be at most ${limit} characters`);
    } else {
      fields[key] = value;
    }
  }

  if (has('headshotPath')) {
    const value = payload.headshotPath;
    if (value === null || value === '') {
      fields.headshotPath = null;
    } else if (typeof value !== 'string') {
      errors.push('headshotPath: must be a Storage path or null');
    } else {
      fields.headshotPath = value;
    }
  }

  if (has('socialHandles')) {
    const value = payload.socialHandles;
    if (!isPlainObject(value)) {
      errors.push('socialHandles: must be an object of label → handle');
    } else if (Object.keys(value).length > MAX_SOCIAL_HANDLES) {
      errors.push(`socialHandles: must have at most ${MAX_SOCIAL_HANDLES} entries`);
    } else if (Object.values(value).some((v) => typeof v !== 'string')) {
      errors.push('socialHandles: every value must be a string');
    } else if (Object.keys(value).some((label) => label.length > MAX_SOCIAL_LABEL_LENGTH)) {
      errors.push(`socialHandles: every label must be at most ${MAX_SOCIAL_LABEL_LENGTH} characters`);
    } else if (Object.values(value).some((handle) => handle.length > MAX_SOCIAL_HANDLE_LENGTH)) {
      errors.push(`socialHandles: every handle must be at most ${MAX_SOCIAL_HANDLE_LENGTH} characters`);
    } else {
      fields.socialHandles = { ...value };
    }
  }

  if (has('status')) {
    const value = payload.status;
    if (!ADMIN_SETTABLE_STATUSES.includes(value)) {
      errors.push(`status: must be one of ${ADMIN_SETTABLE_STATUSES.join(', ')}`);
    } else {
      fields.status = value;
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  // A slug is never left blank: an empty or omitted one is derived from
  // the name that is about to be stored. Callers that only sent a partial
  // update without either name leave it alone (the stored slug stands).
  if (fields.slug === '' || (!partial && fields.slug === undefined)) {
    const derived = generateSpeakerSlug(fields.firstName, fields.lastName);
    if (!derived) {
      return { ok: false, errors: ['slug: could not be derived from the name; provide one'] };
    }
    fields.slug = derived;
  }
  if (fields.slug === '') delete fields.slug;

  return { ok: true, fields };
}

// Named, not written inline below, so the .mjs shim can re-export it: Node
// finds CommonJS export names only for plain identifiers.
const internals = {
  MAX_NAME_LENGTH,
  MAX_SHORT_TEXT_LENGTH,
  MAX_PRONOUNS_LENGTH,
  MAX_BIO_LENGTH,
  MAX_SOCIAL_HANDLES,
  MAX_SOCIAL_LABEL_LENGTH,
  MAX_SOCIAL_HANDLE_LENGTH,
  SLUG_RE,
  EMAIL_RE: EMAIL_ADDRESS_RE,
};

module.exports = {
  SPEAKER_STATUSES,
  ADMIN_SETTABLE_STATUSES,
  PUBLISHED_SPEAKER_STATUSES,
  SPEAKER_TRANSITIONS,
  canMoveSpeaker,
  accountOwnsSpeaker,
  EDITABLE_SPEAKER_FIELDS,
  SELF_EDITABLE_SPEAKER_FIELDS,
  SERVER_OWNED_SPEAKER_FIELDS,
  PUBLIC_SPEAKER_FIELDS,
  speakerDisplayName,
  isPubliclyVisibleSpeaker,
  buildPublicSpeaker,
  validateSpeaker,
  internals,
};

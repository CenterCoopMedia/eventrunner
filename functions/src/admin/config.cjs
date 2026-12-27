'use strict';

/**
 * Validated writers for `config/{event,features,theme,badges,organizer,email,mail}`
 * (issue #14). Six handlers: updateEventConfig, updateFeatures,
 * updateTheme, updateBadges, updateOrganizer, updateEmailDesign, updateSiteMail. Every write:
 *
 *   1. Requires admin (core/auth requireAdmin — token + verified email +
 *      config/bootstrap membership) at the doc's tier (issue #186):
 *      features and theme are operator-only, because a feature flag or the
 *      site's identity is a deployment decision; event, badges, organizer and email
 *      admit staff, because dates, venue, places, tracks, the register link,
 *      social handles, milestones, the registration goal, and the badge
 *      catalogue are the content an organizer runs day to day. On config/event,
 *      a CHANGE to the sender name or reply-to needs an operator. The from
 *      address and legal postal address are set by the team during setup
 *      and cannot change here, for any role. Comparisons run inside the
 *      write transaction, so unchanged values in a full form save are safe.
 *   2. Targets only {event, features, theme, badges, organizer, email, mail}. Other domain modules
 *      own their named config documents, including `config/pitch_call`.
 *      `config/bootstrap`
 *      (the admin-list seed) and `config/providers` (a read-only mirror of
 *      Tier A deploy env) are NEVER writable from the panel, and the
 *      refusal names the doc.
 *   3. Rejects deploy-mirrored read-only fields BY NAME: anything under
 *      `providers.*`, Tier-A-sourced values (slug, project id, region,
 *      public URL, storage bucket, provider selection, externalEventId),
 *      and `sender.domainVerified` / `sender.domainVerifiedAt` — only
 *      verify-sender-domain.cjs may set those, because an admin who could
 *      edit domainVerified could mark an unauthenticated sender domain
 *      verified and silently break OTP delivery for the whole event.
 *   4. Validates shape with the shared schema validators
 *      (packages/shared/src/config/schema.cjs) — IANA timezone, unique
 *      day/badge ids, hex theme colors all live THERE, not here.
 *   5. config/event is MERGE-then-validate: the payload deep-merges over
 *      the stored doc inside the transaction and the shared validator runs
 *      on the RESULT — the validator only requires name/shortName/timezone/
 *      days/sender, so a plain replace would let a partial save silently
 *      erase venue/legal/social/seo. Unknown top-level event keys are
 *      rejected by name (the shared validator does not); an unknown key
 *      in a track, a venue place, movement, or map, the legal block, the
 *      social block, or a milestone, and a social account whose link is
 *      not a safe absolute URL, are refused by the shared validator on
 *      the merged result. Arrays replace on merge, so `milestones: []`
 *      clears the list. To clear an optional nested value, send it explicitly null.
 *      Event and feature edits compare each changed field with its loaded
 *      value inside the transaction. Features merge and validate together.
 *      Theme, badges, organizer and email stay whole-doc replaces. Every write stamps
 *      { updatedAt, updatedBy: email }. On
 *      config/event the verification pair is carried forward from the
 *      stored doc so a save cannot drop it — and the read is part of the
 *      write transaction, so a verify-sender-domain.cjs write landing
 *      mid-save cannot be clobbered.
 *   6. Commits the config doc and a cmsVersionHistory-style audit row in
 *      ONE transaction, then writes an admin_logs entry (best-effort — a
 *      logging outage never fails a committed mutation).
 *
 * core/config.cjs's per-container cache is deliberately NOT reset here:
 * its 5-minute TTL is accepted staleness (a config edit may take up to
 * 5 minutes to reach other warm containers), and this module has no way
 * to reach the caches of containers it does not run in anyway.
 */

const { isDeepStrictEqual } = require('node:util');
const { requireAdmin } = require('../core/auth.cjs');
const { getTierA } = require('../core/config.cjs');
const { logAdminAction, writeConfigVersion } = require('../cms/store.cjs');
const { requireAvailableMediaReferences } = require('../media/referenceWrites.cjs');
const { sanitizeRichTextHtml } = require('../cms/richText.cjs');
const { sendError, badRequest, methodNotAllowed, internal } = require('../core/errors.cjs');
const { mergeOpenedFields, EditConflict, editConflictResult } = require('../core/confirmation.cjs');
const {
  validateEventConfig,
  validateFeatures,
  validateTheme,
  validateBadgesConfig,
} = require('shared/config');
const { findThemeContrastFailures, resolveLegacyColors, themePresetId } = require('shared/theme');
const { eventDaysInDateOrder } = require('shared/config/dayOrder');
const { lifecycleStampErrors } = require('./lifecycleStamps.cjs');
const { organizerSiteSettings, validateOrganizer } = require('shared/organizer');
const { validateEmailDesign } = require('shared/emailDesign');
const { validateSiteMail } = require('shared/siteMail');
const { isEmailAddress, normalizeEmail } = require('shared/email');
const { MAIL_SETTINGS, mailAddressProblem } = require('shared/mailHost');
const { EVENTS_PATH, isEventsPath } = require('shared/smallEvent');
const { VENUE_MAP_RESETTABLE_KEYS } = require('shared/venue');
const { publisherNotificationSecrets, requestSitePublish, resolvePublisherConfig, withPublisherNotifier } = require('../cms/publisher.cjs');

// The config docs the site build bakes into its snapshot for first paint
// (scripts/publish-site.cjs readSiteDocs). A save of one asks the site
// publisher for a rebuild, so first paint never shows the previous settings.
// The profile is here for its logo and for the site's name, which it sets.
const SNAPSHOT_CONFIG_DOCS = new Set(['event', 'features', 'theme', 'organizer']);

/** The shared event checks, plus the lifecycle stamps this endpoint saves. */
function validateEventWithStamps(event) {
  const verdict = validateEventConfig(event);
  const errors = [...verdict.errors, ...lifecycleStampErrors(event)];
  return { ...verdict, ok: errors.length === 0, errors };
}


/** Panel-writable doc ids and their shared-schema validators. */
const WRITABLE_CONFIG_DOCS = Object.freeze({
  event: validateEventWithStamps,
  features: validateFeatures,
  theme: validateTheme,
  badges: validateBadgesConfig,
  organizer: validateOrganizer,
  email: validateEmailDesign,
  mail: validateSiteMail,
});

/**
 * Top-level keys mirrored from Tier A deploy env (ADR 0001, decision 2). They
 * are read-only everywhere: the deploy pipeline is their source of truth,
 * and a Firestore copy that disagreed with it would only mislead.
 *
 * Derived from core/config.cjs getTierA() so the rejected-fields list can
 * never drift from the keys the runtime actually mirrors (allowedOrigins,
 * ticketingEventId, operatorNotifier included). `externalEventId` stays as
 * a legacy alias some clients still send for ticketingEventId.
 */
const TIER_A_FIELDS = Object.freeze([...new Set([...Object.keys(getTierA({})), 'externalEventId'])]);

/**
 * Top-level keys an admin may write on config/event (ADR 0001, decision 2; the event shape minus
 * Tier A mirrors and stamps). Anything else is rejected by name here,
 * because the shared validator deliberately ignores keys it does not know.
 */
const EVENT_EDITABLE_KEYS = Object.freeze([
  'name',
  'shortName',
  'tagline',
  'timezone',
  'days',
  'tracks',
  'registration',
  'venue',
  'sender',
  'legal',
  'coOrganizers',
  'social',
  'speakerResources',
  'contentLanguages',
  'footerPageGroup',
  // The pages the light event view includes (public/lightView.cjs).
  'lightViewPageIds',
  // The overview's dated markers (issue #180). The registration goal sits
  // inside `registration`, which is already editable.
  'milestones',
  'homePage',
  'announcedAt',
  'archivedAt',
  'seo',
  // The coming-soon page's copy (shared/comingSoonPage).
  'comingSoonPage',
]);

/**
 * Only verify-sender-domain.cjs may set these (ADR 0001, decision 2): the whole
 * verification record it writes, not just the pair the readiness check
 * reads. Read-only for both tiers.
 */
const SENDER_VERIFICATION_FIELDS = Object.freeze([
  'domainVerified',
  'domainVerifiedAt',
  'domainVerifiedBy',
  'domainVerifiedDomain',
]);

/**
 * The lifecycle stamps (audit 07 #1). announcedAt takes the
 * site out of draft and archivedAt ends it, so a CHANGE to either is the
 * operator's, the same as the sender block.
 */
const LIFECYCLE_STAMP_KEYS = Object.freeze(['announcedAt', 'archivedAt']);

/** A stamp the way the save compares it: trimmed; '' and absent both null. */
function normalizeStamp(value) {
  if (typeof value !== 'string') return value == null ? null : value;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Sender fields compared for the existing operator-only restriction. */
const SENDER_EDITABLE_FIELDS = Object.freeze(['email', 'name', 'replyTo']);

/**
 * One sender field, normalized the way the save stores it: trimmed, an
 * empty string and a missing value both read as null (the form sends
 * `orNull`), and an address compared without regard to case.
 */
function normalizeSenderField(field, value) {
  if (typeof value !== 'string') return value == null ? null : value;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  return field === 'replyTo' || field === 'email' ? trimmed.toLowerCase() : trimmed;
}

/**
 * Whether a payload's sender differs from the stored one on any editable
 * field. The verification record is not compared: it is refused by name
 * before this runs, whoever the caller is. A sender that is not an object
 * would replace the block wholesale, so it counts as a change. Pure.
 *
 * @param {object|undefined} payloadSender
 * @param {object|undefined} storedSender
 * @returns {boolean}
 */
function senderChanged(payloadSender, storedSender) {
  if (payloadSender === undefined) return false;
  if (!isPlainObject(payloadSender)) return true;
  const stored = isPlainObject(storedSender) ? storedSender : {};
  return SENDER_EDITABLE_FIELDS.some((field) => field in payloadSender
    && normalizeSenderField(field, payloadSender[field]) !== normalizeSenderField(field, stored[field]));
}

/**
 * The config/event.seo key that names the social sharing card. The card is
 * a branding surface — public/og.cjs renders it right after
 * theme.logos.ogDefault — so pointing it elsewhere is the operator's, the
 * same as a theme slot.
 */
const OG_IMAGE_KEY = 'defaultOgImagePath';

/** A storage path the way the save stores it: trimmed; '' and absent both null. */
function normalizePath(value) {
  if (typeof value !== 'string') return value == null ? null : value;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Whether a payload's seo block moves the social card image. A seo value
 * that is not an object would replace the block, so it is a change when
 * a card image is stored. Pure.
 *
 * @param {object|undefined} payloadSeo
 * @param {object|undefined} storedSeo
 * @returns {boolean}
 */
function ogImageChanged(payloadSeo, storedSeo) {
  if (payloadSeo === undefined) return false;
  const stored = isPlainObject(storedSeo) ? storedSeo : {};
  if (!isPlainObject(payloadSeo)) return normalizePath(stored[OG_IMAGE_KEY]) !== null;
  if (!(OG_IMAGE_KEY in payloadSeo)) return false;
  return normalizePath(payloadSeo[OG_IMAGE_KEY]) !== normalizePath(stored[OG_IMAGE_KEY]);
}

/**
 * Operator-only values a staff payload would CHANGE, each named. Runs
 * inside the event transaction, against the stored document. A sender key
 * outside the editable three is a change whatever it holds — staff cannot
 * add to the sender block, only carry it. Pure.
 *
 * @param {string} docId
 * @param {object} payload
 * @param {object} stored the stored document (stamps stripped)
 * @param {'operator'|'staff'} tier the caller's tier
 * @returns {string[]}
 */
function findOperatorKeyChanges(docId, payload, stored, tier) {
  if (tier === 'operator' || docId !== 'event') return [];
  const violations = [];
  if ('sender' in payload) {
    if (senderChanged(payload.sender, stored?.sender)) {
      violations.push('sender: operator access required');
    }
    if (isPlainObject(payload.sender)) {
      for (const key of Object.keys(payload.sender)) {
        if (!SENDER_EDITABLE_FIELDS.includes(key)) {
          violations.push(`sender.${key}: operator access required`);
        }
      }
    }
  }
  if ('seo' in payload && ogImageChanged(payload.seo, stored?.seo)) {
    violations.push(`seo.${OG_IMAGE_KEY}: operator access required`);
  }
  for (const key of LIFECYCLE_STAMP_KEYS) {
    if (key in payload && normalizeStamp(payload[key]) !== normalizeStamp(stored?.[key])) {
      violations.push(`${key}: operator access required`);
    }
  }
  return violations;
}

/**
 * A staff payload with the operator-only values it was just proven not to
 * change REMOVED, so the merge keeps the stored bytes for them: a sender
 * spelt with other case or spacing is judged unchanged, and must not be
 * re-spelt on the way through. An operator's payload is returned as is.
 * Pure; findOperatorKeyChanges has already refused any change.
 *
 * @param {object} payload
 * @param {'operator'|'staff'} tier
 * @returns {object}
 */
function withoutUnchangedOperatorKeys(payload, tier) {
  if (tier === 'operator') return payload;
  const out = { ...payload };
  delete out.sender;
  for (const key of LIFECYCLE_STAMP_KEYS) delete out[key];
  if (isPlainObject(out.seo) && OG_IMAGE_KEY in out.seo) {
    const seo = { ...out.seo };
    delete seo[OG_IMAGE_KEY];
    out.seo = seo;
  }
  return out;
}

/**
 * config/badges keys that are custom badge POLICY rather than catalogue
 * (ADR 0011 section 2): the event owner approves a policy version and the
 * operator maintains it. Staff edit the catalogue in the same document, so a
 * staff save may carry these unchanged, and one that omits them keeps the
 * stored values; only a CHANGE is the operator's.
 */
const BADGE_POLICY_KEYS = Object.freeze(['customBadgeBlockList', 'customBadgePolicyVersion']);

function sameValue(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Apply the badge policy tier to a config/badges payload, against the
 * stored document. Pure.
 *
 * @param {object} fields the validated payload
 * @param {object} stored the stored document (stamps stripped)
 * @param {'operator'|'staff'} tier
 * @returns {{ violations: string[], written: object }}
 */
function applyBadgePolicyTier(fields, stored, tier) {
  if (tier === 'operator') return { violations: [], written: fields };
  const violations = [];
  const written = { ...fields };
  for (const key of BADGE_POLICY_KEYS) {
    if (key in fields) {
      if (!sameValue(fields[key], stored?.[key])) violations.push(`${key}: operator access required`);
      if (stored && key in stored) written[key] = stored[key];
      else delete written[key];
    } else if (stored && key in stored) {
      written[key] = stored[key];
    }
  }
  return { violations, written };
}

/**
 * The tier each panel-writable doc asks of its caller (issue #186). The
 * classification the module doc explains; `createConfigWriteHandler` reads
 * it so every handler states its tier in exactly one place.
 */
const CONFIG_DOC_TIERS = Object.freeze({
  event: 'staff',
  features: 'operator',
  theme: 'operator',
  badges: 'staff',
  organizer: 'staff',
  email: 'staff',
  mail: 'staff',
});


/** Server-stamped bookkeeping — silently stripped from payloads. */
const STAMP_FIELDS = Object.freeze(['updatedAt', 'updatedBy']);

/**
 * Publish-time work that only config/theme needs (design brief §5.2).
 *
 * `functions/src/email/render.cjs` and `functions/src/schedule/pdf.cjs`
 * render outside a browser and read `config/theme.colors` directly. A client
 * running a preset with no overrides stores no colors, so those two
 * consumers would render from nothing. So publish MATERIALIZES the resolved
 * legacy colors map into the stored document, using the one shared resolver
 * in `packages/shared` — the same one the browser runtime and the token
 * generator use. Never a second resolver.
 *
 * For a preset document `colors` is therefore an output, not an input: the
 * resolver ignores whatever the payload sent and writes the palette the
 * preset plus the per-mode overrides actually resolve to. That is what makes
 * switching presets work — a stale colors map from the previous preset can
 * never pin the new one.
 *
 * Pure, so the transaction body may retry.
 *
 * @param {object} fields the validated payload
 * @returns {object} the document to write
 */
function withoutColors({ colors, ...rest }) {
  return rest;
}

function materializeThemeColors(fields) {
  return { ...fields, colors: resolveLegacyColors(fields) };
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Every read-only-field violation in a payload, each error naming the
 * exact field (never a generic "invalid payload"). Pure.
 *
 * @param {object} payload
 * @returns {string[]}
 */
function findReadOnlyViolations(payload) {
  const violations = [];
  if ('providers' in payload) {
    const keys = isPlainObject(payload.providers) ? Object.keys(payload.providers) : [];
    if (keys.length === 0) {
      violations.push('providers: read-only — mirrored from the deploy environment (Tier A)');
    } else {
      for (const key of keys) {
        violations.push(`providers.${key}: read-only — mirrored from the deploy environment (Tier A)`);
      }
    }
  }
  for (const field of TIER_A_FIELDS) {
    if (field in payload) {
      violations.push(`${field}: read-only — sourced from the deploy environment (Tier A)`);
    }
  }
  if (isPlainObject(payload.sender)) {
    for (const field of SENDER_VERIFICATION_FIELDS) {
      if (field in payload.sender) {
        violations.push(`sender.${field}: read-only — only verify-sender-domain.cjs may set it`);
      }
    }
  }
  return violations;
}

/** @param {object} payload @returns {object} payload minus STAMP_FIELDS */
function stripStamps(payload) {
  const out = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!STAMP_FIELDS.includes(k)) out[k] = v;
  }
  return out;
}

/**
 * Unknown top-level config/event keys, each named. Runs AFTER
 * findReadOnlyViolations so Tier A / providers keys get their more
 * specific "read-only" message, not a generic "unknown".
 *
 * @param {object} payload (stamps already stripped)
 * @returns {string[]}
 */
function findUnknownEventKeys(payload) {
  return Object.keys(payload)
    .filter((k) => !EVENT_EDITABLE_KEYS.includes(k))
    .map((k) => `${k}: unknown config/event field`);
}

/**
 * Firestore-style deep merge for the config/event save: nested plain
 * objects merge key-by-key, everything else (arrays, scalars, null)
 * replaces. Sending null explicitly is how a payload clears a value.
 */
function deepMerge(base, patch) {
  const out = isPlainObject(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) {
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out;
}

/** Whether the value the form opened is the one stored now, in the form a save stores it. */
function sameSetting(path, previous, current) {
  if (path === 'venue.map') return isDeepStrictEqual(comparableVenueMap(previous), comparableVenueMap(current));
  if (path === 'comingSoonPage.message' && typeof previous === 'string' && typeof current === 'string') {
    return sanitizeRichTextHtml(previous) === sanitizeRichTextHtml(current);
  }
  return isDeepStrictEqual(previous, current);
}

/** A null caption setting resets it to the same default as an omitted key. */
function comparableVenueMap(value) {
  if (!isPlainObject(value)) return value;
  const map = { ...value };
  for (const key of VENUE_MAP_RESETTABLE_KEYS) if (map[key] === null) delete map[key];
  return map;
}

/**
 * The sent fields whose stored value is neither the one the form opened nor
 * the one it sends. A value that is stored already is no conflict: a save
 * whose answer was lost is sent again.
 */
function changedSettingsFields(fields, expected, stored, prefix = '') {
  return Object.entries(fields).flatMap(([key, value]) => {
    const path = prefix + key;
    if (!Object.hasOwn(expected, key)) return [path];
    const previous = expected[key];
    const current = stored?.[key] ?? null;
    if (isPlainObject(value) && isPlainObject(previous)) {
      if (previous.$present === true && !isPlainObject(current)) return [path];
      return changedSettingsFields(value, previous, current, path + '.');
    }
    return sameSetting(path, previous, current) || sameSetting(path, value, current) ? [] : [path];
  });
}

class SettingsConflictError extends Error {
  constructor(fields) {
    super([
      ...fields.map((field) => `${field}: changed since you opened these settings.`),
      'Open this page in a new tab to review the latest settings. Reapply your edits there and save.',
    ].join('; '));
  }
}

/** Thrown inside the event transaction for a restricted field change;
 * applyConfigWrite maps it to a 403. */
class ConfigFieldRefusedError extends Error {
  constructor(errors) {
    super(errors.join('; '));
    this.name = 'ConfigFieldRefusedError';
    this.errors = errors;
  }
}

/** Thrown inside the transaction when the merged doc fails the
 * shared validator; applyConfigWrite maps it to a 400. */
class MergedConfigInvalidError extends Error {
  constructor(errors) {
    super(errors.join('; '));
    this.name = 'MergedConfigInvalidError';
    this.errors = errors;
  }
}

const SESSION_COLLECTIONS = Object.freeze(['cmsSchedule', 'cmsSchedule_drafts']);

function venuePlaceIds(event) {
  const places = event?.venue?.places;
  if (!Array.isArray(places)) return [];
  return places.map((place) => place?.id).filter((id) => typeof id === 'string');
}

async function removedPlaceReferences({ db, tx, stored, written }) {
  const nextIds = new Set(venuePlaceIds(written));
  const removed = venuePlaceIds(stored).filter((id) => !nextIds.has(id));
  if (removed.length === 0) return [];

  const bySession = new Map();
  for (const placeId of removed) {
    for (const collectionName of SESSION_COLLECTIONS) {
      const query = db.collection(collectionName).where('placeId', '==', placeId).limit(20);
      const snapshot = await tx.get(query);
      for (const doc of snapshot.docs) {
        const data = doc.data();
        bySession.set(`${collectionName}/${doc.id}`, {
          id: doc.id,
          title: typeof data?.title === 'string' && data.title.trim() ? data.title.trim() : doc.id,
          placeId,
        });
      }
    }
  }
  return [...bySession.values()].slice(0, 20);
}

/** The event days that the published or staged ticket limits name. */
async function ticketLimitDays({ db, tx }) {
  const policies = db.collection('ticket_access_policies');
  const control = (await tx.get(policies.doc('current'))).data();
  const days = new Set();
  for (const revision of [control?.effectiveRevision, control?.candidateRevision]) {
    if (!revision) continue;
    const { policy } = (await tx.get(policies.doc(`revision-${revision}`))).data() ?? {};
    for (const { resources } of policy?.classes ?? []) for (const id of resources.sessions.dayIds) days.add(id);
  }
  return days;
}

/**
 * What still admits people on an event day this save removes: the ticket
 * types that name it, any ticket sold for it, and any unpaid order that holds
 * seats for it (#2454). A paid order issues its tickets from those seats. A
 * ticket holds the day's id, so without the day it would admit nobody. Limits
 * on what each ticket opens name days too (#557): an id that is free again can
 * go to a new day, and old limits would then open that day.
 */
async function removedDayTickets({ db, tx, stored, written }) {
  const next = new Set((written.days || []).map((day) => day.id));
  const removed = (Array.isArray(stored.days) ? stored.days : []).filter((day) => day?.id && !next.has(day.id));
  if (removed.length === 0) return [];
  const catalog = (await tx.get(db.collection('ticket_catalog').doc('current'))).data();
  const held = await tx.get(db.collection('ticket_orders').where('inventoryState', '==', 'held'));
  const heldDays = new Set(held.docs.flatMap((doc) => (doc.data().seats || []).flatMap((seat) => seat.dayIds || [])));
  const limitedDays = await ticketLimitDays({ db, tx });
  const errors = [];
  for (const day of removed) {
    const types = (catalog?.ticketTypes || []).filter((type) => type.dayIds?.includes(day.id)).map((type) => type.name);
    const sold = await tx.get(db.collection('tickets').where('dayIds', 'array-contains', day.id).limit(1));
    const uses = [...(types.length ? [`the ticket type ${types.join(', ')}`] : []), ...(sold.empty ? [] : ['tickets already sold']), ...(heldDays.has(day.id) ? ['an order that waits for payment'] : []),
      ...(limitedDays.has(day.id) ? ['the limits on what each ticket opens (ask support to change them)'] : [])];
    if (uses.length) errors.push(`days: cannot remove ${day.label || day.date} because it is used by ${uses.join(' and ')}`);
  }
  return errors;
}

/**
 * The addresses of site pages that the event list would cover. The `events`
 * feature takes /events when it is turned on, not before, so a site that
 * already has a page there keeps it until its staff choose. Drafts count: one
 * could be published later. cmsSavePage refuses the address while the feature
 * is on, and both run in transactions, so the two cannot cross.
 */
async function pagesUnderEvents({ db, tx }) {
  const paths = new Set();
  for (const name of ['cmsPages', 'cmsPages_drafts']) {
    // '0' is the character after '/', so the range holds every address below.
    const snap = await tx.get(db.collection(name).where('path', '>=', EVENTS_PATH).where('path', '<', `${EVENTS_PATH}0`));
    for (const doc of snap.docs) if (isEventsPath(doc.data().path)) paths.add(doc.data().path);
  }
  return [...paths].sort();
}

/**
 * On an organization site the profile names the site (ADR 0012), so a save
 * of it changes `config/event` in the same transaction. A site with event
 * days is a conference and keeps its own name.
 *
 * @returns {Promise<{ ref: object, fields: object }|null>} null when nothing changes
 */
async function organizationSiteSettings({ db, tx, organizer }) {
  const ref = db.collection('config').doc('event');
  const features = await tx.get(db.collection('config').doc('features'));
  const snap = await tx.get(ref);
  if (features.data()?.events !== true || !snap.exists || snap.data().days?.length > 0) return null;
  const stored = stripStamps(snap.data());
  const settings = organizerSiteSettings(organizer);
  const fields = {
    ...stored,
    name: settings.name,
    // A short name of its own stays; one that only repeated the name follows it.
    shortName: stored.shortName === stored.name ? settings.name : stored.shortName,
    seo: { ...stored.seo, ...settings.seo },
  };
  return isDeepStrictEqual(fields, stored) ? null : { ref, fields };
}

/**
 * Validate and apply one config write. Returns a verdict instead of
 * touching `res`, so the handlers share it and tests can drive the
 * allowlist directly (e.g. prove `bootstrap` is rejected).
 *
 * `actor.tier` is the caller's admin tier; when it is 'staff' a change to
 * an operator-only key of config/event is refused inside the transaction,
 * against the stored values (see findOperatorKeyChanges). A missing tier
 * reads as staff, the strict side.
 *
 * @param {{ db: FirebaseFirestore.Firestore, docId: string, payload: object,
 *           expected?: object, actor: { uid: string, email: string, tier?: 'operator'|'staff' },
 *           now?: () => number, rebuild?: FirebaseFirestore.DocumentReference|null }} args
 * @returns {Promise<{ ok: true, docPath: string } |
 *                    { ok: false, status: 400|403|409, code: string, message: string }>}
 */
async function applyConfigWrite({ db, docId, payload, expected, actor, now = Date.now, rebuild = null }) {
  const tier = actor?.tier === 'operator' ? 'operator' : 'staff';
  const validate = WRITABLE_CONFIG_DOCS[docId];
  if (!validate) {
    // Covers bootstrap, providers, and any unknown id in one refusal that
    // names the doc — no distinction that would confirm which docs exist.
    return {
      ok: false,
      status: 403,
      code: 'forbidden',
      message: `config/${docId} is not writable from the admin panel.`,
    };
  }

  const violations = findReadOnlyViolations(payload);
  if (violations.length > 0) {
    return { ok: false, status: 400, code: 'bad-request', message: violations.join('; ') };
  }

  const fields = stripStamps(payload);
  if (docId === 'event') {
    // Merge semantics make silently-carried unknown keys permanent, so the
    // event doc rejects them by name; the shared validator does not.
    const unknown = findUnknownEventKeys(fields);
    if (unknown.length > 0) {
      return { ok: false, status: 400, code: 'bad-request', message: unknown.join('; ') };
    }
  } else if (docId !== 'features') {
    // Whole-doc replace: validate the payload itself, before any write.
    const verdict = validate(fields);
    if (!verdict.ok) {
      return { ok: false, status: 400, code: 'bad-request', message: verdict.errors.join('; ') };
    }
    if (docId === 'theme') {
      // A contrast failure on a defined foreground and background pair is an
      // ERROR at publish, not a warning (brief §5.2). The rejection names the
      // pair, the mode, and the measured ratio, because that is what an
      // operator needs to fix it. A draft in the editor may hold a failing
      // value; a published document may not.
      const failures = findThemeContrastFailures(fields);
      if (failures.length > 0) {
        return {
          ok: false,
          status: 400,
          code: 'bad-request',
          message: failures.map((failure) => failure.message).join('; '),
        };
      }
    }
  }

  const docPath = `config/${docId}`;
  const isSettingsEdit = docId === 'event' || docId === 'features';
  if (isSettingsEdit && Object.keys(fields).length === 0) return { ok: true, docPath, unchanged: true };

  const ref = db.collection('config').doc(docId);
  const historyRef = db.collection('cmsVersionHistory').doc();
  const siteHistoryRef = db.collection('cmsVersionHistory').doc();
  // One transaction, not a batch: config/event's merge base and
  // carry-forward read must be serialized against verify-sender-domain.cjs
  // (the only writer of the verification pair) — a plain get() followed by
  // a batched write could clobber a domainVerified=true landed between the
  // two, silently breaking OTP delivery. The transaction body may retry, so
  // it derives its writes from `fields` without mutating it.
  let updatedAt;
  let rebuilt = false;
  let saved;
  try {
    updatedAt = await db.runTransaction(async (tx) => {
      let opened = fields;
      if (!isSettingsEdit && expected !== undefined) {
        // Theme, badges, organizer and email replace the whole doc: check every key against the
        // values the editor opened, then validate the merged doc.
        const snap = await tx.get(ref);
        opened = mergeOpenedFields({
          sent: fields,
          expected: stripStamps(expected),
          stored: snap.data(),
          replace: true,
          ignore: STAMP_FIELDS,
          // A config doc that was never saved is created by its first save.
          missing: 'create',
          // A preset theme's colors are written from the preset below
          // (materializeThemeColors), so they are not an edit to compare.
          view: (doc) => (docId === 'theme' && themePresetId(doc) ? withoutColors(doc) : doc),
        });
        const verdict = validate(opened);
        if (!verdict.ok) throw new MergedConfigInvalidError(verdict.errors);
        if (docId === 'theme') {
          const failures = findThemeContrastFailures(opened);
          if (failures.length > 0) throw new MergedConfigInvalidError(failures.map((failure) => failure.message));
        }
      }
      let written = opened;
      if (docId === 'theme') written = materializeThemeColors(opened);
      let siteSettings = null;
      if (docId === 'organizer') {
        written = validate(opened).organizer;
        siteSettings = await organizationSiteSettings({ db, tx, organizer: written });
      }
      let stored = {};
      if (isSettingsEdit) {
        const snap = await tx.get(ref);
        stored = snap.exists ? stripStamps(snap.data()) : {};
        const conflicts = changedSettingsFields(fields, expected, stored, docId === 'features' ? 'features.' : '');
        if (conflicts.length > 0) throw new SettingsConflictError(conflicts);
      }
      if (docId === 'badges') {
        const snap = await tx.get(ref);
        const current = snap.exists ? stripStamps(snap.data()) : {};
        const policy = applyBadgePolicyTier(opened, current, tier);
        if (policy.violations.length > 0) throw new ConfigFieldRefusedError(policy.violations);
        written = policy.written;
      }
      if (docId === 'features') {
        written = { ...stored, ...fields };
        const verdict = validate(written);
        if (!verdict.ok) throw new MergedConfigInvalidError(verdict.errors);
        if (written.events === true && stored.events !== true) {
          const taken = await pagesUnderEvents({ db, tx });
          if (taken.length > 0) {
            throw new MergedConfigInvalidError([
              `features.events: this site has a page at ${taken.join(', ')}. Change the page address and publish the page, then turn this on`,
            ]);
          }
        }
      }
      if (docId === 'event') {
        // Compare the merged result so replacing an entire block cannot
        // clear a setup value. The transaction also protects concurrent setup.
        const proposed = deepMerge(stored, fields);
        const setupChanges = [];
        if (normalizeSenderField('email', proposed.sender?.email)
          !== normalizeSenderField('email', stored.sender?.email)) {
          setupChanges.push('To send from a different address, contact us.');
        }
        if ((proposed.legal?.postalAddressHtml ?? null) !== (stored.legal?.postalAddressHtml ?? null)) {
          setupChanges.push('To change your mailing address, contact us.');
        }
        if (setupChanges.length > 0) throw new ConfigFieldRefusedError(setupChanges);
        // A staff save may carry the sender unchanged (the form sends the
        // whole editable slice); only a CHANGE to it is the operator's.
        const operatorKeyChanges = findOperatorKeyChanges(docId, fields, stored, tier);
        if (operatorKeyChanges.length > 0) throw new ConfigFieldRefusedError(operatorKeyChanges);
        // Proven unchanged, the operator's values are then DROPPED from a
        // staff payload, so the merge keeps the stored bytes for them.
        const merged = { ...withoutUnchangedOperatorKeys(fields, tier) };
        if (isPlainObject(merged.sender)) {
          // Keep the saved address bytes even if an older form carries it
          // with different case or spacing. Other sender fields still merge.
          merged.sender = { ...merged.sender };
          delete merged.sender.email;
        }
        // MERGE the payload over the stored doc, then validate the RESULT:
        // the validator accepts a partial shape, so validating (or writing)
        // the payload alone would let a partial save erase venue/legal/etc.
        written = deepMerge(stored, merged);
        if (typeof written.comingSoonPage?.message === 'string') {
          // Stored rich text, like a content block's, is the sanitized HTML.
          written.comingSoonPage = { ...written.comingSoonPage, message: sanitizeRichTextHtml(written.comingSoonPage.message) };
        }
        const sentMap = merged.venue?.map ?? {};
        const reset = VENUE_MAP_RESETTABLE_KEYS.filter((key) => sentMap[key] === null);
        if (reset.length) {
          // The settings editor sends null to reset one choice to its default.
          const map = { ...written.venue.map };
          for (const key of reset) delete map[key];
          written.venue = { ...written.venue, map };
        }
        // The merge already preserves a stored verification record (the
        // payload was proven not to carry any of its fields). Keep that
        // record only while the sender email is the same address. A
        // different address has not been verified.
        const storedSender = isPlainObject(stored.sender) ? stored.sender : {};
        const writtenSender = isPlainObject(written.sender) ? written.sender : {};
        const sameEmail = normalizeSenderField('email', writtenSender.email)
          === normalizeSenderField('email', storedSender.email);
        const verification = sameEmail
          ? {
            domainVerified: storedSender.domainVerified === true,
            domainVerifiedAt: storedSender.domainVerifiedAt ?? null,
          }
          : {
            domainVerified: false,
            domainVerifiedAt: null,
            domainVerifiedBy: null,
            domainVerifiedDomain: null,
          };
        if (sameEmail && 'domainVerifiedBy' in storedSender) {
          verification.domainVerifiedBy = storedSender.domainVerifiedBy ?? null;
        }
        if (sameEmail && 'domainVerifiedDomain' in storedSender) {
          verification.domainVerifiedDomain = storedSender.domainVerifiedDomain ?? null;
        }
        written.sender = { ...writtenSender, ...verification };
        written.days = eventDaysInDateOrder(written.days);
        const verdict = validate(written);
        if (!verdict.ok) throw new MergedConfigInvalidError(verdict.errors);
        const dayErrors = await removedDayTickets({ db, tx, stored, written });
        if (dayErrors.length > 0) throw new MergedConfigInvalidError(dayErrors);
        const references = await removedPlaceReferences({ db, tx, stored, written });
        if (references.length > 0) {
          const places = [...new Set(references.map((reference) => reference.placeId))];
          const sessions = references.map((reference) => reference.title).join(', ');
          throw new MergedConfigInvalidError([
            `venue.places: cannot remove ${places.map((id) => `"${id}"`).join(', ')} because `
              + `live or draft sessions still use it (${sessions})`,
          ]);
        }
      }
      if (['theme', 'event', 'organizer', 'email'].includes(docId)) {
        await requireAvailableMediaReferences({ db, tx, fields: written, prefix: docId === 'theme' ? 'theme.' : '' });
      }
      // A repeated or concurrent save of the same values changes nothing the
      // build reads, so it asks for no second rebuild.
      rebuilt = false;
      if (rebuild) {
        const before = await tx.get(ref);
        rebuilt = siteSettings !== null || !isDeepStrictEqual(stripStamps(before.exists ? before.data() : {}), stripStamps(written));
      }
      const at = new Date(now());
      writeConfigVersion({ tx, ref, historyRef, docPath, fields: written, at, actor });
      if (siteSettings) {
        writeConfigVersion({
          tx, ref: siteSettings.ref, historyRef: siteHistoryRef, docPath: 'config/event', fields: siteSettings.fields, at, actor,
        });
      }
      // The publish-queue row that carries the site rebuild's status, written
      // with the save as cmsSetSiteLaunch writes one (functions/src/cms/launch.cjs).
      if (rebuilt) {
        tx.create(rebuild, {
          status: 'done', request: {}, config: docId, progress: {}, plannedChunks: 0,
          requestedBy: actor.email, requestedAt: at, updatedAt: at, finishedAt: at,
        });
      }
      saved = stripStamps(written);
      return at.toISOString();
    });
  } catch (err) {
    if (err?.httpError) return { ok: false, ...err.httpError };
    if (err instanceof EditConflict) return editConflictResult(err);
    if (err instanceof MergedConfigInvalidError) {
      return { ok: false, status: 400, code: 'bad-request', message: err.message };
    }
    if (err instanceof ConfigFieldRefusedError) {
      return { ok: false, status: 403, code: 'forbidden', message: err.message };
    }
    if (err instanceof SettingsConflictError) {
      return { ok: false, status: 409, code: 'settings-conflict', message: err.message };
    }
    throw err;
  }
  return { ok: true, docPath, updatedAt, rebuilt, saved };
}

/**
 * One `field: message` for each address this save changes to one whose host
 * cannot receive mail. An address that was already stored does not stop an
 * unrelated save.
 */
async function mailProblems({ docId, payload, expected, mailProblem }) {
  if (docId === 'mail') {
    const known = new Set((Array.isArray(expected?.recipients) ? expected.recipients : []).map(normalizeEmail));
    const added = (Array.isArray(payload.recipients) ? payload.recipients : [])
      .filter((address) => isEmailAddress(address) && !known.has(normalizeEmail(address)));
    const answers = await Promise.all(added.map(async (address) => [address, await mailProblem(address)]));
    return answers.filter(([, problem]) => problem).map(([address, problem]) => `recipients: ${address}: ${problem}`);
  }
  const at = (doc, path) => normalizeEmail(path.split('.').reduce((value, key) => value?.[key], doc));
  const changed = (MAIL_SETTINGS[docId] ?? [])
    .map((path) => [path, at(payload, path)])
    .filter(([path, address]) => isEmailAddress(address) && address !== at(expected, path));
  const found = await Promise.all(changed.map(async ([path, address]) => [path, await mailProblem(address)]));
  return found.filter(([, problem]) => problem).map(([path, problem]) => `${path}: ${problem}`);
}

/**
 * Shared handler factory: one panel-writable doc id per handler, payload
 * under the body key of the same name (e.g. `POST { theme: {...} }`).
 *
 * @param {{ docId: string, action: string }} target
 * @param {{ db: object,
 *           auth: { verifyIdToken: (t: string) => Promise<object> },
 *           getConfig: () => Promise<object>,
 *           mailProblem: (address: string) => Promise<string|null>,
 *           env?: Record<string, string|undefined>, fetchImpl?: typeof fetch,
 *           notifyOperator?: (event: object) => Promise<unknown>,
 *           now?: () => number, log?: Pick<Console, 'warn'|'error'> }} deps
 */
function createConfigWriteHandler({ docId, action }, {
  db, auth, getConfig, mailProblem, env = process.env, fetchImpl, notifyOperator, now = Date.now, log = console,
}) {
  // An unknown doc id falls to the strictest tier; applyConfigWrite then
  // refuses it by name, so the two refusals agree on who gets past the gate.
  const tier = CONFIG_DOC_TIERS[docId] ?? 'operator';
  return async function handler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const body = req.body?.[docId];
    if (!isPlainObject(body)) return badRequest(res, `${docId}: must be an object`);
    const isSettingsEdit = docId === 'event' || docId === 'features';
    const payload = isSettingsEdit ? body.changes : body;
    // Theme, badges, organizer and email: the doc as the editor opened it. Omitted: last save wins.
    const expected = isSettingsEdit ? body.expected : req.body?.expected;
    if (!isSettingsEdit && expected !== undefined && !isPlainObject(expected)) {
      return badRequest(res, 'expected: must be an object');
    }
    if (isSettingsEdit && (!isPlainObject(payload) || !isPlainObject(expected))) {
      return sendError(res, 409, 'settings-conflict',
        'Open this page in a new tab to load the current settings editor. Reapply your edits there and save.');
    }

    const unreachable = await mailProblems({ docId, payload, expected, mailProblem });
    if (unreachable.length > 0) return badRequest(res, unreachable.join('; '));

    // The tier rides on the actor: a staff CHANGE to an operator-only key is
    // refused inside the transaction, by name, against the stored values.
    const actor = { uid: gate.uid, email: gate.email, tier: gate.tier };
    // Only a site with a publisher gets a queue row; elsewhere the next deploy
    // rebuilds the snapshot (docs/DEPLOY_RUNBOOK.md, site publisher).
    const rebuild = SNAPSHOT_CONFIG_DOCS.has(docId) && resolvePublisherConfig(env).configured
      ? db.collection('cmsPublishQueue').doc() : null;
    let result;
    try {
      result = await applyConfigWrite({ db, docId, payload, expected, actor, now, rebuild });
    } catch (err) {
      log.error(`${action} write failed`, err);
      return internal(res, 'The configuration could not be saved. Keep this page open and contact support for help.');
    }
    if (!result.ok) return sendError(res, result.status, result.code, result.message, result.details);
    if (result.unchanged) return res.status(200).json({ docPath: result.docPath });

    try {
      await logAdminAction({ db, action, docPath: result.docPath, actor, now, log });
    } catch (err) {
      log.warn('admin_logs write failed', err);
    }
    // Fail-soft, as after a content publish: the save committed, and a failed
    // rebuild alerts the operator; visitors read the live document meanwhile.
    const publisher = result.rebuilt
      ? await requestSitePublish({ db, queueId: rebuild.id, env, fetchImpl, notifyOperator, now, log }) : undefined;
    res.status(200).json({
      docPath: result.docPath,
      ...(['event', 'email', 'mail'].includes(docId) ? { updatedAt: result.updatedAt } : {}),
      // A checked save of the whole doc can keep another editor's fields, so
      // the editor is told what is stored (#1815).
      ...(['theme', 'email', 'mail'].includes(docId) && expected !== undefined ? { saved: result.saved } : {}),
      ...(result.rebuilt ? { queueId: rebuild.id, publisher } : {}),
    });
  };
}

const createUpdateEventConfigHandler = (deps) =>
  createConfigWriteHandler({ docId: 'event', action: 'updateEventConfig' }, deps);
const createUpdateFeaturesHandler = (deps) =>
  createConfigWriteHandler({ docId: 'features', action: 'updateFeatures' }, deps);
const createUpdateThemeHandler = (deps) =>
  createConfigWriteHandler({ docId: 'theme', action: 'updateTheme' }, deps);
const createUpdateBadgesHandler = (deps) =>
  createConfigWriteHandler({ docId: 'badges', action: 'updateBadges' }, deps);
const createUpdateOrganizerHandler = (deps) =>
  createConfigWriteHandler({ docId: 'organizer', action: 'updateOrganizer' }, deps);
const createUpdateEmailDesignHandler = (deps) =>
  createConfigWriteHandler({ docId: 'email', action: 'updateEmailDesign' }, deps);
const createUpdateSiteMailHandler = (deps) =>
  createConfigWriteHandler({ docId: 'mail', action: 'updateSiteMail' }, deps);

/**
 * Deployable exports: updateEventConfig,
 * updateFeatures, updateTheme, updateBadges, updateOrganizer, updateEmailDesign, updateSiteMail. firebase-functions and
 * firebase-admin are required lazily HERE ONLY (house rule).
 */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return withPublisherNotifier({ db, auth: getAuth(), getConfig: () => getEventConfig({ db }), mailProblem: mailAddressProblem });
  };

  const { withEventCors } = require('../core/http.cjs');

  const expose = (create) =>
    onRequest({ region, secrets: publisherNotificationSecrets() }, withEventCors(async (req, res) => {
      await create(buildDeps())(req, res);
    }));

  return {
    updateEventConfig: expose(createUpdateEventConfigHandler),
    updateFeatures: expose(createUpdateFeaturesHandler),
    updateTheme: expose(createUpdateThemeHandler),
    updateBadges: expose(createUpdateBadgesHandler),
    updateOrganizer: expose(createUpdateOrganizerHandler),
    updateEmailDesign: expose(createUpdateEmailDesignHandler),
    updateSiteMail: expose(createUpdateSiteMailHandler),
  };
}

module.exports = {
  createUpdateEventConfigHandler,
  createUpdateFeaturesHandler,
  createUpdateThemeHandler,
  createUpdateBadgesHandler,
  createUpdateOrganizerHandler,
  createUpdateEmailDesignHandler,
  createUpdateSiteMailHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    applyConfigWrite,
    findReadOnlyViolations,
    removedPlaceReferences,
    venuePlaceIds,
    findUnknownEventKeys,
    deepMerge,
    stripStamps,
    createConfigWriteHandler,
    findOperatorKeyChanges,
    applyBadgePolicyTier,
    BADGE_POLICY_KEYS,
    senderChanged,
    WRITABLE_CONFIG_DOCS,
    CONFIG_DOC_TIERS,
    SENDER_EDITABLE_FIELDS,
    TIER_A_FIELDS,
    EVENT_EDITABLE_KEYS,
    SENDER_VERIFICATION_FIELDS,
    STAMP_FIELDS,
  },
};

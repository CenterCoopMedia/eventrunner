'use strict';

const { mergeOpenedFields, ConfirmationConflict, EditConflict } = require('../core/confirmation.cjs');

/**
 * Content-block endpoints under the two-revision publish model
 * (ADR 0001, decision 4; issue #12).
 *
 *   cmsCreateContent  admin POST — new draft; 409 if the doc exists
 *   cmsUpdateContent  admin POST — merge onto the draft (forking one from
 *                     the live doc if only that exists); DRAFTS ONLY.
 *                     `moveTo` gives a small event that was never published
 *                     another address
 *   cmsDeleteContent  admin POST — removes live + draft in one transaction
 *   cmsMoveContent    admin POST — recovers and publishes a block
 *   cmsMoveContentAsDraft admin POST — recovers a block as a dirty draft
 *
 * cmsContent docs are keyed section+field: the doc id is
 * `<section>__<field>` and both keys are stored as content fields, so a
 * (section, field) pair can never map to two docs. The other GENERIC
 * collections address docs by explicit docId; cmsPages/cmsUpdates are out
 * of scope here (see GENERIC_COLLECTIONS).
 *
 * Saves and draft recovery write drafts only. Immediate recovery publishes
 * the moved block and keeps any separate unpublished changes in its draft.
 */

const { requireAdmin } = require('../core/auth.cjs');
const { AlreadyPostedError } = require('../core/createOnce.cjs');
const { sendError, badRequest, notFound, methodNotAllowed } = require('../core/errors.cjs');
const { BLOCK_TYPES } = require('shared/blockTypes');
const { draftCollectionFor, requiredBlockErrors } = require('./blockTypes.cjs');
const { MAX_LATEST_UPDATES_COUNT, validLatestUpdatesCount } = require('shared/update');
const { builtInSectionBlockTypes, heldBlockTypes, sectionBlockTypes, sectionHasRoom } = require('shared/pageEditing');
const { captionPlacementErrors } = require('shared/imageCaption');
const { isStarterContent } = require('shared/seed');
const { readsSettings, withSettings } = require('shared/settingsContent');
const {
  writeDraft,
  deleteBoth,
  requireSeenRecord,
  logAdminAction,
  contentFieldsOf,
  isValidDocId,
  isAlreadyExistsError,
  draftStamp,
  isAlreadyLive,
  DRAFTS_CHANGED,
  internals: storeInternals,
} = require('./store.cjs');
const { validateSpeakerReferences, findMissingSpeakerIds } = require('../speakers/references.cjs');
const { holdsBlock, ownVisible, sectionTokenRef, ensureSectionToken, visitorSectionStates } = require('./sectionVisibility.cjs');
const {
  validateSessionStructure,
  normalizeSessionRecordingUrl,
  checkSessionDeletable,
  dropGoneReferences,
} = require('../schedule/sessions.cjs');
const {
  ORGANIZATIONS_COLLECTION,
  organizationSlugError,
  slugTakenMessage,
  validateOrganizationFields,
} = require('./organizations.cjs');
const { TIMELINE_COLLECTION, validateTimelineFields } = require('./timeline.cjs');
const {
  SMALL_EVENTS_COLLECTION,
  smallEventSlugError,
  validateSmallEventFields,
} = require('shared/smallEvent');
const { EVENT_PRIVATE } = require('../events/meeting.cjs');
const { SIGNUPS, TOTALS } = require('../events/signup.cjs');
const { hasRichTextContent } = require('shared/richTextContent');
const { readOrganizationAccess, removeOrganizationAccess } = require('./organizationRepresentatives.cjs');
const { sanitizeRichTextFields, sanitizeRichTextHtml } = require('./richText.cjs');
const { collectionVariantErrors } = require('shared/contentLanguages');
const { raiseContentVersions } = require('./contentVersions.cjs');
const { writePendingDelta } = require('./pendingCounts.cjs');
const {
  publisherNotificationSecrets, requestRemovalRebuild, requestSitePublish, withPublisherNotifier,
} = require('./publisher.cjs');

const SECTION_FIELD_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const PAGE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PAGES_COLLECTION = 'cmsPages';
const PAGES_DRAFTS = 'cmsPages_drafts';
const CONTENT_SECTION_LOCKS = 'cmsContentSectionLocks';

/**
 * Sentinel value a caller may set on a `fields` key to explicitly drop that
 * key from the merged result — see omitDeletedFields. cmsUpdateContent
 * merges its submitted `fields` ONTO the prior draft/live doc's fields (so a
 * partial edit does not have to resend every field), which otherwise has no
 * way to ever remove a key: switching a cmsContent block's type client-side
 * (apps/web/src/admin) leaves the old type's now-irrelevant value fields
 * (e.g. an faq_item's `answer`) stranded on the doc forever. A caller that
 * knows a key should disappear sets it to this sentinel instead of a real
 * value.
 */
const DELETE_FIELD_SENTINEL = '__cms_delete_field__';

/**
 * The seed's own bookkeeping, cleared by every admin write
 * ("editing a block clears the flag"). The merge below starts from the
 * stored document, flag included, and carrying the flag through an edit
 * left every edited block reading as the seed's — init overwrote it on a
 * re-run, and the home page kept replacing an operator's When fact with the
 * live range (adversarial review, 2026-09-24). A create never seeds either,
 * whatever the payload claims.
 */
const SEED_FIELDS = Object.freeze(['seeded', 'seededAt']);

/** @param {object} fields @returns {object} the fields without the seed's bookkeeping */
function withoutSeedFlag(fields) {
  const out = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!SEED_FIELDS.includes(key)) out[key] = value;
  }
  return out;
}

/**
 * Drop every key in `fields` whose value is DELETE_FIELD_SENTINEL. Applied
 * to the fully-merged field set right before it is written, so a caller can
 * clear a stale key from the prior doc even though the merge above
 * otherwise preserves anything it does not mention.
 *
 * @param {object} fields
 * @returns {object}
 */
function omitDeletedFields(fields) {
  const out = {};
  for (const [key, value] of Object.entries(fields || {})) {
    if (value !== DELETE_FIELD_SENTINEL) out[key] = value;
  }
  return out;
}

/**
 * The publishable collections these generic endpoints may write. cmsPages
 * and cmsUpdates are deliberately EXCLUDED: their drafts must go through
 * cmsSavePage / cmsSaveUpdate (and cmsDeletePage / cmsDeleteUpdate), whose
 * validators enforce §5.2 BLOCK_TYPES and the updates shape — a generic
 * writer here would let an unvalidated draft reach publish verbatim.
 */
const GENERIC_COLLECTIONS = Object.freeze([
  'cmsContent',
  'cmsSchedule',
  'cmsOrganizations',
  'cmsTimeline',
  'cmsEvents',
]);

/**
 * Resolve the target doc from a request body. cmsContent is keyed
 * section+field; the other GENERIC_COLLECTIONS take an explicit docId.
 * Returns extraFields so section/field ride along as content fields on
 * cmsContent docs.
 *
 * @param {object} body
 * @returns {{ ok: true, collection: string, docId: string, extraFields: object } |
 *           { ok: false, message: string }}
 */
function resolveTarget(body) {
  const collection = typeof body?.collection === 'string' ? body.collection : 'cmsContent';
  if (!GENERIC_COLLECTIONS.includes(collection)) {
    if (collection === 'cmsPages' || collection === 'cmsUpdates') {
      return {
        ok: false,
        message: collection === 'cmsPages'
          ? 'cmsPages drafts must go through cmsSavePage / cmsDeletePage.'
          : 'cmsUpdates drafts must go through cmsSaveUpdate / cmsDeleteUpdate.',
      };
    }
    return { ok: false, message: `Unknown collection. Writable here: ${GENERIC_COLLECTIONS.join(', ')}.` };
  }
  if (collection === 'cmsContent') {
    const { section, field } = body || {};
    if (typeof section !== 'string' || !SECTION_FIELD_RE.test(section) ||
        typeof field !== 'string' || !SECTION_FIELD_RE.test(field)) {
      return { ok: false, message: 'cmsContent docs are keyed by section and field (letters, digits, _ and -).' };
    }
    return { ok: true, collection, docId: `${section}__${field}`, extraFields: { section, field } };
  }
  if (!isValidDocId(body?.docId)) {
    return { ok: false, message: `${collection} requires a valid docId.` };
  }
  return { ok: true, collection, docId: body.docId, extraFields: {} };
}

/**
 * Caller-supplied content fields: a plain object whose keys never collide
 * with the publish model's bookkeeping (store RESERVED_FIELDS) — a client
 * must not be able to hand-set `revision` or `status`.
 *
 * @param {unknown} fields
 * @returns {{ ok: true, fields: object } | { ok: false, message: string }}
 */
function validateFields(fields) {
  if (fields === undefined) return { ok: true, fields: {} };
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
    return { ok: false, message: 'fields must be an object.' };
  }
  const reserved = Object.keys(fields).filter((k) => storeInternals.RESERVED_FIELDS.includes(k));
  if (reserved.length > 0) {
    return { ok: false, message: `fields may not set reserved keys: ${reserved.join(', ')}.` };
  }
  return { ok: true, fields };
}

/**
 * Referential integrity at the session-save seam (ADR 0001, decision 8).
 *
 * `cmsSchedule.speakerIds[]` is a foreign key into the canonical
 * `speakers` store, and Firestore enforces nothing: a typo'd or stale id
 * in an admin payload would otherwise be written and only surface as a
 * blank name on the public schedule. So every session save reads each id
 * and REJECTS the write, naming the id, when the speaker does not exist.
 * Rejecting is right rather than silently dropping — an id nobody meant to
 * send is a bug to surface, not data to discard. A restore is the exception:
 * withoutGoneReferences runs before this check.
 *
 * The check runs over the RESULT of the merge, not just the payload: a
 * session whose stored draft already names a missing speaker must not be
 * quietly re-saved with the dangling reference intact.
 *
 * It also runs INSIDE the transaction that writes the draft, and that is
 * load-bearing rather than tidy. As a pre-check it was only advisory:
 * deleteSpeaker could commit between the check and the write, and its
 * transaction queries the sessions and drafts that exist at that moment —
 * a draft written a heartbeat later still named the deleted speaker, with
 * no reconciliation left in the system to notice. Reading `speakers/{id}`
 * in the write transaction puts those documents in its read set, so a
 * concurrent delete aborts this transaction; the retry re-reads, finds the
 * speaker gone, and rejects the save.
 *
 * The returned `fields` carry the NORMALIZED `speakerIds`, which is what
 * the caller persists: `speakerIds: null` validates as "no references"
 * but must be stored as `[]` so the stored shape is always `string[]`.
 *
 * Only cmsSchedule carries speaker references today. No block type in the
 * §5.2 registry embeds a speaker list, so cmsSavePage has nothing to
 * validate; when one lands, it calls the same helper.
 *
 * @returns {Promise<{ ok: true, fields: object } | { ok: false, message: string }>}
 */
async function checkSpeakerReferences({ db, tx = null, collection, fields }) {
  if (collection !== 'cmsSchedule') return { ok: true, fields };
  if (!Object.prototype.hasOwnProperty.call(fields, 'speakerIds')) return { ok: true, fields };
  const verdict = await validateSpeakerReferences({ db, tx, value: fields.speakerIds });
  if (!verdict.ok) return { ok: false, message: verdict.errors.join('; ') };
  return { ok: true, fields: { ...fields, speakerIds: verdict.speakerIds } };
}

/** The fields a save stores, and for a restored session what they leave out (dropGoneReferences). */
async function withoutGoneReferences({ db, tx, collection, restore, fields }) {
  if (restore !== true || collection !== 'cmsSchedule') return { fields, leftOut: null };
  return dropGoneReferences({ db, tx, fields });
}

/**
 * The session structure seam (design brief §4.6): `track` and `parentId`.
 *
 * Same shape as the speaker seam beside it, and for the same reasons — the
 * check runs over the RESULT of the merge (a session whose stored draft
 * already names a missing parent must not be quietly re-saved with the
 * dangling reference intact), and it reads inside the write transaction, so
 * a parent deleted or re-parented mid-save aborts this write rather than
 * slipping past a check that has already run.
 *
 * Like the speaker seam, the returned `fields` are what the caller
 * persists: a `recordingUrl` that passed the check comes back in canonical
 * form (normalizeSessionRecordingUrl). Normalizing here rather than in the
 * validator keeps validateSessionStructure a pure verdict, and normalizing
 * AFTER the verdict rather than before means nothing unsafe is ever tidied
 * into looking safe — a refused value never reaches this line.
 *
 * @param {{ db: object, tx?: object, collection: string, docId: string, fields: object }} args
 * @returns {Promise<{ ok: true, fields: object } | { ok: false, message: string }>}
 */
async function checkSessionStructure({ db, tx = null, collection, docId, fields }) {
  if (collection !== 'cmsSchedule') return { ok: true, fields };
  const verdict = await validateSessionStructure({ db, tx, docId, fields });
  if (!verdict.ok) return verdict;
  return { ok: true, fields: normalizeSessionRecordingUrl(fields) };
}

/**
 * A sponsor package's limit, when set, is a whole number of sponsors (issue
 * #193): the page draws "Open to N sponsors" only for one, so any other
 * value would be saved, published, and then silently not shown. The
 * deletion sentinel clears it.
 *
 * @param {object} fields the block's fields as they will be stored
 * @returns {string[]}
 */
function sponsorPackageErrors(fields) {
  if (!fields || fields.blockType !== 'sponsor_package') return [];
  const { limit } = fields;
  if (limit === undefined || limit === null || limit === DELETE_FIELD_SENTINEL) return [];
  if (Number.isSafeInteger(limit) && limit >= 1) return [];
  return ['limit: must be a whole number of 1 or more. Leave it empty for no limit.'];
}

function latestUpdatesErrors({ blockType, label, count }) {
  if (blockType !== 'latest_updates') return [];
  const errors = [];
  if (label != null && label !== DELETE_FIELD_SENTINEL && typeof label !== 'string') {
    errors.push('label: must be text.');
  }
  if (count != null && count !== DELETE_FIELD_SENTINEL && !validLatestUpdatesCount(count)) {
    errors.push(`count: must be a whole number from 1 to ${MAX_LATEST_UPDATES_COUNT}.`);
  }
  return errors;
}

/**
 * Block-shape contracts at the content-write seam (design brief §2.1.1).
 *
 * Required fields come from the block registry, and the stat block keeps
 * its more specific evidence contract. This is the server boundary shared
 * by an editor save, a restore, and a direct endpoint call.
 *
 * The check runs over the RESULT of the merge, exactly like the speaker
 * reference check: what matters is the block that ends up stored, not the
 * half of it this particular request happened to send.
 *
 * Only cmsContent carries blocks. A stat block already stored in the legacy
 * `{ value, label }` shape is untouched — it publishes and renders as it
 * always did; what it cannot do any more is be written that way.
 *
 * @param {{ collection: string, fields: object }} args
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
function checkBlockContract({ collection, fields }) {
  const errors = collectionVariantErrors(fields, collection);
  if (collection === 'cmsContent') {
    errors.push(...requiredBlockErrors(fields), ...sponsorPackageErrors(fields), ...latestUpdatesErrors(fields));
    if (fields.blockType === 'image') errors.push(...captionPlacementErrors(fields));
  }
  if (errors.length > 0) return { ok: false, message: errors.join('; ') };
  return { ok: true };
}

/**
 * Check the section's type and capacity rules before adding a block. Creates
 * and moves write the same section lock after all reads, so a concurrent
 * addition is included in the next capacity check.
 */
async function checkContentCreateSection({ db, tx, collection, pageId, sectionId, blockTypes }) {
  if (collection !== 'cmsContent') return { ok: true, lock: null };
  if (!PAGE_ID_RE.test(pageId ?? '')) {
    return { ok: false, message: 'pageId: must name the page that owns this content section.' };
  }

  // Content rows are keyed and counted by sectionId alone. The lock must use
  // that same namespace, or two pages that name the same section can pass the
  // count concurrently while reading and writing different lock documents.
  const lockRef = db.collection(CONTENT_SECTION_LOCKS).doc(sectionId);
  const [draftPage, livePage, lockSnap] = await tx.getAll(
    db.collection(PAGES_DRAFTS).doc(pageId),
    db.collection(PAGES_COLLECTION).doc(pageId),
    lockRef,
  );
  const page = draftPage.exists ? draftPage.data() : livePage.exists ? livePage.data() : null;
  const section = Array.isArray(page?.sections)
    ? page.sections.find((entry) => entry?.id === sectionId)
    : null;
  if (!section) {
    return {
      ok: false,
      message: `section: "${sectionId}" does not exist on page "${pageId}".`,
    };
  }
  const allowed = sectionBlockTypes({ ...page, id: pageId }, section, Object.keys(BLOCK_TYPES));
  const unsupported = blockTypes.findIndex((type) => !allowed.includes(type));
  if (unsupported !== -1) {
    return {
      ok: false,
      message: 'blockType: this section cannot show that type. Choose another type.',
    };
  }
  if (!Number.isInteger(section.maxBlocks) || section.maxBlocks < 1) {
    return {
      ok: false,
      message: 'blockType: this section has no block limit. Set its most blocks on the page, then try again.',
    };
  }

  const { blocks, revisions } = await readSectionRevisions(db, tx, sectionId);
  const pageWithId = { ...page, id: pageId };
  const held = heldBlockTypes([...revisions.values()], pageWithId, section);
  if (!blockTypes.every((type) => sectionHasRoom(pageWithId, section, held, type))) {
    const secondLeadImage = blockTypes.includes('image') && held.includes('image')
      && sectionId === 'hero' && builtInSectionBlockTypes(pageWithId, section) !== null;
    return {
      ok: false,
      message: secondLeadImage
        ? 'blockType: the home hero shows one picture. Edit or replace its image block.'
        : `blockType: this section already has its maximum of ${section.maxBlocks} blocks. Remove one first.`,
    };
  }

  const priorSequence = lockSnap.exists && Number.isSafeInteger(lockSnap.data()?.sequence)
    ? lockSnap.data().sequence
    : 0;
  return {
    ok: true,
    blocks,
    lock: {
      ref: lockRef,
      data: { pageId, sectionId, sequence: priorSequence + 1 },
    },
  };
}

/**
 * Organization fields at the content-write seam (issue #192): types,
 * lengths, the website's scheme and the logo's path shape, judged on the
 * MERGED result like the seams above (functions/src/cms/organizations.cjs).
 * `sent` is the request's own `fields`, which decides whether the profile
 * fields the editor does not show are checked at all. The returned `fields`
 * are trimmed and the website canonical, and they are what the caller
 * stores. A no-op for every other collection.
 *
 * @param {{ collection: string, fields: object, sent: object }} args
 * @returns {{ ok: true, fields: object } | { ok: false, message: string }}
 */
function checkOrganizationFields({ collection, fields, sent }) {
  if (collection !== ORGANIZATIONS_COLLECTION) return { ok: true, fields };
  const verdict = validateOrganizationFields(fields, sent);
  if (!verdict.ok) return { ok: false, message: verdict.errors.join('; ') };
  return verdict;
}

/**
 * Timeline entry fields at the content-write seam (issue #194): the year,
 * the title and the description, judged on the MERGED result like the seams
 * above (functions/src/cms/timeline.cjs). `sent` is the request's own
 * `fields`: a key in it outside the entry's field set is refused, and a
 * stray key only the stored document carries is dropped. The returned
 * `fields` are trimmed, and they are what the caller stores. A no-op for
 * every other collection.
 *
 * @param {{ collection: string, fields: object, sent: object }} args
 * @returns {{ ok: true, fields: object } | { ok: false, message: string }}
 */
function checkTimelineFields({ collection, fields, sent }) {
  if (collection !== TIMELINE_COLLECTION) return { ok: true, fields };
  const verdict = validateTimelineFields(fields, sent);
  if (!verdict.ok) return { ok: false, message: verdict.errors.join('; ') };
  return verdict;
}

/**
 * Small event fields at the content-write seam, judged on the
 * MERGED result like the seams above (shared/smallEvent). The description is
 * sanitized here because the sanitizer is server code; markup with nothing
 * to read in it is stored as no description. A no-op for every other
 * collection.
 *
 * @param {{ collection: string, fields: object }} args
 * @returns {{ ok: true, fields: object } | { ok: false, message: string }}
 */
function checkSmallEventFields({ collection, fields }) {
  if (collection !== SMALL_EVENTS_COLLECTION) return { ok: true, fields };
  const clean = { ...fields };
  if (typeof clean.description === 'string') {
    const html = sanitizeRichTextHtml(clean.description);
    clean.description = hasRichTextContent(html) ? html : null;
  }
  // The Spanish description is rich text too, and is cleaned the same way.
  const spanish = clean.translations?.es;
  if (spanish && typeof spanish === 'object' && !Array.isArray(spanish) && typeof spanish.description === 'string') {
    const html = sanitizeRichTextHtml(spanish.description);
    const { description: _dropped, ...rest } = spanish;
    clean.translations = { ...clean.translations, es: hasRichTextContent(html) ? { ...rest, description: html } : rest };
  }
  const verdict = validateSmallEventFields(clean);
  if (!verdict.ok) return { ok: false, message: verdict.errors.join('; ') };
  return verdict;
}

// The other fields each check needs before it returns one field's stored form.
const FIELD_CHECKS = Object.freeze({
  [ORGANIZATIONS_COLLECTION]: (field) => validateOrganizationFields({ name: 'Name', ...field }, field),
  [TIMELINE_COLLECTION]: (field) => validateTimelineFields({ year: 2000, title: 'Title', image: 'cms-images/image.png', alt: 'Image', ...field }),
  [SMALL_EVENTS_COLLECTION]: (field) => checkSmallEventFields({
    collection: SMALL_EVENTS_COLLECTION, fields: { title: 'Title', image: 'cms-images/image.png', ...field },
  }),
  cmsSchedule: (field) => ({ ok: true, fields: normalizeSessionRecordingUrl(field) }),
});

/**
 * One field's value in the form a save stores it, for comparison only. A
 * deletion marker, an empty field and an absent one are the same value. A
 * value the save would refuse stays as it is; the checks after the merge
 * name its problem.
 */
function storedForm({ collection, blockType, key, value }) {
  const field = { [key]: value === undefined || value === DELETE_FIELD_SENTINEL ? null : value };
  const verdict = Object.hasOwn(FIELD_CHECKS, collection)
    ? FIELD_CHECKS[collection](field)
    : { ok: true, fields: sanitizeRichTextFields({ blockType, ...field }) };
  return (verdict.ok ? verdict.fields[key] : field[key]) ?? undefined;
}

/** Whether a stored small event already has every one of these values. */
function alreadyHolds(stored, fields) {
  if (Object.keys(fields).length === 0) return false;
  const clean = (source) => JSON.stringify(checkSmallEventFields({ collection: SMALL_EVENTS_COLLECTION, fields: source }).fields);
  const current = contentFieldsOf(stored);
  const merged = clean({ ...current, ...fields });
  return merged !== undefined && merged === clean(current);
}

/** The refusal for a new document id that cannot be its page address, or null. */
function pageAddressError(collection, docId) {
  if (collection === ORGANIZATIONS_COLLECTION) return organizationSlugError(docId);
  if (collection === SMALL_EVENTS_COLLECTION) return smallEventSlugError(docId);
  return null;
}

/**
 * The words a create meets when its document already exists. For an
 * organization (#193) or a small event the id is its page address, so the
 * refusal names the slug, at the save, where the editor puts it on the Page
 * address field.
 */
function alreadyExistsMessage(collection, docId) {
  if (collection === SMALL_EVENTS_COLLECTION) return `slug: another event already uses "${docId}"`;
  return collection === ORGANIZATIONS_COLLECTION
    ? slugTakenMessage(docId)
    : 'That document already exists; use cmsUpdateContent.';
}

/**
 * An HTTP-shaped rejection thrown from inside a transaction body, so a
 * refusal aborts the transaction (writing nothing) instead of returning a
 * verdict the caller would have to unwind by hand.
 */
class RequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'RequestError';
    this.httpError = { status, code, message };
  }
}

/** The next `reviewRevision` of a pitch, so an open review page sees the change. */
function nextReviewRevision(pitch) {
  const { reviewRevision } = pitch.data();
  return (Number.isSafeInteger(reviewRevision) ? reviewRevision : 0) + 1;
}

/** The speakers a pitch's conversion names. One from before co-presenters has only `speakerId`. */
const convertedSpeakers = ({ speakerIds, speakerId }) => speakerIds ?? [speakerId].filter(Boolean);

/** A conversion without the `gone` speakers: the review page links to each one it names. */
function conversionWithout(conversion, gone) {
  const kept = (ids) => ids.filter((id) => !gone.includes(id));
  const speakerIds = kept(convertedSpeakers(conversion));
  return { ...conversion, speakerId: speakerIds[0] ?? null, speakerIds, createdSpeakerIds: kept(conversion.createdSpeakerIds ?? []) };
}

/** Shared admin-POST preamble. Sends the response itself on failure. */
async function gateAdminPost({ auth, db, getConfig }, req, res) {
  if (req.method !== 'POST') {
    methodNotAllowed(res, ['POST']);
    return null;
  }
  const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
  if (!verdict.ok) {
    sendError(res, verdict.status, verdict.code, verdict.message);
    return null;
  }
  return verdict;
}

/**
 * The fields that make two new records the same thing on the public page
 * (#2424), and what the editor says about it.
 */
const SAME_RECORD = Object.freeze({
  cmsSchedule: {
    keys: ['title', 'dayId', 'startTime', 'endTime', 'placeId', 'location', 'parentId'],
    message: 'A session with this title, day, time and place already exists. Nothing was saved. Open it in the list of sessions to change or publish it. To add another one, change the title, time or place.',
  },
  // Two copies of an event may both wait for a date, so one without a start is not compared.
  [SMALL_EVENTS_COLLECTION]: {
    needs: 'startsAt',
    keys: ['title', 'startsAt'],
    message: 'An event with this title and start already exists. Nothing was saved. Open it in the list of events to change or publish it. To add another one, change the title or the start.',
  },
  [TIMELINE_COLLECTION]: {
    keys: ['year', 'title'],
    message: 'A timeline entry with this year and title already exists. Nothing was saved. Open it in the timeline list to change or publish it. To add another one, change the title.',
  },
});

/**
 * Refuse a new record that is there already, as a draft or on the site: typed
 * again after a reload, or by two people at once. The editor gives each one a
 * free id, so the id alone does not catch it. A taken id has its own refusal.
 */
async function refuseSameRecord({ db, tx, collection, docId, fields }) {
  const rule = SAME_RECORD[collection];
  if (!rule || typeof fields.title !== 'string' || !fields.title || (rule.needs && !fields[rule.needs])) return;
  const found = await Promise.all([draftCollectionFor(collection), collection].map(
    (name) => tx.get(db.collection(name).where('title', '==', fields.title)),
  ));
  const same = (stored) => rule.keys.every((key) => (stored[key] || null) === (fields[key] || null));
  if (found.some((snap) => snap.docs.some((doc) => doc.id !== docId && same(doc.data())))) throw new AlreadyPostedError(rule.message);
}

/**
 * @param {{ db, auth, getConfig, now?: () => number, log?: Console }} deps
 */
function createCmsCreateContentHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function cmsCreateContent(req, res) {
    const actor = await gateAdminPost({ auth, db, getConfig }, req, res);
    if (!actor) return;
    const target = resolveTarget(req.body);
    if (!target.ok) return badRequest(res, target.message);
    const checked = validateFields(req.body?.fields);
    if (!checked.ok) return badRequest(res, checked.message);

    const { collection, docId, extraFields } = target;
    const addressError = pageAddressError(collection, docId);
    if (addressError) return badRequest(res, addressError);
    const restore = req.body?.restore === true;

    // ONE transaction: the live-doc existence check, the speaker-reference
    // reads, and the draft write. See checkSpeakerReferences — a reference
    // validated in a separate round trip is only advisory.
    //
    // The draft-side race is closed by the create() precondition inside
    // writeDraft (createOnly): two concurrent creates cannot both win —
    // the loser's ALREADY_EXISTS maps to the same 409 a pre-check would
    // have produced, instead of clobbering the first writer's draft.
    let docPath;
    let savedAt;
    let leftOut = null;
    try {
      docPath = await db.runTransaction(async (tx) => {
        const liveSnap = await tx.get(db.collection(collection).doc(docId));
        if (liveSnap.exists) {
          throw new RequestError(409, 'already-exists', alreadyExistsMessage(collection, docId));
        }
        // Deletions are applied BEFORE the reference check, so the check
        // runs on what will actually be written: a caller dropping
        // `speakerIds` entirely is removing the reference set, not
        // submitting a malformed one.
        const saved = await withoutGoneReferences({
          db,
          tx,
          collection,
          restore,
          fields: sanitizeRichTextFields(
            omitDeletedFields(withoutSeedFlag({ ...checked.fields, ...extraFields })),
          ),
        });
        leftOut = saved.leftOut;
        const references = await checkSpeakerReferences({ db, tx, collection, fields: saved.fields });
        if (!references.ok) throw new RequestError(400, 'bad-request', references.message);

        const contract = checkBlockContract({ collection, fields: references.fields });
        if (!contract.ok) throw new RequestError(400, 'bad-request', contract.message);

        const sectionRule = await checkContentCreateSection({
          db,
          tx,
          collection,
          pageId: req.body?.pageId,
          sectionId: extraFields.section,
          blockTypes: [references.fields.blockType],
        });
        if (!sectionRule.ok) throw new RequestError(400, 'bad-request', sectionRule.message);

        const organization = checkOrganizationFields({
          collection,
          fields: references.fields,
          sent: checked.fields,
        });
        if (!organization.ok) throw new RequestError(400, 'bad-request', organization.message);

        const timeline = checkTimelineFields({
          collection,
          fields: organization.fields,
          sent: checked.fields,
        });
        if (!timeline.ok) throw new RequestError(400, 'bad-request', timeline.message);

        const smallEvent = checkSmallEventFields({ collection, fields: timeline.fields });
        if (!smallEvent.ok) throw new RequestError(400, 'bad-request', smallEvent.message);

        const structure = await checkSessionStructure({
          db,
          tx,
          collection,
          docId,
          fields: smallEvent.fields,
        });
        if (!structure.ok) throw new RequestError(400, 'bad-request', structure.message);
        // A deleted record that someone brings back is wanted, whatever else is there.
        if (!restore) await refuseSameRecord({ db, tx, collection, docId, fields: structure.fields });
        // The pitch that made this session holds it again, unless staff
        // changed the pitch's decision while the session was gone.
        const pitches = restore && collection === 'cmsSchedule'
          ? (await tx.get(db.collection('session_pitches').where('deletedConversion.sessionId', '==', docId))).docs
            .filter((pitch) => {
              const { status, conversion, deletedConversion, reviewRevision } = pitch.data();
              return status === 'accepted' && !conversion && deletedConversion.deletedAtReviewRevision === reviewRevision;
            })
          : [];
        const goneSpeakers = await findMissingSpeakerIds({
          db, tx, speakerIds: pitches.flatMap((pitch) => convertedSpeakers(pitch.data().deletedConversion)),
        });

        const written = await writeDraft({
          db,
          tx,
          collection,
          docId,
          fields: structure.fields,
          visible: typeof req.body?.visible === 'boolean' ? req.body.visible : undefined,
          actor,
          now,
          createOnly: true,
        });
        if (sectionRule.lock) tx.set(sectionRule.lock.ref, sectionRule.lock.data);
        for (const pitch of pitches) {
          const { deletedAtReviewRevision, ...conversion } = pitch.data().deletedConversion;
          tx.update(pitch.ref, {
            conversion: conversionWithout(conversion, goneSpeakers),
            deletedConversion: null,
            reviewRevision: nextReviewRevision(pitch),
          });
        }
        savedAt = written.savedAt;
        return written.docPath;
      });
    } catch (err) {
      if (err?.httpError) {
        const { status, code, message } = err.httpError;
        return sendError(res, status, code, message);
      }
      if (err instanceof AlreadyPostedError) return sendError(res, err.status, err.code, err.message);
      if (isAlreadyExistsError(err)) {
        return sendError(res, 409, 'already-exists', alreadyExistsMessage(collection, docId));
      }
      throw err;
    }
    await logAdminAction({ db, action: 'cms-create-content', docPath, actor, now, log });
    res.status(200).json({ docPath, docId, status: 'dirty', savedAt, ...(leftOut ? { leftOut } : {}) });
  };
}

/** Every block in a section, live and draft, and each block's two revisions by id. */
async function readSectionRevisions(db, tx, sectionId) {
  const [liveBlocks, draftBlocks] = await Promise.all([
    tx.get(db.collection('cmsContent').where('section', '==', sectionId)),
    tx.get(db.collection('cmsContent_drafts').where('section', '==', sectionId)),
  ]);
  const revisions = new Map();
  for (const doc of liveBlocks.docs) revisions.set(doc.id, { live: doc.data(), draft: null });
  for (const doc of draftBlocks.docs) revisions.set(doc.id, { live: revisions.get(doc.id)?.live ?? null, draft: doc.data() });
  return { blocks: [...liveBlocks.docs, ...draftBlocks.docs], revisions };
}

/**
 * @param {{ db, auth, getConfig, now?: () => number, log?: Console }} deps
 */
function createCmsUpdateContentHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function cmsUpdateContent(req, res) {
    const actor = await gateAdminPost({ auth, db, getConfig }, req, res);
    if (!actor) return;
    const target = resolveTarget(req.body);
    if (!target.ok) return badRequest(res, target.message);
    const checked = validateFields(req.body?.fields);
    if (!checked.ok) return badRequest(res, checked.message);
    // The values the editor opened, keyed like `fields`. Omitted: last save wins.
    const expected = req.body?.expected;
    if (expected !== undefined && (expected === null || typeof expected !== 'object' || Array.isArray(expected))) {
      return badRequest(res, 'expected: must be an object');
    }
    // A save that a publish follows names the draft the editor showed, in
    // cmsPublish's stamp (null for none). Without it this save would join
    // edits that nobody at this screen saw, and the publish would release them.
    const reviewedAt = req.body?.reviewedAt;
    if (reviewedAt !== undefined && reviewedAt !== null && !Number.isFinite(reviewedAt)) {
      return badRequest(res, 'reviewedAt: must be a time in milliseconds, or null');
    }

    const { collection, docId, extraFields } = target;
    // The id of a small event is its page address, so a new address moves the
    // draft. Nothing points at the event before its first publish.
    const moveTo = req.body?.moveTo;
    if (moveTo !== undefined) {
      const refusal = collection === SMALL_EVENTS_COLLECTION ? smallEventSlugError(moveTo) : 'moveTo: only an event has an address to change';
      if (refusal) return badRequest(res, refusal);
    }
    const moving = moveTo !== undefined && moveTo !== docId;
    const savedId = moving ? moveTo : docId;

    // A seeded block that reads the settings is saved with the words visitors
    // see now. The save makes it the client's, and it stops reading them.
    const event = collection === 'cmsContent' && readsSettings(extraFields)
      ? (await getConfig({ forceRefresh: true })).event : null;

    // ONE transaction: the merge base, the speaker-reference reads, and the
    // draft write (see checkSpeakerReferences).
    let docPath;
    let savedAt;
    let leftOut = null;
    try {
      docPath = await db.runTransaction(async (tx) => {
        const draftRef = db.collection(draftCollectionFor(collection)).doc(docId);
        const draftSnap = await tx.get(draftRef);
        let stored;
        if (moving && !draftSnap.exists) {
          // The same request again, after it moved the draft.
          const moved = (await tx.get(db.collection(draftCollectionFor(collection)).doc(moveTo))).data();
          if (moved?.updatedBy === actor.email && alreadyHolds(moved, checked.fields)) {
            savedAt = draftStamp(moved);
            return null;
          }
        }
        const privateSnap = moving ? await tx.get(db.collection('event_private').doc(docId)) : null;
        if (moving && (await tx.get(db.collection(collection).doc(docId))).exists) {
          throw new RequestError(409, 'address-locked', 'slug: this event is published, so its address cannot change');
        }
        if (draftSnap.exists) {
          stored = draftSnap.data();
          if (reviewedAt !== undefined && draftStamp(stored) !== reviewedAt) {
            const liveSnap = await tx.get(db.collection(collection).doc(docId));
            if (!isAlreadyLive(stored, liveSnap.data())) throw new RequestError(409, 'stale-confirmation', DRAFTS_CHANGED);
          }
        } else {
          // No draft yet: fork one from the published doc. writeDraft picks
          // up basedOnRevision from the live doc itself.
          const liveSnap = await tx.get(db.collection(collection).doc(docId));
          if (!liveSnap.exists) {
            throw new RequestError(404, 'not-found', 'No such document; use cmsCreateContent.');
          }
          stored = liveSnap.data();
        }
        // "Leave out the blocks nobody edited" hides starter text only, and a
        // colleague may have published real words since the list was read.
        if (req.body?.starterOnly === true
          && !isStarterContent((await tx.get(db.collection(collection).doc(docId))).data())) {
          throw new RequestError(409, 'stale-confirmation', DRAFTS_CHANGED);
        }
        if (event) stored = withSettings(stored, event);
        const base = contentFieldsOf(stored);
        const blockType = checked.fields.blockType ?? stored.blockType;
        const fields = mergeOpenedFields({
          sent: checked.fields,
          expected,
          stored,
          comparable: (value, key) => storedForm({ collection, blockType, key, value }),
        });
        const requestedVisibility = typeof req.body?.visible === 'boolean' ? req.body.visible : undefined;
        const visibility = requestedVisibility !== undefined && Object.hasOwn(expected ?? {}, 'visible')
          ? mergeOpenedFields({ sent: { visible: requestedVisibility }, expected, stored: { ...stored, visible: ownVisible(stored) } }).visible
          : requestedVisibility;

        // Deletions are applied to the MERGED set before the reference
        // check, which is the whole point of the sentinel: the merge
        // otherwise preserves every key the payload does not mention, so
        // clearing a stale `speakerIds` from the prior doc is only possible
        // this way — and the check must see the post-deletion result, since
        // that is what gets written.
        const saved = await withoutGoneReferences({
          db,
          tx,
          collection,
          restore: req.body?.restore,
          fields: sanitizeRichTextFields(
            omitDeletedFields(withoutSeedFlag({ ...base, ...fields, ...extraFields })),
          ),
        });
        leftOut = saved.leftOut;
        const references = await checkSpeakerReferences({ db, tx, collection, fields: saved.fields });
        if (!references.ok) throw new RequestError(400, 'bad-request', references.message);

        // A type change must also fit the dedicated Home renderer. Other
        // sections use the generic renderer and accept every registered type.
        let heroLock = null;
        if (collection === 'cmsContent' && fields.blockType &&
            builtInSectionBlockTypes({ id: 'home', systemPage: true }, { id: extraFields.section })) {
          const [draftHome, liveHome] = await tx.getAll(
            db.collection(PAGES_DRAFTS).doc('home'),
            db.collection(PAGES_COLLECTION).doc('home'),
          );
          const home = draftHome.exists ? draftHome.data() : liveHome.exists ? liveHome.data() : null;
          // A page draft that removes a section leaves the live page's
          // section in force: Home still draws the hero's blocks, so the
          // live hero's rules, one picture among them, still hold (#1571).
          const sectionOf = (page) => page?.sections?.find((entry) => entry.id === extraFields.section);
          const section = sectionOf(home) ?? (liveHome.exists ? sectionOf(liveHome.data()) : undefined);
          const homeWithId = { ...home, id: 'home' };
          const allowed = section && builtInSectionBlockTypes(homeWithId, section);
          if (allowed && !allowed.includes(references.fields.blockType)) {
            throw new RequestError(400, 'bad-request', 'blockType: this built-in section cannot show that type.');
          }
          // A hero block that changes type is checked like a new block of
          // that type, under the section lock a create takes: a second image
          // is refused, and an image leaving its own place needs a counted
          // place.
          if (allowed && extraFields.section === 'hero' && references.fields.blockType !== base.blockType) {
            const lockRef = db.collection(CONTENT_SECTION_LOCKS).doc(extraFields.section);
            const lockSnap = await tx.get(lockRef);
            const { revisions } = await readSectionRevisions(db, tx, extraFields.section);
            revisions.delete(docId);
            const nextType = references.fields.blockType;
            const others = heldBlockTypes([...revisions.values()], homeWithId, section);
            if (!sectionHasRoom(homeWithId, section, others, nextType)) {
              throw new RequestError(400, 'bad-request', nextType === 'image' && others.includes('image')
                ? 'blockType: the home hero shows one picture. Edit or replace its image block.'
                : `blockType: the hero already has its maximum of ${section.maxBlocks} blocks.`);
            }
            const sequence = lockSnap.exists && Number.isSafeInteger(lockSnap.data()?.sequence) ? lockSnap.data().sequence : 0;
            heroLock = { ref: lockRef, data: { pageId: 'home', sectionId: extraFields.section, sequence: sequence + 1 } };
          }
        }

        const contract = checkBlockContract({ collection, fields: references.fields });
        if (!contract.ok) throw new RequestError(400, 'bad-request', contract.message);

        const organization = checkOrganizationFields({
          collection,
          fields: references.fields,
          sent: fields,
        });
        if (!organization.ok) throw new RequestError(400, 'bad-request', organization.message);

        const timeline = checkTimelineFields({
          collection,
          fields: organization.fields,
          sent: fields,
        });
        if (!timeline.ok) throw new RequestError(400, 'bad-request', timeline.message);

        const smallEvent = checkSmallEventFields({ collection, fields: timeline.fields });
        if (!smallEvent.ok) throw new RequestError(400, 'bad-request', smallEvent.message);

        const structure = await checkSessionStructure({
          db,
          tx,
          collection,
          docId,
          fields: smallEvent.fields,
        });
        if (!structure.ok) throw new RequestError(400, 'bad-request', structure.message);

        const written = await writeDraft({
          db,
          tx,
          collection,
          docId: savedId,
          fields: structure.fields,
          visible: visibility ?? (moving ? ownVisible(stored) : undefined),
          actor,
          now,
          ...(moving ? { createOnly: true, rejectLive: true, replacesDirtyDraft: stored.status === 'dirty' } : {}),
        });
        // After writeDraft: a Firestore transaction refuses a read after a write.
        if (moving) {
          tx.delete(draftRef);
          // The meeting link goes to the new address with its event.
          if (privateSnap.exists) {
            tx.set(db.collection('event_private').doc(moveTo), privateSnap.data());
            tx.delete(privateSnap.ref);
          }
        }
        if (heroLock) tx.set(heroLock.ref, heroLock.data);
        savedAt = written.savedAt;
        return written.docPath;
      });
    } catch (err) {
      if (err instanceof EditConflict) return sendError(res, err.status, err.code, err.message, err.details);
      if (err?.httpError) {
        const { status, code, message } = err.httpError;
        return status === 404
          ? notFound(res, message)
          : sendError(res, status, code, message);
      }
      if (moving && isAlreadyExistsError(err)) {
        return sendError(res, 409, 'already-exists', alreadyExistsMessage(collection, moveTo));
      }
      throw err;
    }
    if (docPath) {
      await logAdminAction({
        db, action: 'cms-update-content', docPath, actor, now, log,
        ...(moving ? { details: { from: `${draftCollectionFor(collection)}/${docId}` } } : {}),
      });
    }
    res.status(200).json({ docPath: docPath ?? `${draftCollectionFor(collection)}/${savedId}`, docId: savedId, status: 'dirty', savedAt, ...(leftOut ? { leftOut } : {}) });
  };
}

/**
 * Whether a page holds a content block's section. A section can still belong
 * to the live page while a draft removes it, so both revisions count.
 */
async function readBlockPlacement({ db, tx, live, draft }) {
  const [livePages, draftPages] = await Promise.all([
    tx.get(db.collection(PAGES_COLLECTION)),
    tx.get(db.collection(PAGES_DRAFTS)),
  ]);
  const blockSections = [live?.section, draft?.section];
  // Home also reads hero blocks directly, even without a section record.
  const placed = blockSections.includes('hero') || [...livePages.docs, ...draftPages.docs].some((page) => {
    const sections = page.data().sections;
    return Array.isArray(sections) && sections.some((entry) => entry?.id && blockSections.includes(entry.id));
  });
  return { livePages, placed };
}

/** @param {{ db, auth, getConfig, env?: object, fetchImpl?: typeof fetch, notifyOperator?: Function, now?: () => number, log?: Console, asDraft?: boolean }} deps */
function createCmsMoveContentHandler({ db, auth, getConfig, env, fetchImpl, notifyOperator, now = Date.now, log = console, asDraft = false }) {
  return async function cmsMoveContent(req, res) {
    const actor = await gateAdminPost({ auth, db, getConfig }, req, res);
    if (!actor) return;
    const { docId, pageId, section } = req.body ?? {};
    if (!isValidDocId(docId) || !PAGE_ID_RE.test(typeof pageId === 'string' ? pageId : '') ||
        !SECTION_FIELD_RE.test(typeof section === 'string' ? section : '')) {
      return badRequest(res, 'Choose a block and a destination section.');
    }

    const collection = 'cmsContent';
    const liveCollection = db.collection(collection);
    const draftCollection = db.collection(draftCollectionFor(collection));
    const sourceLiveRef = liveCollection.doc(docId);
    const sourceDraftRef = draftCollection.doc(docId);
    const queueRef = asDraft ? null : db.collection('cmsPublishQueue').doc();
    // A move keeps the words the block list shows (cmsUpdateContent says why).
    const { event } = await getConfig({ forceRefresh: true });
    let destinationId;
    try {
      if (!asDraft) await ensureSectionToken(db);
      destinationId = await db.runTransaction(async (tx) => {
        // An immediate move sets a live block's visibility from the page
        // state, so it is bound to the section token (sectionVisibility.cjs):
        // read before the pages, written with the block.
        const [liveSnap, draftSnap, tokenSnap] = await tx.getAll(sourceLiveRef, sourceDraftRef, sectionTokenRef(db));
        const live = liveSnap.data();
        const draft = draftSnap.data();
        const pendingDraft = draft?.status === 'dirty';
        const source = asDraft && pendingDraft ? draft : live ?? draft;
        if (!source) throw new RequestError(404, 'not-found', 'This block is no longer available to move.');
        if (typeof source.field !== 'string' || !SECTION_FIELD_RE.test(source.field)) {
          throw new RequestError(400, 'bad-request', 'This block has an invalid saved address.');
        }

        const { livePages, placed } = await readBlockPlacement({ db, tx, live, draft });
        if (placed) {
          throw new RequestError(409, 'conflict', 'This block already belongs to a page. Refresh Content and try again.');
        }

        requireSeenRecord({ seen: req.body.expected, draft: draft ?? null, live: live ?? null });

        const keepDraft = !asDraft && live && pendingDraft;
        const blockTypes = keepDraft ? [live.blockType, draft.blockType] : [source.blockType];
        const sectionRule = await checkContentCreateSection({
          db, tx, collection, pageId, sectionId: section, blockTypes,
        });
        if (!sectionRule.ok) throw new RequestError(400, 'bad-request', sectionRule.message);

        const ids = new Set(sectionRule.blocks.map((block) => block.id));
        ids.add(docId);
        const occupied = sectionRule.blocks.map((block) => block.data());
        if (section === 'hero') {
          const hasText = blockTypes.includes('text');
          const textTaken = hasText && (!['title', 'subtitle'].includes(source.field) ||
            ids.has(`hero__${source.field}`) || occupied.some((block) => block.field === source.field));
          if (pageId !== 'home' || textTaken ||
              (blockTypes.includes('image') && occupied.some((block) => block.blockType === 'image'))) {
            throw new RequestError(400, 'bad-request', 'The Home hero has no open spot for this block. Choose another section.');
          }
          if (!hasText) {
            ids.add('hero__title');
            ids.add('hero__subtitle');
          }
        }
        if (pageId === 'home' && section === 'sponsors' && occupied.some((block) => block.blockType === 'text')) {
          throw new RequestError(400, 'bad-request', 'The Home sponsor section already has its introduction. Choose another section.');
        }
        let field = source.field;
        for (let index = 2; ids.has(`${section}__${field}`); index += 1) {
          const suffix = `-${index}`;
          field = `${source.field.slice(0, 128 - suffix.length)}${suffix}`;
        }
        const newId = `${section}__${field}`;
        const order = occupied.reduce((last, block) => {
          const value = block.order;
          return Number.isSafeInteger(value) ? Math.max(last, value) : last;
        }, 0) + 1;
        const moved = { section, field, order };
        const fields = sanitizeRichTextFields(withoutSeedFlag({ ...withSettings(source, event), ...moved }));

        // The destination uses the normal section/field key so edits,
        // ordering and deletion keep working after the move.
        if (asDraft) {
          await writeDraft({
            db, tx, collection, docId: newId, fields, visible: ownVisible(source), actor, now,
            createOnly: true, rejectLive: true, replacesDirtyDraft: pendingDraft,
          });
        } else {
          const publishedAt = new Date(now());
          const revision = 1 + await storeInternals.maxHistoryRevision({ db, tx, docPath: `${collection}/${newId}` });
          // A block moved into a switched-off section is held like any
          // block published there, and a block a removed off section held
          // keeps its own choice (sectionVisibility.cjs).
          const pages = new Map(livePages.docs.map((page) => [page.id, page.data()]));
          const held = holdsBlock(visitorSectionStates(pages, tokenSnap), section, live);
          const publication = storeInternals.publicationOf({
            collection, docId: newId, revision, publishedAt, actor, draft: { ...fields, visible: ownVisible(source) }, held,
          });
          if (pendingDraft && !keepDraft) await writePendingDelta({ db, tx, collection, delta: -1, now });
          tx.create(liveCollection.doc(newId), publication.live);
          tx.update(tokenSnap.ref, { updatedAt: publishedAt });
          tx.create(draftCollection.doc(newId), {
            ...(keepDraft ? withoutSeedFlag({ ...withSettings(draft, event), ...moved }) : {
              ...publication.version.fields,
              visible: publication.version.visible,
              status: 'clean',
              updatedAt: publishedAt,
              updatedBy: actor.email,
            }),
            basedOnRevision: revision,
          });
          tx.set(db.collection('cmsVersionHistory').doc(), publication.version);
          tx.create(queueRef, {
            status: 'done',
            request: { [collection]: [newId] },
            progress: { [collection]: { published: [newId], skipped: [], chunksCommitted: 1 } },
            plannedChunks: 1,
            requestedBy: actor.email,
            requestedAt: publishedAt,
            updatedAt: publishedAt,
            finishedAt: publishedAt,
          });
        }
        tx.set(sectionRule.lock.ref, sectionRule.lock.data);
        tx.delete(sourceLiveRef);
        if (live || !asDraft) raiseContentVersions(tx, db, collection);
        tx.delete(sourceDraftRef);
        return newId;
      });
    } catch (err) {
      if (err?.httpError) {
        const { status, code, message } = err.httpError;
        return sendError(res, status, code, message);
      }
      if (err instanceof ConfirmationConflict) return sendError(res, err.status, err.code, err.message);
      if (isAlreadyExistsError(err)) {
        return sendError(res, 409, 'already-exists', 'That section already has a block at this address. Try another section.');
      }
      throw err;
    }
    await logAdminAction({
      db, action: asDraft ? 'cms-move-content-as-draft' : 'cms-move-content',
      docPath: `${collection}/${destinationId}`, actor, now, log,
      details: { from: `${collection}/${docId}` },
    });
    if (asDraft) return res.status(200).json({ docId: destinationId, status: 'dirty' });
    const publisher = await requestSitePublish({ db, queueId: queueRef.id, env, fetchImpl, notifyOperator, now, log });
    res.status(200).json({ docId: destinationId, queueId: queueRef.id, publisher });
  };
}

/**
 * @param {{ db, auth, getConfig, env?: object, fetchImpl?: typeof fetch, notifyOperator?: Function, now?: () => number, log?: Console }} deps
 */
function createCmsDeleteContentHandler({ db, auth, getConfig, env, fetchImpl, notifyOperator, now = Date.now, log = console }) {
  return async function cmsDeleteContent(req, res) {
    const actor = await gateAdminPost({ auth, db, getConfig }, req, res);
    if (!actor) return;
    const target = resolveTarget(req.body);
    if (!target.ok) return badRequest(res, target.message);

    // A session that still holds children is not deletable (brief §4.6):
    // removing it would leave every child pointing at a document that does
    // not exist, with nothing left in the system to notice. The check reads
    // the children in the SAME transaction that removes the parent, so a
    // child created between the check and the delete aborts it rather than
    // being orphaned by a verdict that had already passed. Every other
    // collection deletes through the plain batch path, unchanged.
    //
    // An organization takes its representatives' access and its queued
    // edit with it, in the same transaction (issue #334): a new
    // organization at the same address must not inherit either. A small
    // event takes its meeting link with it for the same reason, and one
    // that people signed up for is not deletable.
    const deletion = {
      db,
      collection: target.collection,
      docId: target.docId,
      verify: (stored) => requireSeenRecord({ seen: req.body.expected, ...stored }),
      actor,
      now,
    };
    let paths;
    try {
      if (target.collection === 'cmsSchedule') {
        paths = await db.runTransaction(async (tx) => {
          const deletable = await checkSessionDeletable({ db, tx, docId: target.docId });
          if (!deletable.ok) throw new RequestError(409, 'has-children', deletable.message);
          // A pitch converted into this session stays accepted while the
          // session exists (sessions/pitches.cjs). Deleting the session is
          // how staff undo that, so the pitch's decision can change again.
          // Read before any write: Firestore transactions need that order.
          const converted = await tx.get(db.collection('session_pitches').where('conversion.sessionId', '==', target.docId));
          const materials = await tx.get(db.collection('session_materials').where('sessionId', '==', target.docId));
          const deleted = await deleteBoth({ ...deletion, tx });
          // `deletedConversion` lets a restore of the session put it back.
          for (const pitch of converted.docs) {
            const reviewRevision = nextReviewRevision(pitch);
            tx.update(pitch.ref, {
              conversion: null, deletedConversion: { ...pitch.data().conversion, deletedAtReviewRevision: reviewRevision }, reviewRevision,
            });
          }
          // Commit both material records with the session. The existing
          // trigger retries cleanup of managed Storage objects after commit.
          for (const material of materials.docs) {
            tx.delete(material.ref);
            tx.delete(db.collection('session_materials_public').doc(material.id));
          }
          return { ...deleted, removedMaterials: materials.size };
        });
      } else if (target.collection === ORGANIZATIONS_COLLECTION) {
        paths = await db.runTransaction(async (tx) => {
          const access = await readOrganizationAccess({ db, tx, organizationId: target.docId });
          const deleted = await deleteBoth({ ...deletion, tx });
          removeOrganizationAccess({
            db, tx, organizationId: target.docId, access, actor, at: new Date(now()),
          });
          return { ...deleted, removedRepresentatives: access.grants.length, removedQueuedEdit: access.request.exists };
        });
      } else if (target.collection === SMALL_EVENTS_COLLECTION) {
        paths = await db.runTransaction(async (tx) => {
          const signups = await tx.get(db.collection(SIGNUPS).where('eventId', '==', target.docId).limit(1));
          if (signups.size > 0) {
            throw new RequestError(409, 'has-signups', 'People signed up for this event. Cancel or hide the event instead, or delete its sign-ups first.');
          }
          const deleted = await deleteBoth({ ...deletion, tx });
          tx.delete(db.collection(TOTALS).doc(target.docId));
          tx.delete(db.collection(EVENT_PRIVATE).doc(target.docId));
          return deleted;
        });
      } else if (target.collection === 'cmsContent' && req.body.unplaced === true) {
        // The question said that the block is on no page. An old tab can ask
        // after someone put its section back.
        paths = await db.runTransaction(async (tx) => {
          const [live, draft] = await tx.getAll(
            db.collection(target.collection).doc(target.docId),
            db.collection(draftCollectionFor(target.collection)).doc(target.docId),
          );
          if (live.exists || draft.exists) {
            const { placed } = await readBlockPlacement({ db, tx, live: live.data(), draft: draft.data() });
            if (placed) throw new RequestError(409, 'conflict', 'This block is on a page again, so it was not deleted. Open the page to change it.');
          }
          return deleteBoth({ ...deletion, tx });
        });
      } else {
        paths = await deleteBoth(deletion);
      }
    } catch (err) {
      if (err instanceof ConfirmationConflict) return sendError(res, err.status, err.code, err.message);
      if (err?.httpError) {
        const { status, code, message } = err.httpError;
        return sendError(res, status, code, message);
      }
      throw err;
    }
    const { livePath, draftPath } = paths;

    if (paths.existed) await logAdminAction({ db, action: 'cms-delete-content', docPath: livePath, actor, now, log });
    await requestRemovalRebuild({ db, queueId: paths.queueId, env, fetchImpl, notifyOperator, now, log });
    res.status(200).json({
      deleted: [livePath, draftPath],
      publishedRevision: paths.publishedRevision,
      ...(target.collection === 'cmsSchedule' ? { removedMaterials: paths.removedMaterials } : {}),
      ...(target.collection === ORGANIZATIONS_COLLECTION ? {
        removedRepresentatives: paths.removedRepresentatives,
        removedQueuedEdit: paths.removedQueuedEdit,
      } : {}),
    });
  };
}

/** Deployable exports. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: ({ forceRefresh = false } = {}) => getEventConfig({ db, forceRefresh }), now: Date.now, log: console };
  };

  const { withEventCors } = require('../core/http.cjs');
  const withCors = (methods, handler) => withEventCors(handler, methods);

  return {
    cmsCreateContent: onRequest({ region }, withCors(['POST'], async (req, res) => {
      await createCmsCreateContentHandler(buildDeps())(req, res);
    })),
    cmsUpdateContent: onRequest({ region }, withCors(['POST'], async (req, res) => {
      await createCmsUpdateContentHandler(buildDeps())(req, res);
    })),
    cmsDeleteContent: onRequest({ region, secrets: publisherNotificationSecrets() }, withCors(['POST'], async (req, res) => {
      await createCmsDeleteContentHandler(withPublisherNotifier(buildDeps()))(req, res);
    })),
    cmsMoveContent: onRequest({ region, secrets: publisherNotificationSecrets() }, withCors(['POST'], async (req, res) => {
      await createCmsMoveContentHandler(withPublisherNotifier(buildDeps()))(req, res);
    })),
    // A separate endpoint keeps draft recovery safe against older functions
    // deployments that would publish immediately if handed a new request flag.
    cmsMoveContentAsDraft: onRequest({ region }, withCors(['POST'], async (req, res) => {
      await createCmsMoveContentHandler({ ...buildDeps(), asDraft: true })(req, res);
    })),
  };
}

module.exports = {
  createCmsCreateContentHandler,
  createCmsUpdateContentHandler,
  createCmsDeleteContentHandler,
  createCmsMoveContentHandler,
  // Mirrored client-side by apps/web/src/admin/contentDoc.js
  // (DELETE_FIELD_SENTINEL) — see the constant's own doc comment above for
  // why a caller needs it at all. A parity test on the web side keeps the
  // two literals from drifting.
  DELETE_FIELD_SENTINEL,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    resolveTarget,
    validateFields,
    checkSpeakerReferences,
    checkSessionStructure,
    checkBlockContract,
    checkContentCreateSection,
    checkOrganizationFields,
    isValidDocId,
    SECTION_FIELD_RE,
    GENERIC_COLLECTIONS,
    omitDeletedFields,
  },
};

'use strict';

const { mergeOpenedFields, ConfirmationConflict, EditConflict } = require('../core/confirmation.cjs');

/**
 * News/announcement post admin endpoints (ADR 0001, decision 4;
 * issue #13).
 *
 *   cmsSaveUpdate   POST { id?, update, visible?, restore? } — validate and
 *                   write the DRAFT revision only (cmsUpdates_drafts, status
 *                   'dirty'). Omitting `id` creates a new update with a
 *                   random id. A provided id whose tombstone is the only
 *                   remaining record is refused, unless `restore` is true.
 *                   That check and the draft write share one transaction.
 *   cmsDeleteUpdate POST { id } — remove live + draft and record the id in
 *                   one transaction, so a later save cannot recreate it.
 *
 * cmsUpdates content fields: { title, body, publishAt | null, pinned,
 * category | null, featured }, plus the optional featuredImage and content.
 * `category` is one short line the Updates page sets as a tag (shared/update
 * validUpdateCategory), stored trimmed; `featured` puts the first featured
 * update at the head of the page (issue #191). Both are optional on the wire
 * and always written: an omitted category is null and an omitted featured is
 * false. `publishAt` is editorial display scheduling — it never gates the §8.4
 * publish action, which stays an explicit admin batch. Accepted as null, an
 * ISO-8601 string, or epoch millis; stored as a Date so Firestore holds a
 * Timestamp rather than a client-formatted string.
 *
 * Draft writes, deletes, and admin_logs rows go through cms/store.cjs
 * (same injected interface as cms/pages.cjs: writeDraft / deleteBoth /
 * logAdminAction); live cmsUpdates docs are written only by cms/publish.
 */

const { validUpdateCategory, UPDATE_CATEGORY_MAX } = require('shared/update');
const { validUpdateImage, validUpdateContent } = require('shared/updateContent');
const crypto = require('node:crypto');
const { requireAdmin } = require('../core/auth.cjs');
const { AlreadyPostedError } = require('../core/createOnce.cjs');
const { sendError, badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { internals: pagesInternals } = require('./pages.cjs');
const { isAlreadyExistsError, requireSeenRecord } = require('./store.cjs');
const { publisherNotificationSecrets, requestRemovalRebuild, withPublisherNotifier } = require('./publisher.cjs');

const { writeAdminLog, DOC_ID_RE } = pagesInternals;

const UPDATES_COLLECTION = 'cmsUpdates';
const UPDATES_DRAFTS = 'cmsUpdates_drafts';
// Written in the same transaction that removes the live and draft docs.
// A later save of that id is refused while both docs stay gone. Version
// history is the one authorized recreate: it sends restore:true.
const UPDATES_DELETED = 'cmsUpdates_deleted';

/** Thrown inside the save transaction. The handler turns it into a 404. */
class DeletedUpdate extends Error {
  constructor() {
    super('Update not found.');
    this.name = 'DeletedUpdate';
  }
}

/**
 * Refuse a new update that has the title and text of one there is already, as
 * a draft or on the site (#2421): typed again after a reload, or written by
 * two people at once. The editor makes a new id each time it opens.
 */
async function refuseSameUpdate({ tx, db, update }) {
  const found = await Promise.all([UPDATES_DRAFTS, UPDATES_COLLECTION].map(
    (name) => tx.get(db.collection(name).where('title', '==', update.title)),
  ));
  if (!found.some((snap) => snap.docs.some((doc) => doc.data().body === update.body))) return;
  throw new AlreadyPostedError('An update with this title and text already exists. Nothing was saved. Open it in the list of updates to change or publish it.');
}

/** Keys a cmsUpdates doc may carry — anything else is rejected by name. */
const UPDATE_KEYS = Object.freeze([
  'title', 'body', 'publishAt', 'pinned', 'category', 'featured', 'featuredImage', 'content',
]);

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/** @param {unknown} v @returns {Date|null|undefined} undefined = invalid */
function normalizePublishAt(v) {
  if (v === null) return null;
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v : undefined;
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v);
  if (typeof v === 'string') {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? new Date(ms) : undefined;
  }
  return undefined;
}

/**
 * Validate a cmsUpdates content doc. Pure — no db, no clock. Returns every
 * error, each naming the offending field.
 *
 * @param {unknown} doc
 * @returns {{ ok: boolean, errors: string[] }}
 */
/** The stored content fields of an update doc, as cmsSaveUpdate writes them. */
function updateContentFields(update) {
  return {
    title: update.title,
    body: update.body,
    publishAt: normalizePublishAt(update.publishAt),
    pinned: update.pinned,
    // Always written, so every stored update states both: null and false
    // rather than an absent key.
    category: typeof update.category === 'string' ? update.category.trim() : null,
    featured: update.featured === true,
    ...(update.featuredImage !== undefined ? { featuredImage: update.featuredImage } : {}),
    ...(update.content !== undefined ? { content: update.content } : {}),
  };
}

function validateUpdateDoc(doc) {
  const errors = [];
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return { ok: false, errors: ['update: must be an object'] };
  }
  for (const key of Object.keys(doc)) {
    if (!UPDATE_KEYS.includes(key)) errors.push(`${key}: unknown field`);
  }
  if (!isNonEmptyString(doc.title)) errors.push('title: must be a non-empty string');
  if (!isNonEmptyString(doc.body)) errors.push('body: must be a non-empty string');
  if (!('publishAt' in doc) || normalizePublishAt(doc.publishAt) === undefined) {
    errors.push('publishAt: must be null, an ISO-8601 string, or epoch millis');
  }
  if (typeof doc.pinned !== 'boolean') errors.push('pinned: must be a boolean');
  if (doc.category !== undefined && doc.category !== null && !validUpdateCategory(doc.category)) {
    errors.push(`category: must be null or 1 to ${UPDATE_CATEGORY_MAX} characters on one line`);
  }
  if (doc.featured !== undefined && typeof doc.featured !== 'boolean') errors.push('featured: must be a boolean');
  if (doc.featuredImage != null && !validUpdateImage(doc.featuredImage)) errors.push('featuredImage: invalid image');
  if (doc.content !== undefined && !validUpdateContent(doc.content)) errors.push('content: invalid update blocks');
  return { ok: errors.length === 0, errors };
}

/**
 * @param {{ db: object,
 *           auth: { verifyIdToken: (t: string) => Promise<object> },
 *           getConfig: () => Promise<object>,
 *           store: { writeDraft: Function, logAdminAction: Function },
 *           now?: () => number, log?: Pick<Console, 'warn'|'error'> }} deps
 */
function createSaveUpdateHandler({ db, auth, getConfig, store, now = Date.now, log = console }) {
  return async function cmsSaveUpdate(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const update = req.body?.update;
    const verdict = validateUpdateDoc(update);
    if (!verdict.ok) return badRequest(res, `Invalid update: ${verdict.errors.join('; ')}`);

    const rawId = req.body?.id;
    if (rawId !== undefined && (!isNonEmptyString(rawId) || !DOC_ID_RE.test(rawId))) {
      return badRequest(res, 'id: must be a valid update id');
    }
    const visible = req.body?.visible;
    if (visible !== undefined && typeof visible !== 'boolean') {
      return badRequest(res, 'visible: must be a boolean');
    }
    // Version history sends true to put a deleted update back as a draft.
    // A stale editor save does not, and that save stays a 404.
    const restore = req.body?.restore;
    if (restore !== undefined && typeof restore !== 'boolean') {
      return badRequest(res, 'restore: must be a boolean');
    }
    if (restore === true && rawId === undefined) {
      return badRequest(res, 'restore: requires an update id');
    }
    const id = rawId === undefined ? crypto.randomUUID() : rawId;

    const contentFields = updateContentFields(update);
    // The update as the editor opened it. Omitted: last save wins.
    const expected = req.body?.expected;
    if (expected !== undefined && (rawId === undefined || expected === null || typeof expected !== 'object' || Array.isArray(expected))) {
      return badRequest(res, 'expected: must be the update as opened, with its id');
    }
    const expectedFields = expected === undefined ? undefined : updateContentFields(expected);
    let savedAt;
    try {
      // The tombstone read has to be in this transaction. A check that
      // runs first can see the old docs, and the draft write can then
      // land after the delete has committed.
      await db.runTransaction(async (tx) => {
        let deletedRef = null;
        let fields = contentFields;
        let isNew = rawId === undefined;
        if (rawId !== undefined) {
          deletedRef = db.collection(UPDATES_DELETED).doc(id);
          const [deletedSnap, draftSnap, liveSnap] = await Promise.all([
            tx.get(deletedRef),
            tx.get(db.collection(UPDATES_DRAFTS).doc(id)),
            tx.get(db.collection(UPDATES_COLLECTION).doc(id)),
          ]);
          const gone = deletedSnap.exists && !draftSnap.exists && !liveSnap.exists;
          if (gone && restore !== true) throw new DeletedUpdate();
          isNew = restore !== true && !draftSnap.exists && !liveSnap.exists;
          if (!deletedSnap.exists || restore !== true) deletedRef = null;
          if (expectedFields) {
            // writeDraft replaces the draft, so every update key is checked,
            // sent or not, and stored values get the defaults the save writes.
            const stored = draftSnap.exists ? draftSnap.data() : liveSnap.data();
            const sent = Object.fromEntries(UPDATE_KEYS.map((key) => [key, contentFields[key]]));
            fields = mergeOpenedFields({
              sent,
              expected: expectedFields,
              stored,
              // A restore writes an update whose draft and live docs are gone.
              missing: restore === true ? 'create' : 'refuse',
              view: (raw) => ({
                ...raw,
                category: typeof raw.category === 'string' ? raw.category.trim() : null,
                featured: raw.featured === true,
                // A seeded update stores an ISO string; a timestamp stays as stored.
                publishAt: normalizePublishAt(raw.publishAt) ?? raw.publishAt,
              }),
            });
          }
        }
        if (isNew) await refuseSameUpdate({ tx, db, update: contentFields });
        ({ savedAt } = await store.writeDraft({
          db,
          tx,
          collection: UPDATES_COLLECTION,
          docId: id,
          fields,
          // Omitted => undefined, so the store preserves the prior draft/live
          // visibility (§8.4: visibility changes are explicit admin actions,
          // never a side effect of editing). Forcing a default here would
          // silently re-show an unpublished update on its next edit.
          visible,
          actor: { uid: gate.uid, email: gate.email },
          now,
          createOnly: restore === true,
          rejectLive: restore === true,
        }));
        // After writeDraft's reads. A restore clears the tombstone in the
        // same commit as the new draft, or neither write lands.
        if (deletedRef) tx.delete(deletedRef);
      });
    } catch (err) {
      if (err?.httpError) return sendError(res, err.httpError.status, err.httpError.code, err.httpError.message);
      if (err instanceof EditConflict) return sendError(res, err.status, err.code, err.message, err.details);
      if (err instanceof AlreadyPostedError) return sendError(res, err.status, err.code, err.message);
      if (err instanceof DeletedUpdate) return notFound(res, 'Update not found.');
      if (restore === true && isAlreadyExistsError(err)) {
        return sendError(res, 409, 'already-exists', 'This update already exists. Open its version history to choose a version to restore.');
      }
      log.error('cmsSaveUpdate draft write failed', err);
      return internal(res, 'The update could not be saved. Keep this page open and contact support for help.');
    }
    await writeAdminLog({ db, store, now, log }, {
      action: 'cmsSaveUpdate',
      docPath: `${UPDATES_DRAFTS}/${id}`,
      uid: gate.uid,
      email: gate.email,
    });
    res.status(200).json({ id, status: 'dirty', savedAt });
  };
}

/**
 * @param {{ db: object,
 *           auth: { verifyIdToken: (t: string) => Promise<object> },
 *           getConfig: () => Promise<object>,
 *           store: { deleteBoth: Function, logAdminAction: Function },
 *           now?: () => number, log?: Pick<Console, 'warn'|'error'> }} deps
 */
function createDeleteUpdateHandler({
  db, auth, getConfig, store, env = process.env, fetchImpl, notifyOperator, now = Date.now, log = console,
}) {
  return async function cmsDeleteUpdate(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const id = req.body?.id;
    if (!isNonEmptyString(id) || !DOC_ID_RE.test(id)) {
      return badRequest(res, 'id: must be a valid update id');
    }
    let deleted;
    try {
      // Tombstone and both deletes commit together. A tombstone that lands
      // first can be followed by a save that already read the old docs.
      deleted = await db.runTransaction(async (tx) => {
        const result = await store.deleteBoth({
          db, tx, collection: UPDATES_COLLECTION, docId: id,
          verify: (stored) => requireSeenRecord({ seen: req.body.expected, ...stored }),
          actor: gate,
          now,
        });
        if (!result.existed) return result;
        tx.set(db.collection(UPDATES_DELETED).doc(id), {
          deletedAt: new Date(now()),
          deletedBy: gate.uid,
        });
        return result;
      });
    } catch (err) {
      if (err instanceof ConfirmationConflict) return sendError(res, err.status, err.code, err.message);
      log.error('cmsDeleteUpdate failed', err);
      return internal(res, 'The update could not be deleted. Keep this page open and contact support for help.');
    }
    // Already gone: an earlier press deleted it, so this one gets the same
    // success and records nothing (#1790). No revision: there is nothing
    // this press could undo, so the page offers no Undo.
    if (!deleted.existed) return res.status(200).json({ id, deleted: true, publishedRevision: null });
    await writeAdminLog({ db, store, now, log }, {
      action: 'cmsDeleteUpdate',
      docPath: `${UPDATES_COLLECTION}/${id}`,
      uid: gate.uid,
      email: gate.email,
    });
    await requestRemovalRebuild({ db, queueId: deleted.queueId, env, fetchImpl, notifyOperator, now, log });
    res.status(200).json({ id, deleted: true, publishedRevision: deleted.publishedRevision });
  };
}

/** Deployable exports: cmsSaveUpdate, cmsDeleteUpdate. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const store = require('./store.cjs');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: () => getEventConfig({ db }), store };
  };

  const { withEventCors } = require('../core/http.cjs');

  return {
    cmsSaveUpdate: onRequest({ region }, withEventCors(async (req, res) => {
      await createSaveUpdateHandler(buildDeps())(req, res);
    })),
    cmsDeleteUpdate: onRequest({ region, secrets: publisherNotificationSecrets() }, withEventCors(async (req, res) => {
      await createDeleteUpdateHandler(withPublisherNotifier(buildDeps()))(req, res);
    })),
  };
}

module.exports = {
  validateUpdateDoc,
  createSaveUpdateHandler,
  createDeleteUpdateHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: { normalizePublishAt, UPDATE_KEYS },
};

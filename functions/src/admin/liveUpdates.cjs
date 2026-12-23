'use strict';

/**
 * Live updates dashboard feed — admin-form authored
 * (issue #28). Migrated WITHOUT the Slack ingestion path: the original
 * feature's `slackPushWebhook` and its four secrets are not ported (the
 * issue is explicit that this is now fed by an admin form only).
 *
 *   saveLiveUpdate   POST { id?, update: { message, pinned?, category?,
 *                    audience? } } — create or edit one entry. Omitting `id`
 *                    creates a new entry, under `createId` when the form
 *                    sends one (core/createOnce.cjs). `postedAt` is
 *                    stamped once, on first create, and preserved on every
 *                    later edit — editing a typo must not bump an entry back
 *                    to the top of a time-ordered feed.
 *                    With `undo: true`, the save applies only while the
 *                    whole row still holds `expected`.
 *                    The answer holds `saved`, the values stored, and
 *                    `replaced`, the values before them: what an Undo sends.
 *                    A row that had no audience has no `replaced`, because
 *                    no save can make a row admins-only again.
 *   deleteLiveUpdate POST { id, expected? } — remove one entry. With
 *                    `expected`, only while it still holds those values.
 *
 * `live_updates` has no draft/publish revision model (unlike cmsUpdates):
 * every write lands directly on the live doc, with all client writes denied
 * — only this module, via the Admin SDK, ever writes it.
 *
 * AUDIENCE (issue #200). Every row names who may read it: `everyone`,
 * `attendees` (approved attendees and speakers), or `speakers`.
 * firestore.rules enforce it at the database, so the card's query carries
 * the matching predicate and cannot widen it. The field is optional on the
 * wire and always stored. An edit that omits it keeps the row's audience,
 * so a client that does not know the field (an admin tab still open on an
 * older bundle) can never widen a speaker-only row. A new row, or an old
 * one with none, gets `everyone`, which is what every row meant before the
 * field existed. The rules fail closed on a row with no audience, so a save
 * is also how an old row gets one. The audience goes into the admin_logs
 * row with the one it replaced, so a widened row can be traced. The save
 * reads, writes and audits in one transaction, so a concurrent change to
 * the audience is never overwritten by an edit that omitted it.
 *
 * CATEGORY. One short line the card sets as a tag, with the same rule the
 * Updates page's category uses (shared/update validUpdateCategory), so the
 * two tags cannot disagree. Optional; omitted on an edit, the row keeps its
 * category, and omitted on a new row, it is stored null.
 *
 * Every write gets an admin_logs row. A delete uses cms/store.cjs's
 * logAdminAction (best effort: a failed audit write never fails the delete).
 * A save writes the same row shape inside its transaction instead, because
 * its audit carries the audience it replaced, read in that transaction.
 *
 * The public doc deliberately carries no actor identity: an `everyone` row is
 * anonymously readable, and config/bootstrap is a server-only
 * allowlist (firestore.rules denies even an admin a direct read of it) —
 * stamping `updatedBy` here would let any visitor enumerate admin addresses
 * simply by reading the feed. Actor identity lives ONLY in admin_logs
 * (admin-read-only), which already records it on every write.
 */

const crypto = require('node:crypto');
const { mergeOpenedFields, requireOpened, EditConflict } = require('../core/confirmation.cjs');
const { requireAdmin } = require('../core/auth.cjs');
const { sendError, badRequest, methodNotAllowed, internal } = require('../core/errors.cjs');
const { AlreadyCreatedError, AlreadyPostedError, isCreateId, requireFirstCreate } = require('../core/createOnce.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const { internals: pagesInternals } = require('../cms/pages.cjs');
const { validUpdateCategory, UPDATE_CATEGORY_MAX } = require('shared/update');

const { DOC_ID_RE } = pagesInternals;

const LIVE_UPDATES_COLLECTION = 'live_updates';
const MAX_MESSAGE_LEN = 1000;
/** A new post with the text of one this recent is a repeat; later, the same words are news again. */
const REPEAT_MS = 60 * 60 * 1000;

/** Keys a live_updates doc may carry — anything else is rejected by name. */
const UPDATE_KEYS = Object.freeze(['message', 'pinned', 'category', 'audience']);

/**
 * Who may read a row, narrowest last. firestore.rules
 * (readableLiveUpdateAudiences) and apps/web/src/lib/liveUpdatesSource.js
 * carry the same three words; rules cannot import this list.
 */
const AUDIENCES = Object.freeze(['everyone', 'attendees', 'speakers']);
const DEFAULT_AUDIENCE = 'everyone';

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * Validate a live_updates content doc. Pure — no db, no clock. Returns every
 * error, each naming the offending field.
 *
 * @param {unknown} doc
 * @returns {{ ok: boolean, errors: string[] }}
 */
function validateLiveUpdateDoc(doc) {
  const errors = [];
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return { ok: false, errors: ['update: must be an object'] };
  }
  for (const key of Object.keys(doc)) {
    if (!UPDATE_KEYS.includes(key)) errors.push(`${key}: unknown field`);
  }
  if (!isNonEmptyString(doc.message)) {
    errors.push('message: must be a non-empty string');
  } else if (doc.message.length > MAX_MESSAGE_LEN) {
    errors.push(`message: must be ${MAX_MESSAGE_LEN} characters or fewer`);
  }
  if ('pinned' in doc && typeof doc.pinned !== 'boolean') {
    errors.push('pinned: must be a boolean');
  }
  if (doc.category !== undefined && doc.category !== null && !validUpdateCategory(doc.category)) {
    errors.push(`category: must be null or 1 to ${UPDATE_CATEGORY_MAX} characters on one line`);
  }
  if (doc.audience !== undefined && !AUDIENCES.includes(doc.audience)) {
    errors.push(`audience: must be one of ${AUDIENCES.join(', ')}`);
  }
  return { ok: errors.length === 0, errors };
}

/** Refuse a new post whose text another one from the past hour has, whoever may read it. */
async function refuseRecentRepeat({ tx, db, message, at }) {
  const recent = await tx.get(
    db.collection(LIVE_UPDATES_COLLECTION).where('postedAt', '>', new Date(at.getTime() - REPEAT_MS)),
  );
  if (!recent.docs.some((doc) => doc.data()?.message?.trim() === message.trim())) return;
  throw new AlreadyPostedError('A live update with this text was posted in the past hour. Nothing was added. Edit that update in the list to change it.');
}

/**
 * The fields a save writes for `doc`. An omitted audience or category keeps
 * the prior row's, as an edit always has.
 */
function liveUpdateFields(doc, prior) {
  let audience = DEFAULT_AUDIENCE;
  if (doc.audience !== undefined && AUDIENCES.includes(doc.audience)) audience = doc.audience;
  else if (AUDIENCES.includes(prior?.audience)) audience = prior.audience;
  let category = typeof prior?.category === 'string' ? prior.category : null;
  if (doc.category !== undefined) category = typeof doc.category === 'string' ? doc.category.trim() : null;
  return { message: doc.message, pinned: doc.pinned === true, category, audience };
}

/**
 * @param {{ db: FirebaseFirestore.Firestore,
 *           auth: { verifyIdToken: (t: string) => Promise<object> },
 *           getConfig: () => Promise<object>,
 *           now?: () => number, log?: Pick<Console, 'warn'|'error'> }} deps
 */
function createSaveLiveUpdateHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function saveLiveUpdate(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const update = req.body?.update;
    const verdict = validateLiveUpdateDoc(update);
    if (!verdict.ok) return badRequest(res, `Invalid update: ${verdict.errors.join('; ')}`);

    const rawId = req.body?.id;
    if (rawId !== undefined && (!isNonEmptyString(rawId) || !DOC_ID_RE.test(rawId))) {
      return badRequest(res, 'id: must be a valid live update id');
    }
    const createId = req.body?.createId;
    if (!isCreateId(createId) || (createId !== undefined && rawId !== undefined)) {
      return badRequest(res, 'createId: must be a new live update id, without id');
    }
    const id = rawId ?? createId ?? crypto.randomUUID();
    // The live update as the editor opened it. Omitted: last save wins.
    const expected = req.body?.expected;
    if (expected !== undefined && (rawId === undefined || expected === null || typeof expected !== 'object' || Array.isArray(expected))) {
      return badRequest(res, 'expected: must be the live update as opened, with its id');
    }

    const at = new Date(now());
    const ref = db.collection(LIVE_UPDATES_COLLECTION).doc(id);
    let result;
    try {
      // One transaction for the read, the write and the audit row. An edit
      // that omits the audience keeps the row's, so the value it keeps and
      // the audit's previous audience must come from the same read the
      // write commits against: a narrowing to speakers that lands between a
      // plain read and the write would otherwise be overwritten back to
      // everyone. On contention Firestore runs the callback again on the
      // newer row. The audit row is created in the same commit (the shape
      // logAdminAction writes), so it can never name a stale audience.
      result = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const prior = snap.exists ? snap.data() : null;
        if (prior && createId !== undefined) {
          const stored = liveUpdateFields(prior, null);
          requireFirstCreate(liveUpdateFields(update, null), stored);
          return { saved: stored };
        }
        if (rawId === undefined) await refuseRecentRepeat({ tx, db, message: update.message, at });
        // postedAt is stamped once and never moved: an edit fixing a typo
        // must not bump an entry back to the top of a time-ordered feed.
        const postedAt = prior?.postedAt ? prior.postedAt : at;
        const previousAudience = typeof prior?.audience === 'string' ? prior.audience : null;
        const sent = liveUpdateFields(update, prior);
        // Each row is read on its own defaults: a legacy row with no audience
        // was opened as everyone, whatever the row holds now.
        const view = (row) => liveUpdateFields(row, null);
        if (req.body?.undo === true) requireOpened({ expected, stored: prior, sent, view });
        const { message, pinned, category, audience } = mergeOpenedFields({
          sent, expected, stored: prior, view,
        });
        // No updatedBy/actor field here — see the module doc comment: this
        // doc can be anonymously readable, and admin_logs is where actor
        // identity belongs.
        tx.set(ref, {
          message,
          pinned,
          category,
          audience,
          postedAt,
          updatedAt: at,
        });
        tx.create(db.collection('admin_logs').doc(), {
          action: 'saveLiveUpdate',
          docPath: `${LIVE_UPDATES_COLLECTION}/${id}`,
          uid: gate.uid,
          email: gate.email,
          at,
          details: { audience, previousAudience },
        });
        return {
          saved: { message, pinned, category, audience },
          ...(AUDIENCES.includes(previousAudience) ? { replaced: view(prior) } : {}),
        };
      });
    } catch (err) {
      if (err instanceof EditConflict) return sendError(res, err.status, err.code, err.message, err.details);
      if (err instanceof AlreadyCreatedError || err instanceof AlreadyPostedError) return sendError(res, err.status, err.code, err.message);
      log.error('saveLiveUpdate write failed', err);
      return internal(res, 'The live update could not be saved. Keep this page open and contact support for help.');
    }
    res.status(200).json({ id, ...result });
  };
}

/**
 * @param {{ db: FirebaseFirestore.Firestore,
 *           auth: { verifyIdToken: (t: string) => Promise<object> },
 *           getConfig: () => Promise<object>,
 *           now?: () => number, log?: Pick<Console, 'warn'|'error'> }} deps
 */
function createDeleteLiveUpdateHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function deleteLiveUpdate(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const id = req.body?.id;
    if (!isNonEmptyString(id) || !DOC_ID_RE.test(id)) {
      return badRequest(res, 'id: must be a valid live update id');
    }
    const expected = req.body?.expected;
    if (expected !== undefined && (expected === null || typeof expected !== 'object' || Array.isArray(expected))) {
      return badRequest(res, 'expected: must be the live update as opened');
    }

    const ref = db.collection(LIVE_UPDATES_COLLECTION).doc(id);
    let deleted;
    try {
      deleted = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        requireOpened({ expected, stored: snap.data(), view: (row) => liveUpdateFields(row, null) });
        tx.delete(ref);
        return true;
      });
    } catch (err) {
      if (err instanceof EditConflict) return sendError(res, err.status, err.code, err.message, err.details);
      log.error('deleteLiveUpdate failed', err);
      return internal(res, 'The live update could not be deleted. Keep this page open and contact support for help.');
    }
    // Already gone: an earlier press deleted it, so this one gets the same
    // success and records nothing (#1790).
    if (!deleted) return res.status(200).json({ id, deleted: true });
    await logAdminAction({
      db,
      action: 'deleteLiveUpdate',
      docPath: `${LIVE_UPDATES_COLLECTION}/${id}`,
      actor: { uid: gate.uid, email: gate.email },
      now,
      log,
    });
    res.status(200).json({ id, deleted: true });
  };
}

/** Deployable exports: saveLiveUpdate, deleteLiveUpdate. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: () => getEventConfig({ db }) };
  };

  const { withEventCors } = require('../core/http.cjs');

  return {
    saveLiveUpdate: onRequest({ region }, withEventCors(async (req, res) => {
      await createSaveLiveUpdateHandler(buildDeps())(req, res);
    })),
    deleteLiveUpdate: onRequest({ region }, withEventCors(async (req, res) => {
      await createDeleteLiveUpdateHandler(buildDeps())(req, res);
    })),
  };
}

module.exports = {
  validateLiveUpdateDoc,
  createSaveLiveUpdateHandler,
  createDeleteLiveUpdateHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: { UPDATE_KEYS, MAX_MESSAGE_LEN, LIVE_UPDATES_COLLECTION, AUDIENCES, DEFAULT_AUDIENCE },
};

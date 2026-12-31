'use strict';

/**
 * Shared draft-write and publish primitives for the two-revision CMS
 * (ADR 0001, decision 4). content.cjs, publish.cjs, and the other builders'
 * pages.cjs/updates.cjs all go through these so the invariants live in
 * exactly one place:
 *
 *   - Editing writes DRAFTS ONLY. writeDraft never touches `C/{docId}`;
 *     publishDocs and content recovery set live revisions. deleteBoth
 *     removes them. Hiding a doc is a published `visible: false` edit.
 *   - Publish is an atomic per-doc batch: live copy at revision+1, draft
 *     marked clean with basedOnRevision, cmsVersionHistory append — all
 *     three writes commit together or not at all.
 *   - A multi-doc publish chunks below 400 writes per batch (3 writes/doc,
 *     plus pending-count and queue rows, gives 132 docs/chunk) and records
 *     each committed chunk on its cmsPublishQueue row, so a partial publish is resumable and
 *     observable rather than silently half-applied.
 *
 * Every function takes an injected db/clock — no firebase-admin import.
 * Collection names are validated through draftCollectionFor, so a typo is
 * a thrown error, not a silent write to an unprotected collection.
 */

const { setTimeout: delay } = require('node:timers/promises');
const { draftCollectionFor } = require('./blockTypes.cjs');
const { ConfirmationConflict, requireSeen } = require('../core/confirmation.cjs');
const { pageEditRevision } = require('shared/pageEditing');
const { SMALL_EVENTS_COLLECTION } = require('shared/smallEvent');
const { eventNews } = require('../events/eventEmail.cjs');
const { EVENT_PRIVATE, meetingFields } = require('../events/meeting.cjs');
const { publishChangesNews } = require('../events/noticeChoice.cjs');
const { collectionVariantErrors } = require('shared/contentLanguages');
const { sanitizeRichTextVariants } = require('./richText.cjs');
const {
  ownVisible, liveSectionStates, holdsBlock, pageChangeHolds, holdsWork, sectionTokenRef, ensureSectionToken, bindToSectionToken,
} = require('./sectionVisibility.cjs');
const { raiseContentVersions } = require('./contentVersions.cjs');
const { requireAvailableMediaReferences } = require('../media/referenceWrites.cjs');
const {
  countsAfterPublish,
  ensurePendingCounts,
  parsePendingCounts,
  pendingCountsRef,
  pendingPayload,
  writePendingDelta,
} = require('./pendingCounts.cjs');

const { randomUUID } = require('node:crypto');

const MAX_WRITES_PER_BATCH = 400;
const WRITES_PER_DOC = 3; // live set + draft update + version-history append
// The queue progress row, the pending-count row, the content versions and, for
// pages and content blocks, the section token write (sectionVisibility.cjs)
// may ride in the batch.
const FIXED_WRITES_PER_CHUNK = 4;
const DOCS_PER_CHUNK = Math.floor((MAX_WRITES_PER_BATCH - FIXED_WRITES_PER_CHUNK) / WRITES_PER_DOC);
// Firestore's own cap. A page commits with the holds of the sections it
// switches off (sectionVisibility.cjs), so pages publish one at a time and
// the rest of the batch is room for those holds: 494 blocks. A page change
// that needs more fails before any write (issue #1497).
const FIRESTORE_WRITES_PER_BATCH = 500;
const PAGE_DOCS_PER_CHUNK = 1;

/** Documents per publish chunk for a collection. */
function docsPerChunk(collection) {
  if (collection === 'cmsPages') return PAGE_DOCS_PER_CHUNK;
  // An event can write its choice about the email too.
  if (collection === SMALL_EVENTS_COLLECTION) return Math.floor((MAX_WRITES_PER_BATCH - FIXED_WRITES_PER_CHUNK) / (WRITES_PER_DOC + 1));
  return DOCS_PER_CHUNK;
}

/**
 * Bookkeeping keys owned by the publish model itself. They are stripped
 * from caller-supplied field maps and from draft docs when copying, so a
 * draft can never smuggle a fake `revision` or `publishedBy` onto the
 * live doc.
 */
const RESERVED_FIELDS = Object.freeze([
  'visible',
  'status',
  'revision',
  'basedOnRevision',
  'draftRevision',
  'updatedAt',
  'updatedBy',
  'publishedAt',
  'publishedBy',
  // materialCount (cmsSchedule only, issue #23 follow-up) is
  // maintained transactionally by functions/src/materials/store.cjs, never
  // by a draft edit. Reserving it here does two things: contentFieldsOf
  // strips it out of whatever a draft happens to carry (so a stray/forged
  // value in a draft can never overwrite the true count), and publishDocs
  // below explicitly re-carries the CURRENT live value onto the new live
  // doc — without either half of that, a publish's `batch.set` (a full
  // document replace, not a merge) would silently zero out every
  // session's material count the next time its schedule content is
  // edited and republished.
  'materialCount',
  // A live block's own visibility while its page section is switched off
  // (sectionVisibility.cjs). Only the publish path writes it.
  'blockVisible',
]);

const MAX_DOC_ID_LENGTH = 300;

/**
 * Usable as a single Firestore doc-path segment. The real SDK throws
 * synchronously on '' and on slash-containing ids (odd-segment paths), and
 * a 4-segment id would silently address a subcollection doc — so every
 * handler validates ids with this before calling `.doc()`.
 *
 * @param {unknown} id
 * @returns {boolean}
 */
function isValidDocId(id) {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= MAX_DOC_ID_LENGTH &&
    !id.includes('/') &&
    id !== '.' &&
    id !== '..'
  );
}

/** @param {object} data @returns {object} data minus RESERVED_FIELDS */
function contentFieldsOf(data) {
  const out = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (!RESERVED_FIELDS.includes(k)) out[k] = v;
  }
  return out;
}

/** Record a live config edit with the same stamps in its version history. */
function writeConfigVersion({ tx, ref, historyRef, docPath, fields, at, actor }) {
  const content = { ...fields };
  delete content.updatedAt;
  delete content.updatedBy;
  const stamps = { updatedAt: at, updatedBy: actor.email };
  tx.set(ref, { ...content, ...stamps });
  tx.set(historyRef, { docPath, kind: 'config', fields: content, ...stamps });
}

/**
 * Write (create or replace) a draft. DRAFTS ONLY — the live doc is read
 * for `basedOnRevision` when the draft does not exist yet (editing an
 * already-published doc forks a draft from it), but never written.
 *
 * With `createOnly` the write uses the Firestore create() precondition, so
 * two concurrent creates cannot both win: the loser gets an ALREADY_EXISTS
 * rejection (see isAlreadyExistsError) instead of silently clobbering the
 * first writer's draft. An existing draft is refused before writing.
 * `rejectLive` is the page-create case: a live doc with no draft still owns
 * the id, and forking a draft from it would replace that page on publish.
 *
 * Pass `tx` to make this write part of the CALLER'S transaction. That is
 * what the session-save seam needs (ADR 0001, decision 8): validating
 * `speakerIds` in one round trip and writing the draft in another leaves a
 * window in which deleteSpeaker can remove a speaker that this write is
 * about to reference — and deleteSpeaker's own transaction cannot see a
 * draft that does not exist yet, so the reference would dangle with
 * nothing left to heal it. Reading the speaker documents inside the same
 * transaction that writes the draft puts them in the transaction's read
 * set, so a concurrent delete aborts and retries this write instead.
 *
 * Every read here happens before the write, so a caller may interleave its
 * own reads (Firestore requires all reads before all writes).
 * A move that deletes an existing dirty draft in this transaction sets
 * `replacesDirtyDraft` so the new draft takes its place in the pending count.
 *
 * @param {{ db: FirebaseFirestore.Firestore, tx?: FirebaseFirestore.Transaction,
 *           collection: string,
 *           docId: string, fields: object, visible?: boolean,
 *           actor: { uid: string, email: string }, now?: () => number,
 *           createOnly?: boolean, rejectLive?: boolean, replacesDirtyDraft?: boolean }} args
 * @returns {Promise<{ docPath: string, existed: boolean, savedAt: number, draftRevision?: string }>}
 */
async function writeDraft({ db, tx = null, collection, docId, fields, visible, actor, now = Date.now, createOnly = false, rejectLive = false, replacesDirtyDraft = false }) {
  const draftCol = draftCollectionFor(collection);
  if (!tx) {
    return db.runTransaction((ownedTx) => writeDraft({
      db, tx: ownedTx, collection, docId, fields, visible, actor, now, createOnly, rejectLive, replacesDirtyDraft,
    }));
  }
  const ref = db.collection(draftCol).doc(docId);
  const draftSnap = await tx.get(ref);
  if (createOnly && draftSnap.exists) {
    throw new Error(`ALREADY_EXISTS: document ${draftCol}/${docId} already exists`);
  }

  let basedOnRevision = null;
  let priorVisible = true;
  let priorOrder;
  if (draftSnap.exists) {
    const prior = draftSnap.data();
    basedOnRevision = typeof prior.basedOnRevision === 'number' ? prior.basedOnRevision : null;
    priorVisible = isVisible(prior);
    priorOrder = prior.order;
  } else {
    const liveSnap = await tx.get(db.collection(collection).doc(docId));
    // A brand-new page must not fork a draft from a live doc that already
    // owns this id. createOnly alone only protects the draft slot.
    if (createOnly && rejectLive && liveSnap.exists) {
      throw new Error(`ALREADY_EXISTS: ${collection}/${docId}`);
    }
    if (liveSnap.exists) {
      const live = liveSnap.data();
      basedOnRevision = typeof live.revision === 'number' ? live.revision : null;
      // A block held by a switched-off section keeps its own choice.
      priorVisible = ownVisible(live);
      priorOrder = live.order;
    }
  }

  const pageRevision = collection === 'cmsPages' ? { draftRevision: randomUUID() } : {};
  const updatedAt = new Date(now());
  const payload = {
    ...contentFieldsOf(fields),
    // A page editor may have opened before someone published a new menu order.
    ...(collection === 'cmsPages' && Number.isFinite(priorOrder) ? { order: priorOrder } : {}),
    visible: typeof visible === 'boolean' ? visible : priorVisible,
    status: 'dirty',
    basedOnRevision,
    ...pageRevision,
    updatedAt,
    updatedBy: actor.email,
  };
  await requireAvailableMediaReferences({ db, tx, fields: payload });
  const wasDirty = draftSnap.exists && draftSnap.data()?.status === 'dirty';
  await writePendingDelta({ db, tx, collection, delta: Number(!wasDirty) - Number(replacesDirtyDraft), now });
  if (createOnly) tx.create(ref, payload);
  else tx.set(ref, payload);
  // `savedAt` is the stamp a Save and publish sends back as reviewedAt (#1790).
  return { docPath: `${draftCol}/${docId}`, existed: draftSnap.exists, savedAt: updatedAt.getTime(), ...pageRevision };
}

/**
 * Whether a stored record is shown, read the way firestore.rules and every
 * public reader read it: only `visible === true`. A record with no field is
 * hidden, so a save or publish never turns it visible by accident.
 */
function isVisible(doc) {
  return doc?.visible === true;
}

/** True for a Firestore ALREADY_EXISTS rejection (gRPC code 6). */
function isAlreadyExistsError(err) {
  return err?.code === 6 || /ALREADY[-_ ]?EXISTS/i.test(String(err?.message || ''));
}

/** A content record as it is stored now, in words for the person at a stale screen. */
function recordNow(draft, live) {
  const stored = live ?? draft;
  const title = [stored.title, stored.label, stored.name].find((value) => typeof value === 'string' && value.trim());
  const state = live ? (live.visible === false ? 'published but hidden' : 'published') : 'an unpublished draft';
  const changes = live && draft?.status === 'dirty' ? ' and has changes that are not published yet' : '';
  const by = typeof draft?.updatedBy === 'string' && draft.updatedBy.includes('@') ? `, last saved by ${draft.updatedBy}` : '';
  return `${title ? `“${title.trim()}”` : 'It'} is ${state} now${changes}${by}. Check it, then try again.`;
}

/**
 * Refuse a delete or a move made from a screen that showed another version
 * of the record (#2265). `seen` holds `edit`, the stored edit the screen
 * showed (pageEditRevision), and `live`, the published revision or null.
 */
function requireSeenRecord({ seen, draft, live }) {
  requireSeen({
    seen,
    current: { edit: pageEditRevision(draft, live), live: live?.revision ?? null },
    now: () => recordNow(draft, live),
  });
}

/**
 * The queue row for a record that visitors could see and that this
 * transaction takes off the site. It publishes nothing. Its `updatedAt` marks
 * the built-in copy, which still has the record, as old
 * (public/oldCopy.cjs), so it is written with or without a site publisher;
 * after the commit the handler asks for the rebuild
 * (publisher.cjs requestRemovalRebuild).
 *
 * @returns {string|null} the row's id; null when visitors could not see it
 */
function writeRemoval({ db, tx, collection, docId, live, actor, at }) {
  if (!isVisible(live)) return null;
  const ref = db.collection('cmsPublishQueue').doc();
  tx.create(ref, {
    status: 'done', request: {}, removed: `${collection}/${docId}`, progress: {}, plannedChunks: 0,
    ...(actor?.email ? { requestedBy: actor.email } : {}), requestedAt: at, updatedAt: at, finishedAt: at,
  });
  return ref.id;
}

/**
 * Delete the live doc and its draft ATOMICALLY (ADR 0001, decision 4) — never
 * one without the other. cmsVersionHistory rows are deliberately kept
 * (audit trail); a later recreation of the same docId publishes above the
 * historical max revision (see publishDocs), never back at 1.
 *
 * Pass `tx` to make both deletes part of the CALLER'S transaction, and the
 * pair still lands together. That is what the session delete needs
 * (schedule/sessions.cjs checkSessionDeletable): a refusal to strand child
 * sessions has to read the children in the same transaction that removes
 * the parent, or a child created a heartbeat later is orphaned by a check
 * that had already passed. Without `tx` this commits its own transaction.
 *
 * `verify` gets the stored draft and live version before anything is written
 * and may throw: an admin's delete passes requireSeenRecord, a script that
 * decided in this transaction passes nothing. A record that is already gone
 * is not checked: the delete is done.
 *
 * @param {{ db: FirebaseFirestore.Firestore, tx?: FirebaseFirestore.Transaction,
 *           collection: string, docId: string, verify?: (stored: { draft: object|null, live: object|null }) => void,
 *           actor?: { email: string }, now?: () => number }} args
 * @returns {Promise<{ livePath: string, draftPath: string, publishedRevision: number|null, existed: boolean,
 *                     queueId: string|null }>} `queueId` names the row of writeRemoval
 */
async function deleteBoth({ db, tx = null, collection, docId, verify, actor, now = Date.now }) {
  const draftCol = draftCollectionFor(collection);
  if (!tx) {
    return db.runTransaction((ownedTx) => deleteBoth({
      db, tx: ownedTx, collection, docId, verify, actor, now,
    }));
  }
  const liveRef = db.collection(collection).doc(docId);
  const draftRef = db.collection(draftCol).doc(docId);
  // Undo must use the version published when this delete commits, even if
  // another record later takes the same id and publishes another version.
  const liveSnap = await tx.get(liveRef);
  const revision = liveSnap.exists ? liveSnap.data()?.revision : null;
  const publishedRevision = Number.isSafeInteger(revision) && revision > 0 ? revision : null;
  const draftSnap = await tx.get(draftRef);
  if (liveSnap.exists || draftSnap.exists) {
    verify?.({
      draft: draftSnap.exists ? draftSnap.data() : null,
      live: liveSnap.exists ? liveSnap.data() : null,
    });
  }
  const wasDirty = draftSnap.exists && draftSnap.data()?.status === 'dirty';
  await writePendingDelta({ db, tx, collection, delta: wasDirty ? -1 : 0, now });
  tx.delete(liveRef);
  tx.delete(draftRef);
  if (liveSnap.exists) raiseContentVersions(tx, db, collection);
  const queueId = writeRemoval({ db, tx, collection, docId, live: liveSnap.data(), actor, at: new Date(now()) });
  // `existed` false: an earlier press already deleted both, so the caller
  // answers the same success and records nothing (#1790).
  return { livePath: `${collection}/${docId}`, draftPath: `${draftCol}/${docId}`, publishedRevision, existed: liveSnap.exists || draftSnap.exists, queueId };
}


/**
 * Ids of every dirty draft in a collection — the admin CMS's "list
 * everything unpublished" query, and the doc set `{ all: true }` publishes.
 *
 * @param {{ db: FirebaseFirestore.Firestore, collection: string }} args
 * @returns {Promise<string[]>}
 */
async function listDirty({ db, collection }) {
  const draftCol = draftCollectionFor(collection);
  const snap = await db.collection(draftCol).where('status', '==', 'dirty').get();
  return snap.docs.map((d) => d.id);
}

/**
 * Highest revision ever recorded for a docPath in cmsVersionHistory, or 0.
 * Uses the same (docPath ==, revision desc) composite index the history
 * endpoint declares in firestore.indexes.json.
 *
 * @param {{ db: FirebaseFirestore.Firestore, tx?: FirebaseFirestore.Transaction, docPath: string }} args
 * @returns {Promise<number>}
 */
async function maxHistoryRevision({ db, tx, docPath }) {
  const query = db
    .collection('cmsVersionHistory')
    .where('docPath', '==', docPath)
    .orderBy('revision', 'desc')
    .limit(1);
  const snap = await (tx ? tx.get(query) : query.get());
  if (snap.empty) return 0;
  const rev = snap.docs[0].data()?.revision;
  return typeof rev === 'number' ? rev : 0;
}

/** Set up history reads for one initializer run, before it publishes either collection. */
async function createSeedHistoryReader({ db, force, sleep = delay }) {
  if (!force && (await db.collection('cmsVersionHistory').limit(1).get()).empty) {
    return () => 0;
  }

  // Use one real query to wait for serving readiness before starting the other
  // lookups. An administrative READY state can precede a successful query.
  let waiting = false;
  async function read(args) {
    for (;;) {
      try {
        return await maxHistoryRevision(args);
      } catch (error) {
        if (error?.code !== 9 || !/that index is currently building/i.test(error.message)) throw error;
        if (!waiting) console.log('init-event: Waiting for the cmsVersionHistory index to answer a query.');
        waiting = true;
        await sleep(5_000);
      }
    }
  }
  let firstRead;
  return async (args) => {
    if (!firstRead) {
      firstRead = read(args);
      return firstRead;
    }
    await firstRead;
    return read(args);
  };
}

/**
 * The live document and history row for one publish. `held` (a cmsContent
 * block in a switched-off page section, sectionVisibility.cjs) stores it
 * with live `visible: false` and its own choice in `blockVisible`. The
 * history row keeps the draft as the editor wrote it.
 */
function publicationOf({ collection, docId, draft, live, revision, publishedAt, actor, held: holdBlock = false }) {
  const fields = sanitizeRichTextVariants(contentFieldsOf(draft));
  const errors = collectionVariantErrors(fields, collection);
  if (errors.length) throw new Error(`Invalid translated content: ${errors.join('; ')}`);
  const visible = isVisible(draft);
  const held = collection === 'cmsContent' && holdBlock;
  const materialCountFields =
    typeof live?.materialCount === 'number' ? { materialCount: live.materialCount } : {};
  return {
    live: {
      ...fields,
      ...materialCountFields,
      visible: visible && !held,
      ...(held ? { blockVisible: visible } : {}),
      revision,
      publishedAt,
      publishedBy: actor.uid,
    },
    version: {
      docPath: `${collection}/${docId}`,
      revision,
      fields,
      visible,
      publishedAt,
      publishedBy: actor.email,
      publishedByUid: actor.uid,
    },
  };
}

/** How often one chunk retries after losing a draft-update precondition. */
const MAX_CHUNK_ATTEMPTS = 5;

/** True for a FAILED_PRECONDITION / NOT_FOUND batch rejection (gRPC 9 / 5). */
function isPreconditionFailure(err) {
  if (err?.code === 9 || err?.code === 5) return true;
  return /FAILED_PRECONDITION|NOT_FOUND/i.test(String(err?.message || ''));
}

// The publish screens read drafts live, so the admin checks the list again
// rather than reloading (#1790).
const DRAFTS_CHANGED = 'A draft changed after this page showed it. Check the changes, then publish again.';

/**
 * A draft's `updatedAt` as milliseconds, or null. The browser reads the same
 * field from its live snapshot and sends it back as the stamp of what the
 * admin reviewed (#1790); the two compare as plain numbers.
 */
function draftStamp(draft) {
  const at = draft?.updatedAt;
  if (at instanceof Date) return at.getTime();
  return typeof at?.toMillis === 'function' ? at.toMillis() : null;
}

/**
 * A clean draft whose revision is the live one is already published: a
 * repeat publish of it changes nothing, so it writes nothing (#1790).
 */
function isAlreadyLive(draft, live) {
  return draft?.status === 'clean' && typeof live?.revision === 'number' && draft.basedOnRevision === live.revision;
}

/** Firestore Timestamp-or-fake equality for snapshot updateTimes. */
function sameUpdateTime(a, b) {
  if (a == null || b == null) return false;
  return typeof a.isEqual === 'function' ? a.isEqual(b) : a === b;
}

function remainingPublishIds(docIds, progress) {
  if (!Array.isArray(docIds) || docIds.length === 0) return [];
  const finished = new Set(Array.isArray(progress?.published) ? progress.published : []);
  if (Array.isArray(progress?.skipped)) {
    for (const outcome of progress.skipped) finished.add(outcome?.docId);
  }
  return [...new Set(docIds)].filter((id) => !finished.has(id));
}

/**
 * Publish drafts to the live collection (ADR 0001, decision 4).
 *
 * Per doc, one atomic batch carries: live copy of the draft's content
 * fields with `revision = live.revision + 1` (+ visible, publishedAt,
 * publishedBy — the actor's UID; the email stays on the admin-only
 * cmsVersionHistory row, never on an anonymously readable live doc); a
 * draft update to `status: 'clean'` with the new basedOnRevision; a
 * cmsVersionHistory append. Chunked at DOCS_PER_CHUNK docs so no batch
 * exceeds 400 writes.
 *
 * The draft update carries a { lastUpdateTime } precondition from the read
 * snapshot: an editor save landing between the read and the commit fails
 * the chunk, which retries and reports the changed doc as
 * `skipped: { reason: 'conflict' }` — its draft stays dirty with the NEW
 * content instead of being marked clean under a stale publish, so
 * `{ all: true }` still finds it.
 *
 * When `queueRef` (a cmsPublishQueue doc ref) is given, the
 * `progress.<collection>` record is written IN the same batch as the
 * chunk's doc writes — the row and the data can never disagree, so a
 * resume can trust it. A resumed run keeps both published and skipped
 * outcomes and processes only the items the earlier run did not reach.
 *
 * Throws on a failed chunk commit; everything committed so far stays
 * committed and recorded. DocIds without a draft are reported in
 * `skipped`, never guessed at.
 *
 * @param {{ db: FirebaseFirestore.Firestore, collection: string,
 *           docIds: string[], actor: { uid: string, email: string },
 *           now?: () => number, queueRef?: FirebaseFirestore.DocumentReference,
 *           emailSignups?: boolean, starterOnly?: boolean,
 *           readHistoryRevision?: typeof maxHistoryRevision }} args starterOnly
 *   skips a page (`has-content`) that holds a block with words of its own, and
 *   takes its draft back to the live page, so no later publish hides it
 * @returns {Promise<{ published: string[], skipped: Array<{docId: string, reason: string}>,
 *                     chunksCommitted: number }>}
 */
async function publishDocs({
  db, collection, docIds, actor, now = Date.now, queueRef, reviewedAt, emailSignups, starterOnly, meetingRevision,
  readHistoryRevision = maxHistoryRevision,
}) {
  const draftCol = draftCollectionFor(collection);
  await ensurePendingCounts({ db, now });
  const metaRef = pendingCountsRef(db);
  // Pages and content blocks set live block visibility from the page state,
  // so each chunk is bound to the section token (sectionVisibility.cjs).
  const sectionBound = collection === 'cmsContent' || collection === 'cmsPages';
  if (sectionBound) await ensureSectionToken(db);

  const queueSnap = queueRef ? await queueRef.get() : null;
  const progress = queueSnap?.data()?.progress?.[collection];
  const pending = remainingPublishIds(docIds, progress);
  const published = Array.isArray(progress?.published) ? [...progress.published] : [];
  const skipped = Array.isArray(progress?.skipped) ? [...progress.skipped] : [];
  let chunksCommitted = Number.isInteger(progress?.chunksCommitted) ? progress.chunksCommitted : 0;

  const chunkSize = docsPerChunk(collection);
  for (let i = 0; i < pending.length; i += chunkSize) {
    let chunkIds = pending.slice(i, i + chunkSize);
    // docId → the draft updateTime the last failed attempt was built on; a
    // re-read that differs identifies the doc that lost its precondition.
    const prevTimes = new Map();

    for (let attempt = 1; ; attempt += 1) {
      // The token first, then the pages: the batch commits only if no other
      // block-visibility write committed in between.
      const token = sectionBound ? await sectionTokenRef(db).get() : null;
      const sectionStates = collection === 'cmsContent' ? await liveSectionStates(db, token) : null;
      // A page chunk's holds, and the token's next switched-off record.
      let holds = [];
      let offSections = null;
      const draftRefs = chunkIds.map((id) => db.collection(draftCol).doc(id));
      const liveRefs = chunkIds.map((id) => db.collection(collection).doc(id));
      const draftSnaps = await db.getAll(...draftRefs);
      const liveSnaps = await db.getAll(...liveRefs);
      const nowMs = now();
      const privateRefs = collection === SMALL_EVENTS_COLLECTION
        ? chunkIds.flatMap((id, index) => (
          meetingRevision || (emailSignups === false && draftSnaps[index].exists
            && publishChangesNews(liveSnaps[index].data(), draftSnaps[index].data(), nowMs))
            ? [db.collection(EVENT_PRIVATE).doc(id)] : []
        )) : [];
      const privateSnaps = new Map(privateRefs.length
        ? (await db.getAll(...privateRefs)).map((snap) => [snap.id, snap]) : []);
      const alreadyLive = chunkIds.filter((id, j) => draftSnaps[j].exists
        && isAlreadyLive(draftSnaps[j].data(), liveSnaps[j].exists ? liveSnaps[j].data() : null));
      // A draft saved after the admin reviewed it is not published (#1790):
      // the browser sends each draft's `updatedAt` from its view. Like an
      // edit during the publish, it stays dirty for the next publish.
      const unreviewed = (docId, j) => Boolean(reviewedAt)
        && draftStamp(draftSnaps[j].data()) !== reviewedAt[docId];
      // A skipped session could leave its child live without its parent, so
      // an edited session stops the chunk instead; nothing in it commits.
      if (collection === 'cmsSchedule' && chunkIds.some((id, j) => draftSnaps[j].exists
        && !alreadyLive.includes(id) && unreviewed(id, j))) {
        throw new ConfirmationConflict();
      }

      // A setup hide commits in a transaction, because a block draft that a
      // colleague saves meanwhile does not write the section token.
      const writes = [];
      const batch = starterOnly
        ? { set: (...args) => writes.push(['set', args]), update: (...args) => writes.push(['update', args]) }
        : db.batch();
      const chunkPublished = [];
      const unchanged = [];
      const attemptSkipped = [];
      const keptIds = [];
      let meetingUpdated = false;
      let dirtyPublished = 0;
      const publishedAt = new Date(now());
      const conflicted = (docId, j) => unreviewed(docId, j) || (prevTimes.has(docId)
        && !sameUpdateTime(prevTimes.get(docId), draftSnaps[j].updateTime));
      // A doc with no live revision resumes from its history (see below).
      // Those lookups run together here, not one after another in the loop.
      const historyRevisions = new Map(await Promise.all(chunkIds
        .filter((docId, j) => draftSnaps[j].exists && !alreadyLive.includes(docId) && !conflicted(docId, j)
          && !(liveSnaps[j].exists && typeof liveSnaps[j].data()?.revision === 'number'))
        .map(async (docId) => [docId, await readHistoryRevision({ db, docPath: `${collection}/${docId}` })])));
      for (let j = 0; j < chunkIds.length; j += 1) {
        const docId = chunkIds[j];
        if (!draftSnaps[j].exists) {
          attemptSkipped.push({ docId, reason: 'no-draft' });
          continue;
        }
        // Checked before a conflict: a concurrent publish of the same draft
        // fails this attempt's precondition, and the retry finds it live.
        const live = liveSnaps[j].exists ? liveSnaps[j].data() : null;
        const draft = draftSnaps[j].data();
        const meetingSnap = privateSnaps.get(docId);
        const meeting = meetingSnap?.data();
        const pendingMeeting = meeting?.draftMeeting;
        const alreadyPublished = alreadyLive.includes(docId);
        if (alreadyPublished && (!meetingRevision || meeting?.revision === meetingRevision)) {
          unchanged.push(docId);
          continue;
        }
        const meetingChanged = meetingRevision && (pendingMeeting?.revision !== meetingRevision
          || pendingMeeting.expectedRevision !== (meeting.revision ?? null));
        if (conflicted(docId, j) || meetingChanged) {
          // An editor saved after the admin reviewed this draft, or between
          // our earlier read and its failed commit. Leave the newer draft
          // dirty rather than publishing content the admin never saw; the
          // next publish picks it up.
          attemptSkipped.push({ docId, reason: 'conflict' });
          continue;
        }
        if (!alreadyPublished && draft.status === 'dirty') dirtyPublished += 1;
        if (starterOnly && live && await holdsWork(db, [draft])) {
          batch.update(draftRefs[j], { visible: live.visible, status: 'clean', basedOnRevision: live.revision },
            { lastUpdateTime: draftSnaps[j].updateTime });
          attemptSkipped.push({ docId, reason: 'has-content' });
          continue;
        }
        // Both notification triggers read the date and joining details after
        // they commit together. A second meeting edit invalidates this batch.
        const privateFields = meetingRevision
          ? meetingFields(meeting, pendingMeeting, emailSignups, actor, publishedAt) : {};
        if (collection === SMALL_EVENTS_COLLECTION && publishChangesNews(live, draft, nowMs)) {
          privateFields.quietEvents = emailSignups === false
            ? [...(meeting?.quietEvents ?? []), eventNews(live)] : null;
        }
        if (Object.keys(privateFields).length > 0) {
          if (meetingSnap?.exists) batch.update(meetingSnap.ref, privateFields, { lastUpdateTime: meetingSnap.updateTime });
          else batch.set(db.collection(EVENT_PRIVATE).doc(docId), privateFields, { merge: true });
        }
        if (alreadyPublished) {
          // Keep the reviewed-draft precondition even when only the meeting changes.
          batch.update(draftRefs[j], { status: draft.status }, { lastUpdateTime: draftSnaps[j].updateTime });
          unchanged.push(docId);
          meetingUpdated = true;
          continue;
        }
        // No live doc means first publish OR a recreation after deleteBoth
        // (whose cmsVersionHistory rows survive as the audit trail). Resume
        // from the historical max so revisions stay unique per docPath — the
        // invariant versions.cjs's cursor pagination depends on.
        const baseRevision = typeof live?.revision === 'number'
          ? live.revision
          : historyRevisions.get(docId);
        const revision = baseRevision + 1;
        const held = sectionStates ? holdsBlock(sectionStates, draft.section, live) : false;
        const publication = publicationOf({ collection, docId, draft, live, revision, publishedAt, actor, held });

        batch.set(liveRefs[j], publication.live);
        batch.update(
          draftRefs[j],
          { status: 'clean', basedOnRevision: revision },
          // Fails the batch if the draft changed since draftSnaps[j] was
          // read — the guard that makes "marked clean" mean "this exact
          // content went live".
          { lastUpdateTime: draftSnaps[j].updateTime },
        );
        batch.set(db.collection('cmsVersionHistory').doc(), publication.version);
        keptIds.push(docId);
        chunkPublished.push(docId);
      }

      // A page and the holds of the sections it switches off commit in one
      // batch (sectionVisibility.cjs). The states are the live pages with
      // this chunk's drafts in place, read in this attempt, so the holds
      // match exactly the drafts the batch's preconditions bind.
      if (collection === 'cmsPages' && keptIds.length > 0) {
        const upcoming = new Map(keptIds.map((id) => [id, draftSnaps[chunkIds.indexOf(id)].data()]));
        ({ holds, offSections } = await pageChangeHolds(db, upcoming, token));
        if (keptIds.length * WRITES_PER_DOC + FIXED_WRITES_PER_CHUNK + holds.length > FIRESTORE_WRITES_PER_BATCH) {
          // Fails before any write; nothing goes live. The organizer can
          // switch off fewer full sections in one publish.
          throw new Error('This publish would take too many blocks off the site at once. Switch off fewer sections, publish, then switch off the rest.');
        }
        for (const { doc, fields } of holds) batch.update(doc.ref, fields, { lastUpdateTime: doc.updateTime });
      }

      // Read the one global counter only after every awaited per-document
      // history lookup. This keeps unrelated draft transitions from holding
      // up a large chunk during its slow preparation work.
      const [metaSnap] = await db.getAll(metaRef);
      const counts = metaSnap.exists ? parsePendingCounts(metaSnap.data()) : null;
      if (!counts) {
        if (attempt >= MAX_CHUNK_ATTEMPTS) throw new Error('Pending counts could not be repaired.');
        await ensurePendingCounts({ db, now, force: true });
        continue;
      }
      const nextCounts = countsAfterPublish(counts, collection, dirtyPublished);
      if (!nextCounts) {
        if (attempt >= MAX_CHUNK_ATTEMPTS) throw new Error(`Pending count underflow for ${collection}.`);
        await ensurePendingCounts({ db, now, force: true });
        continue;
      }
      if (dirtyPublished > 0) {
        batch.update(
          metaRef,
          pendingPayload(nextCounts, now),
          { lastUpdateTime: metaSnap.updateTime },
        );
      }

      if (queueRef) {
        // Progress rides in the SAME batch as the doc writes: a resume can
        // never see committed docs missing from the row (double-bump) or
        // recorded docs that never committed.
        batch.set(
          queueRef,
          {
            progress: {
              [collection]: {
                published: [...published, ...chunkPublished, ...unchanged],
                skipped: [...skipped, ...attemptSkipped],
                chunksCommitted: chunksCommitted + 1,
              },
            },
            updatedAt: new Date(now()),
          },
          { merge: true },
        );
      }

      try {
        if (chunkPublished.length > 0) raiseContentVersions(batch, db, collection, ...(holds.length > 0 ? ['cmsContent'] : []));
        if (token && chunkPublished.length > 0) bindToSectionToken(batch, token, offSections ? { offSections } : {});
        if (starterOnly) {
          await db.runTransaction(async (tx) => {
            if (keptIds.length > 0 && await holdsWork(db, keptIds.map((id) => draftSnaps[chunkIds.indexOf(id)].data()), tx)) {
              throw Object.assign(new Error('FAILED_PRECONDITION: a page has new content'), { code: 9 });
            }
            for (const [write, args] of writes) tx[write](...args);
          });
        } else if (chunkPublished.length > 0 || meetingUpdated || queueRef) await batch.commit();
        published.push(...chunkPublished, ...unchanged);
        skipped.push(...attemptSkipped);
        chunksCommitted += 1;
        break;
      } catch (err) {
        if (attempt >= MAX_CHUNK_ATTEMPTS || !isPreconditionFailure(err)) throw err;
        // A draft moved under us (or was deleted). Remember what we read,
        // re-read, and retry with only the docs we actually attempted —
        // the changed ones classify as conflict/no-draft next pass.
        prevTimes.clear();
        for (let j = 0; j < chunkIds.length; j += 1) {
          if (draftSnaps[j].exists) prevTimes.set(chunkIds[j], draftSnaps[j].updateTime);
        }
        // The retry drops documents already classified as missing or
        // conflicted, so retain those verdicts for the final result. A page
        // with content goes again, because its draft was not put back yet.
        const again = attemptSkipped.filter(({ reason }) => reason === 'has-content').map(({ docId }) => docId);
        skipped.push(...attemptSkipped.filter(({ docId }) => !again.includes(docId)));
        chunkIds = [...keptIds, ...unchanged, ...again];
      }
    }
  }

  return { published, skipped, chunksCommitted };
}

/**
 * Best-effort admin action audit (fixed contract): every admin mutation
 * writes an admin_logs entry, and a failed audit write NEVER fails the
 * mutation it describes.
 *
 * `details` is optional and only for what the row would otherwise not
 * say — the access page records which address moved to which tier
 * (admin/access.cjs). A row with no details keeps the fixed five-field
 * shape every earlier writer produces.
 *
 * @param {{ db: FirebaseFirestore.Firestore, action: string, docPath: string,
 *           actor: { uid: string, email: string }, now?: () => number,
 *           details?: Record<string, unknown>,
 *           log?: Pick<Console, 'warn'> }} args
 */
async function logAdminAction({ db, action, docPath, actor, now = Date.now, details, log = console }) {
  try {
    await db.collection('admin_logs').doc().set({
      action,
      docPath,
      uid: actor.uid,
      email: actor.email,
      at: new Date(now()),
      ...(details && typeof details === 'object' ? { details } : {}),
    });
  } catch (err) {
    log.warn('admin_logs write failed', err);
  }
}

module.exports = {
  writeDraft,
  deleteBoth,
  requireSeenRecord,
  listDirty,
  publishDocs,
  remainingPublishIds,
  draftStamp,
  isAlreadyLive,
  DRAFTS_CHANGED,
  ensurePendingCounts,
  createSeedHistoryReader,
  logAdminAction,
  contentFieldsOf,
  writeConfigVersion,
  isValidDocId,
  isAlreadyExistsError,
  internals: {
    MAX_WRITES_PER_BATCH,
    WRITES_PER_DOC,
    FIXED_WRITES_PER_CHUNK,
    DOCS_PER_CHUNK,
    docsPerChunk,
    RESERVED_FIELDS,
    MAX_DOC_ID_LENGTH,
    MAX_CHUNK_ATTEMPTS,
    maxHistoryRevision,
    publicationOf,
    isPreconditionFailure,
    sameUpdateTime,
  },
};

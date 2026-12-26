'use strict';

/**
 * Publish endpoints for the two-revision model (ADR 0001, decision 4;
 * issue #12). Publish is a Firestore revision copy, not a deploy — no
 * repository_dispatch, no PAT, no workflow.
 *
 *   cmsPublish             admin POST { collection, docIds } |
 *                          { all: true } (every dirty draft in every
 *                          publishable collection) | { queueId } (resume a
 *                          FAILED row; a row still 'running' is a 409 so
 *                          overlapping runs can never double-bump
 *                          revisions). Creates/reuses a cmsPublishQueue
 *                          row, runs the chunked publish, marks the row
 *                          done or failed. New requests can supply a
 *                          requestId (UUID v4) to name their new row.
 *   cmsGetPublishQueue     admin POST { queueId? , limit? }
 *
 * A stranded 'running' row is marked failed by the maintenance sweep
 * (maintenance/cleanup.cjs), after which it can be resumed.
 *
 * Queue row shape:
 *   { status: 'running'|'done'|'failed', request: { [collection]: docIds },
 *     progress: { [collection]: { published, skipped, chunksCommitted } }, plannedChunks,
 *     requestedBy, requestedAt, updatedAt, finishedAt?, error? }
 *
 * A resume keeps the published and skipped outcomes from completed chunks
 * and processes the remaining items.
 */

const { requireAdmin } = require('../core/auth.cjs');
const { sendError, badRequest, notFound, methodNotAllowed } = require('../core/errors.cjs');
const { confirmationVersion, ConfirmationConflict } = require('../core/confirmation.cjs');
const { askBeforePublish } = require('../events/noticeChoice.cjs');
const { SMALL_EVENTS_COLLECTION, smallEventPublishErrors } = require('shared/smallEvent');
const { PUBLISHABLE_COLLECTIONS, draftCollectionFor } = require('./blockTypes.cjs');
const { syncSectionContent } = require('./sectionVisibility.cjs');
const { listDirty, publishDocs, remainingPublishIds, logAdminAction, isValidDocId, isAlreadyExistsError, draftStamp, isAlreadyLive, DRAFTS_CHANGED, internals } = require('./store.cjs');
const { publisherNotificationSecrets, requestSitePublish, resolvePublisherConfig, withPublisherNotifier } = require('./publisher.cjs');
const { runMediaReplacement } = require('../media/replace.cjs');
const { checkSchedulePublishSet, oneSegment } = require('../schedule/sessions.cjs');
const { publishMenuOrder } = require('./menuOrder.cjs');

const MAX_DOC_IDS = 2000;
const SESSION_CHANGED = 'A session changed while publishing. Check Recent publishes for what went live, then publish again.';
// A request without the stamps comes from a page loaded before they existed.
const OUT_OF_DATE_PAGE = 'This page is out of date. Refresh it, then publish again.';
const QUEUE_LIST_DEFAULT = 20;
const QUEUE_LIST_MAX = 50;
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function countPlannedChunks(request) {
  return Object.entries(request).reduce((total, [collection, ids]) => (
    total + (Array.isArray(ids) ? Math.ceil(ids.length / internals.docsPerChunk(collection)) : 0)
  ), 0);
}

/**
 * Whether every draft in the request is the one the admin reviewed (#1790).
 * `reviewed` holds each draft's `updatedAt` in milliseconds, per collection,
 * as the browser read it. A draft that is already live passes: publishing it
 * again changes nothing.
 */
async function draftStampsMatch(db, request, reviewed) {
  if (!reviewed || typeof reviewed !== 'object' || Array.isArray(reviewed)) return false;
  for (const [collection, ids] of Object.entries(request)) {
    const stamps = reviewed[collection];
    if (!stamps || typeof stamps !== 'object' || Array.isArray(stamps)) return false;
    const drafts = db.collection(draftCollectionFor(collection));
    const lives = db.collection(collection);
    for (let start = 0; start < ids.length; start += internals.DOCS_PER_CHUNK) {
      const chunk = ids.slice(start, start + internals.DOCS_PER_CHUNK);
      const draftSnaps = await db.getAll(...chunk.map((id) => drafts.doc(id)));
      const liveSnaps = await db.getAll(...chunk.map((id) => lives.doc(id)));
      const changed = chunk.some((id, index) => {
        if (!draftSnaps[index].exists) return false;
        const draft = draftSnaps[index].data();
        if (isAlreadyLive(draft, liveSnaps[index].exists ? liveSnaps[index].data() : null)) return false;
        return draftStamp(draft) !== stamps[id];
      });
      if (changed) return false;
    }
  }
  return true;
}

/** Shared admin-POST preamble; sends the response itself on failure. */
async function gateAdminPost({ auth, db, getConfig }, req, res, { view = false } = {}) {
  if (req.method !== 'POST') {
    methodNotAllowed(res, ['POST']);
    return null;
  }
  const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff', view });
  if (!verdict.ok) {
    sendError(res, verdict.status, verdict.code, verdict.message);
    return null;
  }
  return verdict;
}

/**
 * Turn a cmsPublish body into a per-collection request map, or an error
 * message. `{ all: true }` selects the dirty drafts of every publishable
 * collection at call time.
 *
 * @param {{ db }} deps @param {object} body
 * @returns {Promise<{ ok: true, request: Record<string, string[]> } |
 *                    { ok: false, message: string }>}
 */
async function resolveRequest({ db }, body) {
  if (body?.all === true) {
    const request = {};
    const dirtyLists = await Promise.all(
      PUBLISHABLE_COLLECTIONS.map((collection) => listDirty({ db, collection })),
    );
    PUBLISHABLE_COLLECTIONS.forEach((collection, i) => {
      if (dirtyLists[i].length > 0) request[collection] = dirtyLists[i];
    });
    return { ok: true, request };
  }
  const { collection, docIds } = body || {};
  if (!PUBLISHABLE_COLLECTIONS.includes(collection)) {
    return { ok: false, message: `collection must be one of: ${PUBLISHABLE_COLLECTIONS.join(', ')} (or pass all: true).` };
  }
  if (!Array.isArray(docIds) || docIds.length === 0 || docIds.length > MAX_DOC_IDS ||
      !docIds.every((id) => typeof id === 'string' && id.length > 0 && !id.includes('/'))) {
    return { ok: false, message: `docIds must be 1-${MAX_DOC_IDS} document ids.` };
  }
  return { ok: true, request: { [collection]: [...new Set(docIds)] } };
}

/**
 * Structural refusals for a resolved request, before any queue row is
 * written: a publish that cannot be right should not exist as a row to
 * resume.
 *
 * A small event must be complete enough for a visitor to use its page: its
 * draft may be saved half-filled (shared/smallEvent). A child session may
 * not go live ahead of its parent (schedule/sessions.cjs checkSchedulePublishSet). The draft
 * world lets a child name a parent that is still a draft, which is correct
 * for editing and wrong the moment only the child is published: the live
 * schedule then carries a calling point whose service does not exist.
 *
 * Each check answers `{ name, error }` with `error` as `field: reason`. A
 * publish of one record keeps the field key, so its editor marks the field.
 * A publish of several says the record's name in place of the key, in
 * quotation marks: a bare title such as "track" would read as a key.
 *
 * @param {{ db }} deps @param {Record<string, string[]>} request
 * @returns {Promise<string|null>} the refusal message, or null
 */
async function structuralRefusal({ db }, request) {
  const several = Object.values(request ?? {}).flat().length > 1;
  const words = (refusals) => refusals.map(({ name, error }) => (several
    ? `${name}: ${error.slice(error.indexOf(': ') + 2)}` : error)).join('; ');
  const events = request?.[SMALL_EVENTS_COLLECTION];
  if (Array.isArray(events) && events.length > 0) {
    const drafts = db.collection(draftCollectionFor(SMALL_EVENTS_COLLECTION));
    const snaps = await db.getAll(...events.map((id) => drafts.doc(id)));
    const refusals = snaps.filter((snap) => snap.exists).flatMap((snap) =>
      smallEventPublishErrors(snap.data()).map((error) => ({ name: `“${oneSegment(snap.data().title)}”`, error })));
    if (refusals.length > 0) return words(refusals);
  }
  const sessions = request?.cmsSchedule;
  if (!Array.isArray(sessions) || sessions.length === 0) return null;
  const verdict = await checkSchedulePublishSet({ db, docIds: sessions });
  return verdict.ok ? null : words(verdict.refusals);
}

/**
 * @param {{ db, auth, getConfig, env?: object, fetchImpl?: typeof fetch,
 *           notifyOperator?: Function, now?: () => number, log?: Console }} deps
 */
function createCmsPublishHandler({
  db,
  auth,
  getConfig,
  env = process.env,
  fetchImpl,
  notifyOperator,
  getBucket = () => require('../core/storage.cjs').getBucket(),
  now = Date.now,
  log = console,
}) {
  return async function cmsPublish(req, res) {
    const actor = await gateAdminPost({ auth, db, getConfig }, req, res);
    if (!actor) return;

    const { queueId, requestId, mediaReplacement, menuOrder, reviewedOrder } = req.body || {};
    if (requestId !== undefined) {
      if (queueId !== undefined) return badRequest(res, 'Use queueId alone to resume a publish.');
      if (typeof requestId !== 'string' || requestId.length !== 36 || !REQUEST_ID_PATTERN.test(requestId)) {
        return badRequest(res, 'requestId must be a lowercase UUID v4.');
      }
    }
    const publishSnapshot = (id) => requestSitePublish({ db, queueId: id, env, fetchImpl, notifyOperator, now, log });
    if (menuOrder !== undefined) {
      if (!requestId || mediaReplacement !== undefined || req.body.all || req.body.collection || req.body.docIds) {
        return badRequest(res, 'Publish the menu order on its own.');
      }
      if (reviewedOrder === undefined) return badRequest(res, OUT_OF_DATE_PAGE);
      return publishMenuOrder({
        db, ids: menuOrder, queueRef: db.collection('cmsPublishQueue').doc(requestId),
        actor, now, log, res, publish: publishSnapshot, reviewedOrder,
      });
    }
    const replace = (queueRef, body) => runMediaReplacement({
      db, getBucket, queueRef, body, actor, now, log, res,
      publish: publishSnapshot,
      publisherAvailable: resolvePublisherConfig(env).configured,
    });
    if (mediaReplacement !== undefined) {
      if (!requestId) return badRequest(res, 'An image replacement requires a requestId.');
      return replace(db.collection('cmsPublishQueue').doc(requestId), mediaReplacement);
    }

    let queueRef;
    let request;
    let reviewedAt;
    let emailSignups = req.body?.emailSignups;
    let meetingRevision = req.body?.meetingRevision;
    let starterOnly = req.body?.starterOnly === true;
    if (emailSignups !== undefined && typeof emailSignups !== 'boolean') return badRequest(res, 'emailSignups: must be true or false.');
    if (queueId !== undefined) {
      // Resume: the stored request is authoritative; progress on the row
      // makes the re-run skip whatever already committed.
      if (!isValidDocId(queueId)) {
        return badRequest(res, 'queueId must be a single publish-queue doc id.');
      }
      queueRef = db.collection('cmsPublishQueue').doc(queueId);
      const snap = await queueRef.get();
      if (!snap.exists) return notFound(res, 'No such publish queue row.');
      const row = snap.data();
      if (row.mediaReplacement) return replace(queueRef);
      if (row.status === 'done') {
        return res.status(200).json({ queueId: queueRef.id, status: 'done', results: row.progress || {} });
      }
      if (row.status === 'running') {
        // Overlapping runs would each read the same recorded progress and
        // live revisions, double-bumping revisions and duplicating history
        // rows. Only a failed row is resumable; the maintenance sweep marks
        // a stranded 'running' row failed (maintenance/cleanup.cjs).
        return sendError(
          res,
          409,
          'already-running',
          'That publish is still running. If it is stranded, it is marked failed within 90 minutes and can then be resumed.',
        );
      }
      request = row.request;
      reviewedAt = row.reviewedAt;
      emailSignups = row.emailSignups;
      meetingRevision = row.meetingRevision;
      starterOnly = row.starterOnly === true;
      if (!request || typeof request !== 'object') {
        return badRequest(res, 'That queue row has no stored request to resume.');
      }
      // A row started before the stamps (#1790) has none. Resuming it
      // unchecked could publish an edit nobody reviewed, so it is refused:
      // review the drafts and publish again.
      if (reviewedAt === undefined) {
        return sendError(res, 409, 'resume-unavailable', 'This publish can no longer be resumed. Review the drafts, then publish them again.');
      }
      // Check against the progress of the row we claim. A skipped parent
      // cannot satisfy the publish set for a child that is still pending.
      const claim = await db.runTransaction(async (tx) => {
        const current = await tx.get(queueRef);
        const { status, progress } = current.data() || {};
        if (status === 'running' || status === 'done') return { status };
        const cmsSchedule = remainingPublishIds(request.cmsSchedule ?? [], progress?.cmsSchedule);
        // A skipped session could leave its child published without its
        // parent, so a session edited since the stamps stops the resume
        // instead; publishing again from the list builds a fresh set (#1790).
        if (cmsSchedule.length && !await draftStampsMatch(db, { cmsSchedule }, reviewedAt)) return { status: 'stale' };
        const refusal = await structuralRefusal({ db }, { cmsSchedule });
        if (refusal) return { status: 'refused', refusal };
        tx.set(queueRef, {
          status: 'running',
          error: null,
          plannedChunks: countPlannedChunks(request),
          updatedAt: new Date(now()),
        }, { merge: true });
        return { status: 'claimed' };
      });
      if (claim.status === 'refused') return badRequest(res, claim.refusal);
      if (claim.status === 'stale') return sendError(res, 409, 'stale-confirmation', DRAFTS_CHANGED);
      if (claim.status === 'done') {
        const latest = (await queueRef.get()).data() || {};
        return res.status(200).json({ queueId: queueRef.id, status: 'done', results: latest.progress || {} });
      }
      if (claim.status === 'running') {
        return sendError(res, 409, 'already-running', 'That publish is already running. Wait for it to finish.');
      }
    } else {
      const resolved = await resolveRequest({ db }, req.body);
      if (!resolved.ok) return badRequest(res, resolved.message);
      request = resolved.request;
      if (meetingRevision !== undefined && (typeof meetingRevision !== 'string'
        || !/^[0-9a-f]{16}$/.test(meetingRevision) || req.body.all === true
        || request[SMALL_EVENTS_COLLECTION]?.length !== 1)) {
        return badRequest(res, 'Publish meeting details with their event.');
      }
      reviewedAt = req.body?.reviewedAt;
      // Every publish names the drafts as the admin saw them (#1790).
      if (reviewedAt === undefined) return badRequest(res, OUT_OF_DATE_PAGE);
      if (!await draftStampsMatch(db, request, reviewedAt)) {
        return sendError(res, 409, 'stale-confirmation', DRAFTS_CHANGED);
      }
      // Nothing dirty: no queue row for a no-op. Publishing never opens a
      // coming-soon site; only cmsSetSiteLaunch does (launch.cjs).
      if (Object.keys(request).length === 0) {
        return res.status(200).json({ queueId: null, status: 'done', results: {} });
      }
      const refusal = await structuralRefusal({ db }, request);
      if (refusal) return badRequest(res, refusal);
      if (emailSignups === undefined) {
        const ask = await askBeforePublish({ db, eventIds: request[SMALL_EVENTS_COLLECTION], nowMs: now(), meetingRevision });
        if (ask) return sendError(res, 409, ask.code, ask.message, ask.details);
      }
      const queue = db.collection('cmsPublishQueue');
      queueRef = requestId === undefined ? queue.doc() : queue.doc(requestId);
      const timestamp = new Date(now());
      try {
        await queueRef.create({
          status: 'running',
          request,
          reviewedAt,
          ...(emailSignups === undefined ? {} : { emailSignups }),
          ...(meetingRevision ? { meetingRevision } : {}),
          ...(starterOnly ? { starterOnly } : {}),
          progress: {},
          plannedChunks: countPlannedChunks(request),
          requestedBy: actor.email,
          requestedAt: timestamp,
          updatedAt: timestamp,
        });
      } catch (err) {
        if (!isAlreadyExistsError(err)) throw err;
        return sendError(res, 409, 'request-id-in-use', 'That publish request ID is already in use. Check Recent publishes for its status.');
      }
    }

    const results = {};
    try {
      // Pages go first. Each page commits with the holds of the sections it
      // switches off (store.cjs publishDocs), so a block published with them
      // already sees those sections. The sync after them releases blocks
      // whose section is on again. All of these writes are bound to the
      // section token (sectionVisibility.cjs).
      const ordered = Object.entries(request).sort(([a], [b]) => Number(b === 'cmsPages') - Number(a === 'cmsPages'));
      for (const [collection, docIds] of ordered) {
        results[collection] = await publishDocs({ db, collection, docIds, actor, now, queueRef, reviewedAt: reviewedAt?.[collection], emailSignups, starterOnly, meetingRevision });
        if (collection === 'cmsPages') await syncSectionContent({ db });
      }
    } catch (err) {
      log.error('cmsPublish failed part-way', err);
      try {
        await queueRef.set(
          { status: 'failed', error: String(err?.message || err), updatedAt: new Date(now()) },
          { merge: true },
        );
      } catch (markErr) {
        log.error('failed to mark publish queue row failed', markErr);
      }
      await logAdminAction({ db, action: 'cms-publish-failed', docPath: queueRef.path, actor, now, log });
      if (err instanceof ConfirmationConflict) {
        return res.status(409).json({
          error: { code: err.code, message: SESSION_CHANGED },
          queueId: queueRef.id,
        });
      }
      // Committed chunks stay committed and recorded on the row; the
      // client resumes with { queueId }.
      return res.status(500).json({
        error: { code: 'publish-failed', message: 'Publish failed part-way. Re-run with { queueId } to resume.' },
        queueId: queueRef.id,
      });
    }

    await queueRef.set({ status: 'done', finishedAt: new Date(now()), updatedAt: new Date(now()) }, { merge: true });
    await logAdminAction({ db, action: 'cms-publish', docPath: queueRef.path, actor, now, log });
    // The publish is committed and the row says so. Refreshing the static
    // snapshot is a separate, best-effort concern (§8.4 phase 5): the
    // runtime read path already serves the new content to human visitors,
    // and a publisher that cannot be reached only leaves crawler first
    // paint stale — the exact phase 2-4 state. So this is fail-soft by
    // construction: requestSitePublish never throws, records its own
    // outcome on the row, and raises an OperatorEvent on failure.
    const publisher = await requestSitePublish({
      db, queueId: queueRef.id, env, fetchImpl, notifyOperator, now, log,
    });

    res.status(200).json({ queueId: queueRef.id, status: 'done', results, publisher });
  };
}

/**
 * @param {{ db, auth, getConfig }} deps
 */
function queueRow(snap) {
  const data = snap.data();
  return { id: snap.id, ...data, confirmationVersion: confirmationVersion(snap.ref.path, data) };
}

function createGetPublishQueueHandler({ db, auth, getConfig }) {
  return async function cmsGetPublishQueue(req, res) {
    const actor = await gateAdminPost({ auth, db, getConfig }, req, res, { view: true });
    if (!actor) return;

    const { queueId, limit } = req.body || {};
    if (queueId !== undefined) {
      if (!isValidDocId(queueId)) {
        return badRequest(res, 'queueId must be a single publish-queue doc id.');
      }
      const snap = await db.collection('cmsPublishQueue').doc(queueId).get();
      if (!snap.exists) return notFound(res, 'No such publish queue row.');
      return res.status(200).json({ rows: [queueRow(snap)] });
    }
    const pageSize = Number.isInteger(limit) && limit >= 1 && limit <= QUEUE_LIST_MAX
      ? limit
      : QUEUE_LIST_DEFAULT;
    const snap = await db
      .collection('cmsPublishQueue')
      .orderBy('requestedAt', 'desc')
      .limit(pageSize)
      .get();
    res.status(200).json({ rows: snap.docs.map(queueRow) });
  };
}

/** Deployable exports. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const secrets = publisherNotificationSecrets();

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: () => getEventConfig({ db }), now: Date.now, log: console };
  };

  const { withEventCors } = require('../core/http.cjs');

  return {
    cmsPublish: onRequest({ region, secrets }, withEventCors(async (req, res) => {
      await createCmsPublishHandler(withPublisherNotifier(buildDeps()))(req, res);
    })),
    cmsGetPublishQueue: onRequest({ region }, withEventCors(async (req, res) => {
      await createGetPublishQueueHandler(buildDeps())(req, res);
    })),
  };
}

module.exports = {
  createCmsPublishHandler,
  createGetPublishQueueHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: { resolveRequest, structuralRefusal, MAX_DOC_IDS },
};

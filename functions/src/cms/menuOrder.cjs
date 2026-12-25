'use strict';

const { badRequest, internal, sendError } = require('../core/errors.cjs');
const { raiseContentVersions } = require('./contentVersions.cjs');
const { internals, isValidDocId, logAdminAction } = require('./store.cjs');

/** Whether `reviewed` names exactly these positions, as plain values (#1790). */
function sameOrder(reviewed, current) {
  if (!reviewed || typeof reviewed !== 'object' || Array.isArray(reviewed)) return false;
  const ids = Object.keys(current);
  return Object.keys(reviewed).length === ids.length
    && ids.every((id) => Object.hasOwn(reviewed, id) && reviewed[id] === current[id]);
}

async function publishMenuOrder({ db, ids, queueRef, actor, now, log, publish, res, reviewedOrder }) {
  if (!Array.isArray(ids) || !ids.length || !ids.every(isValidDocId) || new Set(ids).size !== ids.length) {
    return badRequest(res, 'The menu order could not be read. Refresh the page and try again.');
  }

  let outcome;
  try {
    outcome = await db.runTransaction(async (tx) => {
      const [live, drafts, existing] = await Promise.all([
        tx.get(db.collection('cmsPages')),
        tx.get(db.collection('cmsPages_drafts')),
        tx.get(queueRef),
      ]);
      if (existing.exists) return 'request-id-in-use';

      const positions = new Map(ids.map((id, order) => [id, order]));
      const snapshots = [...live.docs, ...drafts.docs];
      const storedIds = new Set(snapshots.map((doc) => doc.id));
      if (storedIds.size !== ids.length || ids.some((id) => !storedIds.has(id))) return 'menu-list-changed';
      const changed = snapshots.filter((doc) => doc.data().order !== positions.get(doc.id));
      // Already in this order: the same success, with nothing written.
      if (!changed.length) return { changed: false, results: {} };
      // The browser sends the positions it showed, live and draft, so a
      // reorder made in another tab is not overwritten unseen.
      const orderOf = ({ docs }) => Object.fromEntries(docs.map((doc) => [doc.id, doc.data().order ?? null]));
      if (!(sameOrder(reviewedOrder?.live, orderOf(live))
        && sameOrder(reviewedOrder?.drafts, orderOf(drafts)))) return 'stale';
      const published = live.docs.filter((doc) => doc.data().order !== positions.get(doc.id)).map((doc) => doc.id);
      // Reserve one write for the publish record; Firestore's own cap leaves room for the version. The order is committed as a unit.
      if (changed.length + 1 > internals.MAX_WRITES_PER_BATCH) return 'menu-too-large';
      const timestamp = new Date(now());
      // A draft's stamp moves with its content (#1790), so a page publish
      // bound to the stamp it showed does not go out with an order it did not.
      const draftIds = new Set(drafts.docs.map((doc) => doc.ref.path));
      for (const doc of changed) {
        const stamp = draftIds.has(doc.ref.path) ? { updatedAt: timestamp, updatedBy: actor.email } : {};
        tx.update(doc.ref, { order: positions.get(doc.id), ...stamp });
      }
      if (!published.length) return { changed: true, results: {} };

      raiseContentVersions(tx, db, 'cmsPages');
      const progress = { cmsPages: { published, skipped: [], chunksCommitted: 1 } };
      tx.create(queueRef, {
        status: 'done', menuOrder: true, request: { cmsPages: published }, progress, plannedChunks: 1,
        requestedBy: actor.email, requestedAt: timestamp, updatedAt: timestamp, finishedAt: timestamp,
      });
      return { changed: true, results: progress };
    });
  } catch (err) {
    log.error('cmsPublish menu order write failed', err);
    return internal(res, 'The menu order could not be confirmed. Check the page list before trying again.');
  }

  if (outcome === 'request-id-in-use') {
    return sendError(res, 409, outcome, 'Check Recent publishes for the result.');
  }
  if (outcome === 'menu-list-changed') {
    return sendError(res, 409, outcome, 'The page list changed. Check the list, then publish the menu order again.');
  }
  if (outcome === 'stale') {
    return sendError(res, 409, 'stale-confirmation', 'The menu order changed after this page showed it. Check the list, then publish the menu order again.');
  }
  if (outcome === 'menu-too-large') {
    return sendError(res, 400, outcome, 'This menu has too many changes to publish together. Contact support for help.');
  }
  const { changed, results } = outcome;
  const queueId = results.cmsPages ? queueRef.id : null;
  if (changed) {
    const docPath = queueId ? queueRef.path : 'cmsPages_drafts';
    await logAdminAction({ db, action: 'cms-publish-menu-order', docPath, actor, now, log });
  }
  if (queueId) await publish(queueId);
  return res.status(200).json({ queueId, status: 'done', results });
}

module.exports = { publishMenuOrder };

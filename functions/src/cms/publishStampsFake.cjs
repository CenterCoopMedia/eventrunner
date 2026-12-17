'use strict';

// Test support: cmsPublish as a live admin screen calls it (#1790). Each
// publish names the drafts as the screen shows them, which for these tests
// is the database as it is at the call. Tests about the stamps themselves
// call createCmsPublishHandler and send their own.

const { createCmsPublishHandler } = require('./publish.cjs');
const { PUBLISHABLE_COLLECTIONS, draftCollectionFor } = require('./blockTypes.cjs');
const { draftStamp } = require('./store.cjs');

async function shownStamps(db, body) {
  const collections = body.all === true ? PUBLISHABLE_COLLECTIONS : [body.collection];
  const stamps = {};
  for (const collection of collections.filter((name) => PUBLISHABLE_COLLECTIONS.includes(name))) {
    const drafts = db.collection(draftCollectionFor(collection));
    const ids = body.all === true
      ? (await drafts.where('status', '==', 'dirty').get()).docs.map((doc) => doc.id)
      : (Array.isArray(body.docIds) ? body.docIds : []);
    stamps[collection] = {};
    for (const id of ids.filter((value) => typeof value === 'string' && value && !value.includes('/'))) {
      const snap = await drafts.doc(id).get();
      stamps[collection][id] = snap.exists ? draftStamp(snap.data()) : null;
    }
  }
  return stamps;
}

async function shownOrder(db) {
  const positions = async (name) => Object.fromEntries((await db.collection(name).get()).docs
    .map((doc) => [doc.id, doc.data().order ?? null]));
  return { live: await positions('cmsPages'), drafts: await positions('cmsPages_drafts') };
}

function createStampedPublishHandler(deps) {
  const handler = createCmsPublishHandler(deps);
  return async function cmsPublish(req, res) {
    const body = req.body || {};
    if (body.queueId !== undefined || body.mediaReplacement !== undefined) return handler(req, res);
    if (body.menuOrder !== undefined) {
      if (body.reviewedOrder !== undefined) return handler(req, res);
      return handler({ ...req, body: { ...body, reviewedOrder: await shownOrder(deps.db) } }, res);
    }
    if (body.reviewedAt !== undefined) return handler(req, res);
    return handler({ ...req, body: { ...body, reviewedAt: await shownStamps(deps.db, body) } }, res);
  };
}

module.exports = { createStampedPublishHandler, shownStamps, shownOrder };

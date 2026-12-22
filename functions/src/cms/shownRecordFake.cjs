'use strict';

// Test support: a delete or a move as a live admin screen sends it (#2265).
// Each request names the record as the screen shows it, which for these
// tests is the database as it is at the call. Tests about an old screen send
// their own `expected`.

const { pageEditRevision } = require('shared/pageEditing');
const { draftCollectionFor } = require('./blockTypes.cjs');

/** The `expected` a screen showing this record sends (admin/recordSeen.js). */
async function shownRecord(db, collection, docId) {
  const [draft, live] = (await Promise.all([
    db.collection(draftCollectionFor(collection)).doc(docId).get(),
    db.collection(collection).doc(docId).get(),
  ])).map((snap) => (snap.exists ? snap.data() : null));
  return { edit: pageEditRevision(draft, live), live: live?.revision ?? null };
}

/** `create` with an up-to-date `expected` on each request; `idOf` reads [collection, docId] from the body. */
function withShownRecord(create, idOf) {
  return (deps) => {
    const handler = create(deps);
    return async (req, res) => {
      const body = req.body || {};
      const [collection, docId] = idOf(body);
      if (body.expected !== undefined || typeof docId !== 'string' || !docId || docId.includes('/')) return handler(req, res);
      return handler({ ...req, body: { ...body, expected: await shownRecord(deps.db, collection, docId) } }, res);
    };
  };
}

module.exports = { shownRecord, withShownRecord };

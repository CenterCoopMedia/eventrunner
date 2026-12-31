'use strict';

/**
 * One small public record, `config/content_versions`, that says which public
 * collections changed. It holds a random token for each collection, replaced
 * in the same commit as every write to that collection. A build stores the
 * tokens it read before it read the content (scripts/generate-content.cjs), so
 * a page reads a collection only when its token is another one
 * (apps/web/src/lib/contentVersions.js).
 *
 * Tokens are compared for equality only, so a raise reads nothing and two
 * raises at the same time cannot lose one another.
 *
 * `tracked` says that public content writes raise these tokens. The deploy
 * sets it after upgrading the functions. The provisioner sets it on a new
 * database before it builds the first public copy. Until then pages read
 * every collection they use.
 */

const { randomUUID } = require('node:crypto');

/** The collections whose public documents the build carries. */
const COPIED_COLLECTIONS = Object.freeze([
  'cmsContent', 'cmsPages', 'cmsUpdates', 'cmsSchedule', 'cmsOrganizations', 'cmsTimeline', 'speakers_public',
]);

function contentVersionsRef(db) {
  return db.collection('config').doc('content_versions');
}

/**
 * Add the raise to the caller's transaction or batch. Every commit that writes
 * a live document of a copied collection needs it; the shared Firestore fakes
 * refuse a commit without it (contentVersionsFake.cjs). A session's
 * `materialCount` alone needs none: no public page reads it.
 *
 * @param {{ set: Function }} writer a transaction or a batch
 * @param {FirebaseFirestore.Firestore} db
 * @param {...string} collections ones the build does not carry are ignored
 */
function raiseContentVersions(writer, db, ...collections) {
  const raised = collections.filter((name) => COPIED_COLLECTIONS.includes(name));
  if (raised.length === 0) return;
  writer.set(contentVersionsRef(db), Object.fromEntries(raised.map((name) => [name, randomUUID()])), { merge: true });
}

module.exports = { COPIED_COLLECTIONS, contentVersionsRef, raiseContentVersions };

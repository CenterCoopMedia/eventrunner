'use strict';

const { internals: { decodedReferenceText, stringLeaves } } = require('./usage.cjs');

// Upload paths carry the media_assets document ID between the folder and filename.
// The same path can also appear inside prose or a Storage download URL.
const ASSET_REFERENCE = /(?:cms-images|branding)\/([\w-]+)\//g;

function guardableMediaPath(path, assetId) {
  return [...path.matchAll(ASSET_REFERENCE)].some((match) => match.index === 0 && match[1] === assetId);
}

/**
 * A stored path as the admin forms name the field: a gallery's pictures count
 * from 1 (`images.2.url`), a row of any other list from 0 (`people[1].photo`).
 */
function formField(path) {
  const picture = /^images\.(\d+)\./.exec(path);
  return picture ? `images.${Number(picture[1]) + 1}.url` : path.replace(/\.(\d+)(?=\.|$)/g, '[$1]');
}

/** `prefix` goes before each field name, for a form that names its document (`theme.`). */
async function requireAvailableMediaReferences({ db, tx, fields, prefix = '' }) {
  const leaves = stringLeaves(fields).flatMap(({ field, value }) => [value, decodedReferenceText(value)].map((text) => ({ field, text })));
  const values = leaves.map(({ text }) => text);
  const assetIds = [...new Set(values.flatMap((value) => [...value.matchAll(ASSET_REFERENCE)].map((match) => match[1])))];
  for (let start = 0; start < assetIds.length; start += 30) {
    // Read the same durable receipt the remover updates. A concurrent write
    // either commits first and is seen by the usage scan, or retries against
    // the reservation. The completed receipt also guards stale editor tabs.
    const query = db.collection('cmsPublishQueue').where('mediaReplacement.assetId', 'in', assetIds.slice(start, start + 30));
    const snapshot = await tx.get(query);
    const removed = snapshot.docs.map((doc) => doc.data().mediaReplacement)
      .filter((plan) => ['removing', 'deleted'].includes(plan.deletion?.status)).map((plan) => plan.source.path);
    const refused = [...new Set(leaves.filter(({ text }) => removed.some((path) => text.includes(path))).map(({ field }) => formField(field)))];
    if (refused.length > 0) {
      const message = refused.map((field) => `${prefix}${field}: This image was removed from the media library. Choose another image.`).join('; ');
      throw Object.assign(new Error(message), { httpError: { status: 409, code: 'media-unavailable', message } });
    }
  }
}

module.exports = { guardableMediaPath, requireAvailableMediaReferences };

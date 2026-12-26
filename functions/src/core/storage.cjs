'use strict';

/**
 * Lazy firebase-admin Storage bucket handle (ADR 0001, decision 5).
 *
 * The Storage counterpart of core/firestore.cjs: the only module in
 * functions/ that imports firebase-admin for bucket access. Every media
 * module takes an injected `bucket` so its tests drive a fake and never
 * need an emulator.
 *
 * The bucket name comes from EVENT_STORAGE_BUCKET (ADR 0001, decision 2; Tier A), the
 * same variable scripts/lib/firebase-init.cjs resolves, so the functions
 * runtime and the init script write to the same bucket by construction.
 * Falling back to the app's default bucket would be worse than throwing:
 * a deployment with the variable unset would silently write into whichever
 * bucket the SDK inferred, which is how assets end up in a bucket the
 * hosting site does not serve.
 */

const { createHash } = require('node:crypto');

let cachedBucket = null;

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {import('@google-cloud/storage').Bucket}
 * @throws {Error} when EVENT_STORAGE_BUCKET is unset
 */
function getBucket(env = process.env) {
  if (cachedBucket) return cachedBucket;
  const name = (env.EVENT_STORAGE_BUCKET || '').trim();
  if (!name) {
    throw new Error('EVENT_STORAGE_BUCKET is not set — no Storage bucket to write to');
  }
  const { initializeApp, getApps } = require('firebase-admin/app');
  const { getStorage } = require('firebase-admin/storage');
  // The DEFAULT app, not "any app", for the reason core/firestore.cjs
  // gives: under the Functions emulator a named app is registered before a
  // Storage trigger runs, and getStorage() with no argument needs
  // `[DEFAULT]`.
  if (!getApps().some((app) => app?.name === '[DEFAULT]')) initializeApp();
  cachedBucket = getStorage().bucket(name);
  return cachedBucket;
}

// A write that says which version of the object it replaces is one that the
// Storage client sends again when its connection breaks. Without that it gives
// up, because a second write could replace a newer object (#2625).
const onlyOver = (generation, options) => ({
  ...options, resumable: false, preconditionOpts: { ifGenerationMatch: generation },
});

/**
 * Write an object whose path holds a new random id. Nobody else knows the
 * path, so 412 means that the first write was kept and only its answer was lost.
 */
async function saveNewObject(file, buffer, options) {
  try {
    await file.save(buffer, onlyOver(0, options));
  } catch (err) {
    if (err?.code !== 412) throw err;
  }
}

/**
 * Write an object at a fixed path, over what is there: the last writer wins.
 * After a 412 the object holds these bytes (the first write was kept and only
 * its answer was lost), or another writer came between, and this write goes over it.
 */
async function replaceObject(file, buffer, options) {
  const md5Hash = createHash('md5').update(buffer).digest('base64');
  for (let refused = false; ; refused = true) {
    const stored = await file.getMetadata().then(([metadata]) => metadata, (err) => {
      if (err?.code === 404) return null;
      throw err;
    });
    if (refused && stored?.md5Hash === md5Hash) return;
    try {
      await file.save(buffer, onlyOver(stored?.generation ?? 0, options));
      return;
    } catch (err) {
      if (err?.code !== 412) throw err;
    }
  }
}

/**
 * Delete every object whose path starts with `prefix`, but not those `keep`
 * answers true for, given the path and the file. End a folder's prefix with a slash: `a/s1` also starts `a/s10/`.
 * An object that something else deletes meanwhile is no failure.
 */
async function removeObjects(bucket, prefix, keep = () => false) {
  const [files] = await bucket.getFiles({ prefix });
  return removeListedObjects(files, keep);
}

async function removeListedObjects(files, keep = () => false) {
  let removed = 0;
  for (const file of files) {
    if (keep(file.name, file)) continue;
    await file.delete({ ignoreNotFound: true });
    removed += 1;
  }
  return removed;
}

module.exports = { getBucket, saveNewObject, replaceObject, removeObjects, removeListedObjects };

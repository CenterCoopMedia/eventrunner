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

module.exports = { getBucket };

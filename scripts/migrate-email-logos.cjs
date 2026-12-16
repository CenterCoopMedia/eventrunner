'use strict';

/**
 * One-time step (#2091): give the theme logo already in Storage its email
 * copy. Uploads from now on get one from the mediaImageSizes trigger; a logo
 * uploaded before that has a ready size manifest and no email copy, so the
 * email would show no logo.
 *
 * Additive only: it writes the email copy beside the existing sizes and adds
 * its entry to the manifest. The original and the other sizes are not
 * touched. A manifest that already lists an email copy is left alone, so a
 * later deploy reads one manifest and stops.
 *
 * Delete this script, its test and its deploy-client.yml step once it has
 * run on every live client (rehearsal-nov4, ncsummit, localnewsday).
 */

const { IMAGE_EMAIL_TYPE, imageEmailCopyPath, imageSizePaths } = require('shared/imageSizes');
const { emailLogoSource } = require('../functions/src/email/logo.cjs');
const {
  renderEmailCopy,
  internals: { SIZE_CACHE_CONTROL, MANIFEST_CACHE_CONTROL },
} = require('../functions/src/media/imageSizes.cjs');

async function readManifest(bucket, path) {
  try {
    const [buffer] = await bucket.file(path).download();
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    return null;
  }
}

async function migrateEmailLogos({ db, bucket, render = renderEmailCopy }) {
  const theme = (await db.collection('config').doc('theme').get()).data();
  const source = emailLogoSource(theme);
  if (!source) return { status: 'no-logo' };
  const paths = imageSizePaths(source);
  const manifest = await readManifest(bucket, paths.manifest);
  if (manifest?.status !== 'ready' || manifest.source !== source) return { status: 'no-ready-manifest' };
  if (manifest.email) return { status: 'present', bytes: manifest.email.bytes };

  const generation = manifest.sourceGeneration;
  const emailPath = imageEmailCopyPath(source, generation);
  if (!emailPath) return { status: 'no-ready-manifest' };
  let original;
  try {
    [original] = await bucket.file(source, { generation }).download();
  } catch {
    // The original moved on; its new upload's trigger run writes the copy.
    return { status: 'source-changed' };
  }
  const copy = await render(original);
  await bucket.file(emailPath).save(copy.buffer, {
    resumable: false,
    contentType: IMAGE_EMAIL_TYPE,
    metadata: { contentType: IMAGE_EMAIL_TYPE, cacheControl: SIZE_CACHE_CONTROL, metadata: { imageSizeOf: source } },
  });
  const email = { path: emailPath, width: copy.width, height: copy.height, bytes: copy.buffer.length };
  await bucket.file(paths.manifest).save(Buffer.from(`${JSON.stringify({ ...manifest, email }, null, 2)}\n`), {
    resumable: false,
    contentType: 'application/json',
    metadata: { contentType: 'application/json', cacheControl: MANIFEST_CACHE_CONTROL, metadata: { imageSizeOf: source } },
  });
  return { status: 'written', bytes: email.bytes, width: email.width, height: email.height };
}

if (require.main === module) {
  const { initializeApp } = require('firebase-admin/app');
  const { getFirestore } = require('firebase-admin/firestore');
  const { getStorage } = require('firebase-admin/storage');
  const projectId = process.env.EVENT_FIREBASE_PROJECT_ID;
  const storageBucket = process.env.EVENT_STORAGE_BUCKET;
  if (!projectId || !storageBucket) throw new Error('EVENT_FIREBASE_PROJECT_ID and EVENT_STORAGE_BUCKET are required');
  initializeApp({ projectId, storageBucket });
  migrateEmailLogos({ db: getFirestore(), bucket: getStorage().bucket() })
    .then((result) => console.log(JSON.stringify(result)))
    .catch(() => { console.error('Email logo copy failed; retry this deployment.'); process.exitCode = 1; });
}

module.exports = { migrateEmailLogos };

'use strict';

/**
 * One-time step (#2091): give every branding upload already in Storage its
 * email copy, with its tones (#2343). Uploads from now on get one from the mediaImageSizes trigger.
 * An upload from before has a ready size manifest and no email copy, and the
 * Branding page can still pick it as the logo, so each one gets its copy.
 *
 * Additive only: it writes the email copy beside the existing sizes and adds
 * its entry to the manifest. The original and the other sizes are not
 * touched. A manifest that already lists both is left alone, so a later
 * deploy only reads the manifests.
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

/** One branding upload: add its email copy, or say why not. */
async function addEmailCopy(bucket, manifestPath, render) {
  const manifest = await readManifest(bucket, manifestPath);
  const source = manifest?.source;
  if (manifest?.status !== 'ready' || imageSizePaths(source)?.manifest !== manifestPath) return 'not-ready';
  if (manifest.email?.tones) return 'present';
  const generation = manifest.sourceGeneration;
  const emailPath = imageEmailCopyPath(source, generation);
  if (!emailPath) return 'not-ready';
  let original;
  try {
    [original] = await bucket.file(source, { generation }).download();
  } catch {
    // The original moved on; its new upload's trigger run writes the copy.
    return 'source-changed';
  }
  const copy = await render(original);
  await bucket.file(emailPath).save(copy.buffer, {
    resumable: false,
    contentType: IMAGE_EMAIL_TYPE,
    metadata: { contentType: IMAGE_EMAIL_TYPE, cacheControl: SIZE_CACHE_CONTROL, metadata: { imageSizeOf: source } },
  });
  const email = { path: emailPath, width: copy.width, height: copy.height, bytes: copy.buffer.length, tones: copy.tones };
  await bucket.file(manifestPath).save(Buffer.from(`${JSON.stringify({ ...manifest, email }, null, 2)}\n`), {
    resumable: false,
    contentType: 'application/json',
    metadata: { contentType: 'application/json', cacheControl: MANIFEST_CACHE_CONTROL, metadata: { imageSizeOf: source } },
  });
  return 'written';
}

async function migrateEmailLogos({ db, bucket, render = renderEmailCopy }) {
  const [files] = await bucket.getFiles({ prefix: 'branding/' });
  const totals = { written: 0, present: 0, 'not-ready': 0, 'source-changed': 0 };
  for (const file of files.filter((f) => f.name.endsWith('/_sizes/manifest.json'))) {
    totals[await addEmailCopy(bucket, file.name, render)] += 1;
  }
  // The copy the email header uses now, by size, for the deploy log.
  const theme = (await db.collection('config').doc('theme').get()).data();
  const source = emailLogoSource(theme);
  const current = source ? (await readManifest(bucket, imageSizePaths(source).manifest))?.email : null;
  return { ...totals, logoBytes: current?.bytes ?? null };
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

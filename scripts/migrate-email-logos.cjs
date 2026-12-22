'use strict';

/**
 * One-time step (#2091, #2343): give every branding and media library upload
 * already in Storage its email copies: the logo with its tones, and for a
 * library picture the header picture. Uploads from now on get them from the
 * mediaImageSizes trigger. An upload from before has a ready size manifest
 * and no email copies, and an organizer can still pick it for email.
 *
 * Additive only: it writes the email copies beside the existing sizes and
 * adds their entries to the manifest. The original and the other sizes are
 * not touched. A manifest that already lists them is left alone, so a later
 * deploy only reads the manifests.
 *
 * Delete this script, its test and its deploy-client.yml step once it has
 * run on every live client (rehearsal-nov4, ncsummit, localnewsday).
 */

const {
  IMAGE_EMAIL_PICTURE_TYPE, IMAGE_EMAIL_TYPE, imageEmailCopyPath, imageEmailPicturePath, imageSizePaths,
} = require('shared/imageSizes');
const { emailLogoSource } = require('../functions/src/email/images.cjs');
const {
  ImageSizeRefusal,
  renderEmailCopy,
  renderEmailPicture,
  saveEmailCopy,
  internals: { MANIFEST_CACHE_CONTROL },
} = require('../functions/src/media/imageSizes.cjs');

async function readManifest(bucket, path) {
  try {
    const [buffer] = await bucket.file(path).download();
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    return null;
  }
}

/** One upload: add the email copies it lacks, or say why not. */
async function addEmailCopies(bucket, manifestPath, { renderLogo, renderPicture }) {
  const manifest = await readManifest(bucket, manifestPath);
  const source = manifest?.source;
  if (manifest?.status !== 'ready' || imageSizePaths(source)?.manifest !== manifestPath) return 'not-ready';
  const generation = manifest.sourceGeneration;
  const logoPath = manifest.email?.tones ? null : imageEmailCopyPath(source, generation);
  const picturePath = manifest.emailPicture ? null : imageEmailPicturePath(source, generation);
  if (!logoPath && !picturePath) return 'present';
  let original;
  try {
    [original] = await bucket.file(source, { generation }).download();
  } catch {
    // The original moved on; its new upload's trigger run writes the copy.
    return 'source-changed';
  }
  let logo;
  let picture;
  try {
    logo = logoPath && await renderLogo(original);
    picture = picturePath && await renderPicture(original);
  } catch (err) {
    if (err instanceof ImageSizeRefusal) return 'not-ready';
    throw err;
  }
  const added = {};
  if (logo) added.email = await saveEmailCopy(bucket, { source, path: logoPath, type: IMAGE_EMAIL_TYPE, copy: logo });
  if (picture) added.emailPicture = await saveEmailCopy(bucket, { source, path: picturePath, type: IMAGE_EMAIL_PICTURE_TYPE, copy: picture });
  await bucket.file(manifestPath).save(Buffer.from(`${JSON.stringify({ ...manifest, ...added }, null, 2)}\n`), {
    resumable: false,
    contentType: 'application/json',
    metadata: { contentType: 'application/json', cacheControl: MANIFEST_CACHE_CONTROL, metadata: { imageSizeOf: source } },
  });
  return 'written';
}

async function migrateEmailLogos({ db, bucket, renderLogo = renderEmailCopy, renderPicture = renderEmailPicture }) {
  const files = (await Promise.all(['branding/', 'cms-images/'].map((prefix) => bucket.getFiles({ prefix })))).flatMap(([found]) => found);
  const totals = { written: 0, present: 0, 'not-ready': 0, 'source-changed': 0 };
  for (const file of files.filter((f) => f.name.endsWith('/_sizes/manifest.json'))) {
    totals[await addEmailCopies(bucket, file.name, { renderLogo, renderPicture })] += 1;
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

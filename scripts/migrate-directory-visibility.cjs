'use strict';

/**
 * One-time correction of directory copies. `users_public` now shows a `public`
 * choice as `attendees_only` while config/features.publicAttendeeProfiles is
 * off (functions/src/users/projection.cjs). A copy written before that change
 * stays `public` until its account changes, so this step rewrites those copies.
 * The person's own choice in `users` is not touched and returns with the
 * feature.
 *
 * deploy-client.yml runs it after the functions deploy, so nothing writes the
 * old form again. A marker makes it run once; `--dry-run` counts and writes
 * nothing. The log shows only counts.
 *
 *   EVENT_FIREBASE_PROJECT_ID=... node scripts/migrate-directory-visibility.cjs [--dry-run]
 */

const MARKER = ['data_migrations', 'directory-visibility-2026-12-24'];

async function migrateDirectoryVisibility({ db, dryRun = false }) {
  const marker = db.collection(MARKER[0]).doc(MARKER[1]);
  if ((await marker.get()).data()?.complete === true) return { skipped: true };
  const features = db.collection('config').doc('features');
  const open = await db.collection('users_public').where('profileVisibility', '==', 'public').get();
  let profilesRewritten = 0;
  for (const doc of open.docs) {
    const rewritten = await db.runTransaction(async (tx) => {
      const [config, profile] = [await tx.get(features), await tx.get(doc.ref)];
      if (config.data()?.publicAttendeeProfiles === true || profile.data()?.profileVisibility !== 'public') return false;
      if (!dryRun) tx.update(doc.ref, { profileVisibility: 'attendees_only' });
      return true;
    });
    if (rewritten) profilesRewritten += 1;
  }
  if (dryRun) return { profilesRewritten, dryRun: true };
  await marker.set({ complete: true, totals: { profilesRewritten }, completedAt: new Date() });
  return { profilesRewritten };
}

if (require.main === module) {
  const { initializeApp } = require('firebase-admin/app');
  const { getFirestore } = require('firebase-admin/firestore');
  const projectId = process.env.EVENT_FIREBASE_PROJECT_ID;
  if (!projectId) throw new Error('EVENT_FIREBASE_PROJECT_ID is required');
  initializeApp({ projectId });
  migrateDirectoryVisibility({ db: getFirestore(), dryRun: process.argv.includes('--dry-run') })
    .then((totals) => console.log(JSON.stringify(totals)))
    .catch(() => { console.error('Directory visibility correction failed; retry this deployment.'); process.exitCode = 1; });
}
module.exports = { migrateDirectoryVisibility };

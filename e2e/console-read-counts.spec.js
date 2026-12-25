// How many documents an idle run of each scheduled job of the Console reads
// (read-counts.mjs). In a file of its own, because a change that touches only
// the Console runs only the console-*.spec.js files.
import { generateKeyPairSync } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from './fixtures.mjs';
import { expectReads, idleJobReads, jobsDb } from './read-counts.mjs';

const { applicationDoc } = createRequire(import.meta.url)('../console/functions/src/testData.cjs');

test('an idle run of each scheduled job of the Console', async () => {
  test.setTimeout(120_000);
  const db = await jobsDb('console');
  const batch = db.batch();
  for (const status of ['draft', 'launched', 'launched', 'launched', 'declined']) {
    const app = db.collection('applications').doc();
    batch.set(app, applicationDoc({ status, updatedAt: new Date() }));
    if (status === 'launched') batch.set(db.doc(`console_builds/${app.id}`), { state: 'done', resources: { domain: `${app.id.toLowerCase()}.eventrunner.org` } });
  }
  batch.set(db.doc('team_sync/state'), { change: 'last', synced: 'last', syncedAt: new Date() });
  await batch.commit();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  expectReads('idle Console job', idleJobReads('console', {
    CONSOLE_GITHUB_APP_ID: '1', CONSOLE_GITHUB_INSTALLATION_ID: '1', CONSOLE_GITHUB_REPOSITORY: 'example/example', CONSOLE_GITHUB_APP_PRIVATE_KEY: privateKey,
    CONSOLE_POSTMARK_TOKEN: 'unused', CONSOLE_STRIPE_SECRET_KEY: 'unused', CONSOLE_EVENTBRITE_CLIENT_SECRET: 'unused',
  }));
});

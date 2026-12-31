'use strict';

const { contentVersionsRef } = require('../functions/src/cms/contentVersions.cjs');

/** Let builds trust the content versions after upgrading the writers or while seeding a new database. */
async function trackContentVersions({ db }) {
  await contentVersionsRef(db).set({ tracked: true }, { merge: true });
}

if (require.main === module) {
  const { initFirebase } = require('./lib/firebase-init.cjs');
  const { db } = initFirebase({ env: process.env });
  trackContentVersions({ db })
    .then(() => console.log('Content versions are tracked.'))
    .catch(() => {
      console.error('Could not turn on content versions.');
      process.exitCode = 1;
    });
}

module.exports = { trackContentVersions };

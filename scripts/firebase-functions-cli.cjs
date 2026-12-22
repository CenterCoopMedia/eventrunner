#!/usr/bin/env node
'use strict';

const { createRequire } = require('node:module');
const { installGoogleFetch } = require('./lib/google-fetch.cjs');
const { CONCURRENCY_ENV, installConcurrencyCap } = require('./lib/firebase-concurrency-cap.cjs');
const { KEEP_ENV, installKeepRemoved } = require('./lib/firebase-keep-removed.cjs');

// Every request of this CLI child, including apiv2's own retries, passes through
// the shared Google boundary. Its planner, hash-based skip, prompts and
// request/auth construction remain the CLI's responsibility.
installGoogleFetch();
const firebaseRequire = createRequire(require.resolve('firebase-tools/package.json'));
// deploy-functions.cjs sets the cap for every functions deploy. If it cannot
// be applied, the child deploys nothing rather than release 40 at a time.
if (process.env[CONCURRENCY_ENV] !== undefined) {
  try {
    installConcurrencyCap(firebaseRequire, Number(process.env[CONCURRENCY_ENV]));
  } catch (error) {
    console.error(`firebase-functions-cli: ${error.message} (${error.code}); nothing was deployed.`);
    process.exit(1);
  }
}
if (process.env[KEEP_ENV]) installKeepRemoved(firebaseRequire, process.env[KEEP_ENV].split(','));
firebaseRequire('./lib/bin/firebase.js');

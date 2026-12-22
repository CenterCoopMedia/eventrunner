#!/usr/bin/env node
'use strict';

const { createRequire } = require('node:module');
const { installGoogleFetch } = require('./lib/google-fetch.cjs');
const { SKIP_UNCHANGED_ENV, installSkipUnchanged } = require('./lib/firebase-skip-unchanged.cjs');
const { KEEP_ENV, installKeepRemoved } = require('./lib/firebase-keep-removed.cjs');

// Every request of this CLI child, including apiv2's own retries, passes through
// the shared Google boundary. Its planner, hash-based skip, prompts and
// request/auth construction remain the CLI's responsibility.
installGoogleFetch();
const firebaseRequire = createRequire(require.resolve('firebase-tools/package.json'));
if (process.env[SKIP_UNCHANGED_ENV] === '1') installSkipUnchanged(firebaseRequire);
if (process.env[KEEP_ENV]) installKeepRemoved(firebaseRequire, process.env[KEEP_ENV].split(','));
firebaseRequire('./lib/bin/firebase.js');

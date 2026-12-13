#!/usr/bin/env node
'use strict';

const { createRequire } = require('node:module');
const { installGoogleFetch } = require('./lib/google-fetch.cjs');

// Every request of this CLI child, including apiv2's own retries, passes through
// the shared Google boundary. Its planner, hash-based skip, prompts and
// request/auth construction remain the CLI's responsibility.
installGoogleFetch();
const firebaseRequire = createRequire(require.resolve('firebase-tools/package.json'));
firebaseRequire('./lib/bin/firebase.js');

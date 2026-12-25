#!/usr/bin/env node
'use strict';
/**
 * `npm run firebase -- <arguments>`: the pinned Firebase CLI, with this
 * repository's own folder for emulator files (see emulatorFolderEnv).
 */
const { emulatorFolderEnv } = require('./emulators.cjs');

Object.assign(process.env, emulatorFolderEnv());
const cli = require.resolve('firebase-tools/lib/bin/firebase.js');
process.argv[1] = cli;
require(cli);

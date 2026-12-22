#!/usr/bin/env node
'use strict';

/**
 * Refuses to deploy the e2e suite's emulator bundle (#2186). The e2e suite
 * builds the production bundle with VITE_E2E_EMULATOR_BUILD=true so that it
 * reaches the local emulators (apps/web/src/lib/firebaseSettings.js). A
 * deploy must never ship that build, so this fails when the flag is set at
 * all, and when a built page carries the tag that build writes into its
 * head (apps/web/vite.config.js). Organizer content cannot add that tag:
 * the build escapes snapshot text, so only the build itself writes it.
 *
 *   node scripts/check-web-bundle.cjs --env      before the build: the flag only
 *   node scripts/check-web-bundle.cjs <dist>     after the build: the flag and the pages
 */

const fs = require('node:fs');
const path = require('node:path');

const FLAG = 'VITE_E2E_EMULATOR_BUILD';
const MARKER = /<meta\s+name="eventrunner-build"\s+content="e2e-emulators"\s*\/?>/;

function envProblem(env) {
  return env[FLAG] === undefined ? null : `${FLAG} is set; that build is for the e2e suite only.`;
}

function bundleProblems(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || path.extname(entry.name) !== '.html') continue;
    const file = path.join(entry.parentPath, entry.name);
    if (MARKER.test(fs.readFileSync(file, 'utf8'))) found.push(path.relative(dir, file));
  }
  return found.map((file) => `${file} is the e2e emulator build.`);
}

function main(argv, env) {
  const [target] = argv;
  if (!target) throw new Error('usage: check-web-bundle.cjs --env | <dist directory>');
  const problems = [envProblem(env), ...(target === '--env' ? [] : bundleProblems(target))].filter(Boolean);
  for (const problem of problems) console.error(`check-web-bundle: ${problem}`);
  return problems.length ? 1 : 0;
}

module.exports = { bundleProblems, envProblem };

if (require.main === module) process.exitCode = main(process.argv.slice(2), process.env);

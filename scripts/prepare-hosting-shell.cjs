'use strict';

const { renameSync, statSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { writeOfflinePublic } = require('./lib/offline-public.cjs');
const { carryPreviousAssets } = require('./lib/carry-assets.cjs');

const GOOGLE_FILE = /^google[A-Za-z0-9_-]+\.html$/;
const GOOGLE_CONFIG_ERROR = 'EVENT_GOOGLE_SITE_VERIFICATION_FILES must be a JSON array of google*.html file names';

function googleVerificationFiles(value) {
  if (!value?.trim()) return [];
  let files;
  try {
    files = JSON.parse(value);
  } catch {
    throw new Error(GOOGLE_CONFIG_ERROR);
  }
  if (!Array.isArray(files) || files.some((file) => typeof file !== 'string' || !GOOGLE_FILE.test(file))) {
    throw new Error(GOOGLE_CONFIG_ERROR);
  }
  return [...new Set(files)];
}

// Only the exact word turns the saved copies on. A wrong value stops the
// deploy: an operator who switches them off must not leave them on by a typo.
function offlineCopy(value) {
  const word = value?.trim() ?? '';
  if (!['', 'true', 'false'].includes(word)) throw new Error('EVENT_OFFLINE_COPY must be true, false or empty');
  return word === 'true';
}

function prepareHostingShell(directory, {
  googleFiles = process.env.EVENT_GOOGLE_SITE_VERIFICATION_FILES,
  offline = process.env.EVENT_OFFLINE_COPY,
} = {}) {
  if (!directory) throw new Error('Hosting resource directory is required.');
  const verificationFiles = googleVerificationFiles(googleFiles);
  const offlineEnabled = offlineCopy(offline);
  const index = path.join(directory, 'index.html');
  const shell = path.join(directory, 'app-shell.html');
  // Hosting gives a root index precedence over rewrites. The renamed file
  // is still served directly to account routes and the template fetch.
  try {
    renameSync(index, shell);
  } catch (error) {
    if (error.code !== 'ENOENT' || !statSync(shell, { throwIfNoEntry: false })?.isFile()) throw error;
  }
  const copy = writeOfflinePublic(directory, offlineEnabled);
  if (copy) console.log(`Public offline assets: ${copy.bytes} decoded bytes, saved copies ${copy.enabled ? 'on' : 'off'}`);
  if (offlineEnabled && copy?.refused) console.warn(`Saved copies stay off although EVENT_OFFLINE_COPY is true: ${copy.refused}.`);
  for (const file of verificationFiles) {
    writeFileSync(path.join(directory, file), `google-site-verification: ${file}`);
  }
}

if (require.main === module) {
  prepareHostingShell(process.argv[2]);
  carryPreviousAssets(process.argv[2], { publicUrl: process.env.EVENT_PUBLIC_URL }).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { prepareHostingShell };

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

function prepareHostingShell(directory, googleFiles = process.env.EVENT_GOOGLE_SITE_VERIFICATION_FILES) {
  if (!directory) throw new Error('Hosting resource directory is required.');
  const verificationFiles = googleVerificationFiles(googleFiles);
  const index = path.join(directory, 'index.html');
  const shell = path.join(directory, 'app-shell.html');
  // Hosting gives a root index precedence over rewrites. The renamed file
  // is still served directly to account routes and the template fetch.
  try {
    renameSync(index, shell);
  } catch (error) {
    if (error.code !== 'ENOENT' || !statSync(shell, { throwIfNoEntry: false })?.isFile()) throw error;
  }
  const bytes = writeOfflinePublic(directory);
  if (bytes !== undefined) console.log(`Public offline assets: ${bytes} decoded bytes`);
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

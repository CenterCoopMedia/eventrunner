#!/usr/bin/env node
'use strict';

/**
 * Run the pinned Firebase CLI with Firestore emulator v1.22.0 (#1435).
 *
 * firebase-tools is held at ~15.22.4 (CONTRIBUTING.md), which ships emulator
 * v1.21.0. That emulator rejects a wounded read-write transaction with
 * INVALID_ARGUMENT "Transaction is invalid or closed.", which the Admin SDK
 * does not retry, so racing transactions fail at random. v1.22.0 answers as
 * production does ("The referenced transaction has expired or is no longer
 * valid."), and the SDK retries it.
 *
 * Delete when #1436 closes: once firebase-tools moves past 15.22.4, its own
 * emulator is v1.22.0 or later and plain `firebase` is enough.
 *
 * The jar is checked against the size and SHA-256 that firebase-tools 15.25.1
 * records for this version, because the CLI skips its own checks for a jar
 * supplied through FIRESTORE_EMULATOR_BINARY_PATH.
 *
 *   npm run firebase -- emulators:exec --only firestore "<command>"
 *
 * Run it with `node --use-env-proxy` (as the npm script does) so the jar
 * download honours HTTPS_PROXY and NO_PROXY.
 */

const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream, existsSync, mkdirSync, renameSync, rmSync } = require('node:fs');
const { writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const JAR = {
  name: 'cloud-firestore-emulator-v1.22.0.jar',
  url: 'https://storage.googleapis.com/firebase-preview-drop/emulator/cloud-firestore-emulator-v1.22.0.jar',
  size: 136707194,
  sha256: '9b6498b7f62714d67f48f59b3818883cd682dbcd46b9f59511de81c97bb5166c',
};

// The CLI's own cache directory, which CI already caches.
const cacheDir = process.env.FIREBASE_EMULATORS_PATH || path.join(os.homedir(), '.cache', 'firebase', 'emulators');

async function digest(file) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { size, sha256: hash.digest('hex') };
}

async function verified(file) {
  const { size, sha256 } = await digest(file);
  return size === JAR.size && sha256 === JAR.sha256;
}

async function download(file) {
  const partial = `${file}.${process.pid}.partial`;
  console.error(`firebase.cjs: downloading ${JAR.name}`);
  const response = await fetch(JAR.url);
  if (!response.ok) throw new Error(`firebase.cjs: ${JAR.url} answered HTTP ${response.status}`);
  await writeFile(partial, response.body);
  if (!(await verified(partial))) {
    rmSync(partial, { force: true });
    throw new Error(`firebase.cjs: ${JAR.name} does not match the pinned size and SHA-256`);
  }
  renameSync(partial, file);
}

async function firestoreJar() {
  mkdirSync(cacheDir, { recursive: true });
  const file = path.join(cacheDir, JAR.name);
  if (existsSync(file) && !(await verified(file))) {
    console.error(`firebase.cjs: replacing ${file}, which does not match the pinned SHA-256`);
    rmSync(file);
  }
  if (!existsSync(file)) await download(file);
  return file;
}

async function main() {
  const jar = await firestoreJar();
  // The CLI installed in the checkout being run, which may not be this script's.
  const cli = require.resolve('firebase-tools/lib/bin/firebase.js', { paths: [process.cwd()] });
  const { error, status } = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, FIRESTORE_EMULATOR_BINARY_PATH: jar },
  });
  if (error) throw error;
  process.exit(status ?? 1);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});

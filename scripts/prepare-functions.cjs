#!/usr/bin/env node
'use strict';

/**
 * Pack packages/shared into functions/vendor/shared.tgz (ADR 0001, decision 3) and
 * into console/functions/vendor/shared.tgz (ADR 0007: the
 * console runs the same answer rules as init-event.cjs).
 *
 * Firebase uploads only the functions directory on deploy, so the shared
 * workspace sibling must be physically vendored — a root node_modules
 * symlink does not survive the upload and the functions crash at cold
 * start with "Cannot find module 'shared'".
 *
 * Run by the functions predeploy hook of both firebase.json files and by
 * CI. A batch deploy prepares one archive and the child hooks verify it.
 * Deterministic: npm pack
 * normalizes tarball mtimes, so an unchanged shared package produces a
 * byte-identical tarball and functions/package-lock.json stays quiet; a
 * changed one flips the pinned integrity hash, making a stale tarball a
 * loud lockfile mismatch instead of a silent version skew.
 *
 * No dependencies beyond npm itself, so it runs on a fresh clone before
 * any install. `--copy` only copies an already packed tarball into the
 * other functions directories (see copyVendored).
 */

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
/** Each functions directory that vendors the shared package, with its own lockfile. */
const FUNCTION_DIRS = Object.freeze(['functions', path.join('console', 'functions')]);
const SHARED_PREPARED_ENV = 'DEPLOY_FUNCTIONS_SHARED_PREPARED';
const vendorDir = path.join(root, 'functions', 'vendor');
const target = path.join(vendorDir, 'shared.tgz');
const tmp = `${target}.tmp`;

/**
 * Resolve how to invoke npm on the current platform.
 *
 * There is no `npm` executable on Windows — only `npm.cmd`, a shim — so
 * `execFileSync('npm', ...)` throws ENOENT there. Running it through a
 * shell would "fix" that but reopens command injection the moment any
 * argument stops being a literal in this file, so instead this runs
 * node's own bundled npm-cli.js directly, the same way
 * scripts/build-demo.cjs already does. That also sidesteps `npm.cmd`
 * itself being just another shell script Windows must find on PATH.
 *
 * @param {string[]} args
 * @param {{ platform?: string, execPath?: string }} [opts]
 * @returns {{ command: string, args: string[] }}
 */
function npmCommand(args, { platform = process.platform, execPath = process.execPath } = {}) {
  if (platform === 'win32') {
    return {
      command: execPath,
      args: [
        path.win32.join(path.win32.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        ...args,
      ],
    };
  }
  return { command: 'npm', args };
}

function npm(args, opts = {}) {
  // npm_config_* vars from an outer npm invocation (e.g. --package-lock-only
  // leaking into the pack step) must not change behavior here.
  const env = { ...process.env };
  delete env.npm_config_package_lock_only;
  const { command, args: resolvedArgs } = npmCommand(args);
  return execFileSync(command, resolvedArgs, { cwd: root, encoding: 'utf8', env, ...opts });
}

// npm's --package-lock-only reuses an existing file: entry instead of
// re-hashing the freshly packed archive, which would leave a changed
// shared package pinned to the OLD integrity — exactly the silent skew
// this script exists to prevent. Drop every stale shared entry first so
// the regeneration below must re-read the tarball.
function dropSharedEntries(lockPath) {
  if (!existsSync(lockPath)) return;
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  for (const [key, entry] of Object.entries(lock.packages || {})) {
    if (typeof entry?.resolved === 'string' && entry.resolved.endsWith('vendor/shared.tgz')) {
      delete lock.packages[key];
    }
  }
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
}

/**
 * Point each functions workspace's `shared` entry in the root lockfile at
 * that directory's own tarball. The tarballs are byte-identical, and some
 * npm versions resolve both workspaces to one path. The integrity hash is
 * the same either way, but the lockfile would differ from the committed one
 * with no change in the shared package.
 *
 * @param {{ packages?: Record<string, { resolved?: string }> }} lock
 * @returns {boolean} true when an entry changed
 */
function pinSharedResolved(lock) {
  let changed = false;
  for (const dir of FUNCTION_DIRS) {
    const posixDir = dir.split(path.sep).join('/');
    const entry = lock.packages?.[`${posixDir}/node_modules/shared`];
    const own = `file:${posixDir}/vendor/shared.tgz`;
    if (typeof entry?.resolved !== 'string' || !entry.resolved.endsWith('vendor/shared.tgz')) continue;
    if (entry.resolved === own) continue;
    entry.resolved = own;
    changed = true;
  }
  return changed;
}

/**
 * Copy the packed functions/vendor/shared.tgz into every other functions
 * directory. `--copy` runs only this: a deploy job that downloads the one
 * packed tarball restores the other copies before its root `npm ci`.
 */
function copyVendored(base = root) {
  const packed = path.join(base, FUNCTION_DIRS[0], 'vendor', 'shared.tgz');
  if (!existsSync(packed)) throw new Error(`${packed} is missing: run npm run prepare:functions first`);
  for (const dir of FUNCTION_DIRS.slice(1)) {
    const copyDir = path.join(base, dir, 'vendor');
    mkdirSync(copyDir, { recursive: true });
    copyFileSync(packed, path.join(copyDir, 'shared.tgz'));
  }
}

function verifyVendored(base = root) {
  for (const dir of FUNCTION_DIRS) {
    const lock = JSON.parse(readFileSync(path.join(base, dir, 'package-lock.json'), 'utf8'));
    const archive = readFileSync(path.join(base, dir, 'vendor', 'shared.tgz'));
    const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;
    if (lock.packages?.['node_modules/shared']?.integrity !== integrity) {
      throw new Error(`${dir}/vendor/shared.tgz does not match its lockfile. Run npm run prepare:functions.`);
    }
  }
}

function main() {
  mkdirSync(vendorDir, { recursive: true });

  // `npm pack --json` reports the tarball filename it wrote.
  const packOutput = npm([
    'pack',
    './packages/shared',
    '--pack-destination',
    vendorDir,
    '--json',
  ]);
  const [{ filename }] = JSON.parse(packOutput);
  // npm may report the raw name with a scope slash; the file on disk is escaped.
  const writtenName = filename.replace('/', '-');

  renameSync(path.join(vendorDir, writtenName), tmp);
  rmSync(target, { force: true });
  renameSync(tmp, target);

  // The console gets a byte-identical copy, so both lockfiles pin one hash.
  copyVendored(root);

  for (const dir of FUNCTION_DIRS) dropSharedEntries(path.join(root, dir, 'package-lock.json'));
  dropSharedEntries(path.join(root, 'package-lock.json'));

  // Refresh each functions lockfile so it pins the tarball's integrity
  // hash without installing anything, then the root workspace lockfile,
  // which pins the same tarball through each functions workspace.
  for (const dir of FUNCTION_DIRS) {
    npm(['install', '--prefix', path.join(root, dir), '--package-lock-only'], {
      cwd: path.join(root, dir),
    });
  }
  npm(['install', '--package-lock-only']);
  const rootLockPath = path.join(root, 'package-lock.json');
  const rootLock = JSON.parse(readFileSync(rootLockPath, 'utf8'));
  if (pinSharedResolved(rootLock)) writeFileSync(rootLockPath, `${JSON.stringify(rootLock, null, 2)}\n`);

  for (const dir of FUNCTION_DIRS) {
    console.log(`prepare-functions: wrote ${path.join(dir, 'vendor', 'shared.tgz')}`);
  }
}

if (require.main === module) {
  if (process.argv.includes('--copy')) copyVendored();
  else if (process.env[SHARED_PREPARED_ENV] === '1') verifyVendored();
  else main();
}

module.exports = { npmCommand, main, copyVendored, verifyVendored, pinSharedResolved, FUNCTION_DIRS, SHARED_PREPARED_ENV };

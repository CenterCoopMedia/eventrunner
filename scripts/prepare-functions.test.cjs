'use strict';

// Argument/command resolution for scripts/prepare-functions.cjs (issue
// #102). The pack-and-vendor work itself is exercised end-to-end by
// `npm run prepare:functions` in CI; what is worth pinning here is the
// one thing that breaks silently on a different OS: how the script finds
// npm to run.
//
// On Windows there is no `npm` executable on PATH — only `npm.cmd` (a
// shim) — so `execFileSync('npm', ...)` throws ENOENT there. Spawning
// through a shell would "fix" that but reopens command injection if any
// argument ever comes from outside this file, so the fix instead runs
// node's own bundled npm-cli.js directly, the same way scripts/build-demo.cjs
// already does.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { npmCommand, pinSharedResolved, verifyVendored, FUNCTION_DIRS } = require('./prepare-functions.cjs');

test('on win32, npm is invoked via the bundled npm-cli.js, never a bare "npm"', () => {
  const { command, args } = npmCommand(['pack', './packages/shared'], {
    platform: 'win32',
    execPath: 'C:\\Program Files\\nodejs\\node.exe',
  });
  assert.equal(command, 'C:\\Program Files\\nodejs\\node.exe');
  assert.deepEqual(args, [
    path.win32.join('C:\\Program Files\\nodejs', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    'pack',
    './packages/shared',
  ]);
});

test('on non-Windows platforms, npm is invoked directly with no shell', () => {
  const { command, args } = npmCommand(['install', '--package-lock-only'], {
    platform: 'linux',
    execPath: '/usr/bin/node',
  });
  assert.equal(command, 'npm');
  assert.deepEqual(args, ['install', '--package-lock-only']);
});

test('the root lockfile names each functions directory\'s own tarball', () => {
  // The two tarballs are byte-identical, so some npm versions resolve both
  // workspaces to one of them. The lockfile then differs from the committed
  // one though nothing changed, and local CI refuses the dirty worktree.
  const entry = (resolved) => ({ version: '0.1.0', resolved, integrity: 'sha512-x' });
  const lock = {
    packages: {
      'functions/node_modules/shared': entry('file:console/functions/vendor/shared.tgz'),
      'console/functions/node_modules/shared': entry('file:console/functions/vendor/shared.tgz'),
      'node_modules/other': entry('https://registry.npmjs.org/other/-/other-1.0.0.tgz'),
    },
  };
  assert.equal(pinSharedResolved(lock), true);
  assert.equal(lock.packages['functions/node_modules/shared'].resolved, 'file:functions/vendor/shared.tgz');
  assert.equal(lock.packages['console/functions/node_modules/shared'].resolved, 'file:console/functions/vendor/shared.tgz');
  assert.match(lock.packages['node_modules/other'].resolved, /^https:/);
  assert.equal(pinSharedResolved(lock), false); // already right: nothing to write
});

test('prepacked deploys refuse a tarball that differs from its functions lockfile', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-artifact-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const archive = Buffer.from('packed shared workspace');
  const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;
  const lock = JSON.stringify({ packages: { 'node_modules/shared': { integrity } } });
  for (const dir of FUNCTION_DIRS) {
    const destination = path.join(base, dir);
    fs.mkdirSync(path.join(destination, 'vendor'), { recursive: true });
    fs.writeFileSync(path.join(destination, 'vendor', 'shared.tgz'), archive);
    fs.writeFileSync(path.join(destination, 'package-lock.json'), lock);
  }
  assert.doesNotThrow(() => verifyVendored(base));
  fs.writeFileSync(path.join(base, 'console/functions/vendor/shared.tgz'), 'different archive');
  assert.throws(() => verifyVendored(base), /does not match its lockfile/);
});

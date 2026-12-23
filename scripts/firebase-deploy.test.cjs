'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { firebaseDeployArgs, runFirebase, cli } = require('./firebase-deploy.cjs');
const { MESSAGES, ENV_PROBE, failures, firebaseDebugLog } = require('./firebase-deploy.fixtures.cjs');

test('deploy arguments are always non-interactive and forced only on request', () => {
  assert.deepEqual(firebaseDeployArgs({ projectId: 'demo-project' }),
    ['deploy', '--project', 'demo-project', '--non-interactive']);
  assert.deepEqual(firebaseDeployArgs({ projectId: 'demo-project', only: 'hosting:site' }),
    ['deploy', '--only', 'hosting:site', '--project', 'demo-project', '--non-interactive']);
  assert.deepEqual(firebaseDeployArgs({ projectId: 'demo-project', only: 'functions:a', force: true }),
    ['deploy', '--only', 'functions:a', '--project', 'demo-project', '--non-interactive', '--force']);
  for (const input of [{}, { projectId: '' }, { projectId: 'demo-project --force' },
    { projectId: 'demo-project', only: 'functions --force' }, { projectId: 'demo-project', only: '' }]) {
    assert.throws(() => firebaseDeployArgs(input));
  }
});

test('every workflow firebase deploy goes through the shared builder without --force', () => {
  const workflows = path.join(__dirname, '..', '.github', 'workflows');
  let callers = 0;
  for (const name of fs.readdirSync(workflows).filter((file) => file.endsWith('.yml'))) {
    const text = fs.readFileSync(path.join(workflows, name), 'utf8');
    const code = text.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');
    assert.doesNotMatch(code, /firebase(?:\.cmd)?\s+deploy\b/, `${name} runs firebase deploy directly`);
    // Functions deploy only through deploy-functions.cjs, in batches (#2294),
    // so every call here names its targets and none of them is functions.
    for (const [call] of code.matchAll(/scripts\/firebase-deploy\.cjs[^\n]*(?:\n\s+--[^\n]*)*/g)) {
      callers += 1;
      const only = call.match(/--only\s+(\S+)/);
      assert.ok(only, `${name}: ${call} deploys every target`);
      assert.ok(only[1].split(',').every((target) => !/^functions\b/.test(target)), `${name}: ${call} deploys functions`);
    }
  }
  assert.equal(callers, 5);
});

test('a failed child returns only the debug log text it appended', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'firebase-deploy-'));
  const file = path.join(directory, 'firebase-debug.log');
  try {
    fs.writeFileSync(file, '[error] an earlier deploy\n');
    const appended = await firebaseDebugLog([failures.eventarc('onSpeakerWritten')]);
    const spawn = (status, write) => (executable, argv, options) => {
      assert.equal(executable, process.execPath);
      assert.equal(argv[0], path.join(__dirname, 'firebase-functions-cli.cjs'));
      assert.deepEqual(options, { cwd: directory, stdio: 'inherit' });
      write();
      return { status };
    };
    const failed = runFirebase(['deploy'], { cwd: directory, spawn: spawn(2, () => fs.appendFileSync(file, appended)) });
    assert.equal(failed.debugLog, appended);
    // bin/cli.js deletes the log after an exit below 2.
    const deleted = runFirebase(['deploy'], { cwd: directory, spawn: spawn(1, () => fs.rmSync(file)) });
    assert.equal(deleted.debugLog, '');
    const passed = runFirebase(['deploy'], { cwd: directory, spawn: spawn(0, () => {}) });
    assert.deepEqual(passed, { status: 0 });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('the workflow CLI keeps the deploy exit code and prints each failed function cause', async () => {
  const debugLog = await firebaseDebugLog([failures.eventarc('onTicketWritten'), failures.quota('routeMeta', 'update')]);
  const errors = [];
  const runs = [];
  const code = cli(['--only', 'functions:routeMeta', '--project', 'demo-project'], {
    run: (args) => { runs.push(args); return { status: 2, debugLog }; },
    log: { error: (line) => errors.push(line) },
  });
  assert.equal(code, 2);
  assert.deepEqual(runs, [['deploy', '--only', 'functions:routeMeta', '--project', 'demo-project', '--non-interactive']]);
  assert.deepEqual(errors, [
    'firebase-deploy: firebase deploy failed (exit 2)',
    `firebase-deploy: firebase deploy failed: create onTicketWritten(us-central1): ${MESSAGES.eventarc}`,
    `firebase-deploy: firebase deploy failed: update routeMeta(us-central1): Request to https://cloudfunctions.googleapis.com/v2/projects/demo-project/locations/us-central1/functions?functionId=routeMeta had HTTP Error: 429, ${MESSAGES.quota}`,
  ]);
  assert.doesNotMatch(errors.join('\n'), new RegExp(ENV_PROBE));
});

test('the workflow CLI prints error lines when no function failed, and refuses unknown flags', () => {
  const errors = [];
  const log = { error: (line) => errors.push(line) };
  const debugLog = '[debug] [2026-12-10T00:00:00.000Z] <<< [apiv2][status] GET x 403\n[error] Error: HTTP Error: 403, The caller does not have permission\n';
  assert.equal(cli(['--project', 'demo-project', '--only', 'hosting:site'], { run: () => ({ status: 1, debugLog }), log }), 1);
  assert.deepEqual(errors, [
    'firebase-deploy: firebase deploy failed (exit 1)',
    'firebase-deploy: firebase deploy failed: Error: HTTP Error: 403, The caller does not have permission',
  ]);
  const run = () => assert.fail('no deploy may start');
  for (const argv of [[], ['--project'], ['--project', 'demo-project', '--force', 'x'], ['--project', 'a', '--project', 'b']]) {
    assert.equal(cli(argv, { run, log: { error() {} } }), 64);
  }
});

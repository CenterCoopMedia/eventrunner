'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { capIdleWorkers, isFirebaseCli, isWorker } = require('./emulator-worker-cap.cjs');

// The installed firebase-tools pool, so a version that changes it fails here.
function cappedPool(max) {
  const { RuntimeWorkerPool } = require('firebase-tools/lib/emulator/functionsRuntimeWorker.js');
  class Pool extends RuntimeWorkerPool {}
  capIdleWorkers(Pool, max);
  return new Pool();
}

function start(pool, id) {
  const child = new EventEmitter();
  child.killed = false;
  child.kill = () => { child.killed = true; child.emit('exit'); };
  return pool.addWorker({ id }, { process: child, events: new EventEmitter() }, undefined, 'nodejs22');
}

test('the pool keeps only the most recently used idle workers', () => {
  const pool = cappedPool(2);
  const [a, b, c] = ['a', 'b', 'c'].map((id) => start(pool, id));
  a.readyForWork();
  b.readyForWork();
  c.state = 'BUSY';
  a.state = 'BUSY';
  a.state = 'IDLE';
  c.state = 'IDLE';
  assert.equal(b.runtime.process.killed, true);
  assert.equal(b.state, 'FINISHED');
  assert.deepEqual([a, c].map((w) => [w.runtime.process.killed, w.state]), [[false, 'IDLE'], [false, 'IDLE']]);
  assert.equal(pool.readyForWork('b', 'nodejs22'), false);
  assert.equal(pool.readyForWork('a', 'nodejs22'), true);
});

test('busy workers are never stopped', () => {
  const pool = cappedPool(1);
  const workers = ['a', 'b', 'c'].map((id) => start(pool, id));
  for (const w of workers) w.state = 'BUSY';
  workers[0].state = 'IDLE';
  assert.deepEqual(workers.map((w) => w.runtime.process.killed), [false, false, false]);
});

test('a pool without addWorker fails loudly instead of running unbounded', () => {
  assert.throws(() => capIdleWorkers(class {}), /RuntimeWorkerPool\.addWorker/);
});

test('only the firebase-tools CLI process is changed', () => {
  assert.equal(isFirebaseCli(require.resolve('firebase-tools/lib/bin/firebase.js')), true);
  assert.equal(isFirebaseCli(__filename), false);
  assert.equal(isFirebaseCli(undefined), false);
});

// Runs in its own process, so nothing here has loaded the Firebase CLI before.
test('a worker loads the deploy code of the Firebase CLI only when something reads it', () => {
  const report = JSON.parse(execFileSync(process.execPath, ['-e', `
    process.argv[1] = require.resolve('firebase-tools/lib/emulator/functionsEmulatorRuntime').replace(/\\.js$/, '');
    require('./emulator-worker-cap.cjs');
    const shared = require('firebase-tools/lib/emulator/functionsEmulatorShared');
    const loaded = () => Object.keys(require.cache).some((file) => file.endsWith('/firebase-tools/lib/deploy/functions/prepare.js'));
    const before = loaded();
    const root = shared.findModuleRoot('firebase-tools', require.resolve('firebase-tools/lib/bin/firebase.js'));
    const service = shared.getFunctionService({ eventTrigger: { eventType: 'google.cloud.firestore.document.v1.written' } });
    console.log(JSON.stringify({ before, root, service, after: loaded() }));
  `], { cwd: __dirname, encoding: 'utf8' }));
  assert.equal(report.before, false);
  assert.match(report.root, /firebase-tools$/);
  assert.equal(report.after, false);
  assert.equal(report.service, 'firestore.googleapis.com');
});

test('only a function worker loads the CLI on use', () => {
  const runtime = require.resolve('firebase-tools/lib/emulator/functionsEmulatorRuntime');
  assert.equal(isWorker(runtime), true);
  assert.equal(isWorker(runtime.replace(/\.js$/, '')), true);
  assert.equal(isWorker(__filename), false);
  assert.equal(isWorker(undefined), false);
});

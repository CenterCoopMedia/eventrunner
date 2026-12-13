'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { capIdleWorkers, isFirebaseCli } = require('./emulator-worker-cap.cjs');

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

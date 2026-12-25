'use strict';

// Preloaded by scripts/dev/run-e2e.sh (NODE_OPTIONS --require) to bound the
// Functions emulator's memory (#1436).
//
// firebase-tools starts one worker process for each function that is called
// and keeps it until the emulators stop. A full e2e run reached 195 workers
// and 10.9 GB, and E2E shard 3 used up the 16 GB hosted runner. Sharding does
// not fix it: the specs spread their calls over most functions, so even an
// 8-way split leaves a shard needing about 115 workers.
//
// This keeps at most MAX_IDLE_WORKERS idle workers. When a worker finishes a
// call and the pool holds more, the least recently used idle worker stops,
// the way firebase-tools' own refresh() stops idle workers. That function's
// next call starts a new worker, as a cold start does after Cloud Run scales
// to zero. Busy workers are never stopped. Each worker still loads only its
// own function (FUNCTION_TARGET), as in production.
//
// A worker also loads the parts of the Firebase CLI that deploy functions and
// extensions, which it never calls. That was most of its start: on a busy
// machine a first call took up to 10 seconds, longer than a spec waits for a
// page (#2625). In a worker those parts load only when something reads them.
//
// Every node process that run-e2e.sh starts loads this file; only the
// firebase-tools CLI process and its workers change anything.

const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

// A worker holds about 100 MB on a hosted runner, so idle workers stay under
// 6.4 GB of the 16 GB runner. A lower cap (32) restarted the account triggers
// often enough that specs acting right after seeding an account failed.
const MAX_IDLE_WORKERS = 64;

function isFirebaseCli(argv1) {
  if (!argv1) return false;
  try {
    return fs.realpathSync(argv1).endsWith(path.join('firebase-tools', 'lib', 'bin', 'firebase.js'));
  } catch {
    return false;
  }
}

function capIdleWorkers(RuntimeWorkerPool, max = MAX_IDLE_WORKERS) {
  const proto = RuntimeWorkerPool?.prototype;
  if (typeof proto?.addWorker !== 'function' || typeof proto?.refresh !== 'function') {
    throw new Error('emulator-worker-cap.cjs: firebase-tools no longer has RuntimeWorkerPool.addWorker; '
      + 'update the cap for this firebase-tools version (issue 1436).');
  }
  let lastUse = 0;
  const addWorker = proto.addWorker;
  proto.addWorker = function cappedAddWorker(...args) {
    const worker = addWorker.apply(this, args);
    worker.stateEvents.on('IDLE', () => {
      worker.lastIdle = ++lastUse;
      const idle = [...this.workers.values()].flat()
        .filter((w) => w.state === 'IDLE')
        .sort((a, b) => a.lastIdle - b.lastIdle);
      for (const oldest of idle.slice(0, Math.max(0, idle.length - max))) {
        // FINISHING first, so the pool never hands this worker a call.
        oldest.state = 'FINISHING';
        // Its next call starts cold; the log shows that when a spec times out.
        console.error(`emulator-worker-cap: stopped the idle worker for ${oldest.triggerKey}`);
        oldest.runtime.process.kill();
      }
    });
    return worker;
  };
}

const WORKER = path.join('firebase-tools', 'lib', 'emulator', 'functionsEmulatorRuntime');
const WORKER_SHARED = path.join('firebase-tools', 'lib', 'emulator', 'functionsEmulatorShared.js');

function isWorker(argv1) {
  return Boolean(argv1) && argv1.replace(/\.js$/, '').endsWith(WORKER);
}

/** Loads what functionsEmulatorShared.js requires from the CLI at its first use. */
function loadCliOnUse() {
  const load = Module._load;
  Module._load = function loadOnUse(request, parent, ...rest) {
    if (!request.startsWith('.') || !parent?.filename?.endsWith(WORKER_SHARED)) {
      return load.call(this, request, parent, ...rest);
    }
    return new Proxy({}, { get: (_, key) => load.call(this, request, parent, ...rest)[key] });
  };
}

if (isWorker(process.argv[1])) loadCliOnUse();
if (isFirebaseCli(process.argv[1])) {
  const cli = fs.realpathSync(process.argv[1]);
  capIdleWorkers(require(path.join(cli, '..', '..', 'emulator', 'functionsRuntimeWorker.js')).RuntimeWorkerPool);
}

module.exports = { MAX_IDLE_WORKERS, capIdleWorkers, isFirebaseCli, isWorker };

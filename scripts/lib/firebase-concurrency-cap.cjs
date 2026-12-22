'use strict';

const fs = require('node:fs');

// The pinned CLI releases functions 40 at a time (release/index.js builds its
// executors with `concurrency: 40`). Each function holds its executor slot
// until Google reports its new revision ready (fabricator.js runs the update
// and its operation poll inside `functionExecutor.run`), so a lower cap is a
// rolling window: the next function starts when one is ready (#2294). Starting
// 40 copies at a time used up the project's Cloud Run CPU quota.
const CONCURRENCY_ENV = 'DEPLOY_FUNCTIONS_CONCURRENCY';

const RELEASE = './lib/deploy/functions/release/index.js';
const EXECUTOR = './lib/deploy/functions/release/executor.js';

/**
 * Throws unless the pinned release still builds every executor through the
 * executor module object, where the cap can reach it. A changed CLI must fail
 * here, not fall back to 40.
 */
function checkReleaseShape(firebaseRequire) {
  const source = fs.readFileSync(firebaseRequire.resolve(RELEASE), 'utf8');
  const executor = firebaseRequire(EXECUTOR);
  const viaModule = (source.match(/new executor\.QueueExecutor\(/g) || []).length;
  const otherwise = (source.match(/QueueExecutor\(/g) || []).length - viaModule;
  if (typeof executor.QueueExecutor !== 'function'
    || !source.includes('const executor = require("./executor");')
    || viaModule === 0 || otherwise !== 0) {
    throw Object.assign(new Error('the Firebase CLI release no longer builds its executors where the concurrency cap reaches them'), {
      code: 'FUNCTIONS_CONCURRENCY_CAP',
    });
  }
  return executor;
}

function installConcurrencyCap(firebaseRequire, cap) {
  if (!Number.isInteger(cap) || cap < 1) {
    throw Object.assign(new Error('the functions concurrency cap must be a positive whole number'), { code: 'FUNCTIONS_CONCURRENCY_CAP' });
  }
  const executor = checkReleaseShape(firebaseRequire);
  const QueueExecutor = executor.QueueExecutor;
  executor.QueueExecutor = class CappedQueueExecutor extends QueueExecutor {
    constructor(options = {}) {
      super({ ...options, concurrency: Math.min(typeof options.concurrency === 'number' ? options.concurrency : cap, cap) });
      if (!(this.queue?.concurrency <= cap)) {
        throw Object.assign(new Error('the Firebase CLI queue did not take the concurrency cap'), { code: 'FUNCTIONS_CONCURRENCY_CAP' });
      }
    }
  };
  return () => { executor.QueueExecutor = QueueExecutor; };
}

module.exports = { CONCURRENCY_ENV, checkReleaseShape, installConcurrencyCap };

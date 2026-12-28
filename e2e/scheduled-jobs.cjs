'use strict';

const INDEX = { functions: '../functions/index.js', console: '../console/functions/index.js' };

/** The names of the scheduled functions of a codebase. */
function scheduledJobs(codebase) {
  return Object.entries(require(INDEX[codebase]))
    .filter(([, handler]) => handler.__endpoint?.scheduleTrigger).map(([name]) => name);
}

module.exports = { scheduledJobs };

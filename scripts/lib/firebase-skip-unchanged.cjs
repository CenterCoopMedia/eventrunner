'use strict';

// The pinned CLI never skips an unchanged function that an --only selector
// names (planner.js: `!want[id].targetedByOnly && backend.isUnchanged(...)`),
// so a batch deploy would update every function in it. With this environment
// variable set, the paced entrypoint clears that mark once the CLI has hashed
// the wanted functions, and a batch skips an unchanged function exactly as a
// full `--only functions` deploy does. Only the first
// attempt's batches set it; forced deploys and recovery groups never do.
const SKIP_UNCHANGED_ENV = 'DEPLOY_FUNCTIONS_SKIP_UNCHANGED';

function clearTargetedByOnly(wantBackends, allEndpoints) {
  for (const wantBackend of Object.values(wantBackends)) {
    for (const endpoint of allEndpoints(wantBackend)) endpoint.targetedByOnly = false;
  }
}

// prepare.js calls applyBackendHashToBackends through the module object after
// it sets targetedByOnly and checks the filters, and only the planner reads the
// mark afterwards.
function installSkipUnchanged(firebaseRequire) {
  const applyHash = firebaseRequire('./lib/deploy/functions/cache/applyHash.js');
  const { allEndpoints } = firebaseRequire('./lib/deploy/functions/backend.js');
  const applyBackendHashToBackends = applyHash.applyBackendHashToBackends;
  applyHash.applyBackendHashToBackends = (wantBackends, context) => {
    applyBackendHashToBackends(wantBackends, context);
    clearTargetedByOnly(wantBackends, allEndpoints);
  };
}

module.exports = { SKIP_UNCHANGED_ENV, clearTargetedByOnly, installSkipUnchanged };

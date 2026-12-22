'use strict';

// A full `--only functions` deploy plans to delete each deployed function whose
// export left the code. The pinned CLI then asks a person whether to delete
// them, where "no" keeps them and deploys the rest; without a person it stops
// the deploy (prompts.js promptForFunctionDeletion). This gives the "no" for the
// functions deploy-functions.cjs names (#1863). Any other planned deletion, such
// as a function that left one of its regions, still stops the deploy.
const KEEP_ENV = 'DEPLOY_FUNCTIONS_KEEP';

const PROMPTS = './lib/deploy/functions/prompts.js';

/** `names` holds `id(region)` for each function to keep. */
function installKeepRemoved(firebaseRequire, names) {
  const prompts = firebaseRequire(PROMPTS);
  const ask = prompts.promptForFunctionDeletion;
  const keep = new Set(names);
  prompts.promptForFunctionDeletion = async (functions, options) => {
    const expected = functions.length > 0 && functions.every(({ id, region }) => keep.has(`${id}(${region})`));
    return expected && !options.force ? false : ask(functions, options);
  };
  return () => { prompts.promptForFunctionDeletion = ask; };
}

module.exports = { KEEP_ENV, installKeepRemoved };

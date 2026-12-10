// The looping animations a stylesheet declares, one trimmed declaration per
// entry, for the tests that refuse ambient motion (stamp, schedule
// signature). The one opt-in loop is the nameplate mark's breathing, which
// a site turns on (theme.motifMotion, #1824); motionContract.test.js pins
// its selector and guard.
export const OPT_IN_LOOPS = Object.freeze(['animation: motif-breathe 4s ease-in-out infinite;']);

export function ambientLoops(css) {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '')
    .matchAll(/[\w-]*animation[\w-]*:[^;{}]*\binfinite\b[^;{}]*;/g)]
    .map(([declaration]) => declaration.trim())
    .filter((declaration) => !OPT_IN_LOOPS.includes(declaration));
}

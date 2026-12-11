'use strict';

// Proves that work grows in step with its input without a wall-clock limit.
// A fixed ceiling ("under 500 ms") fails on a slow or busy runner while the
// code is fine (build-pages on Dec. 10, 2026: 506 ms). This compares the
// same machine against itself: it runs the input at a base size and at ten
// times that size, keeps the fastest of several runs of each, and checks the
// ratio. Linear work costs about 10 times as much at the larger size; the
// polynomial backtracking these tests guard against costs about 100 times
// as much or more. The ratio does not depend on how fast the runner is.

const FACTOR = 10;
const MAX_RATIO = 40;
const RUNS = 5;

async function fastest(run, input) {
  let best = Infinity;
  for (let i = 0; i < RUNS; i += 1) {
    const started = process.hrtime.bigint();
    await run(input);
    best = Math.min(best, Number(process.hrtime.bigint() - started));
  }
  return best;
}

/**
 * @param {string} label what is measured, for the failure message
 * @param {(size: number) => unknown} make builds the hostile input at a size
 * @param {(input: unknown) => unknown} run the work under test; may be async
 * @param {number} size the base size; the larger run uses ten times it
 */
async function assertLinearTime(label, make, run, size) {
  const small = make(size);
  const large = make(size * FACTOR);
  await run(small);
  await run(large);
  const ratio = await fastest(run, large) / Math.max(await fastest(run, small), 1);
  if (!(ratio < MAX_RATIO)) {
    throw new Error(`${label}: ${FACTOR}x the input cost ${ratio.toFixed(1)}x the time; linear work stays under ${MAX_RATIO}x`);
  }
}

module.exports = { assertLinearTime };

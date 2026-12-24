'use strict';

// A merge group whose head tree already passed in a pull request run needs no
// second hosted run (#1485). The tree holds every test input, the workflow
// files included. Tier selection also depends on the base, so the earlier run
// must have run and passed every job this group selects. A run that used local
// results, or selected fewer tiers, does not qualify.
//
// A pull request run tests the merge of its head into its target branch, not
// the head itself. The changes job's checkout step names that commit, and its
// tree must equal the group's tree. Runs are first narrowed by head tree,
// which equals the tested tree whenever the head contains its target.

const shards = (name, count) => Array.from({ length: count }, (_, index) => `${name} (shard ${index + 1} of ${count})`);
// The e2e shard count comes from the caller: the merge-group step loads this
// file outside the checkout. Otherwise it is read from e2e-shards.cjs beside it.
const e2eShardCount = (selected) => Number(selected.e2eShardCount) || require('./e2e-shards.cjs').SHARD_COUNT;

// Classifier output → the job names .github/workflows/ci.yml gives that tier.
const TIER_JOBS = Object.freeze({
  docs: () => ['Documentation checks'],
  demo: () => ['Demo build hygiene'],
  lint: () => ['Lint'],
  audit: () => ['Dependency audit policy'],
  unit: () => ['Shared package tests'],
  unitWeb: () => shards('Web unit tests', 2),
  build: () => ['Web build'],
  hygiene: () => ['Generated-content hygiene'],
  rules: () => ['Security rules on emulators'],
  e2e: (selected) => (selected.e2eConsoleOnly === 'true' ? ['Console E2E on emulators'] : shards('E2E on emulators', e2eShardCount(selected))),
});

function requiredJobs(selected) {
  return Object.entries(TIER_JOBS)
    .filter(([tier]) => selected[tier] === 'true')
    .flatMap(([, jobs]) => jobs(selected));
}

const CHANGES_JOB = 'Classify changed paths';
const TESTED_STEP = /^Check out ([0-9a-f]{40})$/;

/** The commit the run's jobs checked out, from the changes job's step name. */
function testedCommit(jobs) {
  const steps = jobs.find((job) => job.name === CHANGES_JOB)?.steps ?? [];
  for (const step of steps) {
    const match = TESTED_STEP.exec(step.name);
    if (match) return match[1];
  }
  return null;
}

function passedEvery(jobs, required) {
  const passed = new Set(jobs.filter((job) => job.conclusion === 'success').map((job) => job.name));
  return required.every((name) => passed.has(name));
}

/**
 * The newest successful pull request run of this tree that passed every job
 * the merge group selects, or null.
 *
 * @param {{ tree: string, selected: Record<string, string>,
 *   listRuns: () => Promise<object[]>, listJobs: (runId: number) => Promise<object[]>,
 *   treeOf: (commit: string) => Promise<string> }} input
 */
async function findTestedRun({ tree, selected, listRuns, listJobs, treeOf }) {
  if (!/^[0-9a-f]{40}$/.test(tree)) throw new Error('tree must be a full tree SHA');
  const required = requiredJobs(selected);
  if (required.length === 0) return null;
  const runs = (await listRuns()).filter((run) =>
    run.event === 'pull_request' && run.conclusion === 'success' && run.head_commit?.tree_id === tree);
  for (const run of runs) {
    const jobs = await listJobs(run.id);
    if (!passedEvery(jobs, required)) continue;
    const tested = testedCommit(jobs);
    if (tested && await treeOf(tested) === tree) return run;
  }
  return null;
}

/**
 * The tiers a push to main need not run again (#2219), by the run that passed
 * them, or null when no successful merge-queue run tested this exact commit.
 * A tier counts when one successful merge-queue or pull request run that
 * tested this tree passed every job of the tier's full form. A merge-queue
 * run that reused a pull request run skipped its jobs, so that pull request
 * run proves them. The queue selects tiers by changed paths, so the push still
 * runs every tier no run of this tree passed.
 *
 * @param {{ commit: string, tree: string,
 *   listRuns: (event: 'merge_group' | 'pull_request') => Promise<object[]>,
 *   listJobs: (runId: number) => Promise<object[]>,
 *   treeOf: (commit: string) => Promise<string> }} input
 * @returns {Promise<Map<string, object> | null>}
 */
async function reusedTiers({ commit, tree, listRuns, listJobs, treeOf }) {
  if (!/^[0-9a-f]{40}$/.test(commit) || !/^[0-9a-f]{40}$/.test(tree)) throw new Error('commit and tree must be full SHAs');
  const queued = (await listRuns('merge_group')).filter((run) =>
    run.event === 'merge_group' && run.conclusion === 'success' && run.head_sha === commit);
  if (queued.length === 0) return null;
  const proved = (await listRuns('pull_request')).filter((run) =>
    run.event === 'pull_request' && run.conclusion === 'success' && run.head_commit?.tree_id === tree);
  const reused = new Map();
  const full = { e2eConsoleOnly: 'false' };
  for (const run of [...queued, ...proved]) {
    const jobs = await listJobs(run.id);
    const tested = testedCommit(jobs);
    if (!tested || await treeOf(tested) !== tree) continue;
    for (const [tier, names] of Object.entries(TIER_JOBS)) {
      if (!reused.has(tier) && passedEvery(jobs, names(full))) reused.set(tier, run);
    }
  }
  return reused;
}

module.exports = { TIER_JOBS, findTestedRun, requiredJobs, reusedTiers };

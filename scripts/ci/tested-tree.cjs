'use strict';

// A merge group whose head tree already passed in a pull request run needs no
// second hosted run (#1485). The tree holds every test input, the workflow
// files included. Tier selection also depends on the base, so the earlier run
// must have run and passed every job this group selects. A run that used local
// results, or selected fewer tiers, does not qualify.
//
// A pull request run tests the merge of its head into the base branch tip at
// that time, not the head itself. When the group's base is an ancestor of the
// run's head commit, that earlier tip is one too (main only moves forward), so
// the tested merge tree is the head tree.

const shards = (name, count) => Array.from({ length: count }, (_, index) => `${name} (shard ${index + 1} of ${count})`);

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
  e2e: (selected) => (selected.e2eConsoleOnly === 'true' ? ['Console E2E on emulators'] : shards('E2E on emulators', 3)),
});

function requiredJobs(selected) {
  return Object.entries(TIER_JOBS)
    .filter(([tier]) => selected[tier] === 'true')
    .flatMap(([, jobs]) => jobs(selected));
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
 *   baseIsAncestorOf: (sha: string) => Promise<boolean> }} input
 */
async function findTestedRun({ tree, selected, listRuns, listJobs, baseIsAncestorOf }) {
  if (!/^[0-9a-f]{40}$/.test(tree)) throw new Error('tree must be a full tree SHA');
  const required = requiredJobs(selected);
  if (required.length === 0) return null;
  const runs = (await listRuns()).filter((run) =>
    run.event === 'pull_request' && run.conclusion === 'success' && run.head_commit?.tree_id === tree);
  for (const run of runs) {
    if (await baseIsAncestorOf(run.head_sha) && passedEvery(await listJobs(run.id), required)) return run;
  }
  return null;
}

module.exports = { TIER_JOBS, findTestedRun, requiredJobs };

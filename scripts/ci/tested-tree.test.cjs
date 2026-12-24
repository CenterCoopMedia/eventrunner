'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { TIER_JOBS, findTestedRun, requiredJobs, reusedTiers } = require('./tested-tree.cjs');

const TREE = 'a'.repeat(40);
const OTHER_TREE = 'b'.repeat(40);

function selection(overrides = {}) {
  const selected = { e2eConsoleOnly: 'false' };
  for (const tier of Object.keys(TIER_JOBS)) selected[tier] = 'false';
  return { ...selected, ...overrides };
}

function run(id, tree, overrides = {}) {
  return { id, event: 'pull_request', conclusion: 'success', head_commit: { tree_id: tree }, ...overrides };
}

// Every run below tested commit TESTED unless its jobs say otherwise.
const TESTED = 'c'.repeat(40);
const treeOf = async (commit) => (commit === TESTED ? TREE : OTHER_TREE);
const changesJob = (commit = TESTED) => ({
  name: 'Classify changed paths', conclusion: 'success', steps: [{ name: 'Set up job' }, { name: `Check out ${commit}` }],
});
const passed = (...names) => [changesJob(), ...names.map((name) => ({ name, conclusion: 'success' }))];
const { SHARD_COUNT } = require('./e2e-shards.cjs');

const E2E_SHARDS = Array.from({ length: SHARD_COUNT }, (_, index) => `E2E on emulators (shard ${index + 1} of ${SHARD_COUNT})`);

test('the e2e shard names follow the count the caller passes, else e2e-shards.cjs', () => {
  assert.deepEqual(requiredJobs(selection({ e2e: 'true' })), E2E_SHARDS);
  // The merge-group step loads this file outside the checkout and passes the count.
  assert.deepEqual(requiredJobs(selection({ e2e: 'true', e2eShardCount: '2' })), [
    'E2E on emulators (shard 1 of 2)', 'E2E on emulators (shard 2 of 2)',
  ]);
});

test('reuses the newest passed run of the same tree that ran every selected job', async () => {
  const jobs = {
    1: passed('Lint'),
    2: passed('Lint', ...E2E_SHARDS),
  };
  const found = await findTestedRun({
    tree: TREE,
    selected: selection({ lint: 'true', e2e: 'true' }),
    listRuns: async () => [run(1, TREE), run(2, TREE), run(3, OTHER_TREE)],
    listJobs: async (id) => jobs[id] ?? [],
    treeOf,
  });
  assert.equal(found.id, 2);
});

test('a different tree, a failed run or another event is never reused', async () => {
  const listJobs = async () => passed('Lint');
  const selected = selection({ lint: 'true' });
  for (const candidate of [
    run(1, OTHER_TREE),
    run(2, TREE, { conclusion: 'failure' }),
    run(3, TREE, { event: 'merge_group' }),
    run(4, TREE, { head_commit: null }),
  ]) {
    assert.equal(await findTestedRun({ tree: TREE, selected, listRuns: async () => [candidate], listJobs, treeOf }), null);
  }
});

test('a selected job that was skipped or failed in the earlier run blocks reuse', async () => {
  const selected = selection({ lint: 'true', unitWeb: 'true' });
  const listRuns = async () => [run(1, TREE)];
  const skipped = async () => [
    ...passed('Lint', 'Web unit tests (shard 1 of 2)'),
    { name: 'Web unit tests (shard 2 of 2)', conclusion: 'skipped' },
  ];
  assert.equal(await findTestedRun({ tree: TREE, selected, listRuns, listJobs: skipped, treeOf }), null);
});

test('a full E2E selection needs all three shards, not the console-only job', async () => {
  const listRuns = async () => [run(1, TREE)];
  const consoleOnly = async () => passed('Console E2E on emulators');
  assert.equal(await findTestedRun({
    tree: TREE, selected: selection({ e2e: 'true' }), listRuns, listJobs: consoleOnly, treeOf,
  }), null);
  assert.equal((await findTestedRun({
    tree: TREE, selected: selection({ e2e: 'true', e2eConsoleOnly: 'true' }), listRuns, listJobs: consoleOnly, treeOf,
  })).id, 1);
});

test('nothing to reuse when no tier is selected, and a malformed tree is refused', async () => {
  const listRuns = async () => { throw new Error('not called'); };
  assert.equal(await findTestedRun({ tree: TREE, selected: selection(), listRuns, listJobs: listRuns, treeOf }), null);
  await assert.rejects(findTestedRun({ tree: 'abc', selected: selection({ lint: 'true' }), listRuns, listJobs: listRuns }), /full tree SHA/);
});

test('a run that tested a different merge tree, or names no tested commit, is not reused', async () => {
  const selected = selection({ lint: 'true' });
  const listRuns = async () => [run(1, TREE)];
  const lint = { name: 'Lint', conclusion: 'success' };
  const otherMerge = async () => [changesJob('d'.repeat(40)), lint];
  const unnamed = async () => [{ name: 'Classify changed paths', conclusion: 'success', steps: [{ name: 'Run actions/checkout@v4' }] }, lint];
  assert.equal(await findTestedRun({ tree: TREE, selected, listRuns, listJobs: otherMerge, treeOf }), null);
  assert.equal(await findTestedRun({ tree: TREE, selected, listRuns, listJobs: unnamed, treeOf }), null);
});

test('every tier job name matches the CI workflow', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/ci.yml'), 'utf8');
  const all = selection(Object.fromEntries(Object.keys(TIER_JOBS).map((tier) => [tier, 'true'])));
  for (const name of requiredJobs(all)) {
    const shard = name.match(/^(.*) \(shard \d+ of (\d+)\)$/);
    if (!shard) {
      assert.ok(workflow.includes(`\n    name: ${name}\n`), name);
    } else if (shard[1] === 'Web unit tests') {
      assert.ok(workflow.includes('name: Web unit tests (shard ${{ matrix.shard }} of 2)'), name);
    } else {
      // The count is the changes job's, read from e2e-shards.cjs.
      assert.equal(Number(shard[2]), SHARD_COUNT, name);
      assert.ok(workflow.includes("format('E2E on emulators (shard {0} of {1})', matrix.shard, needs.changes.outputs.e2eShardCount)"), name);
    }
  }
  assert.ok(workflow.includes("'Console E2E on emulators'"));
  assert.ok(workflow.includes('    name: Classify changed paths\n'));
  assert.ok(workflow.includes('      - name: Check out ${{ github.sha }}\n'));
});

// A main push of COMMIT, whose tree is TREE.
const COMMIT = 'd'.repeat(40);
const queueRun = (id, overrides = {}) => run(id, TREE, { event: 'merge_group', head_sha: COMMIT, ...overrides });
const testedAt = (commit, ...names) => [changesJob(commit), ...names.map((name) => ({ name, conclusion: 'success' }))];
const pushTreeOf = async (commit) => (commit === COMMIT || commit === TESTED ? TREE : OTHER_TREE);
const reuse = (runs, jobs) => reusedTiers({
  commit: COMMIT, tree: TREE, listRuns: async (event) => runs.filter((candidate) => candidate.event === event),
  listJobs: async (id) => jobs[id] ?? [], treeOf: pushTreeOf,
});

test('a push with no passed merge-queue run of its exact commit runs every tier', async () => {
  const jobs = { 1: testedAt(COMMIT, 'Lint'), 2: testedAt(COMMIT, 'Lint'), 3: testedAt(TESTED, 'Lint') };
  assert.equal(await reuse([queueRun(1, { head_sha: 'e'.repeat(40) }), queueRun(2, { conclusion: 'failure' }), run(3, TREE)], jobs), null);
});

test('a push skips the tiers its queue run passed and runs the rest', async () => {
  const reused = await reuse([queueRun(1)], { 1: testedAt(COMMIT, 'Lint', 'Web build', ...E2E_SHARDS.slice(0, 3)) });
  // Three of four e2e shards do not prove the suite.
  assert.deepEqual([...reused.keys()], ['lint', 'build']);
  assert.equal(reused.get('lint').id, 1);
});

test('a queue run that reused a pull request run counts that run\'s jobs', async () => {
  const jobs = { 1: testedAt(COMMIT), 2: testedAt(TESTED, ...E2E_SHARDS), 3: testedAt('f'.repeat(40), 'Lint') };
  const reused = await reuse([queueRun(1), run(2, TREE), run(3, TREE)], jobs);
  // Run 3 tested another tree, though its head tree matches.
  assert.deepEqual([...reused.keys()], ['e2e']);
  assert.equal(reused.get('e2e').id, 2);
});

test('console-only e2e does not prove the full suite for a push', async () => {
  const reused = await reuse([queueRun(1)], { 1: testedAt(COMMIT, 'Console E2E on emulators') });
  assert.deepEqual([...reused.keys()], []);
});

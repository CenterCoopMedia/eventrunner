'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { TIER_JOBS, findTestedRun, requiredJobs } = require('./tested-tree.cjs');

const TREE = 'a'.repeat(40);
const OTHER_TREE = 'b'.repeat(40);

function selection(overrides = {}) {
  const selected = { e2eConsoleOnly: 'false' };
  for (const tier of Object.keys(TIER_JOBS)) selected[tier] = 'false';
  return { ...selected, ...overrides };
}

function run(id, tree, overrides = {}) {
  return { id, head_sha: `${id}`.repeat(40), event: 'pull_request', conclusion: 'success', head_commit: { tree_id: tree }, ...overrides };
}
const baseIsAncestorOf = async () => true;

const passed = (...names) => names.map((name) => ({ name, conclusion: 'success' }));
const E2E_SHARDS = ['E2E on emulators (shard 1 of 3)', 'E2E on emulators (shard 2 of 3)', 'E2E on emulators (shard 3 of 3)'];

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
    baseIsAncestorOf,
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
    assert.equal(await findTestedRun({ tree: TREE, selected, listRuns: async () => [candidate], listJobs, baseIsAncestorOf }), null);
  }
});

test('a selected job that was skipped or failed in the earlier run blocks reuse', async () => {
  const selected = selection({ lint: 'true', unitWeb: 'true' });
  const listRuns = async () => [run(1, TREE)];
  const skipped = async () => [
    ...passed('Lint', 'Web unit tests (shard 1 of 2)'),
    { name: 'Web unit tests (shard 2 of 2)', conclusion: 'skipped' },
  ];
  assert.equal(await findTestedRun({ tree: TREE, selected, listRuns, listJobs: skipped, baseIsAncestorOf }), null);
});

test('a full E2E selection needs all three shards, not the console-only job', async () => {
  const listRuns = async () => [run(1, TREE)];
  const consoleOnly = async () => passed('Console E2E on emulators');
  assert.equal(await findTestedRun({
    tree: TREE, selected: selection({ e2e: 'true' }), listRuns, listJobs: consoleOnly, baseIsAncestorOf,
  }), null);
  assert.equal((await findTestedRun({
    tree: TREE, selected: selection({ e2e: 'true', e2eConsoleOnly: 'true' }), listRuns, listJobs: consoleOnly, baseIsAncestorOf,
  })).id, 1);
});

test('nothing to reuse when no tier is selected, and a malformed tree is refused', async () => {
  const listRuns = async () => { throw new Error('not called'); };
  assert.equal(await findTestedRun({ tree: TREE, selected: selection(), listRuns, listJobs: listRuns, baseIsAncestorOf }), null);
  await assert.rejects(findTestedRun({ tree: 'abc', selected: selection({ lint: 'true' }), listRuns, listJobs: listRuns }), /full tree SHA/);
});

test('a run whose head does not contain the group base is not reused', async () => {
  const asked = [];
  const found = await findTestedRun({
    tree: TREE,
    selected: selection({ lint: 'true' }),
    listRuns: async () => [run(1, TREE)],
    listJobs: async () => passed('Lint'),
    baseIsAncestorOf: async (sha) => { asked.push(sha); return false; },
  });
  assert.equal(found, null);
  assert.deepEqual(asked, ['1'.repeat(40)]);
});

test('every tier job name matches the CI workflow', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/ci.yml'), 'utf8');
  const all = selection(Object.fromEntries(Object.keys(TIER_JOBS).map((tier) => [tier, 'true'])));
  for (const name of requiredJobs(all)) {
    const shard = name.match(/^(.*) \(shard \d of (\d)\)$/);
    if (!shard) {
      assert.match(workflow, new RegExp(`^    name: ${name.replace(/[()]/g, '\\$&')}$`, 'm'), name);
    } else if (shard[1] === 'Web unit tests') {
      assert.ok(workflow.includes('name: Web unit tests (shard ${{ matrix.shard }} of 2)'), name);
    } else {
      assert.ok(workflow.includes(`format('E2E on emulators (shard {0} of ${shard[2]})', matrix.shard)`), name);
    }
  }
  assert.ok(workflow.includes("'Console E2E on emulators'"));
});

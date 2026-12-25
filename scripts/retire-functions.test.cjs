'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { requestedNames, refuseRetirement, retireFunctions } = require('./retire-functions.cjs');

const PROJECT = 'demo-project';
const HEAD = 'a'.repeat(40);
const fn = (id, trigger = { httpsTrigger: {} }, more = {}) => ({
  id, region: 'us-central1', platform: 'gcfv2', codebase: 'default', runServiceId: id.toLowerCase(), ...trigger, ...more,
});

async function retire({ inventory, names = [], local = ['kept'], google = {}, after }) {
  const deleted = [];
  const lines = [];
  const errors = [];
  const code = await retireFunctions({
    projectId: PROJECT,
    names,
    inventory: [fn('kept'), ...inventory],
    localFunctions: local.map((id) => ({ id })),
    codebase: 'default',
    log: { log: (line) => lines.push(line), error: (line) => errors.push(line) },
    verifyCompleteInventory: async () => {
      if (after instanceof Error) throw after;
      return after ?? [fn('kept'), ...inventory.filter(({ id }) => !deleted.includes(`function:${id}`))];
    },
    google: {
      deleteJob: async ({ id, project }) => { assert.equal(project, PROJECT); deleted.push(`job:${id}`); },
      deleteFunction: async ({ id, project }) => { assert.equal(project, PROJECT); deleted.push(`function:${id}`); },
      ...google,
    },
  });
  return { code, deleted, lines, errors };
}

const refuse = (names, { inventory = [fn('old')], env = {}, mainHead = () => HEAD } = {}) => refuseRetirement({
  names, inventory: [fn('kept'), ...inventory], localFunctions: [{ id: 'kept' }], codebase: 'default',
  env: { EVENT_ALLOW_OLDER_SHA: 'false', EVENT_DEPLOY_SHA: HEAD, ...env }, mainHead,
});

test('the names can be split by commas, spaces or lines, and an empty input asks for nothing', () => {
  assert.deepEqual(requestedNames(undefined), []);
  assert.deepEqual(requestedNames(' '), []);
  assert.deepEqual(requestedNames('one, two\nthree  one'), ['one', 'two', 'three']);
});

test('a name that is still in the code is refused, also beside a valid one', () => {
  assert.equal(refuse(['old']), null);
  assert.equal(refuse(['old', 'kept']), 'still in the code: kept');
});

test('an entry that is not a plain function name is refused', () => {
  for (const name of ['old*', 'old(us-central1)', '::error::x', '-old']) {
    assert.equal(refuse(['old', name]), 'every entry must be the exact name of a function');
  }
});

test('only the newest commit on main can delete', () => {
  const newest = 'this commit is not the newest one on main';
  assert.equal(refuse(['old'], { mainHead: () => 'b'.repeat(40) }), newest);
  assert.equal(refuse(['old'], { env: { EVENT_DEPLOY_SHA: '' }, mainHead: () => '' }), newest);
  for (const EVENT_ALLOW_OLDER_SHA of ['true', undefined]) {
    assert.equal(refuse(['old'], { env: { EVENT_ALLOW_OLDER_SHA } }), 'a deploy that allows an older commit deletes nothing');
  }
});

test('a function type with other resources is refused', () => {
  const inventory = [fn('beforeSignIn', { blockingTrigger: {} }), fn('queue', { taskQueueTrigger: {} }), fn('firstGen', undefined, { platform: 'gcfv1' })];
  for (const { id } of inventory) {
    assert.equal(refuse([id], { inventory }), `must be deleted by hand, because of their type: ${id}(us-central1)`);
  }
});

test('nothing is said when every deployed function is in the code', async () => {
  const { code, lines } = await retire({ inventory: [fn('elsewhere', undefined, { codebase: 'other' })] });
  assert.deepEqual([code, lines], [0, []]);
});

test('by default the deploy names each removed function, says who checks its last request, and deletes nothing', async () => {
  const { code, deleted, lines } = await retire({ inventory: [fn('oldHttp')] });
  assert.deepEqual([code, deleted], [0, []]);
  assert.equal(lines[0], '::warning title=Function no longer in the code::oldHttp(us-central1) still runs its old code as the Cloud Run service oldhttp. It was not deleted.');
  assert.match(lines[1], /does not check whether anybody still calls these functions\. An operator reads the last request of each one in the logs first, then runs Deploy with the exact names in retire_functions\.$/);
  assert.equal(lines.length, 2);
});

test('a request deletes exact names only', async () => {
  const { code, deleted, lines } = await retire({ names: ['old', 'typo'], inventory: [fn('old'), fn('old-other'), fn('older')] });
  assert.equal(code, 0);
  assert.deepEqual(deleted, ['function:old']);
  assert.equal(lines.filter((line) => /old-other.*not deleted|older.*not deleted/.test(line)).length, 2);
  assert.ok(lines.some((line) => /typo is not deployed, so there was nothing to delete\.$/.test(line)));
});

test('a scheduled function goes with its job, and the job goes first', async () => {
  const inventory = [fn('nightly', { scheduleTrigger: {} }), fn('onWrite', { eventTrigger: {} })];
  const { code, deleted } = await retire({ names: ['nightly', 'onWrite'], inventory });
  assert.equal(code, 0);
  assert.deepEqual(deleted, ['job:nightly', 'function:nightly', 'function:onWrite']);

  const failJob = (status) => ({ deleteJob: async () => { throw Object.assign(new Error('job'), { status }); } });
  const jobGone = await retire({ names: ['nightly'], inventory, google: failJob(404) });
  assert.deepEqual([jobGone.code, jobGone.deleted], [0, ['function:nightly']]);
  const jobFails = await retire({ names: ['nightly'], inventory, google: failJob(403) });
  assert.deepEqual([jobFails.code, jobFails.deleted], [1, []]);
});

test('a failed deletion stops the later ones and fails the run', async () => {
  const tried = [];
  const { code, errors } = await retire({
    names: ['first', 'second'],
    inventory: [fn('first'), fn('second')],
    google: { deleteFunction: async ({ id }) => { tried.push(id); throw Object.assign(new Error('no'), { status: 500 }); } },
  });
  assert.equal(code, 1);
  assert.deepEqual(tried, ['first']);
  assert.match(errors[0], /the deploy finished, but first\(us-central1\) could not be deleted \(500\)\. Later deletions did not start\./);
});

test('a deletion that cannot be confirmed fails the run', async () => {
  const ghost = await retire({ names: ['ghost'], inventory: [fn('ghost')], after: [fn('kept'), fn('ghost')] });
  assert.equal(ghost.code, 1);
  assert.match(ghost.errors[0], /still deployed after deletion: ghost\(us-central1\)/);
  const unread = await retire({ names: ['ghost'], inventory: [fn('ghost')], after: new Error('no inventory') });
  assert.equal(unread.code, 1);
  assert.match(unread.errors[0], /the inventory could not be read/);
});

test('the real client calls name one exact function and its own job', async (t) => {
  const { Client } = require('firebase-tools/lib/apiv2.js');
  const poller = require('firebase-tools/lib/operation-poller.js');
  const calls = [];
  t.mock.method(Client.prototype, 'delete', async function remove(name) {
    calls.push(`DELETE ${new URL(name.replace(/^\/*/, '/'), this.opts.urlPrefix)}`);
    return { body: { name: 'operations/1' } };
  });
  t.mock.method(poller, 'pollOperation', async ({ operationResourceName }) => { calls.push(`poll ${operationResourceName}`); });
  const code = await retireFunctions({
    projectId: PROJECT,
    names: ['nightly'],
    inventory: [fn('nightly', { scheduleTrigger: {} })],
    localFunctions: [],
    codebase: 'default',
    log: { log() {}, error() {} },
    verifyCompleteInventory: async () => [],
  });
  assert.equal(code, 0);
  assert.deepEqual(calls, [
    'DELETE https://cloudscheduler.googleapis.com/projects/demo-project/locations/us-central1/jobs/firebase-schedule-nightly-us-central1',
    'DELETE https://cloudfunctions.googleapis.com/projects/demo-project/locations/us-central1/functions/nightly',
    'poll operations/1',
  ]);
});

test('the Console warning points to deletion by hand, because its deploy has no input for it', async () => {
  const lines = [];
  const code = await retireFunctions({
    projectId: PROJECT, names: [], inventory: [fn('old', undefined, { codebase: 'console' })], localFunctions: [], codebase: 'console',
    log: { log: (line) => lines.push(line), error() {} }, google: {},
  });
  assert.equal(code, 0);
  assert.match(lines[1], /then deletes it by hand \(runbook §11\.2\)\.$/);
  assert.doesNotMatch(lines.join('\n'), /retire_functions/);
});

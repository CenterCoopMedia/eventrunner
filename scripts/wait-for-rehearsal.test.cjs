'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { main } = require('./wait-for-rehearsal.cjs');

const SHA = 'a'.repeat(40);
const rehearsal = (fields) => ({
  id: 77, path: '.github/workflows/deploy.yml', event: 'workflow_dispatch', head_branch: 'main',
  display_title: 'Deploy rehearsal-nov4', head_sha: SHA, status: 'completed', conclusion: 'success', ...fields,
});

/** Each read of the run gets the next answer; a read past the last one fails the test. */
async function wait(answers, env = {}) {
  const lines = [];
  const waits = [];
  const left = [...answers];
  const code = await main({
    env: {
      GITHUB_REPOSITORY: 'CenterCoopMedia/eventrunner', EVENT_DEPLOY_SHA: SHA, GITHUB_TOKEN: 'test-token',
      EVENT_AFTER_RUN: '77', EVENT_DEPLOY_ENVIRONMENT: 'ncsummit', ...env,
    },
    fetch: async (url, options) => {
      assert.equal(url, 'https://api.github.com/repos/CenterCoopMedia/eventrunner/actions/runs/77');
      assert.equal(options.headers.Authorization, 'Bearer test-token');
      assert.ok(left.length, 'read after the last answer');
      const answer = left.shift();
      return typeof answer === 'number' ? new Response('', { status: answer }) : Response.json(answer);
    },
    sleep: async (ms) => { waits.push(ms); },
    log: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
  });
  assert.deepEqual(left, [], 'every answer was read');
  assert.ok(!lines.join().includes('test-token'));
  return { code, text: lines.join('\n'), waits };
}

test('the client waits for the rehearsal run to end, however long it takes', async () => {
  const running = Array.from({ length: 200 }, () => rehearsal({ status: 'in_progress', conclusion: null }));
  const { code, text, waits } = await wait([rehearsal({ status: 'queued', conclusion: null }), ...running, rehearsal()]);
  assert.equal(code, 0);
  assert.equal(waits.length, 201);
  assert.equal(text.match(/Waiting for the rehearsal deploy/g).length, 1);
});

test('a rehearsal of a requested commit counts as that commit, not as the head of main', async () => {
  const head = 'b'.repeat(40);
  assert.equal((await wait([rehearsal({ display_title: `Deploy rehearsal-nov4 ${SHA}`, head_sha: head })])).code, 0);
  const other = await wait([rehearsal({ display_title: `Deploy rehearsal-nov4 ${head}` })]);
  assert.equal(other.code, 1);
  assert.match(other.text, /the rehearsal deployed b{40}, not this commit/);
});

test('a short GitHub outage does not end the wait', async () => {
  assert.equal((await wait([502, 503, rehearsal()])).code, 0);
});

for (const conclusion of ['failure', 'cancelled', 'timed_out', 'neutral', 'skipped', null]) {
  test(`a rehearsal that ended as ${conclusion} stops the client`, async () => {
    const { code, text } = await wait([rehearsal({ conclusion })]);
    assert.equal(code, 1);
    assert.match(text, /the rehearsal deploy did not succeed/);
  });
}

for (const [name, answer, expected] of [
  ['another commit', rehearsal({ head_sha: 'b'.repeat(40) }), /the rehearsal deployed b{40}, not this commit/],
  ['another client', rehearsal({ display_title: 'Deploy ncsummit' }), /not a deploy of rehearsal-nov4/],
  ['a bootstrap deploy, which skips the smoke job', rehearsal({ display_title: 'Deploy rehearsal-nov4 (bootstrap)' }), /not a deploy of rehearsal-nov4/],
  ['a bootstrap deploy of this commit', rehearsal({ display_title: `Deploy rehearsal-nov4 (bootstrap) ${SHA}` }), /not a deploy of rehearsal-nov4/],
  ['another workflow', rehearsal({ path: '.github/workflows/ci.yml' }), /not a deploy of rehearsal-nov4/],
  ['another branch', rehearsal({ head_branch: 'feature' }), /not a deploy of rehearsal-nov4/],
  ['a run that does not exist', 404, /GitHub answered HTTP 404/],
  ['an unknown status', rehearsal({ status: 'paused' }), /unknown status/],
]) {
  test(`${name} is refused on the first read`, async () => {
    const { code, text } = await wait([answer]);
    assert.equal(code, 1);
    assert.match(text, expected);
  });
}

test('a bad run ID and a rehearsal that waits are refused before any read', async () => {
  for (const env of [{ EVENT_AFTER_RUN: '77/jobs' }, { EVENT_AFTER_RUN: '' }, { EVENT_DEPLOY_ENVIRONMENT: 'rehearsal-nov4' }, { GITHUB_TOKEN: '' }]) {
    assert.equal((await wait([], env)).code, 1);
  }
});

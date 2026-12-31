'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { deployJobs, main } = require('./guard-deploy.cjs');

const RUN = 'a'.repeat(40);
const NEWER = 'b'.repeat(40);
const OLDER = 'c'.repeat(40);
const env = {
  GITHUB_REPOSITORY: 'CenterCoopMedia/eventrunner',
  EVENT_DEPLOY_ENVIRONMENT: 'ncsummit',
  GITHUB_SHA: RUN,
  GITHUB_RUN_ID: '1234',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_STEP_SUMMARY: '/test-summary',
  GITHUB_TOKEN: 'test-token',
};
const at = (seconds) => new Date(1_700_000_000_000 + seconds * 1000).toISOString();
const hosting = (environment = env.EVENT_DEPLOY_ENVIRONMENT) =>
  environment === 'console' ? 'Deploy the console' : `Deploy (${environment}) / Deploy hosting`;
const named = (name, environment = env.EVENT_DEPLOY_ENVIRONMENT) => `Deploy (${environment}) / ${name}`;

// One run of the deploy workflow. Runs with a higher id are newer; each job
// starts one second after the previous one, in the order given.
function run(id, sha, jobs = [{}], { environment, ...fields } = {}) {
  return {
    id, head_sha: sha, status: 'completed', created_at: at(id * 1000), updated_at: at(id * 1000 + 900), ...fields,
    jobs: jobs.map((job, index) => ({
      id: id * 1000 + index, run_id: id, head_sha: sha, name: hosting(environment), status: 'completed',
      conclusion: 'success', started_at: at(id * 1000 + index + 1), steps: [], ...job,
    })),
  };
}

async function guard({ runs = [], records, statuses = {}, ancestry = [], fetchError, status = 200, jsonError, environment, envValues = {}, summaryError, failJobs } = {}) {
  const calls = [];
  const messages = [];
  const git = [];
  const summaries = [];
  const outputs = [];
  const target = environment || env.EVENT_DEPLOY_ENVIRONMENT;
  const code = await main({
    env: { ...env, ...(environment && { EVENT_DEPLOY_ENVIRONMENT: environment }), ...envValues },
    sleep: async () => {},
    fetch: async (url, options) => {
      calls.push(url);
      assert.equal(options.headers.Authorization, 'Bearer test-token');
      assert.equal(options.redirect, 'error');
      if (fetchError) throw new Error('sensitive transport error test-token');
      const api = new URL(url);
      assert.equal(api.origin, 'https://api.github.com');
      const page = Number(api.searchParams.get('page'));
      const slice = (rows) => rows.slice((page - 1) * 100, page * 100);
      const jobs = api.pathname.match(/^\/repos\/CenterCoopMedia\/eventrunner\/actions\/runs\/(\d+)\/jobs$/);
      const deploymentStatus = api.pathname.match(/^\/repos\/CenterCoopMedia\/eventrunner\/deployments\/(\d+)\/statuses$/);
      let body;
      if (api.pathname === '/repos/CenterCoopMedia/eventrunner/deployments') {
        assert.ok(records, 'unexpected deployment record read');
        assert.equal(api.searchParams.get('environment'), target);
        assert.ok(['1', '100'].includes(api.searchParams.get('per_page')));
        body = records;
      } else if (deploymentStatus) {
        assert.equal(api.searchParams.get('per_page'), '1');
        body = statuses[deploymentStatus[1]];
      } else if (jobs) {
        assert.equal(api.searchParams.get('filter'), 'all');
        assert.equal(api.searchParams.get('per_page'), '100');
        const found = runs.find((row) => row.id === Number(jobs[1]));
        body = { total_count: found.jobs.length, jobs: slice(found.jobs) };
      } else {
        const workflow = target === 'console' ? 'deploy-console.yml' : 'deploy.yml';
        assert.equal(api.pathname, `/repos/CenterCoopMedia/eventrunner/actions/workflows/${workflow}/runs`);
        assert.equal(api.searchParams.get('branch'), 'main');
        assert.equal(api.searchParams.get('per_page'), '100');
        body = { workflow_runs: slice(runs).map(({ jobs: _, ...row }) => row) };
      }
      return { ok: status === 200 && !(jobs && failJobs), status: jobs && failJobs ? failJobs : status, json: async () => {
        if (jsonError) throw new Error('sensitive JSON error test-token');
        return body;
      } };
    },
    runGit: (command, args) => {
      assert.equal(command, 'git');
      git.push(args);
      assert.ok(ancestry.length, 'unexpected ancestry call');
      return { status: ancestry.shift() };
    },
    writeSummary: (file, text) => {
      assert.equal(file, env.GITHUB_STEP_SUMMARY);
      if (summaryError) throw new Error('Cannot write run summary');
      summaries.push(text);
    },
    writeOutput: (file, text) => {
      assert.equal(file, '/test-output');
      outputs.push(text);
    },
    log: { log: (message) => messages.push(message), error: (message) => messages.push(message) },
  });
  assert.ok(messages.every((message) => !message.includes('test-token')));
  return { code, calls, messages: messages.join('\n'), git, summaries, outputs };
}

test('a newer live descendant stops the run with target, both SHAs and run ID', async () => {
  const result = await guard({ runs: [run(1, NEWER)], ancestry: [0] });
  assert.equal(result.code, 1);
  assert.match(result.messages, /newer descendant is already live/);
  for (const value of ['environment=ncsummit', `live_sha=${NEWER}`, `run_sha=${RUN}`, 'run_id=1234']) {
    assert.ok(result.messages.includes(value));
  }
  assert.deepEqual(result.git, [['merge-base', '--is-ancestor', RUN, NEWER]]);
});

test('same-SHA redeploy proceeds without ancestry calls', async () => {
  const result = await guard({ runs: [run(1, RUN)] });
  assert.equal(result.code, 0);
  assert.deepEqual(result.git, []);
});

test('an older live ancestor permits a forward deploy', async () => {
  const result = await guard({ runs: [run(1, OLDER)], ancestry: [1, 0] });
  assert.equal(result.code, 0);
  assert.deepEqual(result.git, [
    ['merge-base', '--is-ancestor', RUN, OLDER],
    ['merge-base', '--is-ancestor', OLDER, RUN],
  ]);
});

test('deploy history is ordered by job start time, so a rerun of an older run is newest', async () => {
  const environment = 'fresh-nov11-ae21';
  const deploy = [
    { name: named('Validate deploy-time environment', environment) },
    { name: hosting(environment) },
    { name: named('Detect functions-affecting changes', environment) },
    { name: named('Post-deploy smoke test', environment) },
  ];
  const newer = run(2, NEWER, deploy, { environment });
  const older = run(1, OLDER, deploy, { environment });
  // Attempt 2 of the older run started after the newer run finished.
  const rerun = run(1, OLDER, deploy, { environment, updated_at: at(4000) });
  rerun.jobs = [...older.jobs, ...rerun.jobs.map((job, index) => ({ ...job, id: 9000 + index, started_at: at(3000 + index) }))];

  const forward = await guard({ runs: [newer, older], environment, ancestry: [1, 0] });
  assert.equal(forward.code, 0, forward.messages);
  assert.match(forward.messages, new RegExp(`live_sha=${NEWER}`));

  // An unfinished run is read first, but its earlier jobs wait for the rerun.
  const rolledBack = await guard({ runs: [{ ...newer, status: 'in_progress' }, rerun], environment, ancestry: [1, 0] });
  assert.equal(rolledBack.code, 0, rolledBack.messages);
  assert.match(rolledBack.messages, new RegExp(`live_sha=${OLDER}`));
  assert.deepEqual(rolledBack.git, [
    ['merge-base', '--is-ancestor', RUN, OLDER],
    ['merge-base', '--is-ancestor', OLDER, RUN],
  ]);
});

test('a passing guard outputs the live SHA and every newer attempt for the functions comparison', async () => {
  const runs = [run(2, NEWER, [{ conclusion: 'failure' }]), run(1, OLDER)];
  const result = await guard({ runs, ancestry: [1, 0], envValues: { GITHUB_OUTPUT: '/test-output' } });
  assert.equal(result.code, 0, result.messages);
  assert.deepEqual(result.outputs, [`deployed-shas=${OLDER} ${NEWER}\n`]);
  const first = await guard({ envValues: { GITHUB_OUTPUT: '/test-output' } });
  assert.deepEqual(first.outputs, ['deployed-shas=\n', 'no-production-writes=true\n']);
  // A retry of a partial first deploy has attempts but no complete deploy, so
  // no SHA proves its functions are whole.
  const retry = await guard({ runs: [run(1, RUN, [{ conclusion: 'failure' }])], envValues: { GITHUB_OUTPUT: '/test-output' } });
  assert.equal(retry.code, 0, retry.messages);
  assert.deepEqual(retry.outputs, ['deployed-shas=\n']);
});

test('an environment never deployed permits its first deploy', async () => {
  const result = await guard();
  assert.equal(result.code, 0);
  assert.match(result.messages, /live_sha=none/);
  assert.equal(result.calls.length, 1);
});

test('GitHub API failures fail closed, name the HTTP status and redact response details', async () => {
  for (const [options, message] of [
    [{ status: 403 }, /GitHub API returned HTTP 403 for \/repos\/CenterCoopMedia\/eventrunner\/actions\/workflows\/deploy\.yml\/runs;/],
    [{ runs: [run(1, NEWER)], failJobs: 502 }, /GitHub API returned HTTP 502 for \/repos\/CenterCoopMedia\/eventrunner\/actions\/runs\/1\/jobs;/],
    [{ fetchError: true }, /GitHub API request failed/],
    [{ jsonError: true }, /GitHub API returned invalid JSON/],
  ]) {
    const result = await guard(options);
    assert.equal(result.code, 1);
    assert.match(result.messages, message);
    assert.deepEqual(result.git, []);
  }
});

test('GitHub reads repeat after a 5xx or a rate limit, never after a plain 403 or another 4xx', async () => {
  for (const [first, code, calls, waits] of [
    [{ status: 502 }, 0, 2, [1000]],
    [{ status: 403, headers: new Headers({ 'retry-after': '2' }) }, 0, 2, [2000]],
    [{ status: 403 }, 1, 1, []],
    [{ status: 404 }, 1, 1, []],
  ]) {
    const seen = [];
    const slept = [];
    const result = await main({
      env,
      sleep: async (ms) => { slept.push(ms); },
      fetch: async (url) => {
        seen.push(url);
        return seen.length === 1 ? { ok: false, ...first } : { ok: true, status: 200, json: async () => ({ workflow_runs: [] }) };
      },
      log: { log() {}, error() {} },
    });
    assert.equal(result, code);
    assert.equal(seen.length, calls);
    assert.deepEqual(slept, waits);
  }
});

test('Git ancestry failures and diverged history fail closed', async () => {
  for (const ancestry of [[128], [null], [1, 128], [1, 1]]) {
    const result = await guard({ runs: [run(1, NEWER)], ancestry });
    assert.equal(result.code, 1);
    assert.match(result.messages, /Cannot verify Git ancestry|have diverged/);
  }
});

test('a failed post-deploy check cannot hide successful hosting at a newer SHA', async () => {
  const result = await guard({
    runs: [run(2, NEWER, [{}, { name: named('Post-deploy smoke test'), conclusion: 'failure' }]), run(1, RUN)],
    ancestry: [0],
  });
  assert.equal(result.code, 1);
  assert.ok(result.messages.includes(`deployment_sha=${NEWER}`));
  assert.ok(result.messages.includes(`live_sha=${RUN}`));
});

test('a newer group that failed before deploying does not block the live SHA', async () => {
  const result = await guard({
    runs: [
      run(2, NEWER, [{ name: named('Validate deploy-time environment') }, { name: named('Deploy functions'), conclusion: 'failure' }]),
      run(1, RUN),
    ],
  });
  assert.equal(result.code, 0);
  assert.deepEqual(result.git, []);
});

test('successful functions deploy counts even if its later migration failed', async () => {
  const result = await guard({
    runs: [
      run(2, NEWER, [{ name: named('Deploy functions'), conclusion: 'failure', steps: [{ name: 'Deploy functions', conclusion: 'success' }] }]),
      run(1, RUN),
    ],
    ancestry: [0],
  });
  assert.equal(result.code, 1);
});

test('any successful console deploy step counts as a production write, and none does not', async () => {
  const attempt = (steps) => guard({
    environment: 'console',
    runs: [
      run(2, NEWER, [{ conclusion: 'failure', steps }], { environment: 'console' }),
      run(1, RUN, [{}], { environment: 'console' }),
    ],
    ancestry: [0],
  });
  const rulesOnly = await attempt([
    { name: 'Deploy Firestore rules and indexes', conclusion: 'success' },
    { name: 'Deploy', conclusion: 'failure' },
  ]);
  assert.equal(rulesOnly.code, 1);
  const nothing = await attempt([
    { name: 'Deploy Firestore rules and indexes', conclusion: 'failure' },
  ]);
  assert.equal(nothing.code, 0, nothing.messages);
});

test('a console rollout failure after its Deploy step still protects the deployed SHA', async () => {
  const result = await guard({
    environment: 'console',
    runs: [
      run(2, NEWER, [{ conclusion: 'failure', steps: [{ name: 'Deploy', conclusion: 'success' }] }], { environment: 'console' }),
      run(1, RUN, [{}], { environment: 'console' }),
    ],
    ancestry: [0],
  });
  assert.equal(result.code, 1);
});

test('same SHA with an in-progress redeploy still permits redeployment', async () => {
  const result = await guard({
    runs: [
      run(3, RUN, [{ status: 'in_progress', conclusion: null }], { status: 'in_progress' }),
      run(2, RUN), run(1, OLDER),
    ],
    ancestry: [1, 0],
  });
  assert.equal(result.code, 0);
});

test('console reads its own deploy workflow', async () => {
  const result = await guard({ environment: 'console', runs: [run(1, NEWER, [{}], { environment: 'console' })], ancestry: [0] });
  assert.equal(result.code, 1);
  assert.match(result.messages, /environment=console/);
});

test('jobs of other clients, pre-deploy jobs and skipped jobs are not deploys of this environment', async () => {
  const result = await guard({
    runs: [
      run(3, NEWER, [{ name: hosting('demo') }, { name: named('Guard deploy execution') }, { conclusion: 'skipped' }]),
      run(2, NEWER, [{ name: named('Deploy functions'), status: 'queued', conclusion: null }]),
      run(1, RUN),
    ],
  });
  assert.equal(result.code, 0, result.messages);
  assert.match(result.messages, new RegExp(`live_sha=${RUN}`));
});

test('the guard reads jobs only for the target and runs without a recognized client title', async () => {
  const runs = Array.from({ length: 150 }, (_, i) => run(152 - i, NEWER, [{ name: hosting('demo') }], {
    event: 'workflow_dispatch', display_title: `Deploy demo (bootstrap) [build 123] ${NEWER}`,
  }));
  runs.push(run(2, NEWER, [{ name: hosting('demo') }], { event: 'workflow_dispatch', display_title: 'Deploy' }));
  runs.push(run(1, RUN, [{}], { event: 'workflow_dispatch', display_title: 'Deploy ncsummit' }));
  const result = await guard({ runs });
  assert.equal(result.code, 0, result.messages);
  assert.equal(result.calls.length, 4);
  assert.deepEqual(result.calls.filter((url) => new URL(url).pathname.endsWith('/jobs')).map((url) => new URL(url).pathname.split('/').at(-2)), ['2', '1']);
  assert.ok(result.calls.every((url) => !new URL(url).pathname.includes('/deployments')));
});

test('malformed or mismatched runs and jobs fail closed', async () => {
  for (const runs of [
    [{ ...run(1, NEWER), head_sha: 'invalid' }],
    [{ ...run(1, NEWER), updated_at: 'never' }],
    [run(1, NEWER), run(1, NEWER)],
    [run(1, NEWER, [{ run_id: 999 }])],
    [run(1, NEWER, [{ head_sha: OLDER }])],
    [run(1, NEWER, [{ conclusion: 'unexpected' }])],
    [run(1, NEWER, [{ started_at: null, created_at: 'never' }])],
  ]) {
    assert.equal((await guard({ runs, ancestry: [0] })).code, 1);
  }
  for (const body of [{}, { workflow_runs: {} }, [run(1, NEWER)]]) {
    const code = await main({
      env, fetch: async () => ({ ok: true, status: 200, json: async () => body }), log: { log() {}, error() {} },
    });
    assert.equal(code, 1);
  }
  const { jobs, ...row } = run(1, NEWER);
  const code = await main({
    env, fetch: async (url) => ({
      ok: true, status: 200,
      json: async () => url.includes('/jobs') ? { total_count: 2, jobs } : { workflow_runs: [row] },
    }), log: { log() {}, error() {} },
  });
  assert.equal(code, 1, 'a short jobs page must match total_count');
});

test('jobs span API pages and an exhausted run history fails closed', async () => {
  const jobs = Array.from({ length: 100 }, () => ({ name: named('Post-deploy smoke test') }));
  jobs.unshift({ name: named('Post-deploy smoke test'), conclusion: 'failure' }, {});
  const result = await guard({ runs: [run(1, NEWER, jobs)], ancestry: [0] });
  assert.equal(result.code, 1, 'successful production writes survive a failed job across the page boundary');
  assert.ok(result.messages.includes(`deployment_sha=${NEWER}`));
  assert.equal(result.calls.filter((url) => new URL(url).pathname.endsWith('/jobs')).length, 2);

  const failed = [{ name: named('Deploy functions'), conclusion: 'failure' }];
  const exhausted = await guard({ runs: Array.from({ length: 300 }, (_, i) => run(300 - i, NEWER, failed)), records: [] });
  assert.equal(exhausted.code, 1);
  assert.match(exhausted.messages, /Cannot verify live SHA within the last 300 deploy\.yml runs/);
});

test('retry a first deploy when every environment record points to a job that wrote nothing', async () => {
  const environment = 'new-site';
  const runs = [
    run(300, RUN, [
      { name: named('Pack shared workspace', environment), conclusion: 'failure' },
      {
        name: named('Provision Firestore rules/indexes and Storage rules', environment), conclusion: 'failure',
        steps: [{ name: 'Deploy Firestore rules, Firestore indexes, and Storage rules', conclusion: 'skipped' }],
      },
    ], { environment }),
    ...Array.from({ length: 299 }, (_, index) => run(299 - index, NEWER, [{ name: hosting('other') }], {
      event: 'workflow_dispatch', display_title: 'Deploy other',
    })),
  ];
  const records = [{ id: 1, sha: RUN }];
  const logUrl = `https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/300/job/300001`;
  const statuses = { 1: [{ log_url: logUrl, state: 'failure' }] };
  for (const history of [[], records]) {
    const retry = await guard({ runs, records: history, statuses, environment, envValues: { GITHUB_OUTPUT: '/test-output' } });
    assert.equal(retry.code, 0, retry.messages);
    assert.match(retry.messages, /live_sha=none/);
    assert.deepEqual(retry.git, []);
    assert.deepEqual(retry.outputs, ['deployed-shas=\n', 'no-production-writes=true\n']);
  }
  const unknownRecord = await guard({
    runs, records, environment, statuses: { 1: [{ log_url: logUrl.replace('/300/', '/1/') }] },
  });
  assert.equal(unknownRecord.code, 1);
  assert.match(unknownRecord.messages, /Cannot verify live SHA/);
});

test('a full run window without this environment passes only when it has no deployment record', async () => {
  const runs = Array.from({ length: 300 }, (_, i) => run(300 - i, NEWER, [{ name: hosting('demo') }], {
    event: 'workflow_dispatch', display_title: 'Deploy demo',
  }));
  const first = await guard({ runs, records: [] });
  assert.equal(first.code, 0, first.messages);
  assert.match(first.messages, /live_sha=none/);
  assert.equal(first.calls.length, 4);

  const deployed = await guard({ runs, records: [{ id: 8412278244, creator: { login: 'event-runner-console[bot]' } }] });
  assert.equal(deployed.code, 1);
  assert.match(deployed.messages, /no ncsummit deploy job in the last 300 deploy\.yml runs, but deployment record 8412278244 by event-runner-console\[bot\] exists/);
  for (const records of [{}, [{}, {}]]) assert.equal((await guard({ runs, records })).code, 1);
});

test('a bootstrap and full deploy at the same source match deployment records by dispatch SHA', async () => {
  const environment = env.EVENT_DEPLOY_ENVIRONMENT;
  const runs = [
    run(300, NEWER, [{}], { environment, display_title: `Deploy ${environment} [build 123] ${RUN}` }),
    run(299, RUN, [{ name: named('Deploy functions', environment) }], { environment }),
    ...Array.from({ length: 298 }, (_, i) => run(298 - i, OLDER, [{ name: hosting('demo') }])),
  ];
  const result = await guard({ runs, records: [{ sha: NEWER }, { sha: RUN }], envValues: { GITHUB_OUTPUT: '/test-output' } });
  assert.equal(result.code, 0, result.messages);
  assert.deepEqual(result.outputs, [`deployed-shas=${RUN}\n`]);
});

test('a partial first deploy permits equal and newer SHAs while protecting the rules already written', async () => {
  const environment = 'localnewsday';
  const runs = [
    run(300, RUN, [
      { name: named('Provision Firestore rules/indexes and Storage rules', environment) },
      { name: named('Deploy functions', environment), conclusion: 'failure' },
    ], { environment }),
    ...Array.from({ length: 299 }, (_, i) => run(299 - i, OLDER, [{ name: hosting('demo') }])),
  ];
  const records = [{ sha: RUN }, { sha: RUN }];
  const retry = await guard({ runs, records, environment });
  assert.equal(retry.code, 0, retry.messages);
  assert.match(retry.messages, /live_sha=none/);
  assert.deepEqual(retry.git, []);
  assert.ok(retry.calls.some((url) => url.includes('/deployments?environment=localnewsday&per_page=100')));

  const forward = await guard({ runs, records, environment, envValues: { GITHUB_SHA: NEWER }, ancestry: [1, 0] });
  assert.equal(forward.code, 0, forward.messages);
  const stale = await guard({ runs, records, environment, envValues: { GITHUB_SHA: OLDER }, ancestry: [0] });
  assert.equal(stale.code, 1);
  assert.ok(stale.messages.includes(`deployment_sha=${RUN}`));

  const outsideWindow = await guard({ runs, records: [...records, { sha: NEWER }], environment });
  assert.equal(outsideWindow.code, 1);
  assert.match(outsideWindow.messages, /Cannot verify live SHA/);
  const truncatedRecords = await guard({ runs, records: Array.from({ length: 100 }, () => ({ sha: RUN })), environment });
  assert.equal(truncatedRecords.code, 1);
  assert.match(truncatedRecords.messages, /Cannot verify live SHA/);
});

test('an intentional rollback requires an explicit dispatch option and records its reason', async () => {
  const result = await guard({
    runs: [run(1, NEWER)], ancestry: [0],
    envValues: { EVENT_ALLOW_OLDER_SHA: 'true', EVENT_ROLLBACK_REASON: 'Restore registration during outage' },
  });
  assert.equal(result.code, 0);
  assert.equal(result.summaries.length, 1);
  assert.match(result.summaries[0], /Restore registration during outage/);
  for (const value of [NEWER, RUN, 'run_id=1234', 'environment=ncsummit']) assert.ok(result.summaries[0].includes(value));
});

test('invalid rollback requests and failed summary writes cannot bypass the guard', async () => {
  for (const envValues of [
    { EVENT_ALLOW_OLDER_SHA: 'true' },
    { EVENT_ALLOW_OLDER_SHA: 'true', EVENT_ROLLBACK_REASON: '  ' },
    { EVENT_ALLOW_OLDER_SHA: 'true', EVENT_ROLLBACK_REASON: 'outage', GITHUB_EVENT_NAME: 'push' },
    { EVENT_ALLOW_OLDER_SHA: 'true', EVENT_ROLLBACK_REASON: 'outage', GITHUB_STEP_SUMMARY: '' },
    { EVENT_ALLOW_OLDER_SHA: 'true', EVENT_ROLLBACK_REASON: 'outage\n::notice::injected' },
    { EVENT_ALLOW_OLDER_SHA: 'yes', EVENT_ROLLBACK_REASON: 'outage' },
  ]) {
    const result = await guard({ runs: [run(1, NEWER)], envValues });
    assert.equal(result.code, 1);
    assert.deepEqual(result.summaries, []);
  }
  const result = await guard({
    runs: [run(1, NEWER)], ancestry: [0], summaryError: true,
    envValues: { EVENT_ALLOW_OLDER_SHA: 'true', EVENT_ROLLBACK_REASON: 'outage' },
  });
  assert.equal(result.code, 1);
  const unavailable = await guard({
    status: 503, envValues: { EVENT_ALLOW_OLDER_SHA: 'true', EVENT_ROLLBACK_REASON: 'outage' },
  });
  assert.equal(unavailable.code, 1, 'rollback must still verify deployment state');
});

test('a deploy that may not change the version runs only at the commit of the site', async () => {
  const envValues = { EVENT_SAME_VERSION: 'true' };
  const same = await guard({ runs: [run(1, RUN, [{}])], envValues });
  assert.equal(same.code, 0, same.messages);
  // The same deploy again, after its first try stopped in the middle.
  const again = await guard({ runs: [run(2, RUN, [{ conclusion: 'failure' }]), run(1, RUN, [{}])], envValues });
  assert.equal(again.code, 0, again.messages);
  for (const runs of [[run(1, OLDER, [{}])], []]) {
    const refused = await guard({ runs, records: [], envValues, ancestry: [1, 0] });
    assert.equal(refused.code, 1);
    assert.match(refused.messages, /may not change the version of the site/);
  }
});

test('the console guard checks the requested commit, which must be on main', async () => {
  const requested = { EVENT_DEPLOY_SHA: OLDER };
  const accepted = await guard({ environment: 'console', runs: [], envValues: requested, ancestry: [0] });
  assert.equal(accepted.code, 0, accepted.messages);
  assert.ok(accepted.messages.includes(`run_sha=${OLDER}`));
  assert.deepEqual(accepted.git, [['merge-base', '--is-ancestor', OLDER, RUN]]);
  for (const status of [1, 128]) {
    const refused = await guard({ environment: 'console', runs: [], envValues: requested, ancestry: [status] });
    assert.equal(refused.code, 1);
    assert.match(refused.messages, /The requested commit is not on main/);
    assert.deepEqual(refused.calls, []);
  }
  const short = await guard({ environment: 'console', runs: [], envValues: { EVENT_DEPLOY_SHA: OLDER.slice(0, 12) } });
  assert.equal(short.code, 1);
  assert.match(short.messages, /invalid repository, environment, run SHA or run ID/);
  const older = await guard({ environment: 'console', envValues: requested, ancestry: [0, 0],
    runs: [run(1, RUN, [{ steps: [] }], { environment: 'console' })] });
  assert.equal(older.code, 1);
  assert.match(older.messages, /newer descendant is already live/);
});

test('a console run that deployed a requested commit counts as that commit, not as the head of main', async () => {
  const pinned = run(1, NEWER, [{}], { environment: 'console', display_title: `Deploy console ${OLDER}` });
  const result = await guard({ environment: 'console', runs: [pinned], ancestry: [1, 0] });
  assert.equal(result.code, 0, result.messages);
  assert.ok(result.messages.includes(`live_sha=${OLDER}`));
  assert.deepEqual(result.git, [['merge-base', '--is-ancestor', RUN, OLDER], ['merge-base', '--is-ancestor', OLDER, RUN]]);
});

test('a client guard checks the requested commit and that the deploy steps did not change after it', async () => {
  const requested = { EVENT_DEPLOY_SHA: OLDER };
  const same = [['merge-base', '--is-ancestor', OLDER, RUN], ['diff', '--quiet', OLDER, RUN, '--', '.github/workflows/deploy-client.yml']];
  const accepted = await guard({ runs: [run(1, NEWER, [{}], { display_title: `Deploy ncsummit ${OLDER}` })], envValues: requested, ancestry: [0, 0] });
  assert.equal(accepted.code, 0, accepted.messages);
  assert.ok(accepted.messages.includes(`live_sha=${OLDER} run_sha=${OLDER}`));
  assert.deepEqual(accepted.git, same);
  for (const [status, message] of [[1, /changed on main after the requested commit/], [128, /Cannot compare/]]) {
    const refused = await guard({ runs: [], envValues: { ...requested, EVENT_ALLOW_OLDER_SHA: 'true', EVENT_ROLLBACK_REASON: 'bad release' }, ancestry: [0, status] });
    assert.equal(refused.code, 1);
    assert.match(refused.messages, message);
    assert.deepEqual(refused.calls, []);
  }
});

const workflow = (name) => fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n');

// Each job of a workflow file with its name and environment settings.
function jobsOf(text) {
  return text.slice(text.indexOf('\njobs:\n')).split(/\n {2}(?=[a-z0-9_-]+:\n)/).slice(1).map((body) => {
    const environment = body.match(/\n {4}environment:(?: (.+)|\n {6}name: (.+)(?:\n {6}deployment: (.+))?)/);
    return {
      id: body.slice(0, body.indexOf(':')),
      name: body.match(/\n {4}name: (.+)/)?.[1],
      environment: environment && (environment[1] || environment[2]),
      deployment: environment?.[3] !== 'false',
    };
  });
}

test('the guard reads every job of the deploy workflows that uses the deploy environment', () => {
  const client = jobsOf(workflow('deploy-client.yml')).filter((job) => job.environment === '${{ inputs.client }}');
  const consoleJobs = jobsOf(workflow('deploy-console.yml')).filter((job) => job.environment === 'console');
  const history = new Set([named('Deploy Firestore indexes'), named('Deploy functions')]);
  // The local pack can run before the guard. Its consumers all wait for
  // it to succeed, and the pack itself never writes to the deployment.
  const pack = client.find(({ id }) => id === 'shared');
  assert.equal(pack.deployment, false);
  assert.deepEqual(new Set(client.filter((job) => job !== pack).map((job) => named(job.name))),
    new Set([...deployJobs('ncsummit').jobs.keys()].filter((name) => !history.has(name))));
  assert.deepEqual(new Set(consoleJobs.map((job) => job.name)), new Set(deployJobs('console').jobs.keys()));
  // The never-deployed check reads deployment records, so every production write keeps one.
  for (const job of client.filter((item) => deployJobs('ncsummit').jobs.get(named(item.name)))) assert.ok(job.deployment, job.id);
  for (const job of consoleJobs.filter((item) => deployJobs('console').jobs.get(item.name))) assert.ok(job.deployment, job.id);
});

test('allow the first deploy while its shared artifacts are still being packed', async () => {
  const pack = run(1234, RUN, [{ name: named('Pack shared workspace'), status: 'in_progress', conclusion: null }], { status: 'in_progress' });
  const result = await guard({ runs: [pack], envValues: { GITHUB_OUTPUT: '/test-output' } });
  assert.equal(result.code, 0, result.messages);
  assert.deepEqual(result.outputs, ['deployed-shas=\n', 'no-production-writes=true\n']);
});

test('a successful combined deploy job with only an index write does not advance the live code SHA', async () => {
  const runs = [
    run(2, NEWER, [{
      name: named('Deploy Firestore indexes and functions'),
      steps: [{ name: 'Deploy Firestore indexes', conclusion: 'success' }, { name: 'Deploy functions', conclusion: 'skipped' }],
    }]),
    run(1, RUN),
  ];
  const result = await guard({ runs, ancestry: [1, 0], envValues: { GITHUB_SHA: NEWER, GITHUB_OUTPUT: '/test-output' } });
  assert.equal(result.code, 0, result.messages);
  assert.deepEqual(result.outputs, [`deployed-shas=${RUN} ${NEWER}\n`]);
});

test('jobs outside the deploy workflows that use the console or a client environment create no deployment record', () => {
  const dir = path.join(__dirname, '..', '.github', 'workflows');
  const deployEnvironments = new Set(['console', '${{ inputs.client }}', '${{ matrix.client }}']);
  for (const file of fs.readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    if (['deploy-client.yml', 'deploy-console.yml'].includes(file)) continue;
    for (const job of jobsOf(workflow(file)).filter((item) => deployEnvironments.has(item.environment))) {
      assert.equal(job.deployment, false, `${file} job ${job.id} must set deployment: false (issue 1766)`);
    }
  }
});

test('workflow guards execute before production writes with read-only Actions and deployment access', () => {
  const client = workflow('deploy-client.yml');
  const caller = workflow('deploy.yml');
  const consoleWorkflow = workflow('deploy-console.yml');
  const guardJob = client.slice(client.indexOf('\n  guard:'), client.indexOf('\n  changes:'));
  assert.match(guardJob, /EVENT_DEPLOY_ENVIRONMENT: \$\{\{ inputs\.client \}\}/);
  assert.match(guardJob, /run: node scripts\/guard-deploy\.cjs/);
  assert.match(guardJob, /fetch-depth: 0/);
  for (const name of ['provision', 'functions', 'publisher-image', 'hosting']) {
    const body = client.split(`\n  ${name}:\n`)[1].split(/\n {2}[a-z-]+:\n/)[0];
    assert.match(body, /needs: \[[^\]\n]*guard[^\]\n]*\]/);
  }
  const publisher = client.split('\n  publisher:\n')[1].split(/\n {2}[a-z-]+:\n/)[0];
  assert.match(publisher, /needs: \[publisher-image, functions\]/);
  assert.match(publisher, /needs\.publisher-image\.result == 'success'/);
  assert.match(client, /needs\.guard\.result == 'success'/);
  for (const text of [client, caller, consoleWorkflow]) assert.match(text, /deployments: read/);
  for (const text of [client, caller]) assert.match(text, /\n {2}actions: read\n/);
  const consoleDeploy = consoleWorkflow.slice(consoleWorkflow.indexOf('\n  deploy:'), consoleWorkflow.indexOf('\n  report-check:'));
  assert.match(consoleDeploy, /\n {6}actions: (read|write)\n/);
  for (const text of [client, caller, consoleWorkflow]) {
    assert.match(text, /allow_older_sha:/);
    assert.match(text, /rollback_reason:/);
  }
  for (const text of [client, consoleWorkflow]) {
    assert.match(text, /EVENT_ALLOW_OLDER_SHA: \$\{\{ inputs\.allow_older_sha \}\}/);
    assert.match(text, /EVENT_ROLLBACK_REASON: \$\{\{ inputs\.rollback_reason \}\}/);
  }
  assert.match(caller, /allow_older_sha: \$\{\{ inputs\.allow_older_sha \}\}/);
  assert.match(caller, /same_version: \$\{\{ inputs\.same_version \}\}/);
  assert.match(guardJob, /EVENT_SAME_VERSION: \$\{\{ inputs\.same_version \}\}/);
  assert.doesNotMatch(caller, /\n {2}push:/);
  const guardAt = consoleWorkflow.indexOf('run: node scripts/guard-deploy.cjs');
  assert.ok(guardAt > 0 && guardAt < consoleWorkflow.indexOf('run: npm run prepare:functions'));
  assert.match(consoleWorkflow.slice(0, guardAt), /EVENT_DEPLOY_ENVIRONMENT: console/);
  assert.match(consoleWorkflow.slice(0, guardAt), /fetch-depth: 0/);
  // The guard runs from the head of main. The requested commit builds and is checked after it.
  assert.match(consoleWorkflow, /run-name: \$\{\{ format\('Deploy console\{0\}', inputs\.sha && format\(' \{0\}', inputs\.sha\) \|\| ''\) \}\}/);
  assert.match(consoleWorkflow.slice(0, guardAt), /EVENT_DEPLOY_SHA: \$\{\{ inputs\.sha \}\}/);
  const checkoutAt = consoleWorkflow.indexOf('run: git checkout --detach "$EVENT_DEPLOY_SHA"');
  assert.ok(guardAt < checkoutAt && checkoutAt < consoleWorkflow.indexOf('run: npm run prepare:functions'));
  assert.match(consoleWorkflow, /VITE_BUILD_ID: \$\{\{ inputs\.sha \|\| github\.sha \}\}/);
  assert.match(consoleWorkflow.slice(consoleWorkflow.indexOf('\n  report-check:')), /ref: \$\{\{ inputs\.sha \|\| github\.sha \}\}/);
  assert.doesNotMatch(guardJob + consoleWorkflow, /continue-on-error:/);
});

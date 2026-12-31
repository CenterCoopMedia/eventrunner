'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { CONSOLE_BUILD_PHASES } = require('shared/consoleRequest');
const { canRetryBuild, reconcileBuildRuns, retryBuild } = require('./buildRetry.cjs');
const { buildForClient } = require('./buildState.cjs');
const { getApplicationForReview } = require('./reviewQueue.cjs');
const { NOW, ana, application, deps, ops, seeded } = require('./fakeReview.cjs');
const { fakeMailer } = require('./testData.cjs');

const ben = { uid: 'ben', email: 'ben@example.org' };
const zed = { uid: 'zed', email: 'zed@example.org' };
const buildStepCount = CONSOLE_BUILD_PHASES.flatMap(({ steps }) => steps).length;

const FAILED_RECORD = {
  state: 'failed',
  runUrl: 'https://github.example/run/1',
  testMode: false,
  startedAt: new Date(NOW - 1000),
  updatedAt: new Date(NOW - 500),
  finishedAt: new Date(NOW - 500),
  failedStep: 'web-address',
  error: 'web-address: the certificate is not active',
  steps: [
    { id: 'project', label: 'Project', state: 'done', at: new Date(NOW - 900), detail: 'already right' },
    { id: 'web-address', label: 'Web address', state: 'failed', at: new Date(NOW - 500), detail: 'the certificate is not active' },
  ],
};

const WAITING_RECORD = {
  ...FAILED_RECORD, state: 'waiting', failedStep: null, error: null,
  steps: FAILED_RECORD.steps.map((row) => row.state === 'failed' ? { ...row, state: 'waiting', detail: 'private certificate detail' } : row),
};

function setup({ app = {}, record = null, startBuild, extra = {} } = {}) {
  const db = seeded({
    'applications/a1': application({ status: 'approved', buildStart: { state: 'failed', at: new Date(NOW - 500) }, ...app }),
    ...(record ? { 'console_builds/a1': record } : {}),
    ...extra,
  });
  const started = [];
  return {
    db,
    started,
    deps: { ...deps(db), startBuild: startBuild || (async ({ orgId, appId, attemptId }) => { started.push({ orgId, appId, attemptId }); }) },
  };
}

test('a paused build saves a failed start without dispatch, and can retry after resume', async () => {
  const { db, deps: d, started } = setup({ extra: { 'console_config/settings': { buildsPaused: true } } });
  const { runStartBuild } = require('./buildDispatch.cjs');
  assert.equal(await runStartBuild(d, { orgId: 'o1', appId: 'a1', eventName: 'Test' }), false);
  assert.equal(started.length, 0);
  assert.equal(db.read('applications/a1').buildStart.state, 'failed');
  await db.collection('console_config').doc('settings').set({ buildsPaused: false });
  assert.equal(await runStartBuild(d, { orgId: 'o1', appId: 'a1', eventName: 'Test' }), true);
  assert.equal(started.length, 1);
});

test('an operator can retry a build that did not start', async () => {
  const { db, deps: d, started } = setup();
  const result = await retryBuild(d, { body: { appId: 'a1' }, user: ops });
  assert.deepEqual(result.body, { started: true });
  assert.deepEqual(started, [{ orgId: 'o1', appId: 'a1', attemptId: db.read('applications/a1').buildStart.attemptId }]);
  assert.equal(db.read('applications/a1').buildStart.state, 'started');
  const audit = db.paths('console_audit').map((p) => db.read(p));
  assert.deepEqual(audit.map((a) => [a.action, a.by]), [['build-retried', 'ops']]);
});

test('two simultaneous retry requests claim one new attempt', async () => {
  const { db, deps: d, started } = setup({
    app: { status: 'building', buildStart: { state: 'started', at: new Date(NOW - 1000) } },
    record: FAILED_RECORD,
  });
  const originalTransaction = db.runTransaction.bind(db);
  let previousTransaction = Promise.resolve();
  db.runTransaction = (fn) => {
    const result = previousTransaction.then(() => originalTransaction(fn));
    previousTransaction = result.catch(() => {});
    return result;
  };
  const request = { body: { appId: 'a1' }, user: ops };
  const results = await Promise.all([retryBuild(d, request), retryBuild(d, request)]);
  assert.deepEqual(results.map(({ body }) => body), [{ started: true }, { started: false, stillBuilding: true }]);
  assert.equal(started.length, 1);
  assert.equal(db.read('console_builds/a1').state, 'queued');
});

test('waiting preserves safe progress without failure or silent-run notices', async () => {
  const app = application({ status: 'building', buildStart: { state: 'started', at: new Date(NOW - 1000) } });
  const client = buildForClient(app, WAITING_RECORD, NOW);
  assert.equal(client.failed, false);
  assert.equal(client.waiting, true);
  assert.equal(client.current, 'web-address');
  assert.equal(client.done, 1);
  assert.equal(client.needsReconnect, false);
  assert.ok(!JSON.stringify(client).includes('private certificate detail'));
  assert.ok(!JSON.stringify(client).includes('github.example'));
  const { deps: d } = setup({ app, record: WAITING_RECORD });
  assert.deepEqual(await reconcileBuildRuns(d), { flagged: [], failed: [] });
  assert.ok(!d.mailer.sent.some((mail) => mail.status === 'build-failed'));
});

test('an Owner resumes waiting while an Editor is refused and a duplicate reports progress', async () => {
  const { db, deps: d, started } = setup({
    app: { status: 'building', buildStart: { state: 'started', at: new Date(NOW - 1000) } }, record: WAITING_RECORD,
  });
  await assert.rejects(retryBuild(d, { body: { appId: 'a1' }, user: ben }), { status: 403 });
  assert.equal(started.length, 0);
  await retryBuild(d, { body: { appId: 'a1' }, user: ana });
  assert.equal(started.length, 1);
  assert.equal(db.read('console_builds/a1').state, 'queued');
  assert.deepEqual((await retryBuild(d, { body: { appId: 'a1' }, user: ana })).body, { started: false, stillBuilding: true });
  assert.equal(started.length, 1);
});

test('waiting still requires an eligible request and usable ticket connection', async () => {
  for (const status of ['draft', 'ready', 'declined']) {
    assert.equal(canRetryBuild(application({ status }), WAITING_RECORD, NOW), false);
  }
  const { deps: d, started } = setup({ app: { status: 'building', connections: {} }, record: WAITING_RECORD });
  const client = buildForClient(application({ status: 'building', connections: {} }), WAITING_RECORD, NOW);
  assert.equal(client.failed, false);
  assert.equal(client.needsReconnect, true);
  await assert.rejects(retryBuild(d, { body: { appId: 'a1' }, user: ana }), { status: 409, code: 'connection-needed' });
  assert.equal(started.length, 0);
});

test('a failed dispatch answers started false, and can be retried again', async () => {
  const { db, deps: d } = setup({ record: FAILED_RECORD, startBuild: async () => { throw new Error('down'); } });
  const result = await retryBuild(d, { body: { appId: 'a1' }, user: ops });
  assert.deepEqual(result.body, { started: false, needsHelp: true });
  assert.equal(db.read('applications/a1').buildStart.state, 'failed');
  assert.ok(db.paths('console_audit').map((p) => db.read(p).action).includes('build-start-failed'));
  await retryBuild(d, { body: { appId: 'a1' }, user: ops });
});

test('two overlapping Owner Retry requests dispatch one build', async () => {
  const enteredDispatch = Promise.withResolvers();
  const finishDispatch = Promise.withResolvers();
  const dispatched = [];
  const { db, deps: d } = setup({ record: FAILED_RECORD, startBuild: async (input) => {
    dispatched.push(input);
    enteredDispatch.resolve();
    await finishDispatch.promise;
  } });
  const click = () => retryBuild(d, { body: { appId: 'a1' }, user: ana });
  const first = click();
  await enteredDispatch.promise;
  const second = await click();
  finishDispatch.resolve();
  assert.deepEqual((await first).body, { started: true });
  assert.deepEqual(second.body, { started: false, stillBuilding: true });
  assert.equal(dispatched.length, 1);
  assert.equal(db.read('console_rate_limits/retry-build-ana').count, 1);
});

test('exhausted automatic dispatch retries alert hosting and stop offering Owner Retry', async () => {
  const { db, deps: d } = setup({ record: FAILED_RECORD, extra: { 'console_config/alerts': { agentEmails: ['agent@example.org'] } }, startBuild: async () => {
    throw Object.assign(new Error('GitHub is unavailable'), { transient: true });
  } });
  d.mailer = fakeMailer();
  const click = () => retryBuild(d, { body: { appId: 'a1' }, user: ana });
  const escalation = { started: false, needsHelp: true };
  assert.deepEqual((await click()).body, escalation);
  assert.deepEqual((await click()).body, escalation);
  assert.equal(buildForClient(db.read('applications/a1'), db.read('console_builds/a1'), NOW).needsHelp, true);
  assert.equal(d.mailer.sent.filter((mail) => mail.noticeKind === 'build-failed').length, 1);
});

const provisionRun = (overrides = {}) => ({ id: 123, status: 'completed', conclusion: 'failure', event: 'workflow_dispatch',
  path: '.github/workflows/provision-client.yml', display_title: 'Provision a1 [attempt attempt-1]', head_branch: 'main',
  html_url: 'https://github.com/owner/repo/actions/runs/123', ...overrides });

test('a saved run ends on the first terminal result even while still queued', async () => {
  const at = new Date(NOW);
  const { db, deps: d } = setup({
    app: { buildStart: { state: 'started', attemptId: 'attempt-1', runId: '123', at } },
    record: { state: 'queued', runUrl: 'https://github.com/owner/repo/actions/runs/99', attemptId: 'old' },
  });
  d.mailer = fakeMailer();
  const report = (overrides) => reconcileBuildRuns({ ...d, provisionRuns: { repository: 'owner/repo', get: async (id) => {
    assert.equal(id, '123');
    return provisionRun(overrides);
  } } });
  assert.deepEqual(await report({ status: 'queued', conclusion: null }), { flagged: [], failed: [] });
  assert.deepEqual((await retryBuild(d, { body: { appId: 'a1' }, user: ana })).body, { started: false, stillBuilding: true });
  assert.deepEqual(await report(), { flagged: ['a1'], failed: [] });
  assert.deepEqual(await report(), { flagged: [], failed: [] });
  assert.equal(d.mailer.sent.filter((mail) => mail.problem?.includes('recorded failure')).length, 2);
  assert.equal(db.read('applications/a1').status, 'approved');
  assert.deepEqual((await retryBuild(d, { body: { appId: 'a1' }, user: ana })).body, { started: true });
});

test('an unanswered start looks once and resends the same attempt and dispatch inputs', async () => {
  const attemptId = 'attempt-1';
  const started = [];
  const { db, deps: d } = setup({
    app: { buildStart: { state: 'pending', at: new Date(NOW), attemptId, testMode: true } },
    startBuild: async (input) => { started.push(input); return null; },
  });
  const reconcile = (runs) => reconcileBuildRuns({ ...d, provisionRuns: { async findProvisionRuns(title, since) {
    assert.equal(title, 'Provision a1 [attempt attempt-1]');
    assert.equal(since, new Date(NOW).toISOString());
    return runs;
  } } });
  assert.deepEqual((await reconcile([])).flagged, []);
  assert.equal(db.read('applications/a1').buildStart.state, 'unresolved');
  assert.deepEqual((await retryBuild(d, { body: { appId: 'a1' }, user: ops })).body, { started: false, stillBuilding: true });
  assert.deepEqual(started, [{ orgId: 'o1', appId: 'a1', attemptId, testMode: true }]);
  assert.deepEqual(await reconcile([provisionRun({ id: 124 }), provisionRun({ status: 'queued', conclusion: null })]), { flagged: [], failed: [] });
  assert.deepEqual(db.read('applications/a1').buildStart, { state: 'started', at: new Date(NOW), attemptId, runId: '123', testMode: true });
  assert.equal(started.length, 1);
});

test('a late GitHub result cannot finish a newer attempt', async () => {
  const at = new Date(NOW);
  const { db, deps: d } = setup({ app: { buildStart: { state: 'started', at, attemptId: 'attempt-1', runId: '123' } } });
  const newer = { state: 'started', attemptId: 'attempt-2', at, runId: '456' };
  const result = await reconcileBuildRuns({ ...d, provisionRuns: { async get(id) {
    assert.equal(id, '123');
    await db.doc('applications/a1').update({ buildStart: newer });
    return provisionRun();
  } } });
  assert.deepEqual(result, { flagged: [], failed: [] });
  assert.deepEqual(db.read('applications/a1').buildStart, newer);
  assert.deepEqual(db.paths('console_audit/'), []);
});

test('a failed start saved by the old dispatcher recovers the original attempt', async () => {
  const at = new Date(NOW);
  const { db, deps: d } = setup({
    app: { buildStart: { state: 'failed', attemptId: 'attempt-1', at, needsHelp: true } },
    startBuild: async ({ attemptId }) => {
      assert.equal(attemptId, 'attempt-1');
      return '123';
    },
  });
  const result = await reconcileBuildRuns({ ...d, provisionRuns: { findProvisionRuns: async () => [] } });
  assert.deepEqual(result, { flagged: [], failed: [] });
  assert.deepEqual(db.read('applications/a1').buildStart, { state: 'started', at, attemptId: 'attempt-1', runId: '123' });
});

test('a definitive resend refusal records the failure and permits a new retry', async () => {
  const at = new Date(NOW);
  const { db, deps: d } = setup({
    app: { buildStart: { state: 'unresolved', attemptId: 'attempt-1', at } },
    startBuild: async () => { throw new Error('github dispatch: HTTP 403'); },
  });
  d.mailer = fakeMailer();
  const result = await reconcileBuildRuns({ ...d, provisionRuns: { findProvisionRuns: async () => [] } });
  assert.deepEqual(result, { flagged: [], failed: [] });
  const app = db.read('applications/a1');
  assert.equal(app.buildStart.state, 'failed');
  assert.equal(canRetryBuild(app, null), true);
  assert.ok(d.mailer.sent.some((mail) => mail.noticeKind === 'build-failed'));
});

for (const [name, setting] of [
  ['a build that was never started', { app: { buildStart: null } }],
  ['a site that is ready', { app: { status: 'ready' }, record: FAILED_RECORD }],
  ['a declined request', { app: { status: 'declined' } }],
]) {
  test(`${name} cannot be retried`, async () => {
    const { deps: d, started } = setup(setting);
    await assert.rejects(retryBuild(d, { body: { appId: 'a1' }, user: ops }), { status: 409, code: 'not-retryable' });
    assert.equal(started.length, 0);
  });
}

test('an Editor cannot retry, a stranger and a missing request read as missing', async () => {
  const { deps: d, started } = setup();
  await assert.rejects(retryBuild(d, { body: { appId: 'a1' }, user: ben }), { status: 403 });
  await assert.rejects(retryBuild(d, { body: { appId: 'a1' }, user: zed }), { status: 404 });
  await assert.rejects(retryBuild(d, { body: { appId: 'gone' }, user: ops }), { status: 404 });
  assert.equal(started.length, 0);
});

test('an Owner can retry a failed build, and the gate is the same as the operator\'s', async () => {
  const { db, deps: d, started } = setup({ app: { status: 'building' }, record: FAILED_RECORD });
  assert.deepEqual((await retryBuild(d, { body: { appId: 'a1' }, user: ana })).body, { started: true });
  assert.equal(started.length, 1);
  assert.equal(db.read('console_builds/a1').state, 'queued');
  assert.deepEqual(db.paths('console_audit').map((p) => db.read(p)).map((a) => [a.action, a.by]), [['build-retried', 'ana']]);

  assert.deepEqual((await retryBuild(d, { body: { appId: 'a1' }, user: ana })).body, { started: false, stillBuilding: true });
  assert.equal(started.length, 1, 'a second click starts nothing');
  assert.equal(db.read('console_rate_limits/retry-build-ana').count, 1, 'a refused retry uses no slot');

  for (const status of ['draft', 'ready', 'launched', 'declined']) {
    const other = setup({ app: { status }, record: FAILED_RECORD });
    await assert.rejects(retryBuild(other.deps, { body: { appId: 'a1' }, user: ana }), { status: 409, code: 'not-retryable' }, status);
    assert.equal(other.started.length, 0);
  }
});

test('an Owner has a daily limit on retries, and an operator does not', async () => {
  const limit = { 'console_rate_limits/retry-build-ana': { count: 5, windowStart: new Date(NOW - 1000) } };
  const owner = setup({ extra: limit });
  await assert.rejects(retryBuild(owner.deps, { body: { appId: 'a1' }, user: ana }), { status: 429, code: 'rate-limited' });
  assert.equal(owner.started.length, 0);
  const operator = setup({ extra: { 'console_rate_limits/retry-build-ops': limit['console_rate_limits/retry-build-ana'] } });
  assert.deepEqual((await retryBuild(operator.deps, { body: { appId: 'a1' }, user: ops })).body, { started: true });
});

test('a retry on a connection that can only fail again asks to reconnect first', async () => {
  const cases = [
    {},
    { stripe: { connected: true, displayName: 'NC Local', livemode: false } },
    { stripe: { connected: false, change: { id: 'c1', until: new Date(NOW + 60000) } } },
  ];
  for (const connections of cases) {
    const { db, deps: d, started } = setup({ app: { connections }, record: FAILED_RECORD });
    assert.deepEqual(buildForClient(db.read('applications/a1'), FAILED_RECORD, NOW),
      { failed: true, needsReconnect: true, needsHelp: true });
    await assert.rejects(retryBuild(d, { body: { appId: 'a1' }, user: ana }), { status: 409, code: 'connection-needed', message: /(Connect|test mode|Choose).* Then retry the build\.$/ });
    await assert.rejects(retryBuild(d, { body: { appId: 'a1' }, user: ops }), { status: 409, code: 'connection-needed' });
    assert.equal(started.length, 0);
    assert.equal(db.read('console_builds/a1').state, 'failed');
    await db.doc('applications/a1').update({ connections: application().connections });
    assert.deepEqual((await retryBuild(d, { body: { appId: 'a1' }, user: ops })).body, { started: true });
  }
});

test('the workflow claim identifies the running build and a missing GitHub result leaves it running', async () => {
  const at = new Date(NOW);
  const { db, deps: d } = setup({
    app: { status: 'building', buildStart: { state: 'started', at, attemptId: 'attempt-1' } },
    record: { state: 'running', attemptId: 'attempt-1', runUrl: provisionRun().html_url, startedAt: at },
  });
  const report = (get) => reconcileBuildRuns({ ...d, provisionRuns: { repository: 'owner/repo', get } });
  assert.deepEqual(await report(async () => { throw new Error('HTTP 404'); }), { flagged: [], failed: ['a1'] });
  assert.equal(db.read('console_builds/a1').state, 'running');
  assert.deepEqual(await report(async (id) => {
    assert.equal(id, '123');
    return provisionRun({ conclusion: 'success' });
  }), { flagged: ['a1'], failed: [] });
  assert.equal(db.read('console_builds/a1').state, 'failed');
  assert.equal(db.read('applications/a1').status, 'building');
});

test('a client hears only that the build failed and whether the ticket account is why', () => {
  const failed = { status: 'building', buildStart: { state: 'started', at: new Date(NOW) } };
  assert.deepEqual(buildForClient(failed, { state: 'failed', failedStep: 'tickets', needsReconnect: true, error: 'x' }, NOW), { failed: true, needsReconnect: true });
  assert.deepEqual(buildForClient(failed, { state: 'failed', failedStep: 'domain' }, NOW), { failed: true, needsReconnect: false, needsHelp: true });
  const failedAt = new Date(NOW - 60_000);
  const withStripe = (connectedAt) => ({ ...failed, frozen: { tickets: { choice: 'stripe' } }, connections: { stripe: { connected: true, livemode: true, connectedAt } } });
  const ticketsRun = { state: 'failed', failedStep: 'tickets', needsReconnect: true, finishedAt: failedAt };
  assert.deepEqual(buildForClient(withStripe(new Date(NOW - 120_000)), ticketsRun, NOW), { failed: true, needsReconnect: true }, 'the account the run could not use is still the one connected');
  assert.deepEqual(buildForClient(withStripe(new Date(NOW)), ticketsRun, NOW), { failed: true, needsReconnect: true, reconnected: true },
    'an account connected after the failure is a new one, and reconnecting (and the Eventbrite event choice) stays open until the retry');
  assert.deepEqual(buildForClient({ ...failed, buildStart: { state: 'failed', at: new Date(NOW) } }, { ...ticketsRun, state: 'queued' }, NOW), { failed: true, needsReconnect: true }, 'a retry whose dispatch failed keeps the way to reconnect');
  const failedDispatch = { ...withStripe(new Date(NOW)), buildStart: { state: 'failed', at: new Date(NOW), needsHelp: true } };
  assert.deepEqual(buildForClient(failedDispatch, { ...ticketsRun, state: 'queued' }, NOW),
    { failed: true, needsReconnect: false, needsHelp: true }, 'a failed dispatch after reconnection belongs to the hosting team');
  assert.deepEqual(buildForClient(failed, { state: 'running', failedStep: 'tickets' }, NOW), { failed: false, needsReconnect: false,
    current: null, done: 0, total: buildStepCount, step: 0, phrase: 'Starting the build', startedAt: null, delayed: false });
  assert.deepEqual(buildForClient(failed, { state: 'running', steps: [{ id: 'email', detail: 'secret', state: 'done' }, { id: 'tickets', detail: null, state: 'running' }] }, NOW), {
    failed: false, needsReconnect: false, current: 'tickets', done: 1, total: buildStepCount, step: 7,
    phrase: 'Setting up email and tickets', startedAt: null, delayed: false,
  });
  assert.deepEqual(buildForClient({ status: 'approved', buildStart: { state: 'failed', at: new Date(NOW) } }, null, NOW), { failed: true, needsReconnect: false, needsHelp: true });
  const rehearsed = {
    status: 'approved',
    buildStart: { state: 'failed', at: new Date(NOW) },
    frozen: { tickets: { choice: 'stripe' } },
    connections: { stripe: { connected: true, livemode: false } },
  };
  assert.deepEqual(buildForClient(rehearsed, null, NOW), { failed: true, needsReconnect: true, needsHelp: true },
    'the Owner can fix an account that blocks retry while the hosting team handles the dispatch failure');
  assert.equal(buildForClient(rehearsed, null, NOW, { testMode: true }).needsReconnect, false);
});

test('client progress counts known completed steps once and distinguishes a delay from failure', () => {
  const app = { status: 'building', buildStart: { state: 'started', at: new Date(NOW) } };
  const startedAt = new Date(NOW - 2 * 60 * 60_000);
  const build = { state: 'running', startedAt, steps: [
    { id: 'project', state: 'done' }, { id: 'project', state: 'done' },
    { id: 'operator-private-step', state: 'done', detail: 'operator-only detail' },
    { id: 'web-address', state: 'running', at: new Date(NOW - 60 * 60_000 - 1) },
  ] };
  const progress = buildForClient(app, build, NOW);
  assert.equal(progress.done, 1);
  assert.equal(progress.total, buildStepCount);
  assert.equal(progress.step, 3);
  assert.equal(progress.elapsedMinutes, 120);
  assert.equal(progress.delayed, true);
  assert.equal(progress.failed, false, 'display delay does not change the retry/failure threshold');
  assert.ok(!JSON.stringify(progress).includes('operator-'));
  build.steps.at(-1).state = 'done';
  assert.equal(buildForClient(app, build, NOW).delayed, true, 'moving to another stage keeps the original start time');
  build.steps.push({ id: 'operator-private-step', state: 'running' });
  assert.equal(buildForClient(app, build, NOW).current, null);
});

test('a queued retry has no completed work from the old run and a new safe observation time', () => {
  const at = new Date(NOW);
  const progress = buildForClient({ status: 'building', buildStart: { state: 'pending', at } }, {
    state: 'queued', startedAt: new Date(NOW - 60_000), steps: [{ id: 'project', state: 'done' }],
  }, NOW);
  assert.deepEqual(progress, { failed: false, needsReconnect: false, current: null, done: 0, total: buildStepCount, step: 0,
    phrase: 'Starting the build', startedAt: at.toISOString(), elapsedMinutes: 0, delayed: false });
});

test('the review page gets the record and whether it can be retried', async () => {
  const { deps: d } = setup({ app: { status: 'building' }, record: FAILED_RECORD });
  const { body } = await getApplicationForReview(d, { body: { appId: 'a1' }, user: ops });
  assert.equal(body.canRetryBuild, true);
  assert.equal(body.build.failedStep, 'web-address');
  assert.equal(body.build.steps[0].at, new Date(NOW - 900).toISOString());
  const none = setup({ app: { buildStart: null } });
  const empty = await getApplicationForReview(none.deps, { body: { appId: 'a1' }, user: ops });
  assert.equal(empty.body.canRetryBuild, false);
  assert.equal(empty.body.build, null);
});

test('a live run wins over a failed start flag', () => {
  const app = { status: 'approved', buildStart: { state: 'failed', at: new Date(NOW - 1000) } };
  assert.equal(canRetryBuild(app, { state: 'running', startedAt: new Date(NOW - 1000) }, NOW), false);
  assert.equal(canRetryBuild(app, { state: 'running', startedAt: new Date(NOW - 7 * 60 * 60 * 1000) }), false);
});

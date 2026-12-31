'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { FirebaseError } = require('firebase-tools/lib/error.js');
const firebaseLogger = require('firebase-tools/lib/logger.js').logger;

const { getEndpointFilters } = require('firebase-tools/lib/deploy/functions/functionsDeployHelper.js');
const { promptForFailurePolicies } = require('firebase-tools/lib/deploy/functions/prompts.js');
const { createDeploymentPlan } = require('firebase-tools/lib/deploy/functions/release/planner.js');
const { endpointFromFunction } = require('firebase-tools/lib/gcp/cloudfunctionsv2.js');
const { endpointFromFunction: v1EndpointFromFunction } = require('firebase-tools/lib/gcp/cloudfunctions.js');

const {
  main,
  readCompleteInventory,
  discoverLocalFunctions,
  planNewRetryFunctions,
  createDeployRunner,
  readCpuLimit,
} = require('./deploy-functions.cjs');
const { WRITE_INTERVAL_MS } = require('./lib/google-fetch.cjs');
const { groupPrefix } = require('../functions/src/core/httpLayout.json');
const { SHARED_PREPARED_ENV } = require('./prepare-functions.cjs');

const PROJECT = 'demo-project';
const REGION = 'us-central1';
const EVENT_TYPE = 'google.cloud.firestore.document.v1.written';
const eventTrigger = (retry) => ({ eventType: EVENT_TYPE, retry });
// A CPU limit under what any deploy needs, so it goes 10 functions at a time.
const LOW_LIMIT = async () => 1;
const quiet = { log() {}, error() {} };
const FULL_DEPLOY = ['deploy', '--only', 'functions', '--project', PROJECT, '--non-interactive'];
const SCOPED_DEPLOY = (...ids) => ['deploy', '--only', ids.map((id) => `functions:${id}`).join(','), '--project', PROJECT, '--non-interactive'];
// Recovery waits stop before their sum passes the 30-minute deadline: 17 waits of 105 seconds.
const QUOTA_WAITS_TO_DEADLINE = Math.floor((30 * 60_000) / 105_000);

const deployed = (id, region = REGION) => ({ id, region, platform: 'gcfv2', codebase: 'default' });
const deployedRetry = (id, retry = true) => ({ ...deployed(id), eventTrigger: eventTrigger(retry) });
const local = (id, retry, regions = [REGION]) => ({
  id, retry, regions, platform: 'gcfv2', eventTrigger: retry ? eventTrigger(true) : null,
});
// An ordinary deploy of one function that is already deployed.
const ONE_FUNCTION = {
  bootstrap: false, completeInventory: [deployed('existingHttp')], localFunctions: [local('existingHttp', false)],
};

test('the paced CLI entrypoint loads the locked Firebase CLI', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'firebase-functions-cli.cjs'), '--version'], {
    encoding: 'utf8', timeout: 10_000, env: { ...process.env, CI: 'true' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), require('firebase-tools/package.json').version);
});

test('CLI children reuse one shared package and cannot reset the quota window between phases', async () => {
  let clock = 0;
  const starts = [];
  const waits = [];
  let preparations = 0;
  const statuses = [0, 0, 1, 0, 0];
  const run = createDeployRunner({
    prepare: () => { preparations += 1; },
    now: () => clock,
    wait: async (milliseconds) => { waits.push(milliseconds); clock += milliseconds; },
    spawn: (executable, argv, options) => {
      assert.equal(executable, process.execPath);
      assert.equal(argv[0], path.join(__dirname, 'firebase-functions-cli.cjs'));
      assert.deepEqual(argv.slice(1), FULL_DEPLOY);
      assert.equal(options.stdio, 'inherit');
      assert.equal(options.env[SHARED_PREPARED_ENV], '1');
      starts.push(clock);
      clock += 2000;
      return { status: statuses[starts.length - 1] };
    },
  });
  assert.equal((await run(FULL_DEPLOY, { stdio: 'inherit' })).status, 0);
  // After a successful child, one write interval keeps its last write and the
  // next child's first write as far apart as the writes inside one child.
  assert.equal((await run(FULL_DEPLOY, { stdio: 'inherit' })).status, 0);
  // A failed child may have stopped on a quota refusal: its window expires first.
  assert.equal((await run(FULL_DEPLOY, { stdio: 'inherit' })).status, 1);
  await run(FULL_DEPLOY, { stdio: 'inherit' });
  clock += 1850; // an existing initial-group or recovery wait already covers the gap
  await run(FULL_DEPLOY, { stdio: 'inherit' });
  assert.deepEqual(waits, [1850, 1850, 105_000]);
  assert.deepEqual(starts, [0, 3850, 7700, 114_700, 118_550]);
  assert.equal(preparations, 1);
});

async function runDeploy({
  bootstrap,
  completeInventory = [],
  localFunctions = [],
  envValues = {},
  discover,
  selectScope,
  readConfig,
  readLimit = LOW_LIMIT,
  status = () => 0,
  debugLog = () => undefined,
  inventoryReads,
  // The inventory read after a deploy. By default every local function is
  // there, as after a deploy that did all its work.
  deployedInventory = localFunctions.flatMap((fn) => (fn.regions || []).map((region) => (
    fn.retry ? { ...deployedRetry(fn.id), region } : deployed(fn.id, region)
  ))),
}) {
  const calls = [];
  const messages = [];
  const errors = [];
  const waits = [];
  const outputs = [];
  const discoveredAfter = [];
  let inventoryRead = 0;
  let clock = 0;
  const code = await main({
    env: {
      EVENT_FIREBASE_PROJECT_ID: PROJECT,
      EVENT_BOOTSTRAP: String(bootstrap),
      ...envValues,
    },
    writeOutput: (_file, output) => outputs.push(output),
    log: { log: (message) => messages.push(message), error: (message) => errors.push(message) },
    verifyCompleteInventory: async () => {
      if (inventoryReads) {
        const value = inventoryReads[inventoryRead];
        inventoryRead += 1;
        if (value instanceof Error) throw value;
        return value;
      }
      if (calls.length === 0) return completeInventory;
      if (deployedInventory instanceof Error) throw deployedInventory;
      return deployedInventory;
    },
    discoverFunctions: discover || (async () => {
      discoveredAfter.push(calls.length);
      return localFunctions;
    }),
    run(args, options) {
      calls.push({ args, options });
      const result = { status: status(args, calls.length) };
      return result.status === 0 ? result : { ...result, debugLog: debugLog(args, calls.length) };
    },
    readLimit,
    wait: async (milliseconds) => { waits.push(milliseconds); clock += milliseconds; },
    now: () => clock,
    ...(readConfig ? { readConfig } : {}),
    ...(selectScope ? { selectScope } : {}),
  });
  return { calls, code, messages, errors, waits, outputs, discoveredAfter, inventoryRead };
}

// Every forced deploy uses isolated selectors; broad force could approve deletions and migrations.
function assertNoBareForce(calls) {
  for (const { args } of calls) {
    if (!args.includes('--force')) continue;
    const only = args[args.indexOf('--only') + 1];
    assert.notEqual(only, 'functions', `bare --only functions with --force: ${args.join(' ')}`);
    for (const selector of only.split(',')) assert.match(selector, /^functions:(?:[a-z0-9_-]+:)?[A-Za-z0-9_-]+$/);
  }
}

test('legacy data steps can skip only for an initial deploy with clean history and an empty inventory', async () => {
  const envValues = { GITHUB_OUTPUT: '/test-output', EVENT_NO_PRODUCTION_WRITES: 'true' };
  const localFunctions = [local('existingHttp', false)];
  const result = await runDeploy({ bootstrap: true, localFunctions, envValues });
  assert.equal(result.code, 0);
  assert.deepEqual(result.outputs, ['first-deploy=true\n']);

  const existing = await runDeploy({ bootstrap: true, localFunctions, envValues, completeInventory: [deployed('existingHttp')] });
  assert.equal(existing.code, 0);
  assert.deepEqual(existing.outputs, []);

  const history = await runDeploy({ bootstrap: true, localFunctions, envValues: { GITHUB_OUTPUT: '/test-output' } });
  assert.equal(history.code, 0);
  assert.deepEqual(history.outputs, []);
});

test('ordinary deploys with no new retry functions use one plain full deploy', async () => {
  const { calls, code } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false)],
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map((call) => call.args), [SCOPED_DEPLOY('existingHttp')]);
});

test('a new retry function on an existing deployment gets one targeted forced deploy, then a plain full deploy', async () => {
  const { calls, code, messages } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp'), deployedRetry('onTicketWritten')],
    localFunctions: [
      local('existingHttp', false),
      local('onTicketWritten', true),
      local('onTicketOrderConfirmation', true),
    ],
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map((call) => call.args), [
    [
      'deploy', '--only', 'functions:onTicketOrderConfirmation',
      '--project', PROJECT, '--non-interactive', '--force',
    ],
    SCOPED_DEPLOY('existingHttp', 'onTicketWritten'),
  ]);
  assertNoBareForce(calls);
  assert.ok(messages.some((message) => /onTicketOrderConfirmation\(us-central1\)/.test(message)));
});

test('several new retry functions share one targeted forced deploy', async () => {
  const { calls, code } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false), local('newRetryB', true), local('newRetryA', true)],
  });
  assert.equal(code, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].args[2], 'functions:newRetryA,functions:newRetryB');
  assert.deepEqual(calls[1].args, SCOPED_DEPLOY('existingHttp'));
  assertNoBareForce(calls);
});

test('an existing retry function deploys without force', async () => {
  const { calls, code } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployedRetry('onTicketWritten')],
    localFunctions: [local('onTicketWritten', true)],
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map((call) => call.args), [SCOPED_DEPLOY('onTicketWritten')]);
});

// Failed deploy 40971642963: the GCFv2 API reports retryPolicy, while the
// pinned Firebase adapter gives the inventory a boolean eventTrigger.retry.
const syncUserPublicApi = {
  name: `projects/${PROJECT}/locations/${REGION}/functions/syncUserPublic`,
  environment: 'GEN_2', state: 'ACTIVE',
  buildConfig: { runtime: 'nodejs22', entryPoint: 'syncUserPublic' },
  serviceConfig: { serviceAccountEmail: '123456789-compute@developer.gserviceaccount.com' },
  labels: { 'deployment-tool': 'cli-firebase' },
  eventTrigger: {
    eventType: EVENT_TYPE, retryPolicy: 'RETRY_POLICY_DO_NOT_RETRY', triggerRegion: 'nam5',
    serviceAccountEmail: '123456789-compute@developer.gserviceaccount.com',
    eventFilters: [
      { attribute: 'database', value: '(default)' },
      { attribute: 'namespace', value: '(default)' },
      { attribute: 'document', value: 'users/{uid}', operator: 'match-path-pattern' },
    ],
  },
};
const syncUserPublicSource = () => ({
  ...local('syncUserPublic', true),
  eventTrigger: {
    eventType: EVENT_TYPE, retry: true,
    eventFilters: { database: '(default)', namespace: '(default)' },
    eventFilterPathPatterns: { document: 'users/{uid}' },
  },
});

test('the post-deploy inventory records pinned v1 and v2 runtime and secret-name metadata only', async () => {
  const account = '123456789-compute@developer.gserviceaccount.com';
  const apiAuth = (id, secretEnvironmentVariables) => ({
    name: `projects/${PROJECT}/locations/${REGION}/functions/${id}`,
    runtime: 'nodejs22', entryPoint: id, serviceAccountEmail: account,
    eventTrigger: { eventType: `providers/firebase.auth/eventTypes/user.${id === 'onUserDeleted' ? 'delete' : 'create'}`, resource: `projects/${PROJECT}` },
    environmentVariables: { PRIVATE_VALUE: 'private-environment-sentinel' },
    secretEnvironmentVariables,
    sourceUploadUrl: 'https://example.test/private-upload',
  });
  const created = v1EndpointFromFunction(apiAuth('onUserCreated', [{
    key: 'EMAIL_PROVIDER_API_KEY', secret: 'EMAIL_PROVIDER_API_KEY', projectId: PROJECT, version: '7',
    value: 'private-secret-sentinel',
  }]));
  const deleted = v1EndpointFromFunction(apiAuth('onUserDeleted', []));
  const v2 = endpointFromFunction(syncUserPublicApi);
  const after = [created, deleted, v2];
  const before = after.map((fn) => ({ ...fn, serviceAccount: `${PROJECT}@appspot.gserviceaccount.com` }));
  const { code, messages } = await runDeploy({
    bootstrap: false, completeInventory: before,
    localFunctions: after.map((fn) => local(fn.id, false)), deployedInventory: after,
  });
  assert.equal(code, 0);
  const prefix = 'deploy-functions: inventory ';
  const records = messages.filter((line) => line.startsWith(prefix)).map((line) => JSON.parse(line.slice(prefix.length)));
  assert.deepEqual(records, [
    { id: 'onUserCreated', region: REGION, platform: 'gcfv1', serviceAccountEmail: account,
      secretEnvironmentVariables: [{ key: 'EMAIL_PROVIDER_API_KEY', secret: 'EMAIL_PROVIDER_API_KEY' }] },
    { id: 'onUserDeleted', region: REGION, platform: 'gcfv1', serviceAccountEmail: account, secretEnvironmentVariables: [] },
    { id: 'syncUserPublic', region: REGION, platform: 'gcfv2', serviceAccountEmail: account, secretEnvironmentVariables: [] },
  ]);
  assert.doesNotMatch(JSON.stringify(messages), /private-|example\.test|appspot|projectId|"version"/);
});

test('inventory metadata omits malformed runtime and secret fields without logging their contents', async () => {
  const endpoint = {
    ...deployed('existingHttp'), serviceAccount: 'https://example.test/?token=private-sentinel',
    secretEnvironmentVariables: [
      { key: 'TOKEN', secret: 'https://example.test/private-sentinel' },
      { key: 'private-sentinel\nAuthorization: bearer', secret: 'TOKEN' },
      { key: 'TOKEN', secret: 'TOKEN', value: 'private-sentinel' },
      null,
    ],
    context: { headers: { Authorization: 'private-sentinel' } },
  };
  const { code, messages } = await runDeploy({
    bootstrap: false, completeInventory: [endpoint],
    localFunctions: [local('existingHttp', false)], deployedInventory: [endpoint],
  });
  assert.equal(code, 0);
  const record = JSON.parse(messages.find((line) => line.startsWith('deploy-functions: inventory ')).slice('deploy-functions: inventory '.length));
  assert.deepEqual(record, {
    id: 'existingHttp', region: REGION, platform: 'gcfv2', serviceAccountEmail: null,
    secretEnvironmentVariables: [{ key: 'TOKEN', secret: 'TOKEN' }],
  });
  assert.doesNotMatch(JSON.stringify(messages), /private-sentinel|Authorization|example\.test/);
});

test('an existing retry upgrade gets a targeted force and the pinned planner has no deletes or recreates', async () => {
  const config = [{ codebase: 'default', source: 'functions' }];
  const existing = endpointFromFunction(syncUserPublicApi);
  assert.equal(existing.eventTrigger.retry, false);
  assert.equal(existing.eventTrigger.region, 'nam5');
  assert.equal(existing.eventTrigger.serviceAccountEmail, undefined);
  assert.equal(existing.serviceAccount, '123456789-compute@developer.gserviceaccount.com');
  const enabled = { ...existing, eventTrigger: { ...existing.eventTrigger, retry: true } };
  const alreadyRetrying = deployedRetry('onApprovalPolicyWritten');
  const localFunctions = [syncUserPublicSource(), local('onApprovalPolicyWritten', true)];
  const { calls, code } = await runDeploy({
    bootstrap: false, completeInventory: [existing, alreadyRetrying], localFunctions,
    deployedInventory: [enabled, alreadyRetrying],
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map((call) => call.args), [
    ['deploy', '--only', 'functions:syncUserPublic', '--project', PROJECT, '--non-interactive', '--force'],
    SCOPED_DEPLOY('onApprovalPolicyWritten'),
  ]);
  assertNoBareForce(calls);
  const { selectors } = planNewRetryFunctions([existing, alreadyRetrying], localFunctions, config);
  const backendOf = (...endpoints) => ({
    endpoints: { [REGION]: Object.fromEntries(endpoints.map((endpoint) => [endpoint.id, endpoint])) },
  });
  const have = backendOf(existing, alreadyRetrying);
  const want = backendOf(enabled, alreadyRetrying);
  const { regionalChangesets: plan } = await createDeploymentPlan({
    wantBackend: want, haveBackend: have, codebase: 'default',
    filters: getEndpointFilters({ only: selectors.join(',') }, config), deleteAll: false,
  });
  const changes = Object.values(plan);
  assert.deepEqual(changes.flatMap((change) => change.endpointsToCreate), []);
  assert.deepEqual(changes.flatMap((change) => change.endpointsToDelete), []);
  assert.deepEqual(changes.flatMap((change) => change.endpointsToUpdate), [{ endpoint: enabled, unsafe: false }]);
  await assert.rejects(promptForFailurePolicies({ nonInteractive: true }, want, have), /Pass the --force option/);
  await assert.doesNotReject(promptForFailurePolicies({ nonInteractive: true }, want, want));
});

test('retry upgrades refuse changed trigger identity, platform, codebase and selector collisions', () => {
  const existing = endpointFromFunction(syncUserPublicApi);
  const source = syncUserPublicSource();
  const config = [{ codebase: 'default', source: 'functions' }];
  for (const changed of [
    { ...source, platform: 'gcfv1' },
    { ...source, eventTrigger: { ...source.eventTrigger, eventType: 'google.cloud.firestore.document.v1.created' } },
    { ...source, eventTrigger: { ...source.eventTrigger, eventFilters: { database: 'other', namespace: '(default)' } } },
    { ...source, eventTrigger: { ...source.eventTrigger, eventFilterPathPatterns: { document: 'other/{uid}' } } },
    { ...source, eventTrigger: { ...source.eventTrigger, region: 'us-east1' } },
  ]) {
    assert.throws(() => planNewRetryFunctions([existing], [changed], config), /cannot safely enable retries/);
  }
  assert.throws(() => planNewRetryFunctions([{ ...existing, codebase: 'other' }], [source], config), /cannot safely enable retries/);
  for (const collateral of [
    { ...existing, region: 'us-east1' },
    { ...existing, id: 'syncUserPublic-legacy' },
  ]) {
    assert.throws(() => planNewRetryFunctions([existing, collateral], [source], config), /would also change deployed/);
  }
});

test('a new function without retry deploys without force', async () => {
  const { calls, code } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false), local('newHttp', false)],
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map((call) => call.args), [SCOPED_DEPLOY('existingHttp', 'newHttp')]);
});

test('a retry function deployed in another region stops before any deploy', async () => {
  const { calls, code, errors } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('onTicketOrderConfirmation', 'europe-west1')],
    localFunctions: [local('onTicketOrderConfirmation', true)],
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, []);
  assert.match(errors[0], /onTicketOrderConfirmation\(europe-west1\)/);
});

test('a targeted selector that also matches a deployed function stops before any deploy', async () => {
  // Firebase matches `functions:newRetry` against ids split on "-", so it
  // also selects the deployed group member newRetry-legacy.
  const { calls, code, errors } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('newRetry-legacy')],
    localFunctions: [local('newRetry', true), local('newRetry-legacy', false)],
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, []);
  assert.match(errors[0], /newRetry-legacy\(us-central1\)/);
});

test('a targeted selector that also matches another local function stops before any deploy', async () => {
  const { calls, code, errors } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false), local('newRetry', true), local('newRetry-extra', false)],
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, []);
  assert.match(errors[0], /newRetry-extra/);
});

test('a failed targeted deploy stops before the full deploy', async () => {
  const { calls, code } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false), local('newRetry', true)],
    status: (args) => (args.includes('--force') ? 2 : 0),
  });
  assert.equal(code, 2);
  assert.equal(calls.length, 1);
});

test('a failed local function discovery stops before any deploy', async () => {
  const { calls, code, errors } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    discover: async () => {
      throw Object.assign(new Error('functions source did not load'), { code: 'FUNCTIONS_ANALYSIS_FAILED' });
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, []);
  assert.match(errors[0], /could not read the local functions:/);
  assert.match(errors[0], /"phase":"pre-deploy-discovery"/);
  assert.match(errors[0], /"code":"FUNCTIONS_ANALYSIS_FAILED"/);
});

test('a failed inventory read on an ordinary deploy stops before any deploy', async () => {
  const calls = [];
  const errors = [];
  const code = await main({
    readLimit: LOW_LIMIT,
    env: { EVENT_FIREBASE_PROJECT_ID: PROJECT, EVENT_BOOTSTRAP: 'false' },
    log: { log() {}, error: (message) => errors.push(message) },
    run: (...args) => calls.push(args),
    verifyCompleteInventory: async () => {
      throw Object.assign(new Error('unreachable region'), { code: 'INVENTORY_UNREACHABLE_REGIONS', regions: [REGION] });
    },
    discoverFunctions: async () => [local('newRetry', true)],
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
  assert.match(errors[0], /could not verify a complete functions inventory:/);
  assert.match(errors[0], /"phase":"pre-deploy-inventory"/);
  assert.match(errors[0], /"code":"INVENTORY_UNREACHABLE_REGIONS"/);
  assert.match(errors[0], /"regions":\["us-central1"\]/);
});

test('force never reaches a bare functions deploy outside the empty bootstrap', async () => {
  const scenarios = [
    { bootstrap: false, completeInventory: [deployedRetry('a')], localFunctions: [local('a', true), local('b', true)] },
    { bootstrap: true, completeInventory: [deployedRetry('a')], localFunctions: [local('a', true), local('b', true)] },
    { bootstrap: false, completeInventory: [deployedRetry('a')], localFunctions: [local('a', true)] },
    { bootstrap: false, completeInventory: [deployedRetry('a', false)], localFunctions: [local('a', true)] },
    { bootstrap: false, completeInventory: [], localFunctions: [local('b', true)] },
  ];
  for (const scenario of scenarios) {
    const { calls, code } = await runDeploy(scenario);
    assert.equal(code, 0);
    assertNoBareForce(calls);
  }
});

test('a bootstrap over a partial deploy creates the absent retry handlers first', async () => {
  const { calls, code } = await runDeploy({
    bootstrap: true,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false), local('onUserCreated', true)],
  });
  assert.equal(code, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].args[2], 'functions:onUserCreated');
  assert.ok(calls[0].args.includes('--force'));
  assert.deepEqual(calls[1].args, SCOPED_DEPLOY('existingHttp'));
  assertNoBareForce(calls);
});

test('bootstrap deploys use force only after a successful complete empty inventory', async () => {
  const { calls, code, discoveredAfter } = await runDeploy({ bootstrap: true, localFunctions: [local('firstHandler', true)] });
  assert.equal(code, 0);
  assert.deepEqual(discoveredAfter, [0], 'the complete create plan is known before any writes');
  assert.deepEqual(calls.map((call) => call.args), [[
    'deploy', '--only', 'functions:firstHandler', '--project', PROJECT, '--non-interactive', '--force',
  ]]);
  assertNoBareForce(calls);
});

test('bootstrap deploys with existing functions retain the normal safeguards', async () => {
  const { calls, code } = await runDeploy({
    bootstrap: true,
    completeInventory: [{ id: 'existingFunction', region: 'us-central1' }],
    localFunctions: [local('existingFunction', false)],
  });
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].args.join(' '), /--force/);
});

test('a fresh deploy stays within every rolling v1 and v2 write-quota window', async () => {
  const config = [{ codebase: 'default', source: 'functions' }];
  const localFunctions = Array.from({ length: 222 }, (_, index) => ({
    ...local(`handler${String(index).padStart(3, '0')}`, index % 7 === 0,
      index % 11 === 0 ? [REGION, 'us-east1'] : [REGION]),
    platform: index < 2 ? 'gcfv1' : 'gcfv2',
  }));
  const desired = localFunctions.flatMap((fn) => fn.regions.map((region) => ({
    ...deployed(fn.id, region), platform: fn.platform,
    ...(fn.retry ? { eventTrigger: eventTrigger(true) } : {}),
  })));
  const backendOf = (endpoints) => {
    const endpointsByRegion = {};
    for (const fn of endpoints) (endpointsByRegion[fn.region] ??= {})[fn.id] = fn;
    return { endpoints: endpointsByRegion };
  };
  let inventory = [];
  let clock = 0;
  const writes = [];
  const calls = [];
  const code = await main({
    readLimit: async () => 200,
    env: { EVENT_FIREBASE_PROJECT_ID: PROJECT, EVENT_BOOTSTRAP: 'true' }, log: quiet,
    readConfig: () => config, discoverFunctions: async () => localFunctions,
    verifyCompleteInventory: async () => inventory,
    wait: async (milliseconds) => { clock += milliseconds; },
    run: async (args) => {
      calls.push(args);
      assert.ok(args[args.indexOf('--only') + 1].split(',').length <= 10);
      const { regionalChangesets: plan } = await createDeploymentPlan({
        wantBackend: backendOf(desired), haveBackend: backendOf(inventory), codebase: 'default',
        filters: getEndpointFilters({ only: args[args.indexOf('--only') + 1] }, config), deleteAll: false,
      });
      for (const change of Object.values(plan)) {
        assert.deepEqual(change.endpointsToDelete, []);
        assert.deepEqual(change.endpointsToUpdate, [], 'initial batches must not redeploy previous batches');
        // google-fetch starts each write WRITE_INTERVAL_MS after the one
        // before, and the runner keeps that gap between children.
        for (const fn of change.endpointsToCreate) { writes.push({ ...fn, at: clock }); clock += WRITE_INTERVAL_MS; }
        inventory = [...inventory, ...change.endpointsToCreate];
      }
      return { status: 0 };
    },
  });
  assert.equal(code, 0);
  assert.equal(writes.length, desired.length);
  for (const write of writes) {
    const window = write.platform === 'gcfv1' ? 100_000 : 60_000;
    const limit = write.platform === 'gcfv1' ? 80 : 60;
    const inWindow = writes.filter((other) => other.platform === write.platform
      && (write.platform === 'gcfv1' || other.region === write.region)
      && other.at >= write.at && other.at < write.at + window);
    assert.ok(inWindow.length <= limit, `${write.platform} ${write.region}: ${inWindow.length} writes in ${window} ms`);
  }
  assert.deepEqual(calls.map((args) => args[args.indexOf('--only') + 1].split(',').length), [...Array(22).fill(10), 2]);
  assert.ok(calls.every((args) => args[args.indexOf('--only') + 1] !== 'functions'));
});

test('the complete initial plan rejects unknown regions and selector expansion before any writes', async () => {
  for (const [localFunctions, reason] of [
    [[...Array.from({ length: 51 }, (_, index) => local(`handler${index}`, false)), { ...local('unknownRegion', false), regions: null }], 'FUNCTIONS_INITIAL_REGIONS'],
    [[local('group', false), local('group-child', false)], 'FUNCTIONS_INITIAL_SELECTORS'],
  ]) {
    const { code, calls, waits, errors } = await runDeploy({ bootstrap: true, localFunctions });
    assert.equal(code, 1);
    assert.deepEqual(calls, []);
    assert.deepEqual(waits, []);
    assert.match(errors[0], new RegExp(`"code":"${reason}"`));
  }
});

test('an initial deploy recovers a missing create through a later unforced deploy', async () => {
  const config = [{ codebase: 'default', source: 'functions' }];
  const localFunctions = Array.from({ length: 51 }, (_, index) => local(`handler${String(index).padStart(3, '0')}`, false));
  const desired = localFunctions.map((fn) => ({
    ...deployed(fn.id), httpsTrigger: {}, state: 'ACTIVE', hash: 'unchanged-source',
  }));
  const backendOf = (endpoints) => {
    const endpointsByRegion = {};
    for (const fn of endpoints) (endpointsByRegion[fn.region] ??= {})[fn.id] = fn;
    return { endpoints: endpointsByRegion };
  };
  let inventory = [];
  const calls = [];
  const waits = [];
  const code = await main({
    readLimit: LOW_LIMIT,
    env: { EVENT_FIREBASE_PROJECT_ID: PROJECT, EVENT_BOOTSTRAP: 'true' }, log: quiet,
    readConfig: () => config, discoverFunctions: async () => localFunctions,
    verifyCompleteInventory: async () => inventory,
    wait: async (milliseconds) => waits.push(milliseconds),
    run: async (args) => {
      calls.push({ args });
      const { regionalChangesets: plan } = await createDeploymentPlan({
        wantBackend: backendOf(desired), haveBackend: backendOf(inventory), codebase: 'default',
        filters: getEndpointFilters({ only: args[args.indexOf('--only') + 1] }, config), deleteAll: false,
      });
      for (const change of Object.values(plan)) {
        assert.deepEqual(change.endpointsToDelete, []);
        assert.deepEqual(change.endpointsToUpdate, []);
        const created = change.endpointsToCreate.filter((fn) => calls.length !== 1 || fn.id !== 'handler000');
        inventory = [...inventory, ...created];
      }
      return { status: 0 };
    },
  });
  assert.equal(code, 0);
  assert.equal(inventory.length, 51);
  assert.equal(new Set(inventory.map((fn) => fn.id)).size, 51);
  // Six forced batches of at most 10 creates, then one recovery of the missing create.
  assert.equal(calls.length, 7);
  assert.ok(calls.slice(0, 6).every((call) => call.args.includes('--force')));
  assert.deepEqual(calls[6].args, SCOPED_DEPLOY('handler000'));
  assertNoBareForce(calls);
  assert.deepEqual(waits, [105_000]);
});

test('later forced initial batches stop on an unknown inventory or an already deployed target', async () => {
  const localFunctions = Array.from({ length: 11 }, (_, index) => local(`handler${String(index).padStart(3, '0')}`, false));
  for (const deployedInventory of [new Error('unreachable'), [deployed('handler010')]]) {
    const { code, calls, waits } = await runDeploy({ bootstrap: true, localFunctions, deployedInventory });
    assert.equal(code, 1);
    assert.equal(calls.length, 1);
    assert.deepEqual(waits, []);
    assertNoBareForce(calls);
  }
});

test('a failed initial group stops before waiting or creating the next group', async () => {
  const { code, calls, waits } = await runDeploy({
    bootstrap: true, localFunctions: Array.from({ length: 51 }, (_, index) => local(`handler${index}`, false)), status: () => 2,
  });
  assert.equal(code, 2);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
});

// firebase-tools 15.22.4 can exit 0 after a quota 429 on a create, with the
// create still unfinished and no summary printed. Run 43091008410 left 17
// functions absent during the fresh-client proof for #827.
test('a full deploy that repeatedly exits 0 with a function absent retries only that function until the deadline', async () => {
  const { calls, code, errors, waits } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false), local('downloadEventPackage', false)],
    deployedInventory: [deployed('existingHttp')],
  });
  assert.equal(code, 1);
  assert.deepEqual(calls.map((call) => call.args), [
    SCOPED_DEPLOY('downloadEventPackage', 'existingHttp'), ...Array(QUOTA_WAITS_TO_DEADLINE).fill(SCOPED_DEPLOY('downloadEventPackage')),
  ]);
  assert.deepEqual(waits, Array(QUOTA_WAITS_TO_DEADLINE).fill(105_000));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /1 function\(s\) are not deployed: downloadEventPackage\(us-central1\)/);
  assert.match(errors[0], /Recovery stopped after 18 attempt\(s\); another wait would pass its 30-minute deadline/);
  assert.doesNotMatch(errors[0], /existingHttp/);
});

test('a partial fresh-client bootstrap waits for quota and succeeds through a fresh guarded deploy', async () => {
  const existing = deployed('existingHttp');
  const complete = [existing, deployed('downloadEventPackage')];
  const { calls, code, errors, waits, inventoryRead } = await runDeploy({
    bootstrap: true,
    localFunctions: [local('existingHttp', false), local('downloadEventPackage', false)],
    inventoryReads: [[], [existing], [existing], complete],
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map((call) => call.args), [
    ['deploy', '--only', 'functions:downloadEventPackage,functions:existingHttp',
      '--project', PROJECT, '--non-interactive', '--force'],
    SCOPED_DEPLOY('downloadEventPackage'),
  ]);
  assert.deepEqual(waits, [105_000]);
  assert.equal(inventoryRead, 4);
  assert.equal(errors.length, 0);
  assert.doesNotMatch(calls[1].args.join(' '), /--force/);
});

test('an incomplete inventory read during quota recovery stops before another deploy', async () => {
  const existing = deployed('existingHttp');
  const unavailable = Object.assign(new Error('unreachable region'), {
    code: 'INVENTORY_UNREACHABLE_REGIONS', regions: [REGION],
  });
  const { calls, code, errors, waits, inventoryRead } = await runDeploy({
    bootstrap: true,
    localFunctions: [local('existingHttp', false), local('downloadEventPackage', false)],
    inventoryReads: [[], [existing], unavailable],
  });
  assert.equal(code, 1);
  assert.deepEqual(calls.map((call) => call.args), [[
    'deploy', '--only', 'functions:downloadEventPackage,functions:existingHttp',
    '--project', PROJECT, '--non-interactive', '--force',
  ]]);
  assert.deepEqual(waits, [105_000]);
  assert.equal(inventoryRead, 3);
  assert.match(errors[0], /"phase":"recovery-inventory"/);
  assert.match(errors[0], /"code":"INVENTORY_UNREACHABLE_REGIONS"/);
});

test('a targeted retry deploy that exits 0 incomplete waits before any full deploy', async () => {
  const existing = deployed('existingHttp');
  const retry = deployedRetry('onUserCreated');
  const complete = [existing, retry];
  const { calls, code, errors, waits, inventoryRead } = await runDeploy({
    bootstrap: true,
    localFunctions: [local('existingHttp', false), local('onUserCreated', true)],
    inventoryReads: [
      [existing],
      [existing],
      [existing],
      complete,
      complete,
    ],
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map((call) => call.args), [
    ['deploy', '--only', 'functions:onUserCreated', '--project', PROJECT, '--non-interactive', '--force'],
    ['deploy', '--only', 'functions:onUserCreated', '--project', PROJECT, '--non-interactive', '--force'],
    SCOPED_DEPLOY('existingHttp'),
  ]);
  assertNoBareForce(calls);
  assert.deepEqual(waits, [105_000]);
  assert.equal(inventoryRead, 5);
  assert.equal(errors.length, 0);
});

test('a function deployed only in another region counts as absent', async () => {
  const { code, errors } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false, [REGION, 'europe-west1'])],
    deployedInventory: [deployed('existingHttp')],
  });
  assert.equal(code, 1);
  assert.match(errors[0], /not deployed: existingHttp\(europe-west1\)/);
});

test('a forced bootstrap deploy never reuses broad force after inventory becomes partial', async () => {
  const { calls, code, errors, waits } = await runDeploy({
    bootstrap: true,
    localFunctions: [local('onUserCreated', true), local('downloadEventPackage', false)],
    deployedInventory: [deployedRetry('onUserCreated')],
  });
  assert.equal(code, 1);
  assert.deepEqual(calls.map((call) => call.args), [
    ['deploy', '--only', 'functions:downloadEventPackage,functions:onUserCreated',
      '--project', PROJECT, '--non-interactive', '--force'],
    ...Array(QUOTA_WAITS_TO_DEADLINE).fill(SCOPED_DEPLOY('downloadEventPackage')),
  ]);
  assert.deepEqual(waits, Array(QUOTA_WAITS_TO_DEADLINE).fill(105_000));
  assert.equal(calls.filter((call) => call.args.includes('--force')).length, 1);
  assertNoBareForce(calls);
  assert.match(errors[0], /not deployed: downloadEventPackage\(us-central1\)/);
});

test('a function with no literal region fails the deploy check closed', async () => {
  const { calls, code, errors, waits } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('paramRegion')],
    localFunctions: [{ id: 'paramRegion', retry: false, regions: null }],
    deployedInventory: [deployed('paramRegion')],
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, []);
  assert.deepEqual(waits, []);
  assert.match(errors[0], /could not plan the batches/);
  assert.match(errors[0], /"phase":"batch-plan"/);
  assert.match(errors[0], /"code":"FUNCTIONS_INITIAL_REGIONS"/);
});

test('a failed inventory read after the deploy fails closed', async () => {
  const { calls, code, errors, waits } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false)],
    deployedInventory: Object.assign(new Error('unreachable region(s): us-east1'), { code: 'INVENTORY_UNREACHABLE_REGIONS', regions: ['us-east1'] }),
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
  assert.match(errors[0], /could not verify the deployed functions:/);
  assert.match(errors[0], /"phase":"post-deploy-inventory"/);
  assert.match(errors[0], /"code":"INVENTORY_UNREACHABLE_REGIONS"/);
  assert.match(errors[0], /"regions":\["us-east1"\]/);
});

test('post-deploy diagnostics retain pinned Firebase status and nested transport code without secret data', async () => {
  const transport = Object.assign(new Error('secret transport URL https://example.test/?token=private'), {
    code: 'ECONNRESET', request: { headers: { authorization: 'private bearer token' } },
  });
  const original = new FirebaseError('secret response body', { status: 503, original: transport });
  const error = new FirebaseError('Failed to list functions for demo-project', { status: 503, original });
  error.context = { response: { body: 'private response' }, signedUrl: 'https://example.test/?signature=private' };
  const { calls, code, errors } = await runDeploy({
    bootstrap: false, completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false)], deployedInventory: error,
  });
  assert.equal(code, 1);
  assert.deepEqual(calls.map((call) => call.args), [SCOPED_DEPLOY('existingHttp')]);
  assert.match(errors[0], /"phase":"post-deploy-inventory"/);
  assert.match(errors[0], /"sdkStatus":503/);
  assert.doesNotMatch(errors[0], /"httpStatus"/);
  assert.match(errors[0], /"code":"ECONNRESET"/);
  assert.doesNotMatch(errors[0], /private|secret|https:|authorization|signedUrl|response body/);
});

test('inventory diagnostics bound cyclic cause chains and refuse unknown string fields', async () => {
  const error = Object.assign(new Error('private outer message'), { name: 'private type', code: 'private code' });
  const cause = Object.assign(new Error('private inner message'), { code: 'ETIMEDOUT' });
  error.cause = cause;
  cause.original = error;
  const { code, errors } = await runDeploy({ ...ONE_FUNCTION, deployedInventory: error });
  assert.equal(code, 1);
  assert.match(errors[0], /"code":"ETIMEDOUT"/);
  assert.doesNotMatch(errors[0], /private/);
  assert.ok(errors[0].length < 600);
});

test('a default Firebase status is SDK metadata rather than proof of an HTTP response', async () => {
  const error = new FirebaseError('untrusted wrapper message', {
    original: Object.assign(new Error('untrusted transport message'), { code: 'ECONNRESET' }),
  });
  const { errors } = await runDeploy({ ...ONE_FUNCTION, deployedInventory: error });
  assert.match(errors[0], /"sdkStatus":500/);
  assert.match(errors[0], /"code":"ECONNRESET"/);
  assert.doesNotMatch(errors[0], /"httpStatus"|untrusted/);
});

test('inventory diagnostics stop at four wrappers instead of logging arbitrary depth', async () => {
  let error = Object.assign(new Error('private deepest message'), { code: 'ECONNRESET' });
  for (let index = 0; index < 4; index += 1) error = new FirebaseError('private wrapper', { original: error });
  const { code, errors } = await runDeploy({ ...ONE_FUNCTION, deployedInventory: error });
  assert.equal(code, 1);
  assert.doesNotMatch(errors[0], /ECONNRESET|private/);
  assert.equal((errors[0].match(/"type":"FirebaseError"/g) || []).length, 4);
});

test('an initial local discovery failure stops before deployment and is distinguished from the inventory read', async () => {
  const { code, calls, errors } = await runDeploy({
    bootstrap: true,
    discover: async () => { throw new Error('private discovery details'); },
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
  assert.match(errors[0], /"phase":"pre-deploy-discovery"/);
  assert.doesNotMatch(errors[0], /private/);
});

test('each inventory structural failure retains its fixed reason before and after deployment', async () => {
  const available = { gcfV1: [], gcfV2: [], run: [] };
  for (const [reason, availability, endpoints] of [
    ['INVENTORY_NO_AVAILABILITY', undefined, []],
    ['INVENTORY_UNREACHABLE_REGIONS', { ...available, gcfV2: ['us-east1', 'https://example.test/private'] }, []],
    ['INVENTORY_BAD_ENDPOINTS', available, {}],
  ]) {
    const check = () => readCompleteInventory(PROJECT, {
      authenticate: async () => {},
      loadBackend: async (context) => { context.unreachableRegions = availability; return {}; },
      allEndpoints: () => endpoints,
    });
    let failure;
    await assert.rejects(check, (error) => { failure = error; return error.code === reason; });
    const preErrors = [];
    const preCode = await main({
      readLimit: LOW_LIMIT,
      env: { EVENT_FIREBASE_PROJECT_ID: PROJECT, EVENT_BOOTSTRAP: 'false' },
      verifyCompleteInventory: check,
      log: { log() {}, error: (message) => preErrors.push(message) },
      run: () => assert.fail('an inventory refusal must not deploy'),
    });
    const post = await runDeploy({ ...ONE_FUNCTION, deployedInventory: failure });
    assert.equal(preCode, 1);
    assert.equal(post.code, 1);
    assert.equal(post.calls.length, 1);
    for (const [phase, message] of [['pre-deploy-inventory', preErrors[0]], ['post-deploy-inventory', post.errors[0]]]) {
      assert.match(message, new RegExp(`"phase":"${phase}"`));
      assert.match(message, new RegExp(`"code":"${reason}"`));
      assert.doesNotMatch(message, /private|https:/);
      if (reason === 'INVENTORY_UNREACHABLE_REGIONS') assert.match(message, /"regions":\["us-east1"\]/);
    }
  }
});

test('a failed full deploy reports its own exit code before any inventory check', async () => {
  let reads = 0;
  let waits = 0;
  const code = await main({
    readLimit: LOW_LIMIT,
    env: { EVENT_FIREBASE_PROJECT_ID: PROJECT, EVENT_BOOTSTRAP: 'false' },
    log: quiet,
    run: () => ({ status: 2 }),
    verifyCompleteInventory: async () => {
      reads += 1;
      return [deployed('existingHttp')];
    },
    discoverFunctions: async () => [local('existingHttp', false)],
    readConfig: () => [{ codebase: 'default', source: 'functions' }],
    wait: async () => { waits += 1; },
  });
  assert.equal(code, 2);
  assert.equal(reads, 1);
  assert.equal(waits, 0);
});

test('invalid workflow inputs stop before any Firebase command', async () => {
  const calls = [];
  const run = (...args) => calls.push(args);
  assert.equal(await main({ readLimit: LOW_LIMIT, env: { EVENT_BOOTSTRAP: 'true' }, run, log: quiet }), 1);
  assert.equal(await main({
    readLimit: LOW_LIMIT,
    env: { EVENT_FIREBASE_PROJECT_ID: PROJECT, EVENT_BOOTSTRAP: '' }, run, log: quiet,
  }), 1);
  assert.deepEqual(calls, []);
});

test('an unreachable region makes the complete inventory check fail closed', async () => {
  await assert.rejects(
    readCompleteInventory(PROJECT, {
      authenticate: async () => {},
      loadBackend: async (context) => {
        context.unreachableRegions = { gcfV1: [], gcfV2: ['us-east1'], run: [] };
        return { endpoints: {} };
      },
      allEndpoints: () => [],
    }),
    /inventory is incomplete; unreachable region\(s\): us-east1/,
  );
});

test('missing regional availability makes the complete inventory check fail closed', async () => {
  await assert.rejects(
    readCompleteInventory(PROJECT, {
      authenticate: async () => {},
      loadBackend: async () => ({ endpoints: {} }),
      allEndpoints: () => [],
    }),
    /did not report regional availability/,
  );
});

test('a failed complete inventory check stops before deployment', async () => {
  const calls = [];
  const errors = [];
  const code = await main({
    readLimit: LOW_LIMIT,
    env: { EVENT_FIREBASE_PROJECT_ID: PROJECT, EVENT_BOOTSTRAP: 'true' },
    log: { log() {}, error: (message) => errors.push(message) },
    run: (...args) => calls.push(args),
    verifyCompleteInventory: async () => {
      throw Object.assign(new Error('unreachable region'), { code: 'INVENTORY_UNREACHABLE_REGIONS', regions: [REGION] });
    },
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
  assert.match(errors[0], /could not verify a complete functions inventory:/);
  assert.match(errors[0], /"phase":"pre-deploy-inventory"/);
  assert.match(errors[0], /"code":"INVENTORY_UNREACHABLE_REGIONS"/);
});

const delegateFor = (endpoints) => async () => ({
  validate: async () => {},
  build: async () => {},
  discoverBuild: async () => ({ endpoints, params: [] }),
});
const discoveryOptions = (endpoints) => ({
  projectDir: path.resolve(__dirname, '..'),
  loadFirebaseConfig: async () => ({ projectId: PROJECT }),
  getDelegate: delegateFor(endpoints),
});

test('local discovery reports each function with its retry flag and regions', async () => {
  const functions = await discoverLocalFunctions(PROJECT, discoveryOptions({
    onRetry: { platform: 'gcfv2', region: [REGION], eventTrigger: eventTrigger(true) },
    onNoRetry: { platform: 'gcfv2', region: [REGION], eventTrigger: eventTrigger(false) },
    httpOnly: { platform: 'gcfv2', region: [REGION], httpsTrigger: {}, secretEnvironmentVariables: [{ key: 'EMAIL_PROVIDER_API_KEY' }] },
  }));
  assert.deepEqual(functions, [
    { id: 'httpOnly', retry: false, regions: [REGION], platform: 'gcfv2', eventTrigger: null, deployOrder: 2, secrets: ['EMAIL_PROVIDER_API_KEY'] },
    { id: 'onNoRetry', retry: false, regions: [REGION], platform: 'gcfv2', eventTrigger: eventTrigger(false), deployOrder: 0, secrets: [] },
    { id: 'onRetry', retry: true, regions: [REGION], platform: 'gcfv2', eventTrigger: eventTrigger(true), deployOrder: 0, secrets: [] },
  ]);
});

test('local discovery gives the code the settings of the site', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'functions-settings-'));
  try {
    fs.mkdirSync(path.join(projectDir, 'functions'));
    fs.writeFileSync(path.join(projectDir, 'firebase.json'), JSON.stringify({ functions: { source: 'functions', codebase: 'default' } }));
    fs.writeFileSync(path.join(projectDir, 'functions', `.env.${PROJECT}`), 'EVENT_EMAIL_PROVIDER=postmark\n');
    let given;
    await discoverLocalFunctions(PROJECT, {
      ...discoveryOptions({}),
      projectDir,
      getDelegate: async () => ({
        validate: async () => {}, build: async () => {},
        discoverBuild: async (_config, env) => { given = env; return { endpoints: {} }; },
      }),
    });
    assert.equal(given.EVENT_EMAIL_PROVIDER, 'postmark');
    assert.equal(given.GCLOUD_PROJECT, PROJECT);
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('a complete deploy fails and names each function without a secret its code declares', async () => {
  const mail = { ...local('mailWebhook', false), secrets: ['EMAIL_PROVIDER_API_KEY', 'EMAIL_WEBHOOK_SECRET'] };
  const other = local('existingHttp', false);
  const bound = (...keys) => ({ ...deployed('mailWebhook'), secretEnvironmentVariables: keys.map((key) => ({ key, secret: key })) });
  for (const [endpoint, code, message] of [
    [bound('EMAIL_PROVIDER_API_KEY', 'EMAIL_WEBHOOK_SECRET', 'AN_OLD_ONE'), 0, null],
    [bound('EMAIL_PROVIDER_API_KEY'), 1, 'mailWebhook(us-central1) lacks EMAIL_WEBHOOK_SECRET'],
    [deployed('mailWebhook'), 1, 'mailWebhook(us-central1) lacks EMAIL_PROVIDER_API_KEY, EMAIL_WEBHOOK_SECRET'],
  ]) {
    const result = await runDeploy({
      bootstrap: false, completeInventory: [endpoint, deployed('existingHttp')],
      deployedInventory: [endpoint, deployed('existingHttp')], localFunctions: [mail, other],
    });
    assert.equal(result.code, code);
    assert.deepEqual(result.errors, message
      ? [`deploy-functions: 1 function(s) were deployed without a secret that their code needs: ${message}.`] : []);
  }
});

test('local discovery fails closed on a retry flag or region it cannot read', async () => {
  const expression = '{{ params.RETRY }}';
  await assert.rejects(
    discoverLocalFunctions(PROJECT, discoveryOptions({
      onRetry: { platform: 'gcfv2', region: [REGION], eventTrigger: eventTrigger(expression) },
    })),
    /onRetry has a retry setting that is not a literal true or false/,
  );
  await assert.rejects(
    discoverLocalFunctions(PROJECT, discoveryOptions({
      onRetry: { platform: 'gcfv2', region: ['{{ params.REGION }}'], eventTrigger: eventTrigger(true) },
    })),
    /onRetry has no literal deploy region/,
  );
  await assert.rejects(
    discoverLocalFunctions(PROJECT, discoveryOptions({
      onRetry: { platform: 'gcfv2', eventTrigger: eventTrigger(true) },
    })),
    /onRetry has no literal deploy region/,
  );
});

test('bootstrap and ordinary discovery preserve fixed validation reasons and the function identifier', async () => {
  for (const [reason, endpoint] of [
    ['FUNCTIONS_RETRY_VALUE', { platform: 'gcfv2', region: [REGION], eventTrigger: eventTrigger('{{ params.RETRY }}') }],
    ['FUNCTIONS_RETRY_REGIONS', { platform: 'gcfv2', eventTrigger: eventTrigger(true) }],
  ]) {
    let failure;
    await assert.rejects(discoverLocalFunctions(PROJECT, discoveryOptions({ onRetry: endpoint })), (error) => {
      failure = error;
      return error.code === reason;
    });
    for (const bootstrap of [false, true]) {
      const { code, errors } = await runDeploy({ bootstrap, discover: async () => { throw failure; } });
      assert.equal(code, 1);
      assert.match(errors[0], /"phase":"pre-deploy-discovery"/);
      assert.match(errors[0], new RegExp(`"code":"${reason}"`));
      assert.match(errors[0], /"function":"onRetry"/);
    }
  }
});

test('local discovery fails closed when the functions source does not load', async () => {
  await assert.rejects(
    discoverLocalFunctions(PROJECT, {
      ...discoveryOptions({}),
      getDelegate: async () => ({
        validate: async () => {},
        build: async () => {},
        discoverBuild: async () => {
          throw new Error('Failed to generate manifest from function source');
        },
      }),
    }),
    /Failed to generate manifest/,
  );
  await assert.rejects(
    discoverLocalFunctions(PROJECT, {
      ...discoveryOptions({}),
      getDelegate: async () => undefined,
    }),
    /no functions runtime/,
  );
});

test('discovery config errors stop bootstrap and ordinary deploys with a fixed diagnostic', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'functions-config-'));
  try {
    // The script refuses a second codebase; firebase-tools refuses a missing source or a prefix.
    for (const [refusal, diagnostic, config] of [
      [/exactly one functions codebase/, /"code":"FUNCTIONS_CONFIG_CODEBASE"/, [{ source: 'functions', codebase: 'default' }, { source: 'other-functions', codebase: 'other' }]],
      [/'prefix' is not supported/, /"type":"FirebaseError"/, { source: 'functions', codebase: 'default', prefix: 'nested' }],
    ]) {
      fs.writeFileSync(path.join(projectDir, 'firebase.json'), JSON.stringify({ functions: config }));
      let failure;
      await assert.rejects(discoverLocalFunctions(PROJECT, { projectDir, getDelegate: async () => ({}) }), (error) => {
        failure = error;
        return refusal.test(error.message);
      });
      for (const bootstrap of [false, true]) {
        const { code, calls, errors } = await runDeploy({ bootstrap, discover: async () => { throw failure; } });
        assert.equal(code, 1);
        assert.equal(calls.length, 0);
        assert.match(errors[0], /"phase":"pre-deploy-discovery"/);
        assert.match(errors[0], diagnostic);
      }
    }
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('analysis failures retain only safe SDK body, stderr and debug-tail details before deploy', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'functions-analysis-'));
  try {
    fs.writeFileSync(path.join(projectDir, 'firebase.json'), JSON.stringify({ functions: { source: 'functions', codebase: 'default' } }));
    fs.mkdirSync(path.join(projectDir, 'functions'));
    fs.writeFileSync(path.join(projectDir, 'functions', 'index.js'), 'module.exports = {};\n');
    const logFile = path.join(projectDir, 'firebase-debug.log');
    let writeFreshLog = true;
    const options = {
      projectDir,
      loadFirebaseConfig: async () => ({ projectId: PROJECT }),
      getDelegate: async () => ({
        validate: async () => {}, build: async () => {},
        discoverBuild: async () => {
          if (writeFreshLog) {
            fs.writeFileSync(logFile, `${'ReferenceError: fixture-credential-placeholder\n'.repeat(30)}Authorization: Bearer fixture-credential-placeholder\n`);
            // Avoid filesystem timestamp granularity obscuring the new write.
            const nextTick = new Date(Date.now() + 1000);
            fs.utimesSync(logFile, nextTick, nextTick);
          }
          firebaseLogger.debug('Got response code 400; body TypeError: fixture-credential-placeholder');
          firebaseLogger.error('Error: MODULE_NOT_FOUND fixture-credential-placeholder\n    at /workspace/functions/index.js:17:3');
          throw new FirebaseError('Functions codebase could not be analyzed successfully. fixture-credential-placeholder');
        },
      }),
    };
    let failure;
    await assert.rejects(discoverLocalFunctions(PROJECT, options), (error) => { failure = error; return error.code === 'FUNCTIONS_ANALYSIS_FAILED'; });
    for (const bootstrap of [false, true]) {
      const { code, calls, errors } = await runDeploy({ bootstrap, discover: async () => { throw failure; } });
      assert.equal(code, 1);
      assert.equal(calls.length, 0);
      assert.match(errors[0], /"phase":"pre-deploy-discovery"/);
      assert.match(errors[0], /"httpStatus":400/);
      assert.match(errors[0], /"type":"TypeError"/);
      assert.match(errors[0], /"code":"MODULE_NOT_FOUND"/);
      assert.match(errors[0], /functions\/index.js:17:3/);
      assert.match(errors[0], /"source":"firebase-debug.log"/);
      assert.match(errors[0], /"source":"sdk"/);
      assert.doesNotMatch(errors[0], /fixture-credential-placeholder|Authorization|Bearer|https:|\/workspace/);
      const payload = JSON.parse(errors[0].slice(errors[0].indexOf('{')));
      assert.ok(payload.analysis.length <= 8);
    }
    writeFreshLog = false;
    fs.utimesSync(logFile, new Date(0), new Date(0));
    await assert.rejects(discoverLocalFunctions(PROJECT, options), (error) => { failure = error; return error.code === 'FUNCTIONS_ANALYSIS_FAILED'; });
    const stale = await runDeploy({ bootstrap: false, discover: async () => { throw failure; } });
    assert.equal(stale.code, 1);
    assert.equal(stale.calls.length, 0);
    assert.match(stale.errors[0], /"httpStatus":400/);
    assert.doesNotMatch(stale.errors[0], /firebase-debug\.log|ReferenceError|fixture-credential-placeholder/);
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('the real functions source reports onTicketOrderConfirmation as a retry function', async () => {
  // Runs the pinned firebase-tools discovery against functions/, with no
  // network call: the Firebase config is the only remote input and it does
  // not change which functions exist or retry.
  const functions = await discoverLocalFunctions(PROJECT, {
    loadFirebaseConfig: async () => ({ projectId: PROJECT }),
  });
  const confirmation = functions.find((fn) => fn.id === 'onTicketOrderConfirmation');
  assert.equal(confirmation.retry, true);
  assert.equal(confirmation.platform, 'gcfv2');
  assert.deepEqual(confirmation.regions, [REGION]);
  assert.equal(confirmation.eventTrigger.retry, true);
  assert.ok(functions.filter((fn) => fn.retry).length >= 11);
  assert.ok(functions.some((fn) => !fn.retry));
});

test('a batch skips the unchanged functions its selectors name, as a full deploy does', async () => {
  const { createRequire } = require('node:module');
  const { installSkipUnchanged } = require('./lib/firebase-skip-unchanged.cjs');
  const firebaseRequire = createRequire(require.resolve('firebase-tools/package.json'));
  const applyHash = firebaseRequire('./lib/deploy/functions/cache/applyHash.js');
  const { updateEndpointTargetedStatus } = firebaseRequire('./lib/deploy/functions/prepare.js');
  const config = [{ codebase: 'default', source: 'functions' }];
  const endpoint = (id) => ({ id, region: REGION, platform: 'gcfv2', codebase: 'default', httpsTrigger: {} });
  const backendOf = (...endpoints) => ({
    endpoints: { [REGION]: Object.fromEntries(endpoints.map((e) => [e.id, e])) }, environmentVariables: {},
  });
  const plan = async (patched) => {
    const want = backendOf(endpoint('unchangedHttp'), endpoint('changedHttp'));
    const filters = getEndpointFilters({ only: 'functions:unchangedHttp,functions:changedHttp' }, config);
    updateEndpointTargetedStatus({ default: want }, filters);
    const original = applyHash.applyBackendHashToBackends;
    if (patched) installSkipUnchanged(firebaseRequire);
    try {
      applyHash.applyBackendHashToBackends({ default: want }, { sources: { default: { functionsSourceV2Hash: 'new-source' } } });
    } finally {
      applyHash.applyBackendHashToBackends = original;
    }
    const current = want.endpoints[REGION].unchangedHttp.hash;
    const have = backendOf(
      { ...endpoint('unchangedHttp'), state: 'ACTIVE', hash: current },
      { ...endpoint('changedHttp'), state: 'ACTIVE', hash: 'old-hash' },
    );
    const { regionalChangesets } = await createDeploymentPlan({
      wantBackend: want, haveBackend: have, codebase: 'default', filters, deleteAll: false,
    });
    const changes = Object.values(regionalChangesets);
    return {
      updated: changes.flatMap((change) => change.endpointsToUpdate.map((update) => update.endpoint.id)),
      skipped: changes.flatMap((change) => change.endpointsToSkip.map((skip) => skip.id)),
    };
  };
  // The pinned CLI updates every function a selector names, even when its hash is current.
  assert.deepEqual(await plan(false), { updated: ['unchangedHttp', 'changedHttp'], skipped: [] });
  assert.deepEqual(await plan(true), { updated: ['changedHttp'], skipped: ['unchangedHttp'] });
});

test('only an unforced batch asks the CLI child to skip unchanged functions', async () => {
  const envs = [];
  const run = createDeployRunner({
    prepare: () => {},
    now: () => 0,
    wait: async () => {},
    spawn: (executable, argv, options) => { envs.push(options.env); return { status: 0 }; },
  });
  await run(FULL_DEPLOY, { stdio: 'inherit', skipUnchanged: true, keep: ['old(us-central1)', 'older(us-central1)'] });
  await run(FULL_DEPLOY, { stdio: 'inherit' });
  assert.deepEqual(envs.map((env) => env.DEPLOY_FUNCTIONS_SKIP_UNCHANGED), ['1', '']);
  // Each child gets only the names it was given to keep.
  assert.deepEqual(envs.map((env) => env.DEPLOY_FUNCTIONS_KEEP), ['old(us-central1),older(us-central1)', '']);

  const { calls } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false), local('newRetry', true)],
  });
  assert.deepEqual(calls.map((call) => [call.args.includes('--force'), Boolean(call.options.skipUnchanged)]), [
    [true, false],
    [false, true],
  ]);
});

test('grouped releases of a site with 200 CPUs, the first one included, target 66 functions in one round and leave all 164 retained direct functions alone', async () => {
  const source = [
    'const { generateHttpRoutes } = require("./scripts/prepare-http-layout.cjs");',
    'console.log(JSON.stringify(generateHttpRoutes(process.env.EVENT_FIREBASE_PROJECT_ID)));',
  ].join('\n');
  const generated = spawnSync(process.execPath, ['-e', source], {
    cwd: path.join(__dirname, '..'), encoding: 'utf8', env: {
      NODE_PATH: process.env.NODE_PATH, EVENT_HTTP_LAYOUT: 'grouped-v1', EVENT_FIREBASE_PROJECT_ID: PROJECT,
      EVENT_STORAGE_BUCKET: 'demo-project.firebasestorage.app', EVENT_EMAIL_PROVIDER: 'postmark', EVENT_TICKETING_PROVIDER: 'stripe',
    },
  });
  assert.equal(generated.status, 0, generated.stderr);
  const { deploymentFunctionIds } = require('./lib/http-layout.cjs');
  const active = deploymentFunctionIds(JSON.parse(generated.stdout));
  const retained = deploymentFunctionIds().filter((id) => !active.includes(id));
  assert.equal(active.length, 66);
  assert.equal(retained.length, 164);
  const deployedInventory = [...active, ...retained].map((id) => deployed(id));
  // The release that switches the layout finds 58 of the 66 and creates the eight groups.
  const direct = deployedInventory.filter(({ id }) => !id.startsWith(groupPrefix));
  assert.equal(direct.length, 222);
  for (const completeInventory of [direct, deployedInventory]) {
    const result = await runDeploy({
      bootstrap: false, completeInventory, deployedInventory, readLimit: async () => 200,
      localFunctions: active.map((id) => local(id, false)),
    });
    assert.equal(result.code, 0, result.errors.join('\n'));
    assert.deepEqual(result.calls.map(({ args }) => args), [SCOPED_DEPLOY(...active)]);
    assert.equal(result.calls[0].options.keep.length, retained.length);
  }
});

test('code-only deploys can select one service and recover across the complete active set', async () => {
  const localFunctions = [local('edited', false), local('steady', false)];
  const completeInventory = [deployed('edited'), deployed('steady'), deployed('retained')];
  const options = {
    bootstrap: false, localFunctions, completeInventory, deployedInventory: completeInventory,
    envValues: { EVENT_HTTP_LAYOUT: 'grouped-v1', FUNCTION_CHANGED_FILES: '["functions/src/edited.cjs"]' },
    selectScope: ({ localIds }) => {
      assert.deepEqual(localIds, new Set(['edited', 'steady']));
      return new Set(['edited']);
    },
  };
  const scoped = await runDeploy(options);
  assert.equal(scoped.code, 0);
  assert.deepEqual(scoped.calls.map(({ args }) => args), [SCOPED_DEPLOY('edited')]);
  assert.equal(scoped.calls[0].options.skipUnchanged, true);
  const log = await firebaseDebugLog([failures.quota('edited', 'update')]);
  const retry = await runDeploy({ ...options, status: (_, call) => call === 1 ? 1 : 0, debugLog: () => log });
  assert.equal(retry.code, 0);
  assert.deepEqual(retry.calls.map(({ args }) => args), [SCOPED_DEPLOY('edited'), SCOPED_DEPLOY('edited', 'steady')]);
  assert.equal(retry.calls[1].options.skipUnchanged, false);
});

test('a missing installed target forces a full release before narrowing', async () => {
  const result = await runDeploy({
    bootstrap: false, localFunctions: [local('edited', false), local('missing', false)],
    completeInventory: [deployed('edited')],
    envValues: { EVENT_HTTP_LAYOUT: 'grouped-v1', FUNCTION_CHANGED_FILES: '["functions/src/edited.cjs"]' },
    selectScope: () => assert.fail('an incomplete inventory cannot select a subset'),
  });
  assert.equal(result.code, 0);
  assert.deepEqual(result.calls.map(({ args }) => args), [SCOPED_DEPLOY('edited', 'missing')]);
});

test('a retained group forces a full release so a reactivated service gets current code', async () => {
  const returning = 'siteHttp0000000000000001';
  const previous = 'siteHttp0000000000000002';
  const result = await runDeploy({
    bootstrap: false, localFunctions: [local('edited', false), local(returning, false)],
    completeInventory: [deployed('edited'), deployed(returning), deployed(previous)],
    envValues: { EVENT_HTTP_LAYOUT: 'grouped-v1', FUNCTION_CHANGED_FILES: '["functions/src/edited.cjs"]' },
    selectScope: () => assert.fail('the inventory cannot identify the previously active group'),
  });
  assert.equal(result.code, 0);
  assert.deepEqual(result.calls.map(({ args }) => args), [SCOPED_DEPLOY('edited', returning)]);
  assert.deepEqual(result.calls[0].options.keep, [`${previous}(${REGION})`]);
});

test('the pinned Firebase planner sees only creates under the targeted selectors', async () => {
  const config = [{ codebase: 'default', source: 'functions' }];
  const endpoint = (id, retry) => ({
    id,
    region: REGION,
    platform: 'gcfv2',
    codebase: 'default',
    eventTrigger: { eventType: 'google.cloud.firestore.document.v1.written', retry },
  });
  const backendOf = (...endpoints) => ({
    endpoints: { [REGION]: Object.fromEntries(endpoints.map((e) => [e.id, e])) },
  });
  const existing = endpoint('onTicketWritten', true);
  const created = endpoint('onTicketOrderConfirmation', true);
  const sibling = endpoint('onTicketOrderConfirmationAudit', false);
  const have = backendOf(existing);
  const want = backendOf(existing, created, sibling);

  const { selectors } = planNewRetryFunctions(
    [deployedRetry('onTicketWritten')],
    [local('onTicketWritten', true), local('onTicketOrderConfirmation', true),
      local('onTicketOrderConfirmationAudit', false)],
    config,
  );
  assert.deepEqual(selectors, ['functions:onTicketOrderConfirmation']);

  const filters = getEndpointFilters({ only: selectors.join(',') }, config);
  const { regionalChangesets: plan } = await createDeploymentPlan({
    wantBackend: want, haveBackend: have, codebase: 'default', filters, deleteAll: false,
  });
  const changes = Object.values(plan);
  assert.deepEqual(changes.flatMap((change) => change.endpointsToCreate), [created]);
  assert.deepEqual(changes.flatMap((change) => change.endpointsToUpdate), []);
  assert.deepEqual(changes.flatMap((change) => change.endpointsToDelete), []);

  // Before the targeted step, the plain full deploy stops at the retry prompt;
  // after it, the same deploy needs no --force.
  await assert.rejects(
    promptForFailurePolicies({ nonInteractive: true }, want, have),
    /Pass the --force option/,
  );
  await assert.doesNotReject(
    promptForFailurePolicies({ nonInteractive: true }, want, backendOf(existing, created)),
  );
});

// Recovery from failed CLI exits. Log text comes from the pinned firebase-tools
// logger and error classes (firebase-deploy.fixtures.cjs) with the audit's messages.
const { MESSAGES, ENV_PROBE, failures, firebaseDebugLog } = require('./firebase-deploy.fixtures.cjs');

function assertNoEnvironmentValues(...outputs) {
  for (const text of outputs.flat()) assert.doesNotMatch(text, new RegExp(ENV_PROBE));
}

test('a new site whose Eventarc agent is not ready retries only the failed creates after a backoff', async () => {
  // Run 48598903937: localnewsday's bootstrap created its HTTP functions and failed 9 triggers.
  const log = await firebaseDebugLog([failures.eventarc('onSpeakerWritten'), failures.eventarc('onTicketWritten')]);
  const localFunctions = [local('getSystemError', false), local('onSpeakerWritten', false), local('onTicketWritten', false)];
  const { calls, code, errors, messages, waits } = await runDeploy({
    bootstrap: true,
    localFunctions,
    status: (args, call) => (call === 1 ? 2 : 0),
    debugLog: () => log,
    inventoryReads: [[], [deployed('getSystemError')], localFunctions.map((fn) => deployed(fn.id))],
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map((call) => call.args), [
    ['deploy', '--only', 'functions:getSystemError,functions:onSpeakerWritten,functions:onTicketWritten',
      '--project', PROJECT, '--non-interactive', '--force'],
    SCOPED_DEPLOY('onSpeakerWritten', 'onTicketWritten'),
  ]);
  assert.deepEqual(waits, [120_000]);
  assert.ok(errors.some((line) => line.includes('create onSpeakerWritten(us-central1): Invalid resource state')));
  assert.ok(messages.some((line) => /propagation failure after attempt 1; waiting 120 seconds/.test(line)));
  assertNoEnvironmentValues(errors, messages);
});

test('a write-quota failure waits one quota window and retries only the failed function', async () => {
  // Runs 41946032124, 42105683812, 43091008410 and 43115544091 hit this 429.
  const log = await firebaseDebugLog([failures.quota('downloadEventPackage', 'update')]);
  const localFunctions = [local('existingHttp', false), local('downloadEventPackage', false)];
  const { calls, code, waits } = await runDeploy({
    bootstrap: false,
    completeInventory: localFunctions.map((fn) => deployed(fn.id)),
    localFunctions,
    status: (args, call) => (call === 1 ? 2 : 0),
    debugLog: () => log,
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map((call) => call.args), [SCOPED_DEPLOY('downloadEventPackage', 'existingHttp'), SCOPED_DEPLOY('downloadEventPackage')]);
  // A recovery target may already carry the new hash with its invoker policy
  // or schedule unset, so recovery never skips it as unchanged.
  assert.deepEqual(calls.map((call) => call.options.skipUnchanged), [true, false]);
  assert.deepEqual(waits, [105_000]);
});

test('a late create refused by the CPU quota retries only the unfinished functions', async () => {
  const ids = Array.from({ length: 222 }, (_, index) => `api${String(index).padStart(3, '0')}`);
  const complete = ids.map((id) => deployed(id));
  // Rehearsal run 51131490117 reported this operation failure text.
  const log = await firebaseDebugLog(ids.slice(200, 210).map((id) => failures.cpuQuota(id)));
  const { code, calls, waits } = await runDeploy({
    bootstrap: true,
    readLimit: async () => 200,
    localFunctions: ids.map((id) => local(id, false)),
    inventoryReads: [...Array.from({ length: 21 }, (_, index) => index * 10), 200, 222].map((count) => complete.slice(0, count)),
    status: (args, call) => call === 21 ? 2 : 0,
    debugLog: () => log,
  });
  assert.equal(code, 0);
  assert.deepEqual(waits, [105_000]);
  assert.deepEqual(calls.slice(21).map(({ args }) => args), [
    SCOPED_DEPLOY(...ids.slice(200, 210)), SCOPED_DEPLOY(...ids.slice(210, 220)), SCOPED_DEPLOY(...ids.slice(220)),
  ]);
});

test('propagation retries double to their cap and stop at the deadline with the cause printed', async () => {
  const log = await firebaseDebugLog([failures.permission('onUserCreated')]);
  const { calls, code, errors, waits } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false), local('onUserCreated', false)],
    deployedInventory: [deployed('existingHttp')],
    status: () => 2,
    debugLog: () => log,
  });
  assert.equal(code, 2);
  assert.deepEqual(waits, [120_000, 240_000, 480_000, 480_000, 480_000]);
  assert.deepEqual(calls.map((call) => call.args), [SCOPED_DEPLOY('existingHttp', 'onUserCreated'), ...Array(5).fill(SCOPED_DEPLOY('onUserCreated'))]);
  assert.ok(errors.some((line) => line.includes(`create onUserCreated(us-central1): Request to`) && line.includes('HTTP Error: 403')));
  assert.match(errors.at(-1), /recovery stopped after 6 attempt\(s\); another wait would pass its 30-minute deadline/);
  assertNoEnvironmentValues(errors);
});

test('a permission error on a function that already exists stops at once', async () => {
  const log = await firebaseDebugLog([failures.permission('existingHttp', 'update')]);
  const { calls, code, errors, waits } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false)],
    status: () => 2,
    debugLog: () => log,
  });
  assert.equal(code, 2);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
  assert.ok(errors.some((line) => line.includes(`update existingHttp(us-central1): `) && line.includes(MESSAGES.permission)));
});

test('one failure without a transient cause stops the run even beside a quota failure', async () => {
  const log = await firebaseDebugLog([failures.quota('onUserCreated'), failures.build('downloadEventPackage'), failures.aborted('retired')]);
  const { calls, code, errors, waits } = await runDeploy({
    bootstrap: false,
    localFunctions: [local('onUserCreated', false), local('downloadEventPackage', false)],
    status: () => 2,
    debugLog: () => log,
  });
  assert.equal(code, 2);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
  assert.ok(errors.some((line) => line.endsWith(`create downloadEventPackage(us-central1): ${MESSAGES.build}`)));
  assert.ok(!errors.some((line) => line.includes('retired')));
});

test('a failed deploy with no debug log stops at once and says the log had no error lines', async () => {
  const { calls, code, errors, waits } = await runDeploy({
    bootstrap: false, localFunctions: [local('existingHttp', false)], status: () => 1,
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
  assert.deepEqual(errors, [
    'deploy-functions: batch 1/1 failed; later batches did not start.',
    'deploy-functions: done (0): none',
    'deploy-functions: in the failed batch (1): existingHttp',
    'deploy-functions: not started (0): none',
    'deploy-functions: batch failed (exit 1)',
    'deploy-functions: batch failed: firebase-debug.log has no error lines for this run',
  ]);
});

test('a quota failure in the retry-policy deploy still owes the full deploy', async () => {
  const log = await firebaseDebugLog([failures.quota('onUserCreated')]);
  const existing = deployed('existingHttp');
  const { calls, code, waits } = await runDeploy({
    bootstrap: false,
    completeInventory: [existing],
    localFunctions: [local('existingHttp', false), local('onUserCreated', true)],
    status: (args, call) => (call === 1 ? 2 : 0),
    debugLog: () => log,
    inventoryReads: [[existing], [existing], [existing, deployedRetry('onUserCreated')], [existing, deployedRetry('onUserCreated')]],
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map((call) => call.args), [
    ['deploy', '--only', 'functions:onUserCreated', '--project', PROJECT, '--non-interactive', '--force'],
    ['deploy', '--only', 'functions:onUserCreated', '--project', PROJECT, '--non-interactive', '--force'],
    SCOPED_DEPLOY('existingHttp'),
  ]);
  assert.deepEqual(waits, [105_000]);
});

test('a failed recovery group keeps the later groups it never ran in the next scope', async () => {
  const localFunctions = Array.from({ length: 11 }, (_, index) => local(`handler${String(index).padStart(3, '0')}`, false));
  const allFailed = await firebaseDebugLog(localFunctions.map((fn) => failures.quota(fn.id, 'update')));
  const firstFailed = await firebaseDebugLog([failures.quota('handler000', 'update')]);
  const { calls, code, waits } = await runDeploy({
    bootstrap: false,
    completeInventory: localFunctions.map((fn) => deployed(fn.id)),
    localFunctions,
    status: (args, call) => (call <= 2 ? 2 : 0),
    debugLog: (args, call) => (call === 1 ? allFailed : firstFailed),
  });
  assert.equal(code, 0);
  // Group 1 of attempt 2 fails, so handler010's group never runs there.
  assert.deepEqual(calls.map((call) => call.args), [
    SCOPED_DEPLOY(...localFunctions.slice(0, 10).map((fn) => fn.id)),
    SCOPED_DEPLOY(...localFunctions.slice(0, 10).map((fn) => fn.id)),
    SCOPED_DEPLOY('handler000', 'handler010'),
  ]);
  assert.deepEqual(waits, [105_000, 105_000]);
});

test('an ordinary deploy updates ten functions at a time, background functions first', async () => {
  const withOrder = (fn, deployOrder) => ({ ...fn, deployOrder });
  const http = Array.from({ length: 14 }, (_, index) => withOrder(local(`api${String(index).padStart(2, '0')}`, false), 2));
  const scheduled = [withOrder(local('nightlyDigest', false), 1)];
  const triggers = Array.from({ length: 6 }, (_, index) => withOrder(local(`onWrite${index}`, index % 2 === 0), 0));
  const localFunctions = [...http, ...scheduled, ...triggers];
  const { calls, code, messages, waits } = await runDeploy({
    bootstrap: false,
    completeInventory: localFunctions.map((fn) => (fn.retry ? deployedRetry(fn.id) : deployed(fn.id))),
    localFunctions,
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map((call) => call.args), [
    SCOPED_DEPLOY('onWrite0', 'onWrite1', 'onWrite2', 'onWrite3', 'onWrite4', 'onWrite5', 'nightlyDigest', 'api00', 'api01', 'api02'),
    SCOPED_DEPLOY(...http.slice(3, 13).map((fn) => fn.id)),
    SCOPED_DEPLOY('api13'),
  ]);
  assertNoBareForce(calls);
  // The next batch starts when the CLI child returns, with no fixed pause.
  assert.deepEqual(waits, []);
  assert.ok(messages.includes('deploy-functions: batch 3/3: api13'));
});

const siteOf = (count) => [
  { ...local('onWrite', false), eventTrigger: eventTrigger(false), deployOrder: 0 },
  { ...local('nightlyDigest', false), deployOrder: 1 },
  ...Array.from({ length: count - 2 }, (_, index) => ({ ...local(`api${String(index).padStart(3, '0')}`, false), deployOrder: 2 })),
];

test('keep schedules and ticket webhooks behind the first batch on a proven new site', async () => {
  const events = Array.from({ length: 25 }, (_, index) => ({ ...local(`onWrite${index}`, false), deployOrder: 0 }));
  const schedules = Array.from({ length: 8 }, (_, index) => ({ ...local(`scheduled${index}`, false), deployOrder: 1 }));
  const browser = Array.from({ length: 29 }, (_, index) => ({ ...local(`browser${index}`, false), deployOrder: 2 }));
  const callback = { ...local('ticketingWebhook', false), deployOrder: 2, secrets: ['TICKETING_WEBHOOK_SECRET'] };
  browser[0].secrets = callback.secrets;
  const inventory = [...events, ...schedules, ...browser, callback].map(({ id, secrets }) => ({
    ...deployed(id),
    secretEnvironmentVariables: (secrets || []).map((key) => ({ key, secret: key })),
  }));
  const firstIds = new Set([...events, ...browser].map(({ id }) => id));
  const proof = { EVENT_NO_PRODUCTION_WRITES: 'true' };
  const deploy = ({ history, limit, inventoryReads }) => runDeploy({
    bootstrap: true,
    localFunctions: [...events, ...schedules, ...browser, callback],
    envValues: history,
    readLimit: async () => limit,
    inventoryReads,
  });

  const first = await deploy({ history: proof, limit: 200, inventoryReads: [[], inventory.filter(({ id }) => firstIds.has(id)), inventory] });
  assert.equal(first.code, 0, first.errors.join('\n'));
  assert.equal(first.inventoryRead, 3, 'check the second batch against the newly deployed inventory');
  assertNoBareForce(first.calls);
  assert.deepEqual(first.calls.map(({ args }) => args[2].split(',').sort()), [
    [...events, ...browser].map(({ id }) => `functions:${id}`).sort(),
    [...schedules, callback].map(({ id }) => `functions:${id}`).sort(),
  ]);

  const ready = inventory.filter(({ id }) => firstIds.has(id));
  const partial = ready.filter(({ id }) => id !== 'onWrite0');
  const recovered = await deploy({ history: proof, limit: 200, inventoryReads: [[], partial, partial, ready, inventory] });
  assert.equal(recovered.code, 0, recovered.errors.join('\n'));
  assert.deepEqual(recovered.waits, [105_000]);
  assert.deepEqual(recovered.calls.slice(1).map(({ args }) => args), [
    SCOPED_DEPLOY('onWrite0'),
    SCOPED_DEPLOY(...schedules.map(({ id }) => id), callback.id),
  ]);
  assert.ok(recovered.errors.some((message) => message.includes('not deployed') && message.includes('onWrite0')));

  for (const { sizes, ...options } of [
    { history: {}, limit: 200, sizes: [25, 8, 30] },
    { history: proof, limit: 125, sizes: [10, 10, 10, 10, 10, 10, 3] },
  ]) {
    const original = await deploy({ ...options, inventoryReads: [...sizes.map(() => []), inventory] });
    assert.equal(original.code, 0, original.errors.join('\n'));
    assert.deepEqual(original.calls.map(({ args }) => args[2].split(',').length), sizes);
  }
});

test('recover setup for an existing schedule after the first stage stalls', async () => {
  const debugLog = await firebaseDebugLog([failures.quota('scheduledDigest', 'create')]);
  const event = { ...local('onWrite', false), deployOrder: 0 };
  const schedule = { ...local('scheduledDigest', false), deployOrder: 1 };
  const browser = { ...local('browserPage', false), deployOrder: 2 };
  const partial = [deployed(event.id), deployed(schedule.id)];
  const all = [...partial, deployed(browser.id)];
  const result = await runDeploy({
    bootstrap: true,
    envValues: { EVENT_NO_PRODUCTION_WRITES: 'true' },
    localFunctions: [event, schedule, browser],
    readLimit: async () => 5,
    inventoryReads: [[], partial, partial, partial, all, all],
    status: (_args, count) => count === 1 ? 2 : 0,
    debugLog: () => debugLog,
  });
  assert.equal(result.code, 0, result.errors.join('\n'));
  assert.deepEqual(result.waits, [105_000, 105_000]);
  assert.deepEqual(result.calls.slice(1).map(({ args }) => args), [
    SCOPED_DEPLOY(browser.id),
    SCOPED_DEPLOY(browser.id),
    SCOPED_DEPLOY(schedule.id),
  ]);
  assert.equal(result.calls.at(-1).options.skipUnchanged, false);
});

for (const bootstrap of [false, true]) {
  const kind = bootstrap ? 'a new site' : 'an update';
  test(`${kind} goes in one batch for each kind of function when two copies of each fit in the CPU limit`, async () => {
    const localFunctions = siteOf(66);
    const all = localFunctions.map((fn) => deployed(fn.id));
    for (const { limit, sizes, how } of [
      { limit: 132, sizes: [1, 1, 64], how: 'deploying in large batches' },
      { limit: 131, sizes: [10, 10, 10, 10, 10, 10, 6], how: 'deploying 10 functions at a time' },
    ]) {
      const { code, calls, messages } = await runDeploy({
        bootstrap, localFunctions, readLimit: async () => limit,
        inventoryReads: bootstrap ? [...sizes.map(() => []), all] : [all, all],
      });
      assert.equal(code, 0);
      assert.deepEqual(calls.map(({ args }) => args[2].split(',').length), sizes);
      assert.ok(messages.includes(`deploy-functions: the site's CPU limit is ${limit}, and two copies of 66 functions need 132; ${how}`));
    }
  });
}

test('a change of up to ten functions goes in one batch, and a larger one in a batch for each kind', async () => {
  const localFunctions = siteOf(66);
  for (const [count, sizes] of [[10, [10]], [11, [1, 1, 9]]]) {
    const { code, calls } = await runDeploy({
      bootstrap: false, localFunctions, completeInventory: localFunctions.map((fn) => deployed(fn.id)),
      readLimit: async () => 200, envValues: { FUNCTION_CHANGED_FILES: 'changed' },
      selectScope: () => new Set(localFunctions.slice(0, count).map((fn) => fn.id)),
    });
    assert.equal(code, 0);
    assert.deepEqual(calls.map(({ args }) => args[2].split(',').length), sizes);
  }
});

test('a CPU limit that cannot be read keeps ten functions at a time, with one line in the log', async () => {
  const localFunctions = siteOf(25);
  const { code, calls, messages } = await runDeploy({
    bootstrap: false, completeInventory: localFunctions.map((fn) => deployed(fn.id)), localFunctions,
    readLimit: async () => { throw Object.assign(new Error('Permission denied for project secret-name'), { status: 403 }); },
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map(({ args }) => args[2].split(',').length), [10, 10, 5]);
  assert.deepEqual(messages.filter((line) => /CPU limit/.test(line)), ["deploy-functions: could not read the site's CPU limit (403); deploying 10 functions at a time"]);
});

test('a recovery goes ten functions at a time, also under a high limit', async () => {
  const localFunctions = siteOf(30);
  const all = localFunctions.map((fn) => deployed(fn.id));
  const { code, calls } = await runDeploy({
    bootstrap: false, localFunctions, readLimit: async () => 1000,
    inventoryReads: [all, [], [], all],
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map(({ args }) => args[2].split(',').length), [1, 1, 28, 10, 10, 10]);
  // A new site whose first attempt created nothing starts again from an empty inventory.
  const fresh = await runDeploy({
    bootstrap: true, localFunctions, readLimit: async () => 1000,
    inventoryReads: [...Array(7).fill([]), all],
  });
  assert.equal(fresh.code, 0);
  assert.deepEqual(fresh.calls.map(({ args }) => args[2].split(',').length), [1, 1, 28, 10, 10, 10]);
});

test('the CPU limit of the region is read in CPUs', async () => {
  const read = (quotaBuckets) => readCpuLimit(PROJECT, REGION, {
    client: {
      get: async (address) => {
        assert.equal(address, `/projects/${PROJECT}/services/run.googleapis.com/consumerQuotaMetrics/run.googleapis.com%2Fcpu_allocation`);
        return { body: { consumerQuotaLimits: [{ quotaBuckets }] } };
      },
    },
  });
  const everywhere = { effectiveLimit: '200000' };
  assert.equal(await read([everywhere, { effectiveLimit: '1000000', dimensions: { region: REGION } }]), 1000);
  assert.equal(await read([everywhere, { effectiveLimit: '1000000', dimensions: { region: 'europe-west1' } }]), 200);
  assert.equal(await read([{ effectiveLimit: '1000000', dimensions: {} }]), 1000);
  assert.equal(await read([{ effectiveLimit: '-1' }]), Infinity);
  await assert.rejects(read([]), /no CPU limit/);
});

test('a failed batch stops the later batches and names the functions done and not done', async () => {
  const localFunctions = Array.from({ length: 25 }, (_, index) => local(`fn${String(index).padStart(2, '0')}`, false));
  const ids = localFunctions.map((fn) => fn.id);
  const { calls, code, errors, waits } = await runDeploy({
    bootstrap: false,
    completeInventory: localFunctions.map((fn) => deployed(fn.id)),
    localFunctions,
    status: (args, call) => (call === 2 ? 1 : 0),
  });
  assert.equal(code, 1);
  assert.deepEqual(calls.map((call) => call.args), [SCOPED_DEPLOY(...ids.slice(0, 10)), SCOPED_DEPLOY(...ids.slice(10, 20))]);
  assert.deepEqual(waits, []);
  assert.deepEqual(errors.slice(0, 4), [
    'deploy-functions: batch 2/3 failed; later batches did not start.',
    `deploy-functions: done (10): ${ids.slice(0, 10).join(', ')}`,
    `deploy-functions: in the failed batch (10): ${ids.slice(10, 20).join(', ')}`,
    `deploy-functions: not started (5): ${ids.slice(20).join(', ')}`,
  ]);
});

const KEPT_LOCAL = Array.from({ length: 11 }, (_, index) => local(`kept${String(index).padStart(2, '0')}`, false));

async function deployWithRemoved({ retireNames, refuse, status = 0 }) {
  const calls = [];
  const errors = [];
  const handed = [];
  const code = await main({
    readLimit: LOW_LIMIT,
    env: { EVENT_FIREBASE_PROJECT_ID: PROJECT, EVENT_BOOTSTRAP: 'false', EVENT_RETIRE_FUNCTIONS: retireNames },
    log: { log() {}, error: (line) => errors.push(line) },
    verifyCompleteInventory: async () => [
      ...KEPT_LOCAL.map((fn) => deployed(fn.id)), deployed('retiredHttp'), { ...deployed('otherBase'), codebase: 'other' },
    ],
    discoverFunctions: async () => KEPT_LOCAL,
    run: (args, { keep }) => { calls.push({ args, keep }); return { status }; },
    refuse,
    retire: async ({ names, codebase }) => { handed.push({ names, codebase, deploys: calls.length }); return 7; },
  });
  return { calls, code, errors, handed };
}

test('a deployed function that left the code is kept through every batch, and handed over after the deploy is verified', async () => {
  // Unset and empty retire_functions are the ordinary deploy: nothing is named.
  for (const [retireNames, names] of [[undefined, []], ['', []], ['retiredHttp', ['retiredHttp']]]) {
    const { calls, code, handed } = await deployWithRemoved({ retireNames, refuse: () => null });
    assert.equal(code, 7);
    assert.deepEqual(calls, [
      { args: SCOPED_DEPLOY(...KEPT_LOCAL.slice(0, 10).map((fn) => fn.id)), keep: ['retiredHttp(us-central1)'] },
      { args: SCOPED_DEPLOY('kept10'), keep: ['retiredHttp(us-central1)'] },
    ]);
    assert.deepEqual(handed, [{ names, codebase: 'default', deploys: 2 }]);
  }
});

test('the pinned Firebase planner plans no deletion of a removed function under a batch of selectors', async () => {
  const config = [{ codebase: 'default', source: 'functions' }];
  // The CLI deletes only functions it deployed, which carry its label.
  const endpoint = (id) => ({
    id, region: REGION, platform: 'gcfv2', codebase: 'default', httpsTrigger: {}, labels: { 'deployment-tool': 'cli-firebase' },
  });
  const backendOf = (...endpoints) => ({ endpoints: { [REGION]: Object.fromEntries(endpoints.map((e) => [e.id, e])) } });
  const filters = getEndpointFilters({ only: 'functions:kept00,functions:kept01' }, config);
  const { regionalChangesets } = await createDeploymentPlan({
    wantBackend: backendOf(endpoint('kept00'), endpoint('kept01')),
    haveBackend: backendOf(endpoint('kept00'), endpoint('kept01'), endpoint('retiredHttp')),
    codebase: 'default', filters, deleteAll: false,
  });
  assert.deepEqual(Object.values(regionalChangesets).flatMap((change) => change.endpointsToDelete), []);
  // A bare `--only functions` would plan it, which is the question the keep list answers.
  const full = await createDeploymentPlan({
    wantBackend: backendOf(endpoint('kept00')),
    haveBackend: backendOf(endpoint('kept00'), endpoint('retiredHttp')),
    codebase: 'default', filters: getEndpointFilters({ only: 'functions' }, config), deleteAll: false,
  });
  assert.deepEqual(Object.values(full.regionalChangesets).flatMap((change) => change.endpointsToDelete.map((e) => e.id)), ['retiredHttp']);
});

test('a refused retirement stops the run before it deploys or deletes', async () => {
  const { calls, code, errors, handed } = await deployWithRemoved({ retireNames: 'kept03' });
  assert.equal(code, 1);
  assert.deepEqual([calls, handed], [[], []]);
  assert.deepEqual(errors, ['deploy-functions: refusing retire_functions: still in the code: kept03. No function was deployed or deleted.']);
});

test('a failed deploy retires nothing', async () => {
  const { code, handed } = await deployWithRemoved({ retireNames: 'retiredHttp', refuse: () => null, status: 1 });
  assert.equal(code, 1);
  assert.deepEqual(handed, []);
});

test('a forced retry-policy deploy never asks to keep a removed function', async () => {
  const { calls, code } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp'), deployed('retiredHttp')],
    localFunctions: [local('existingHttp', false), local('newRetry', true)],
  });
  assert.equal(code, 0);
  assertNoBareForce(calls);
  assert.deepEqual(calls.map(({ args, options }) => [args.includes('--force'), options.keep]), [
    [true, undefined], [false, ['retiredHttp(us-central1)']],
  ]);
});

// The answer reaches into the pinned CLI, so this runs the CLI's own prompt.
test('the pinned Firebase CLI keeps only the named functions and still refuses any other deletion', async () => {
  const { createRequire } = require('node:module');
  const { installKeepRemoved } = require('./lib/firebase-keep-removed.cjs');
  const firebaseRequire = createRequire(require.resolve('firebase-tools/package.json'));
  const release = fs.readFileSync(firebaseRequire.resolve('./lib/deploy/functions/release/index.js'), 'utf8');
  assert.match(release, /const shouldDelete = await prompts\.promptForFunctionDeletion\(fnsToDelete, options\);\s*if \(!shouldDelete\) \{[\s\S]{0,80}changes\.endpointsToDelete = \[\];/);
  const prompts = firebaseRequire('./lib/deploy/functions/prompts.js');
  const ask = (functions, options = {}) => prompts.promptForFunctionDeletion(functions, { nonInteractive: true, ...options });
  const refused = /deletion cannot proceed in non-interactive mode/;

  await assert.rejects(ask([deployed('retiredHttp')]), refused);
  const restore = installKeepRemoved(firebaseRequire, ['retiredHttp(us-central1)']);
  try {
    assert.equal(await ask([deployed('retiredHttp')]), false);
    // The same name in another region is a function that moved, not a removed one.
    await assert.rejects(ask([deployed('retiredHttp', 'us-east1')]), refused);
    await assert.rejects(ask([deployed('retiredHttp'), deployed('other')]), refused);
    assert.equal(await ask([]), true);
  } finally {
    restore();
  }
  await assert.rejects(ask([deployed('retiredHttp')]), refused);
});

test('the Console codebase deploys in the same batches with its own selectors and keeps removed exports of its own codebase', async () => {
  const readConfig = () => [{ codebase: 'console', source: 'functions' }];
  const consoleDeployed = (id) => ({ ...deployed(id), codebase: 'console' });
  const ok = await runDeploy({
    bootstrap: false, readConfig,
    completeInventory: [consoleDeployed('listOrganizations'), deployed('outsideCodebase')],
    localFunctions: [local('listOrganizations', false)],
  });
  assert.equal(ok.code, 0, ok.errors.join('\n'));
  // A bare id names the default codebase, so the pinned CLI would match nothing.
  assert.deepEqual(ok.calls.map((call) => call.args), [SCOPED_DEPLOY('console:listOrganizations')]);
  const { targetCodebases } = require('firebase-tools/lib/deploy/functions/functionsDeployHelper.js');
  const only = ok.calls[0].args[ok.calls[0].args.indexOf('--only') + 1];
  assert.deepEqual(targetCodebases(readConfig(), getEndpointFilters({ only }, readConfig())), ['console']);
  assert.deepEqual(targetCodebases(readConfig(), getEndpointFilters({ only: 'functions:listOrganizations' }, readConfig())), []);

  const retry = await runDeploy({
    bootstrap: false, readConfig,
    completeInventory: [consoleDeployed('listOrganizations')],
    localFunctions: [local('listOrganizations', false), local('onConsoleWritten', true)],
  });
  assert.equal(retry.code, 0, retry.errors.join('\n'));
  assert.deepEqual(retry.calls.map((call) => call.args), [
    ['deploy', '--only', 'functions:console:onConsoleWritten', '--project', PROJECT, '--non-interactive', '--force'],
    SCOPED_DEPLOY('console:listOrganizations'),
  ]);
  assertNoBareForce(retry.calls);
  const removed = await runDeploy({
    bootstrap: false, readConfig,
    completeInventory: [consoleDeployed('listOrganizations'), consoleDeployed('retiredConsole')],
    deployedInventory: [consoleDeployed('listOrganizations'), consoleDeployed('retiredConsole')],
    localFunctions: [local('listOrganizations', false)],
  });
  assert.equal(removed.code, 0, removed.errors.join('\n'));
  assert.deepEqual(removed.calls.map(({ options }) => options.keep), [['retiredConsole(us-central1)']]);
  assert.match(removed.messages.join('\n'), /retiredConsole\(us-central1\) still runs its old code/);
});

test('new retry policies are accepted ten at a time too', async () => {
  const retry = Array.from({ length: 12 }, (_, index) => local(`onRetry${String(index).padStart(2, '0')}`, true));
  const { calls, code } = await runDeploy({
    bootstrap: false,
    completeInventory: [deployed('existingHttp')],
    localFunctions: [local('existingHttp', false), ...retry],
  });
  assert.equal(code, 0);
  const forced = calls.filter((call) => call.args.includes('--force'));
  assert.deepEqual(forced.map((call) => call.args[call.args.indexOf('--only') + 1].split(',').length), [10, 2]);
  assertNoBareForce(calls);
});

test('the Console firebase.json is a single codebase this script accepts', () => {
  const { readFunctionsConfig } = require('./deploy-functions.cjs');
  const [codebase] = readFunctionsConfig(path.join(__dirname, '..', 'console'));
  assert.equal(codebase.codebase, 'console');
});

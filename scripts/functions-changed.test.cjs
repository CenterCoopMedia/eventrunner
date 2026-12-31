'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { codeChange, configChange, main } = require('./functions-changed.cjs');
const { functionsEnv } = require('./functions-env.cjs');

const RUN = 'a'.repeat(40);
const LIVE = 'b'.repeat(40);
const ATTEMPT = 'c'.repeat(40);
const GLOBS = ['functions/**', 'scripts/functions-env.cjs'];
const SETTINGS = { EVENT_FIREBASE_PROJECT_ID: 'client-prod', EVENT_SLUG: 'summit', EVENT_PUBLIC_URL: 'https://summit.example' };
const wanted = functionsEnv(SETTINGS, '123');

const git = (changed = {}) => (command, args) => {
  assert.equal(command, 'git');
  assert.deepEqual(args.slice(0, 2), ['diff', '--name-only']);
  assert.deepEqual(args.slice(4), ['--', ':(glob)functions/**', ':(glob)scripts/functions-env.cjs']);
  return { status: 0, stdout: changed[args[2]] || '' };
};

const deployedFunction = (name, { env = Object.fromEntries(wanted), secrets = [], state = 'ACTIVE' } = {}) => ({
  name: `projects/client-prod/locations/us-central1/functions/${name}`,
  state,
  serviceConfig: { environmentVariables: { ...env, FIREBASE_CONFIG: '{}' }, secretEnvironmentVariables: secrets },
});

const reader = (functions, latest = {}) => async (url) => {
  if (url.startsWith('https://cloudfunctions.googleapis.com/v2/projects/client-prod/locations/-/functions')) return { functions };
  const secret = url.match(/secrets\/([^/]+)\/versions\/latest$/)?.[1];
  assert.ok(secret in latest, url);
  return { name: `projects/123/secrets/${secret}/versions/${latest[secret]}` };
};

test('code: a deploy runs with no deployed SHA, or when any deployed SHA differs on the functions surface', () => {
  assert.match(codeChange({ deployedSHAs: [], runSHA: RUN, globs: GLOBS, run: git() }), /no complete deploy/);
  assert.equal(codeChange({ deployedSHAs: [RUN], runSHA: RUN, globs: GLOBS, run: git() }), '');
  assert.equal(codeChange({ deployedSHAs: [LIVE, ATTEMPT], runSHA: RUN, globs: GLOBS, run: git() }), '');
  const reason = codeChange({ deployedSHAs: [LIVE, ATTEMPT], runSHA: RUN, globs: GLOBS, run: git({ [ATTEMPT]: 'functions/a.cjs\nfunctions/b.cjs\n' }) });
  assert.equal(reason, `functions/a.cjs and 1 more changed since ${ATTEMPT}`);
  assert.throws(() => codeChange({ deployedSHAs: [LIVE], runSHA: RUN, globs: GLOBS, run: () => ({ status: 128 }) }), /cannot compare/);
  assert.throws(() => codeChange({ deployedSHAs: ['main'], runSHA: RUN, globs: GLOBS, run: git() }), /invalid deployed SHA/);
});

test('settings: a deploy runs when any function has other EVENT_ env, a removed key, an older secret, or is not active', async () => {
  const secrets = [{ key: 'STRIPE_KEY', projectId: '123', secret: 'STRIPE_KEY', version: '3' }];
  const same = [deployedFunction('a', { secrets }), deployedFunction('b')];
  assert.equal(await configChange({ projectId: 'client-prod', wanted, readJson: reader(same, { STRIPE_KEY: '3' }) }), '');
  assert.equal(await configChange({ projectId: 'client-prod', wanted, readJson: reader(same, { STRIPE_KEY: '4' }) }), 'a reads an older version of STRIPE_KEY');

  const moved = { ...Object.fromEntries(wanted), EVENT_PUBLIC_URL: 'https://old.example' };
  assert.equal(await configChange({ projectId: 'client-prod', wanted, readJson: reader([deployedFunction('a'), deployedFunction('b', { env: moved })]) }), 'EVENT_PUBLIC_URL differs on b');
  const stale = { ...Object.fromEntries(wanted), EVENT_DEPLOYED_AT: '2026-12-01T00:00:00Z' };
  assert.equal(await configChange({ projectId: 'client-prod', wanted, readJson: reader([deployedFunction('a', { env: stale })]) }), 'EVENT_DEPLOYED_AT is still set on a');
  assert.equal(await configChange({ projectId: 'client-prod', wanted, readJson: reader([deployedFunction('a', { state: 'FAILED' })]) }), 'a is not active');
  assert.equal(await configChange({ projectId: 'client-prod', wanted, readJson: reader([]) }), 'no functions are deployed');
  await assert.rejects(configChange({ projectId: 'client-prod', wanted, readJson: async () => ({ unreachable: ['europe-west1'] }) }), /unreachable/);
});

test('compare only active functions after a layout switch and detect an absent group', async () => {
  const activeIds = new Set(['siteHttpA', 'ticketingWebhook']);
  const retained = {
    name: 'projects/client-prod/locations/us-central1/functions/oldDirect',
    get state() { throw new Error('a retained function must not be read'); },
    get serviceConfig() { throw new Error('retained secrets must not be checked'); },
  };
  const active = [deployedFunction('siteHttpA'), deployedFunction('ticketingWebhook')];
  assert.equal(await configChange({ projectId: 'client-prod', wanted, activeIds, readJson: reader([retained, ...active]) }), '');
  assert.equal(await configChange({ projectId: 'client-prod', wanted, activeIds, readJson: reader([retained, active[1]]) }), 'siteHttpA is missing');
});

test('the decision skips only after both checks pass, and anything unreadable deploys', async () => {
  const decide = async ({ readStatus = 200, functions = [deployedFunction('a')] } = {}) => {
    const outputs = [];
    const messages = [];
    await main({
      env: { ...SETTINGS, EVENT_DEPLOY_SHA: RUN, EVENT_DEPLOYED_SHAS: LIVE, GITHUB_OUTPUT: '/out' },
      run: (command, args) => {
        if (command === 'git') return { status: 0, stdout: '' };
        if (args[0] === 'auth') return { status: 0, stdout: 'token\n' };
        return { status: 0, stdout: '123\n' };
      },
      fetch: async (url, options) => {
        assert.equal(options.headers.Authorization, 'Bearer token');
        return { ok: readStatus === 200, status: readStatus, json: async () => reader(functions)(url) };
      },
      writeOutput: (file, text) => outputs.push([file, text]),
      log: { log: (message) => messages.push(message) },
    });
    return { outputs, messages: messages.join('\n') };
  };
  const skip = await decide();
  assert.deepEqual(skip.outputs, [['/out', 'functions=false\n']]);
  assert.match(skip.messages, /Skip functions/);
  const denied = await decide({ readStatus: 403 });
  assert.deepEqual(denied.outputs, [['/out', 'functions=true\n']]);
  assert.match(denied.messages, /cannot verify \(HTTP 403 from \/v2\/projects\/client-prod\/locations\/-\/functions\)/);
  assert.ok(!denied.messages.includes('token'));
});

test('a narrow deploy requires one completed baseline, unchanged settings and an existing source file', async () => {
  const file = 'functions/src/admin/invoices.cjs';
  const testFile = 'functions/src/admin/invoices.test.cjs';
  const env = { ...SETTINGS, EVENT_HTTP_LAYOUT: 'grouped-v1', EVENT_DEPLOY_SHA: RUN, FUNCTION_DEPLOY_IDS: '["invoiceAdmin"]' };
  const expected = Object.fromEntries(functionsEnv(env, '123'));
  async function decide({ settings = expected, history = LIVE, status = 'M', paths = [file, testFile] } = {}) {
    const outputs = [];
    await main({
      env: { ...env, EVENT_DEPLOYED_SHAS: history },
      run: (command, args) => {
        if (command === 'git') {
          const stdout = args.includes('--name-status') ? `${status}\t${file}\n` : `${paths.join('\n')}\n`;
          return { status: 0, stdout };
        }
        return { status: 0, stdout: args[0] === 'auth' ? 'token\n' : '123\n' };
      },
      fetch: async () => ({ ok: true, json: async () => ({ functions: [deployedFunction('invoiceAdmin', { env: settings })] }) }),
      writeOutput: (_, value) => outputs.push(value),
      log: { log() {} },
    });
    return outputs;
  }
  assert.deepEqual(await decide(), ['functions=true\n', `changed-function-files=["${file}"]\n`]);
  assert.deepEqual(await decide({ settings: { ...expected, EVENT_PUBLIC_URL: 'https://previous.example' } }), ['functions=true\n']);
  assert.deepEqual(await decide({ history: `${LIVE} ${ATTEMPT}` }), ['functions=true\n']);
  assert.deepEqual(await decide({ status: 'A' }), ['functions=true\n']);
  assert.deepEqual(await decide({ paths: [file, 'packages/shared/src/a.cjs'] }), ['functions=true\n']);
});

test('the env file keeps its defaults and writes the publisher job only when enabled', () => {
  assert.equal(wanted.get('EVENT_COMPUTE_SERVICE_ACCOUNT'), '123-compute@developer.gserviceaccount.com');
  assert.equal(wanted.get('EVENT_FIREBASE_REGION'), 'us-central1');
  assert.equal(wanted.get('EVENT_HOSTING_SITE'), 'client-prod');
  assert.equal(wanted.get('EVENT_APP_CHECK_ENFORCED'), 'false');
  assert.equal(wanted.get('EVENT_OTP_SEND_CEILING_PER_HOUR'), '500');
  assert.equal(wanted.get('EVENT_STRIPE_MODE'), '');
  assert.equal(wanted.has('EVENT_SITE_PUBLISHER_JOB'), false);
  assert.equal(functionsEnv({ ...SETTINGS, EVENT_SITE_PUBLISHER_ENABLED: 'true' }, '123').get('EVENT_SITE_PUBLISHER_JOB'), 'site-publisher');
});

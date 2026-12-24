'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkFunctionsState } = require('./functions-state.cjs');

const LOCATION = 'projects/demo-run-of-show/locations/us-central1';
const PUBLIC = { bindings: [{ role: 'roles/run.invoker', members: ['allUsers'] }] };

function service(name, over = {}) {
  return {
    name: `${LOCATION}/services/${name.toLowerCase()}`,
    terminalCondition: { state: 'CONDITION_SUCCEEDED' },
    latestReadyRevision: `r/${name}-2`,
    latestCreatedRevision: `r/${name}-2`,
    trafficStatuses: [{ type: 'TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST', percent: 100 }],
    ...over,
  };
}

function fn(name, over = {}) {
  return {
    name: `${LOCATION}/functions/${name}`, environment: 'GEN_2', state: 'ACTIVE',
    serviceConfig: { service: `${LOCATION}/services/${name.toLowerCase()}` }, ...over,
  };
}

// `reads` holds one site per read of the lists; the last one repeats.
async function check(t, reads, { policies = {}, endpoints = ['sendOtpCode', 'cmsPublish'], answer } = {}) {
  const urls = [];
  let round = -1;
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    const url = new URL(address);
    urls.push(address);
    assert.match(url.hostname, /^(run|cloudfunctions)\.googleapis\.com$/, 'only Google is asked, never a function');
    assert.equal(options.headers.Authorization, 'Bearer token');
    const own = answer?.(url, urls.length);
    if (own) return own;
    if (url.pathname.endsWith('/functions')) round += 1;
    const site = reads[Math.min(Math.max(round, 0), reads.length - 1)];
    if (url.pathname.endsWith('/functions')) return Response.json({ functions: site.functions });
    if (url.pathname.endsWith('/services')) return Response.json({ services: site.services });
    const name = url.pathname.match(/services\/([^:]+):getIamPolicy$/)[1];
    return Response.json(policies[name] ?? PUBLIC);
  });
  let clock = 0;
  const result = await checkFunctionsState({
    projectId: 'demo-run-of-show', region: 'us-central1', endpoints, token: 'token',
    now: () => clock, wait: async (ms) => { clock += ms; },
  });
  return { ...result, urls, clock };
}

const ready = () => ({
  functions: [fn('sendOtpCode'), fn('cmsPublish'), fn('cleanupStrandedPublishRows'),
    fn('onUserCreated', { environment: 'GEN_1', serviceConfig: {} })],
  services: [service('sendOtpCode'), service('cmsPublish'), service('cleanupStrandedPublishRows')],
});

test('a ready site passes on one read, and a scheduled function need not be public', async (t) => {
  const { count, problems, urls, clock } = await check(t, [ready()], { policies: { cleanupstrandedpublishrows: {} } });
  assert.deepEqual({ count, problems, clock }, { count: 4, problems: [], clock: 0 });
  assert.equal(urls.length, 4, 'two lists and one policy for each public function');
});

for (const [what, change, expected] of [
  ['a missing function', (site) => { site.functions.splice(1, 1); }, 'cmsPublish: is not deployed'],
  ['a failed function', (site) => { site.functions[1].state = 'FAILED'; }, 'cmsPublish: its state is FAILED'],
  ['a failed background function', (site) => { site.functions[3].state = 'FAILED'; }, 'onUserCreated: its state is FAILED'],
  ['a missing service', (site) => { site.services.splice(1, 1); }, 'cmsPublish: has no Cloud Run service'],
  ['a revision that is not ready', (site) => { site.services[1].terminalCondition.state = 'CONDITION_FAILED'; }, 'cmsPublish: its newest revision is not ready'],
  ['an older ready revision', (site) => { site.services[1].latestReadyRevision = 'r/cmsPublish-1'; }, 'cmsPublish: an older revision is ready, the newest is not'],
  ['split traffic', (site) => { site.services[1].trafficStatuses[0].percent = 50; }, 'cmsPublish: its newest revision does not get all requests'],
  ['traffic pinned to one revision', (site) => { site.services[1].trafficStatuses[0].type = 'TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION'; }, 'cmsPublish: its newest revision does not get all requests'],
]) {
  test(`${what} is named after the wait`, async (t) => {
    const site = ready();
    change(site);
    const { problems, clock } = await check(t, [site]);
    assert.deepEqual(problems, [expected]);
    assert.equal(clock, 90_000);
  });
}

test('a function that the public may not call is named', async (t) => {
  const { problems } = await check(t, [ready()], {
    policies: { cmspublish: { bindings: [{ role: 'roles/run.invoker', members: ['serviceAccount:a@example.com'] }] } },
  });
  assert.deepEqual(problems, ['cmsPublish: the public may not call it, so every request gets 403']);
});

test('a function that is still deploying passes when it is ready', async (t) => {
  const deploying = ready();
  deploying.functions[1].state = 'DEPLOYING';
  const { problems, clock } = await check(t, [deploying, deploying, ready()]);
  assert.deepEqual({ problems, clock }, { problems: [], clock: 10_000 });
});

test('a refused read fails the check, and a temporary one is read again', async (t) => {
  const busy = await check(t, [ready()], { answer: (_url, call) => (call === 1 ? new Response(null, { status: 503 }) : null) });
  assert.deepEqual(busy.problems, []);
  t.mock.restoreAll();
  await assert.rejects(check(t, [ready()], {
    answer: (url) => (url.pathname.endsWith(':getIamPolicy') ? new Response(null, { status: 403 }) : null),
  }), /HTTP 403 from run\.googleapis\.com/);
});

test('every page of a list is read', async (t) => {
  const site = ready();
  const { count, problems } = await check(t, [site], {
    answer: (url) => {
      if (!url.pathname.endsWith('/functions')) return null;
      return url.searchParams.get('pageToken') === 'next'
        ? Response.json({ functions: site.functions.slice(1) })
        : Response.json({ functions: site.functions.slice(0, 1), nextPageToken: 'next' });
    },
  });
  assert.deepEqual({ count, problems }, { count: 4, problems: [] });
});

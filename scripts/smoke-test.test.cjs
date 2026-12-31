'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { CALLED, buildSmokeUrls, main, probe, runChecks } = require('./smoke-test.cjs');
const { MAX_ATTEMPTS } = require('./lib/google-fetch.cjs');
const { endpoints } = require('../.github/smoke-endpoints.json');
const { createDeliveryWebhookHandler } = require('../functions/src/email/send.cjs');

// Run the real method guards. Null dependencies make an accidental POST fail
// before it can authenticate a delivery or write data.
const webhooks = {
  emailDeliveryWebhook: createDeliveryWebhookHandler({ db: null, provider: null }),
};
const PUBLIC_URL = 'https://summit.example.org';
const SIGNED_IN = { readToken: () => 'token', now: () => 0, wait: async () => { throw new Error('a ready site needs no wait'); } };

// Google's answers for a site where every reviewed function is ready.
function googleAnswer(address, { broken, deployed = endpoints } = {}) {
  const url = new URL(address);
  if (!url.hostname.endsWith('.googleapis.com')) return null;
  if (url.pathname.endsWith(':getIamPolicy')) {
    return Response.json({ bindings: [{ role: 'roles/run.invoker', members: ['allUsers'] }] });
  }
  if (url.pathname.endsWith('/functions')) {
    return Response.json({
      functions: deployed.map((name) => ({
        name: `f/${name}`, state: name === broken ? 'FAILED' : 'ACTIVE', serviceConfig: { service: `s/${name}` },
      })),
    });
  }
  return Response.json({
    services: deployed.map((name) => ({
      name: `s/${name}`, terminalCondition: { state: 'CONDITION_SUCCEEDED' },
      latestReadyRevision: 'r', latestCreatedRevision: 'r',
      trafficStatuses: [{ type: 'TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST', percent: 100 }],
    })),
  });
}

async function runSmoke(t, { failedEndpoint, status, networkError, publicStatus = 200 } = {}) {
  const requests = [];
  const preflighted = new Set();
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const google = googleAnswer(url);
    if (google) return google;
    requests.push({ url, ...options });
    if (url === PUBLIC_URL) return new Response(null, { status: publicStatus });
    const name = new URL(url).pathname.slice(1);
    if (!preflighted.has(url)) {
      preflighted.add(url);
      if (name === failedEndpoint) return new Response(null, { status: 204 });
    }
    if (name === failedEndpoint) {
      if (networkError) throw new Error('Connection failed');
      return new Response(null, { status });
    }
    if (Object.hasOwn(webhooks, name)) {
      const res = {
        statusCode: null,
        set() { return this; },
        status(code) { this.statusCode = code; return this; },
        json() { return this; },
      };
      await webhooks[name]({ method: options.method }, res);
      assert.equal(res.statusCode, 405, `${name} rejects OPTIONS`);
      return new Response(null, { status: res.statusCode });
    }
    return new Response(null, { status: 204 });
  });

  const exitCode = await main([
    '--region', 'us-central1', '--project-id', 'demo-run-of-show',
    '--public-url', PUBLIC_URL,
  ], SIGNED_IN);
  const failedUrls = console.log.mock.calls
    .map(({ arguments: [line] }) => line)
    .filter((line) => line.startsWith('FAIL'))
    .map((line) => line.trim().split(/\s+/)[2]);
  const expectedFailures = failedEndpoint
    ? [`https://us-central1-demo-run-of-show.cloudfunctions.net/${failedEndpoint}`]
    : publicStatus >= 400 ? [PUBLIC_URL] : [];
  assert.deepEqual(failedUrls, expectedFailures);
  const preflights = [...CALLED.keys()].map((name) => ({
    url: `https://us-central1-demo-run-of-show.cloudfunctions.net/${name}`,
    method: 'OPTIONS',
    redirect: 'manual',
  }));
  const expected = [...preflights, { url: PUBLIC_URL, method: 'GET', redirect: 'manual' }, ...preflights];
  assert.deepEqual(requests.map(({ signal, ...request }) => {
    assert.ok(signal instanceof AbortSignal);
    return request;
  }), expected);
  return exitCode;
}

test('smoke calls only the short list, and accepts the real POST-only guard', async (t) => {
  assert.equal(await runSmoke(t), 0);
});

test('grouped smoke checks deployed service IDs and calls their browser routes', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'smoke-route-map-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = path.join(dir, 'routes.json');
  const routes = Object.fromEntries(endpoints.map((name) => [name, name]));
  routes.bookmarkSession = 'siteHttpShared';
  routes.ticketingCatalog = 'siteHttpShared';
  writeFileSync(file, JSON.stringify(routes));
  const deployed = [...new Set(Object.values(routes))];
  const requests = [];
  t.mock.method(console, 'log', () => {});
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const google = googleAnswer(url, { deployed });
    if (google) return google;
    requests.push(url);
    if (url === PUBLIC_URL) return new Response(null, { status: 200 });
    assert.equal(options.method, 'OPTIONS');
    return new Response(null, { status: url.endsWith('/emailDeliveryWebhook') ? 405 : 204 });
  });
  assert.equal(await main([
    '--region', 'us-central1', '--project-id', 'demo-run-of-show',
    '--public-url', PUBLIC_URL, '--http-routes-file', file,
  ], { ...SIGNED_IN, env: { EVENT_HTTP_LAYOUT: 'grouped-v1' } }), 0);
  assert.deepEqual([...new Set(requests)].sort(), [
    PUBLIC_URL,
    `${PUBLIC_URL}/_api/bookmarkSession`,
    `${PUBLIC_URL}/_api/sendOtpCode`,
    `${PUBLIC_URL}/_api/ticketingCatalog`,
    'https://us-central1-demo-run-of-show.cloudfunctions.net/emailDeliveryWebhook',
  ].sort());
});

test('the called functions are few, and all on the reviewed list', () => {
  // 216 calls held 198 of a site's 200 CPUs (#2294).
  assert.ok(CALLED.size <= 5);
  for (const name of CALLED.keys()) assert.ok(endpoints.includes(name), name);
});

test('a function that Google reports as failed stops the check before any call', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    const google = googleAnswer(url, { broken: 'cmsPublish' });
    assert.ok(google, `no call may go to ${url}`);
    return google;
  });
  let clock = 0;
  const code = await main(['--region', 'us-central1', '--project-id', 'demo-run-of-show', '--public-url', PUBLIC_URL],
    { readToken: () => 'token', now: () => clock, wait: async (ms) => { clock += ms; } });
  assert.equal(code, 1);
  assert.deepEqual(console.log.mock.calls.map(({ arguments: [line] }) => line), ['FAIL state  cmsPublish: its state is FAILED']);
});

for (const failure of ['transport', 'unavailable']) {
  test(`a check never retries a transient ${failure} failure`, async (t) => {
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1;
      if (calls === 1) {
        if (failure === 'transport') throw new Error('Connection reset');
        return new Response(null, { status: 503 });
      }
      return new Response(null, { status: 204 });
    });
    const result = await probe(PUBLIC_URL, { method: 'OPTIONS' });
    assert.equal(result.ok, false);
    assert.equal(result.status, failure === 'transport' ? null : 503);
    assert.equal(calls, 1);
  });
}

test('a request with no response is aborted on its only attempt', { timeout: 5000 }, async (t) => {
  let aborted = 0;
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { aborted += 1; reject(signal.reason); }, { once: true });
  }));
  const result = await probe(PUBLIC_URL, { timeoutMs: 5 });
  assert.equal(result.ok, false);
  assert.equal(result.status, null);
  assert.equal(result.error, 'request timed out after 5 ms');
  assert.equal(aborted, 1);
});

test('a transient response never retries a method that can write', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  assert.equal((await probe(PUBLIC_URL, { method: 'POST' })).ok, false);
  assert.equal(fetch.mock.calls.length, 1);
});

for (const name of [...Object.keys(webhooks), 'sendOtpCode']) {
  for (const status of [404, 500, 503]) {
    test(`smoke fails when ${name} returns ${status}`, async (t) => {
      assert.equal(await runSmoke(t, { failedEndpoint: name, status }), 1);
    });
  }
  test(`smoke fails when ${name} has no response`, async (t) => {
    assert.equal(await runSmoke(t, { failedEndpoint: name, networkError: true }), 1);
  });
}

test('smoke rejects 405 from a browser handler', async (t) => {
  assert.equal(await runSmoke(t, { failedEndpoint: 'sendOtpCode', status: 405 }), 1);
});

for (const publicStatus of [200, 302, 404, 405, 500]) {
  test(`public GET keeps its existing behavior for ${publicStatus}`, async (t) => {
    assert.equal(await runSmoke(t, { publicStatus }), publicStatus < 400 ? 0 : 1);
  });
}

async function smokeServer(t, statuses) {
  const requests = [];
  const counts = new Map();
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const count = counts.get(req.url) || 0;
    counts.set(req.url, count + 1);
    const sequence = statuses[req.url] || [200];
    const answer = sequence[Math.min(count, sequence.length - 1)];
    // 'reset' drops the connection without an answer, as a broken socket does.
    if (answer === 'reset') return req.socket.destroy();
    res.writeHead(answer);
    res.end();
  });
  t.after(() => new Promise((resolve, reject) => {
    server.closeAllConnections();
    server.close((err) => (err ? reject(err) : resolve()));
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const checks = [
    { url: `${base}/public`, method: 'GET' },
    ...Object.keys(statuses).map((pathname) => ({
      url: `${base}${pathname}`,
      method: 'OPTIONS',
      expectedStatus: pathname === '/emailDeliveryWebhook' ? 405 : undefined,
    })),
  ];
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  return { checks, requests, counts, base };
}

test('HTTP: immediately ready endpoints run every check once', { timeout: 5000 }, async (t) => {
  const { checks, requests, counts } = await smokeServer(t, {
    '/getSentEmail': [204],
    '/emailDeliveryWebhook': [405],
  });
  assert.equal(await runChecks(checks), 0);
  assert.equal(counts.get('/getSentEmail'), 2, 'one readiness request and one check');
  assert.equal(counts.get('/emailDeliveryWebhook'), 2, '405 is ready and an accepted webhook check');
  assert.equal(counts.get('/public'), 1);
  assert.equal(requests.indexOf('GET /public'), 2, 'all endpoints ready before any check');
});

test('HTTP: a rollout 500 then 204 becomes ready within the bound', { timeout: 5000 }, async (t) => {
  const { checks, requests, counts } = await smokeServer(t, {
    '/getSentEmail': [500, 204],
    '/sendOtpCode': [204],
  });
  assert.equal(await runChecks(checks, { timeoutMs: 1000, intervalMs: 20 }), 0);
  assert.equal(counts.get('/getSentEmail'), 3, 'two readiness requests and one check');
  assert.equal(counts.get('/sendOtpCode'), 2, 'ready endpoints leave the wait set');
  assert.equal(counts.get('/public'), 1);
  assert.equal(requests.indexOf('GET /public'), 3);
});

test('persistent 500s time out naming only endpoints never ready', { timeout: 5000 }, async (t) => {
  const base = 'https://smoke.example.test';
  const statuses = new Map([['/getSentEmail', 500], ['/sendOtpCode', 503], ['/emailDeliveryWebhook', 405]]);
  const requests = [];
  const counts = new Map();
  const checks = [
    { url: `${base}/public`, method: 'GET' },
    ...[...statuses.keys()].map((pathname) => ({ url: `${base}${pathname}`, method: 'OPTIONS' })),
  ];
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  // This checks readiness diagnostics, without a final HTTP request racing its
  // own deadline. The HTTP rollout covers transport; the probe-abort case
  // separately checks a request that never responds.
  t.mock.method(globalThis, 'fetch', async (url, { method }) => {
    const pathname = new URL(url).pathname;
    requests.push(`${method} ${pathname}`);
    counts.set(pathname, (counts.get(pathname) || 0) + 1);
    return new Response(null, { status: statuses.get(pathname) ?? 200 });
  });
  // A virtual clock: each wait moves it forward by exactly what was asked, so
  // the test can show where the readiness phase ends on any runner.
  let clock = 0;
  const waits = [];
  const wait = async (ms) => { waits.push(ms); clock += ms; };
  assert.equal(await runChecks(checks, { timeoutMs: 250, intervalMs: 20, now: () => clock, wait }), 1);
  assert.equal(clock, 250, 'the readiness phase ends at its deadline, not after it');
  assert.ok(waits.every((ms) => ms <= 20), `waits ${JSON.stringify(waits)}`);
  assert.deepEqual(console.error.mock.calls.map(({ arguments: [line] }) => line), [
    `smoke-test: readiness timeout; endpoints never ready: ${base}/getSentEmail, ${base}/sendOtpCode`,
  ]);
  assert.equal(counts.get('/emailDeliveryWebhook'), 1);
  assert.ok(!requests.includes('GET /public'), 'no checks run after readiness times out');
  assert.deepEqual(console.log.mock.calls.map(({ arguments: [line] }) => line), [
    'smoke-test: getSentEmail was not ready at first (500 x13); still not ready after 0.3 s',
    'smoke-test: sendOtpCode was not ready at first (503 x13); still not ready after 0.3 s',
    `FAIL 500  ${base}/getSentEmail`,
    `FAIL 503  ${base}/sendOtpCode`,
  ]);
});

test('a late endpoint is named with its answers and the time it took', async (t) => {
  const base = 'https://smoke.example.test';
  const answers = { '/late': [503, 503, 500, 204, 503], '/ready': [204] };
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    const list = answers[new URL(url).pathname] ?? [500];
    return new Response(null, { status: list.length > 1 ? list.shift() : list[0] });
  });
  let clock = 0;
  const checks = [
    { url: `${base}/`, method: 'GET' },
    { url: `${base}/late`, method: 'OPTIONS' },
    { url: `${base}/ready`, method: 'OPTIONS' },
  ];
  assert.equal(await runChecks(checks, { now: () => clock, wait: async (ms) => { clock += ms; } }), 1);
  assert.deepEqual(console.log.mock.calls.map(({ arguments: [line] }) => line), [
    'smoke-test: late was not ready at first (503 x2, 500 x1); ready after 6.0 s',
    `FAIL 500  ${base}/`,
    `FAIL 503  ${base}/late  late had passed readiness, then failed its one check`,
    `ok   204  ${base}/ready`,
  ]);
});

test('HTTP: a check whose connection breaks after readiness is sent again and passes', { timeout: 5000 }, async (t) => {
  const { checks, counts } = await smokeServer(t, {
    '/getSentEmail': [204, 'reset', 204],
    '/sendOtpCode': [204, 'reset', 'reset', 204],
  });
  const waits = [];
  assert.equal(await runChecks(checks, { wait: async (delay) => { waits.push(delay); } }), 0);
  assert.equal(counts.get('/getSentEmail'), 3, 'readiness, the broken check, its repeat');
  assert.equal(counts.get('/sendOtpCode'), 4, 'two breaks in a row are still sent again');
  assert.equal(counts.get('/public'), 1);
  assert.deepEqual(waits, [2000, 2000, 4000]);
  assert.equal(console.error.mock.calls.length, 3, 'each repeat is logged');
});

test('HTTP: a check that never gets an answer fails after the bounded attempts', { timeout: 5000 }, async (t) => {
  const { checks, counts, base } = await smokeServer(t, { '/getSentEmail': [204, 'reset'] });
  assert.equal(await runChecks(checks, { wait: async () => {} }), 1);
  assert.equal(counts.get('/getSentEmail'), 1 + MAX_ATTEMPTS);
  assert.ok(console.log.mock.calls.some(({ arguments: [line] }) => line.startsWith(`FAIL ERR  ${base}/getSentEmail  (fetch failed)`)));
});

test('HTTP: a real 500 after readiness fails without retrying the check', { timeout: 5000 }, async (t) => {
  const { checks, counts, base } = await smokeServer(t, {
    '/getSentEmail': [204, 500, 204],
    '/sendOtpCode': [204],
  });
  assert.equal(await runChecks(checks), 1);
  assert.equal(counts.get('/getSentEmail'), 2, 'a retry would hide the real 500');
  assert.equal(counts.get('/sendOtpCode'), 2, 'remaining checks still run once');
  assert.equal(counts.get('/public'), 1);
  assert.ok(console.log.mock.calls.some(({ arguments: [line] }) => line
    === `FAIL 500  ${base}/getSentEmail  getSentEmail had passed readiness, then failed its one check`));
});

test('buildSmokeUrls composes the Cloud Functions domain per endpoint', () => {
  const urls = buildSmokeUrls({
    region: 'us-central1',
    projectId: 'cjs2027-prod',
    endpoints: ['getSentEmail', 'sendOtpCode'],
  });
  assert.deepEqual(urls, [
    'https://us-central1-cjs2027-prod.cloudfunctions.net/getSentEmail',
    'https://us-central1-cjs2027-prod.cloudfunctions.net/sendOtpCode',
  ]);
});

test('buildSmokeUrls rejects missing region, project, or endpoints', () => {
  assert.throws(() => buildSmokeUrls({ projectId: 'p', endpoints: ['a'] }));
  assert.throws(() => buildSmokeUrls({ region: 'r', endpoints: ['a'] }));
  assert.throws(() => buildSmokeUrls({ region: 'r', projectId: 'p', endpoints: [] }));
  assert.throws(() => buildSmokeUrls({ region: 'r', projectId: 'p', endpoints: [''] }));
});

test('grouped smoke probes use the browser path and keep provider URLs direct', () => {
  const routes = { bookmarkSession: 'siteHttpCore', emailDeliveryWebhook: 'emailDeliveryWebhook' };
  assert.deepEqual(buildSmokeUrls({
    region: 'us-east1',
    projectId: 'event-demo',
    publicUrl: 'https://event-demo.web.app',
    endpoints: Object.keys(routes),
    routes,
  }), [
    'https://event-demo.web.app/_api/bookmarkSession',
    'https://us-east1-event-demo.cloudfunctions.net/emailDeliveryWebhook',
  ]);
  assert.deepEqual(buildSmokeUrls({
    region: 'us-east1', projectId: 'event-demo', publicUrl: 'https://events.example.org/demo/',
    hostingSite: 'event-demo-site', endpoints: ['bookmarkSession'], routes,
  }), ['https://event-demo-site.web.app/_api/bookmarkSession']);
});

test('first-deploy smoke checks the native app pages when the custom host is unavailable', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const commit = 'a'.repeat(40);
  const native = 'https://demo-run-of-show.web.app';
  const reads = [];
  let homeStatus = 200;
  const page = '<link href="/assets/index-a.js" data-app-entry><div id="root"></div>';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const google = googleAnswer(url);
    if (google) return google;
    if (options?.method === 'OPTIONS') return new Response(null, { status: CALLED.get(new URL(url).pathname.slice(1)) || 204 });
    const { origin, pathname } = new URL(url);
    assert.equal(origin, native);
    reads.push(pathname);
    if (pathname === '/version.json') return Response.json({ commit });
    return new Response(pathname.endsWith('.js') ? 'export {}' : page, { status: pathname === '/' ? homeStatus : 200 });
  });
  const run = (sha) => main(['--region', 'us-central1', '--project-id', 'demo-run-of-show', '--public-url', native, '--commit', sha],
    { ...SIGNED_IN, wait: async () => {} });
  assert.equal(await run(commit), 0);
  assert.deepEqual(reads, ['/version.json', '/', '/assets/index-a.js', '/schedule', '/speakers', '/admin']);
  assert.equal(await run('main'), 2);
  homeStatus = 500;
  assert.equal(await run(commit), 1);
});

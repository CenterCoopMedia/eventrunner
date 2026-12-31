'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGoogleFetch, QUOTA_WAIT_MS, MAX_ATTEMPTS } = require('./google-fetch.cjs');

const FUNCTIONS = 'https://cloudfunctions.googleapis.com';
const RUN = 'https://run.googleapis.com';
const PACING = { functionsOrigins: [FUNCTIONS], runOrigin: RUN };
const quiet = { warn() {} };

test('function lifecycle writes and invoker writes share one Cloud Run budget', async () => {
  let clock = 0;
  const writes = [];
  const paced = createGoogleFetch(async (url) => {
    const { origin, pathname } = new URL(url);
    writes.push({ origin, pathname, at: clock });
    return new Response('{}');
  }, { ...PACING, now: () => clock, wait: async (delay) => { clock += delay; }, log: quiet });
  const requests = Array.from({ length: 140 }, (_, index) => [
    paced(index % 2
      ? `${FUNCTIONS}/v2/projects/demo/locations/us-central1/functions`
      : `${FUNCTIONS}/v1/projects/demo/locations/us-central1/functions:generateUploadUrl`, { method: 'POST' }),
    paced(`${RUN}/v1/projects/demo/locations/us-central1/services/handler${index}:setIamPolicy`, { method: 'POST', body: '{}' }),
  ]).flat();
  await Promise.all(requests);
  assert.equal(writes.length, 280);
  const functions = writes.filter(({ origin }) => origin === FUNCTIONS);
  const run = writes.filter(({ origin, pathname }) => origin === RUN || (origin === FUNCTIONS && pathname.startsWith('/v2/')));
  for (const [group, spacing, minuteLimit] of [[functions, 1850, 33], [run, 1500, 40]]) {
    for (let index = 1; index < group.length; index += 1) {
      assert.ok(group[index].at - group[index - 1].at >= spacing);
    }
    for (const write of group) {
      assert.ok(group.filter((other) => other.at >= write.at && other.at < write.at + 60_000).length <= minuteLimit);
    }
  }
  for (const write of functions) {
    assert.ok(functions.filter((other) => other.at >= write.at && other.at < write.at + 100_000).length <= 55);
  }
});

test('reads and other providers retain the original request and response without waiting', async () => {
  const options = { method: 'POST', body: 'private-request-sentinel' };
  const response = new Response('private-response-sentinel');
  const calls = [];
  const paced = createGoogleFetch(async (...args) => { calls.push(args); return response; }, {
    ...PACING, wait: async () => assert.fail('unrelated requests must not wait'), log: quiet,
  });
  assert.equal(await paced(`${FUNCTIONS}/v2/operations/read`, { method: 'GET' }), response);
  assert.equal(await paced('https://storage.googleapis.com/upload', options), response);
  assert.equal(calls[1][1], options);
});

test('quota responses wait out the full window and retain the final response after bounded retries', async () => {
  for (const statuses of [[429, 200], [429, 429, 429], [403]]) {
    let clock = 0;
    const starts = [];
    const logs = [];
    const responses = statuses.map((status) => new Response('private-response-sentinel', { status }));
    const options = { method: 'PATCH', body: 'private-body-sentinel', headers: { Authorization: 'private-header-sentinel' } };
    const paced = createGoogleFetch(async (_url, supplied) => {
      assert.equal(supplied, options);
      starts.push(clock);
      return responses[starts.length - 1];
    }, { ...PACING, now: () => clock, wait: async (delay) => { clock += delay; }, log: { warn: (message) => logs.push(message) } });
    const result = await paced(`${RUN}/v1/private-path-sentinel:setIamPolicy`, options);
    assert.equal(result, responses.at(-1));
    assert.deepEqual(starts, statuses.map((_, index) => index * QUOTA_WAIT_MS));
    assert.equal(await result.text(), 'private-response-sentinel', 'the final response remains available to the CLI');
    assert.doesNotMatch(logs.join('\n'), /private-|Authorization|googleapis/);
  }
});

test('a function quota response pauses its waiting writes without holding up Cloud Run', async () => {
  let clock = 0;
  const timers = [];
  const starts = [];
  let rejectQuota;
  const pending = new Promise((resolve) => { rejectQuota = resolve; });
  const paced = createGoogleFetch(async (url) => {
    if (new URL(url).origin === RUN) return new Response('{}');
    starts.push(clock);
    return starts.length === 1 ? pending : new Response('{}');
  }, { ...PACING, now: () => clock,
    wait: (delay) => new Promise((resolve) => timers.push({ delay, resolve })), log: quiet });
  const first = paced(`${FUNCTIONS}/v2/projects/demo/locations/us-central1/functions:generateUploadUrl`, { method: 'POST' });
  const second = paced(`${FUNCTIONS}/v1/projects/demo/locations/us-central1/functions:generateUploadUrl`, { method: 'POST' });
  await new Promise(setImmediate);
  assert.deepEqual(starts, [0]);
  rejectQuota(new Response('{}', { status: 429 }));
  await new Promise(setImmediate);
  const invoker = paced(`${RUN}/v1/services/second:setIamPolicy`, { method: 'POST' });
  assert.equal((await invoker).status, 200);
  assert.equal(clock, 0);
  const initialTimer = timers.shift();
  assert.equal(initialTimer.delay, 1850);
  clock += initialTimer.delay;
  initialTimer.resolve();
  await new Promise(setImmediate);
  assert.deepEqual(starts, [0], 'an old spacing timer cannot bypass the new quota cooldown');
  const cooldown = timers.shift();
  assert.equal(cooldown.delay, QUOTA_WAIT_MS - 1850);
  clock += cooldown.delay;
  cooldown.resolve();
  await new Promise(setImmediate);
  assert.equal(starts[1], QUOTA_WAIT_MS);
  const retrySpacing = timers.shift();
  clock += retrySpacing.delay;
  retrySpacing.resolve();
  await Promise.all([first, second]);
  assert.equal(starts.length, 3);
});

test('a function creation quota refusal pauses direct Cloud Run writes', async () => {
  let clock = 0;
  const starts = [];
  const paced = createGoogleFetch(async (url) => {
    starts.push(clock);
    return new Response('{}', { status: new URL(url).origin === FUNCTIONS ? 429 : 200 });
  }, { ...PACING, now: () => clock, wait: async (delay) => { clock += delay; }, log: quiet });
  const refused = await paced(`${FUNCTIONS}/v2/projects/demo/locations/us-central1/functions`, { method: 'POST' });
  assert.equal(refused.status, 429);
  await paced(`${RUN}/v1/projects/demo/locations/us-central1/services/handler:setIamPolicy`, { method: 'POST', body: '{}' });
  assert.deepEqual(starts, [0, QUOTA_WAIT_MS, 2 * QUOTA_WAIT_MS, 3 * QUOTA_WAIT_MS]);
});

test('the pinned SDK routes Functions mutations and actual invoker policies through the paced fetch', async (t) => {
  const { createRequire } = require('node:module');
  const firebaseRequire = createRequire(require.resolve('firebase-tools/package.json'));
  const original = globalThis.fetch;
  const { Client } = firebaseRequire('./lib/apiv2.js');
  const { setInvokerCreate } = firebaseRequire('./lib/gcp/run.js');
  let clock = 0;
  const calls = [];
  globalThis.fetch = createGoogleFetch(async (url, options) => {
    calls.push({ url, method: options.method, at: clock });
    return new Response('{}', { status: 200 });
  }, { ...PACING, now: () => clock, wait: async (delay) => { clock += delay; }, log: quiet });
  t.after(() => { globalThis.fetch = original; });
  const functions = new Client({ urlPrefix: FUNCTIONS, auth: false });
  const run = new Client({ urlPrefix: RUN, auth: false });
  await Promise.all([
    functions.patch('/v2/projects/demo/locations/us-central1/functions/handler', {}),
    setInvokerCreate('demo', 'projects/demo/locations/us-central1/services/handler', ['public'], run),
  ]);
  assert.deepEqual(calls.map(({ method, at }) => ({ method, at })), [
    { method: 'PATCH', at: 0 }, { method: 'POST', at: 1500 },
  ]);
  assert.match(calls[1].url, /:setIamPolicy$/);
});

function sdkBoundary(t, statuses) {
  const { createRequire } = require('node:module');
  const firebaseRequire = createRequire(require.resolve('firebase-tools/package.json'));
  const original = globalThis.fetch;
  const { Client } = firebaseRequire('./lib/apiv2.js');
  const calls = [];
  const waits = [];
  const logs = [];
  let clock = 0;
  globalThis.fetch = createGoogleFetch(async (url) => {
    calls.push(url);
    const status = statuses[Math.min(calls.length, statuses.length) - 1];
    // undici's rejection when the peer drops the connection mid-request.
    if (status === 'reset') {
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) });
    }
    return new Response(JSON.stringify({ error: { code: status, message: `sentinel ${status}` } }),
      { status, headers: { 'content-type': 'application/json' } });
  }, { ...PACING, now: () => clock,
    wait: async (delay) => { waits.push(delay); clock += delay; }, log: { warn: (line) => logs.push(line) } });
  t.after(() => { globalThis.fetch = original; });
  return { client: (urlPrefix) => new Client({ urlPrefix, auth: false }), calls, waits, logs };
}

test('a temporary 503 from a Google API is retried and the call succeeds', async (t) => {
  const boundary = sdkBoundary(t, [503, 200]);
  const inventory = boundary.client('https://cloudfunctions.googleapis.com');
  const response = await inventory.get('/v2/projects/demo/locations/-/functions');
  assert.equal(response.status, 200);
  assert.equal(boundary.calls.length, 2);
  assert.deepEqual(boundary.waits, [2000]);
});

test('repeated 503s fail after the bounded attempts with the status and Google message', async (t) => {
  const boundary = sdkBoundary(t, [503]);
  const iam = boundary.client(RUN);
  await assert.rejects(iam.post('/v1/projects/demo/locations/us-central1/services/fn:setIamPolicy', {}),
    (error) => error.status === 503 && /sentinel 503/.test(error.message));
  assert.equal(boundary.calls.length, MAX_ATTEMPTS);
  assert.deepEqual(boundary.waits.filter((delay) => delay !== 1500), [2000, 4000, 8000, 16000]);
  assert.match(boundary.logs.at(-1), /503 after 5 attempts/);
});

test('a read whose connection breaks is sent again and succeeds', async (t) => {
  const boundary = sdkBoundary(t, ['reset', 200]);
  const inventory = boundary.client('https://cloudfunctions.googleapis.com');
  const response = await inventory.get('/v2/projects/demo/locations/-/functions');
  assert.equal(response.status, 200);
  assert.equal(boundary.calls.length, 2);
  assert.deepEqual(boundary.waits, [2000]);
  assert.match(boundary.logs[0], /no answer \(ECONNRESET\), retry 1\/4/);
});

test('a read that keeps losing its connection fails with the cause, and a write is never sent again', async () => {
  const broken = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }) });
  const calls = [];
  const waits = [];
  const logs = [];
  const googleFetch = createGoogleFetch(async (url, options) => { calls.push(options?.method || 'GET'); throw broken(); },
    { ...PACING, wait: async (delay) => { waits.push(delay); }, log: { warn: (line) => logs.push(line) } });
  await assert.rejects(googleFetch(`${FUNCTIONS}/v2/projects/demo/locations/-/functions`), (error) => error.cause.code === 'EPIPE');
  assert.equal(calls.length, MAX_ATTEMPTS);
  assert.deepEqual(waits, [2000, 4000, 8000, 16000]);
  assert.match(logs.at(-1), /no answer \(EPIPE\) after 5 attempts/);
  calls.length = 0;
  waits.length = 0;
  await assert.rejects(googleFetch(`${RUN}/v1/projects/demo/locations/us-central1/services/fn:setIamPolicy`, { method: 'POST', body: '{}' }),
    (error) => error.cause.code === 'EPIPE');
  assert.deepEqual(calls, ['POST']);
  assert.deepEqual(waits.filter((delay) => delay !== 1500), []);
});

test('a 403 fails at once and a non-Google host or stream body is never retried', async (t) => {
  const boundary = sdkBoundary(t, [403]);
  await assert.rejects(boundary.client('https://firebasehosting.googleapis.com').get('/v1beta1/sites/demo'),
    (error) => error.status === 403);
  assert.equal(boundary.calls.length, 1);
  const unavailable = sdkBoundary(t, [503]);
  await assert.rejects(unavailable.client('https://example.com').get('/x'), (error) => error.status === 503);
  const { Readable } = require('node:stream');
  await assert.rejects(unavailable.client('https://firebasehosting.googleapis.com').request({
    method: 'POST', path: '/upload', body: Readable.from(['data']), responseType: 'json',
  }), (error) => error.status === 503);
  assert.equal(unavailable.calls.length, 2);
  assert.deepEqual(unavailable.waits, []);
});

test('a 503 before a write-quota 429 keeps the quota retry, and a final 429 still pauses queued writes', async () => {
  let clock = 0;
  const starts = [];
  const statuses = [503, 503, 429, 200];
  const paced = createGoogleFetch(async () => {
    starts.push(clock);
    return new Response('{}', { status: statuses[starts.length - 1] ?? 200 });
  }, { ...PACING, now: () => clock, wait: async (delay) => { clock += delay; }, log: quiet });
  const response = await paced(`${RUN}/v1/services/fn:setIamPolicy`, { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  assert.equal(starts.length, 4);
  assert.equal(starts[3] - starts[2], QUOTA_WAIT_MS);

  clock = 0;
  starts.length = 0;
  const final = createGoogleFetch(async () => {
    starts.push(clock);
    return new Response('{}', { status: starts.length <= 3 ? 429 : 200 });
  }, { ...PACING, now: () => clock, wait: async (delay) => { clock += delay; }, log: quiet });
  assert.equal((await final(`${FUNCTIONS}/v2/functions/a`, { method: 'PATCH' })).status, 429);
  const exhaustedAt = clock;
  await final(`${FUNCTIONS}/v2/functions/b`, { method: 'PATCH' });
  assert.ok(starts[3] >= starts[2] + QUOTA_WAIT_MS && starts[3] >= exhaustedAt, 'the next write waits out the final quota answer');
});

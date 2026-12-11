'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { retryHttp } = require('./retryHttp.cjs');

// Answers each request with the next response; records every wait.
async function run(first, options = {}) {
  const answers = [first, { status: 200 }];
  const waits = [];
  let calls = 0;
  const response = await retryHttp(async () => answers[Math.min(calls++, 1)], { sleep: async (ms) => { waits.push(ms); }, ...options });
  return { status: response.status, calls, waits };
}
const limit = (status, headers) => ({ status, headers: new Headers(headers) });

test('a 5xx repeats after the backoff', async () => {
  assert.deepEqual(await run({ status: 502 }), { status: 200, calls: 2, waits: [1000] });
});

test('a 403 with Retry-After repeats no earlier than GitHub says', async () => {
  assert.deepEqual(await run(limit(403, { 'retry-after': '2' })), { status: 200, calls: 2, waits: [2000] });
});

test('a 429 with Retry-After past the caller budget is not repeated', async () => {
  // Default budget: 1 s + 2 s. The mailer keeps its deadline.
  assert.deepEqual(await run(limit(429, { 'retry-after': '30' })), { status: 429, calls: 1, waits: [] });
});

test('an exhausted primary limit repeats no earlier than x-ratelimit-reset', async () => {
  const headers = () => limit(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 2) });
  // Reset is 1-2 s away; the default budget is 3 s and the first backoff 1 s.
  const result = await run(headers());
  assert.equal(result.status, 200);
  assert.ok(result.waits[0] > 1000 && result.waits[0] <= 2000, String(result.waits[0]));
  assert.deepEqual(await run(headers(), { backoff: () => 100 }), { status: 403, calls: 1, waits: [] });
});

test('a plain 403 is a permission error and is not repeated', async () => {
  assert.deepEqual(await run({ status: 403 }), { status: 403, calls: 1, waits: [] });
});

test('another 4xx is not repeated', async () => {
  assert.deepEqual(await run({ status: 404 }), { status: 404, calls: 1, waits: [] });
});

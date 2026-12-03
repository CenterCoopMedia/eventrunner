'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { CheckFailure, runReportCheck, syntheticReporter } = require('./report-check.cjs');

const ORIGIN = 'https://rehearsal.example.org';
const CONSOLE = 'https://console.example.org';
const ID = 'a'.repeat(32);
const env = {
  CONSOLE_PUBLIC_URL: `${CONSOLE}/`,
  CONSOLE_REPORT_E2E_ORIGIN: ORIGIN,
  CONSOLE_REPORT_SYNTHETIC_UIDS: 'er-rehearsal:synthetic-1',
  GITHUB_SHA: 'abc123',
};

const answer = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
});

/** A fake web: each step's answer can be replaced to make it fail. */
function fakeWeb(overrides = {}) {
  const calls = [];
  let statusCalls = 0;
  const cors = { 'access-control-allow-origin': ORIGIN };
  const routes = {
    config: () => answer(200, { projectId: 'er-rehearsal', apiKey: 'public-key', messagingSenderId: '1234' }),
    sign: () => answer(200, { signedJwt: 'custom-token' }),
    signIn: () => answer(200, { idToken: 'id-token' }),
    preflight: () => answer(204, null, {
      ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'Content-Type, Authorization',
    }),
    report: () => answer(200, { id: `er_${ID}` }, cors),
    status: () => {
      statusCalls += 1;
      return answer(200, statusCalls < 2
        ? { received: { state: 'sending' }, fixed: null, operatorAlert: null }
        : { received: { state: 'sent', messageId: 'pm-r' }, fixed: null, operatorAlert: { state: 'sent' } });
    },
    close: () => answer(200, { status: 'sent', messageId: 'pm-o' }),
    operators: () => answer(200, { operators: 2, addresses: 3, suppressed: 0 }),
    ...overrides,
  };
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (url === `${ORIGIN}/__/firebase/init.json`) return routes.config();
    if (url.startsWith('https://iamcredentials.googleapis.com/')) return routes.sign(url, init);
    if (url.startsWith('https://identitytoolkit.googleapis.com/')) return routes.signIn(url, init);
    if (url === `${CONSOLE}/api/reportProblem`) return init.method === 'OPTIONS' ? routes.preflight() : routes.report(init);
    if (url === `${CONSOLE}/api/reportCheck`) return routes[JSON.parse(init.body).action]();
    throw new Error(`unexpected ${url}`);
  };
  return { calls, fetch };
}

function deps(web) {
  let clock = 0;
  return {
    env, fetch: web.fetch, getAccessToken: async () => 'gcp-token', oidcToken: async (aud) => `oidc-${aud}`,
    sleep: async (ms) => { clock += ms; }, now: () => clock, log: () => {},
  };
}

test('the check signs in, sends the report as the site would, and proves both emails', async () => {
  const web = fakeWeb();
  assert.deepEqual(await runReportCheck(deps(web)), { id: ID, received: 'pm-r', outcome: 'pm-o' });
  const sign = web.calls.find((c) => c.url.startsWith('https://iamcredentials'));
  assert.match(sign.url, /serviceAccounts\/1234-compute@developer\.gserviceaccount\.com:signJwt$/);
  assert.equal(sign.init.headers.Authorization, 'Bearer gcp-token');
  assert.equal(JSON.parse(JSON.parse(sign.init.body).payload).uid, 'synthetic-1');
  const report = web.calls.find((c) => c.url === `${CONSOLE}/api/reportProblem` && c.init.method === 'POST');
  assert.equal(report.init.headers.Origin, ORIGIN);
  assert.equal(report.init.headers.Authorization, 'Bearer id-token');
  assert.equal(JSON.parse(report.init.body).url, `${ORIGIN}/admin`);
  const checks = web.calls.filter((c) => c.url === `${CONSOLE}/api/reportCheck`);
  assert.ok(checks.every((c) => c.init.headers.Authorization === 'Bearer oidc-eventrunner-report-check'));
});

test('each broken step fails the check with its reason', async () => {
  const cases = [
    [{ config: () => answer(200, { projectId: 'other', messagingSenderId: '1' }) }, /is project other/],
    [{ sign: () => answer(403, { error: 'denied' }) }, /custom token signer answered HTTP 403/],
    [{ preflight: () => answer(204, null, {}) }, /refused the CORS preflight/],
    [{ preflight: () => answer(204, null, { 'access-control-allow-origin': ORIGIN, 'access-control-allow-headers': 'Content-Type, Authorization' }) }, /refused the CORS preflight/],
    [{ preflight: () => answer(204, null, { 'access-control-allow-origin': ORIGIN, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'Content-Type' }) }, /refused the CORS preflight/],
    [{ report: () => answer(200, { id: `er_${ID}` }, {}) }, /without its CORS header/],
    [{ report: () => answer(503, { error: { code: 'unavailable' } }, { 'access-control-allow-origin': ORIGIN }) }, /reportProblem answered HTTP 503/],
    [{ status: () => answer(200, { received: { state: 'failed' } }) }, /received email .* failed/],
    [{ status: () => answer(200, { received: { state: 'sent', messageId: 'pm-r' }, operatorAlert: { state: 'failed' } }) }, /operator alert .* was not sent/],
    [{ status: () => answer(200, { received: null }) }, /not accepted in 3 minutes \(received never attempted, operator alert never attempted\)/],
    [{ close: () => answer(502, { status: 'failed' }) }, /reportCheck close answered HTTP 502/],
    [{ operators: () => answer(200, { operators: 2, addresses: 3, suppressed: 1 }) }, /1 of 3 alert addresses are on Postmark's suppression list/],
    [{ operators: () => answer(200, { operators: 0, addresses: 1, suppressed: 0 }) }, /no operator address/],
    [{ operators: () => answer(503, { error: { code: 'unavailable' } }) }, /reportCheck operators answered HTTP 503/],
  ];
  for (const [override, message] of cases) {
    await assert.rejects(runReportCheck(deps(fakeWeb(override))), (err) => err instanceof CheckFailure && message.test(err.message), String(message));
  }
  await assert.rejects(runReportCheck({ ...deps(fakeWeb()), env: { ...env, CONSOLE_REPORT_E2E_ORIGIN: '' } }), /not an https origin/);
});

test('the synthetic reporter is the first <project>:<uid> entry', () => {
  assert.deepEqual(syntheticReporter('er-a:u1, er-b:u2'), { project: 'er-a', uid: 'u1' });
  assert.throws(() => syntheticReporter(''), CheckFailure);
});

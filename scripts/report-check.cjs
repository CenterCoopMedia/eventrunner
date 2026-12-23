#!/usr/bin/env node
'use strict';

/**
 * Post-deploy end-to-end check of the problem report emails (issue #1543),
 * run by the report-check job in deploy-console.yml after the Console
 * deploys. It does what a reporter's browser does on the rehearsal site,
 * then proves each email went out:
 *
 *   1. Sign in as the synthetic reporter (CONSOLE_REPORT_SYNTHETIC_UIDS,
 *      `<project>:<uid>`) with a five-minute custom token from the site's
 *      own compute signer, read from the site's public Firebase config at
 *      CONSOLE_REPORT_E2E_ORIGIN. That origin must be one the site's own
 *      Hosting site serves (its web.app domain or a custom domain on it); a
 *      site published under a shared host mount does not serve the config.
 *   2. Preflight and send a report to the public reportProblem endpoint
 *      with the site's Origin (CONSOLE_REPORT_E2E_ORIGIN), and require the
 *      CORS answer a browser needs.
 *   3. Wait for the "received" email's Postmark MessageID and the operator
 *      alert's sent state on the receipt (reportCheck, with this job's
 *      GitHub OIDC token).
 *   4. Close the report and require the outcome email's MessageID.
 *   5. Require at least one operator address and none on Postmark's
 *      suppression list: the synthetic alert went to the discard address,
 *      so this step stands in for a real alert to each operator.
 *
 * Any failure exits 1, so the deploy run is red.
 */

const RECEIVED_WAIT_MS = 3 * 60 * 1000;
const POLL_MS = 10 * 1000;
const REQUEST_TIMEOUT_MS = 20 * 1000;
const CHECK_AUDIENCE = 'eventrunner-report-check';

class CheckFailure extends Error {}

function fail(message) {
  throw new CheckFailure(message);
}

async function json(response, what) {
  const body = await response.json().catch(() => null);
  if (!response.ok) fail(`${what} answered HTTP ${response.status}${body ? ` ${JSON.stringify(body).slice(0, 300)}` : ''}`);
  return body;
}

/** The synthetic reporter for the site: the first `<project>:<uid>` entry. */
function syntheticReporter(raw) {
  const [project, uid] = String(raw || '').split(',')[0].trim().split(':');
  if (!project || !uid) fail('CONSOLE_REPORT_SYNTHETIC_UIDS has no <project>:<uid> entry');
  return { project, uid };
}

/**
 * @param {{ env: object, fetch: typeof fetch, getAccessToken: () => Promise<string>,
 *   oidcToken: (audience: string) => Promise<string>, sleep: (ms: number) => Promise<void>,
 *   now: () => number, log: (line: string) => void }} deps
 */
async function runReportCheck({ env, fetch, getAccessToken, oidcToken, sleep, now, log }) {
  const consoleUrl = String(env.CONSOLE_PUBLIC_URL || '').replace(/\/+$/, '');
  const origin = String(env.CONSOLE_REPORT_E2E_ORIGIN || '').replace(/\/+$/, '');
  if (!consoleUrl) fail('CONSOLE_PUBLIC_URL is not set');
  if (!/^https:\/\/[^/]+$/.test(origin)) fail('CONSOLE_REPORT_E2E_ORIGIN is not an https origin');
  const { project, uid } = syntheticReporter(env.CONSOLE_REPORT_SYNTHETIC_UIDS);

  // 1. Sign in as the synthetic reporter.
  const config = await json(await fetch(`${origin}/__/firebase/init.json`), 'the site Firebase config');
  if (config?.projectId !== project) fail(`the site at ${origin} is project ${config?.projectId}, not ${project}`);
  if (!/^\d+$/.test(String(config.messagingSenderId))) fail('the site Firebase config has no project number');
  const signer = `${config.messagingSenderId}-compute@developer.gserviceaccount.com`;
  const issued = Math.floor(now() / 1000);
  const claims = {
    iss: signer, sub: signer, uid, iat: issued, exp: issued + 300,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
  };
  const signed = await json(await fetch(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${signer}:signJwt`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await getAccessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload: JSON.stringify(claims) }),
  }), 'the custom token signer');
  const session = await json(await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(config.apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: `${origin}/` },
    body: JSON.stringify({ token: signed.signedJwt, returnSecureToken: true }),
  }), 'the sign-in');
  log(`signed in as the synthetic reporter on ${project}`);

  // 2. The report, as the site's admin panel sends it.
  const endpoint = `${consoleUrl}/api/reportProblem`;
  const preflight = await fetch(endpoint, {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' },
  });
  // Node's fetch does not enforce CORS, so check every header a browser needs.
  const allowed = (name) => String(preflight.headers.get(name) || '').toLowerCase().split(',').map((item) => item.trim());
  if (!preflight.ok || preflight.headers.get('access-control-allow-origin') !== origin
    || !allowed('access-control-allow-methods').includes('post')
    || !['authorization', 'content-type'].every((name) => allowed('access-control-allow-headers').includes(name))) {
    fail(`reportProblem refused the CORS preflight from ${origin} (HTTP ${preflight.status})`);
  }
  const sent = await fetch(endpoint, {
    method: 'POST',
    headers: { Origin: origin, Authorization: `Bearer ${session.idToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      category: 'bug',
      description: `Post-deploy report check for ${env.EVENT_DEPLOY_SHA || env.GITHUB_SHA || 'this deploy'}. No action needed.`,
      url: `${origin}/admin`,
      consoleLogs: [],
    }),
  });
  if (sent.ok && sent.headers.get('access-control-allow-origin') !== origin) fail(`reportProblem answered ${origin} without its CORS header`);
  const report = await json(sent, 'reportProblem');
  const id = String(report?.id || '').replace(/^er_/, '');
  if (!/^[a-f0-9]{32}$/.test(id)) fail('reportProblem answered without a report ID');
  log(`report er_${id} saved`);

  // 3. and 4. Each email's acceptance, read from the receipt.
  const check = async (body) => {
    const response = await fetch(`${consoleUrl}/api/reportCheck`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await oidcToken(CHECK_AUDIENCE)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return json(response, `reportCheck ${body.action}`);
  };
  const deadline = now() + RECEIVED_WAIT_MS;
  let received = null;
  let alert = null;
  for (;;) {
    ({ received, operatorAlert: alert } = await check({ action: 'status', id }));
    if (received?.state === 'failed') fail(`the received email for er_${id} failed`);
    if (alert?.state === 'failed') fail(`the operator alert for er_${id} was not sent`);
    if (received?.state === 'sent' && received.messageId && alert?.state === 'sent') break;
    if (now() >= deadline) {
      fail(`the emails for er_${id} were not accepted in ${RECEIVED_WAIT_MS / 60000} minutes `
        + `(received ${received?.state || 'never attempted'}, operator alert ${alert?.state || 'never attempted'})`);
    }
    await sleep(POLL_MS);
  }
  log(`received email accepted: ${received.messageId}; operator alert sent`);
  const closed = await check({ action: 'close', id });
  if (closed?.status !== 'sent' || !closed.messageId) fail(`the outcome email for er_${id} was not sent (${JSON.stringify(closed)})`);
  log(`outcome email accepted: ${closed.messageId}`);
  // 5. The operator alert went to the discard address; real alerts go to the operators.
  const { operators, addresses, suppressed } = await check({ action: 'operators' });
  if (!Number.isInteger(operators) || operators < 1) fail('the Console has no operator address, so real report alerts go nowhere');
  if (suppressed !== 0) fail(`${suppressed} of ${addresses} alert addresses are on Postmark's suppression list, so real alerts to them fail`);
  log(`alert addresses: ${addresses} (${operators} operators), none suppressed`);
  return { id, received: received.messageId, outcome: closed.messageId };
}

async function main() {
  const { createGoogleFetch } = require('./lib/google-fetch.cjs');
  const { GoogleAuth } = require('google-auth-library');
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
  const oidcToken = async (audience) => {
    const url = `${process.env.ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${encodeURIComponent(audience)}`;
    const response = await fetch(url, { headers: { Authorization: `bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` } });
    const { value } = await json(response, 'the GitHub OIDC token service');
    return value;
  };
  try {
    await runReportCheck({
      env: process.env,
      // Its signJwt and sign-in calls retry a temporary Google answer like every
      // deploy step; each attempt gets its own request timeout.
      fetch: createGoogleFetch(
        (url, init) => globalThis.fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
        { pacedOrigins: [] },
      ),
      getAccessToken: async () => (await auth.getAccessToken()),
      oidcToken,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: Date.now,
      log: (line) => console.log(line),
    });
  } catch (err) {
    console.log(`::error::Report check failed: ${err instanceof CheckFailure ? err.message : err?.stack || err}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { CheckFailure, runReportCheck, syntheticReporter };

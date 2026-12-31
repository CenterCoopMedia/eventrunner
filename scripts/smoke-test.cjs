#!/usr/bin/env node
'use strict';

/**
 * Post-deploy smoke test (the deploy `smoke` job, issue #19).
 *
 * 1. Reads from Google that every deployed function is ready, that its newest
 *    revision gets all requests, and that the public may call each name in
 *    `.github/smoke-endpoints.json` (lib/functions-state.cjs). This starts no
 *    function.
 * 2. Calls the few functions in CALLED: waits up to 90 seconds for each
 *    OPTIONS preflight to return a non-5xx status, then checks each of them and
 *    the public site once. It names each function that was not ready at first,
 *    its answers and the time it took.
 * 3. With --commit, reads the live pages (lib/live-pages.cjs): the site must
 *    serve that commit.
 * A new-site build can check the Hosting version while the certificate is
 * pending. The builder checks the public pages before marking the site ready.
 *
 * Fails loudly (no `continue-on-error` anywhere) so a bad deploy is caught
 * before an operator finds out from a client. Needs a signed-in gcloud.
 *
 * Usage:
 *   node scripts/smoke-test.cjs --region us-central1 --project-id cjs2027-prod \
 *     --public-url https://summit.example.org --commit <full sha> \
 *     --endpoints-file .github/smoke-endpoints.json
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { setTimeout: sleep } = require('node:timers/promises');

const { retryHttp, transportError } = require('../console/functions/src/retryHttp.cjs');
const { parseArgv, unknownFlags } = require('./lib/args.cjs');
const { checkFunctionsState } = require('./lib/functions-state.cjs');
const { checkLivePages } = require('./lib/live-pages.cjs');
const { MAX_ATTEMPTS, FIRST_BACKOFF_MS } = require('./lib/google-fetch.cjs');
const { browserAddress, httpRoutesFromFile } = require('./lib/http-layout.cjs');
const { directLayout } = require('../functions/src/core/httpLayout.json');

/** @param {*} v @returns {boolean} */
function present(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * Build the OPTIONS-preflight smoke-test URLs for one deployment (spec
 * §8.1's `smoke` job): one per function name, against the deployment's
 * Cloud Functions domain.
 *
 * @param {{ region: string, projectId: string, endpoints: string[] }} opts
 * @returns {string[]}
 */
function buildSmokeUrls({ region, projectId, endpoints, publicUrl, hostingSite, routes }) {
  if (!present(region)) throw new Error('buildSmokeUrls: region is required');
  if (!present(projectId)) throw new Error('buildSmokeUrls: projectId is required');
  if (!Array.isArray(endpoints) || endpoints.length === 0) {
    throw new Error('buildSmokeUrls: endpoints must be a non-empty array');
  }
  return endpoints.map((name) => {
    if (!present(name)) throw new Error('buildSmokeUrls: endpoint names must be non-empty strings');
    return browserAddress({
      region: region.trim(), projectId: projectId.trim(), name: name.trim(), publicUrl, hostingSite, routes,
    });
  });
}

const FLAGS = ['region', 'project-id', 'public-url', 'commit', 'version-only', 'endpoints-file', 'http-routes-file', 'help'];
const ROOT = path.resolve(__dirname, '..');

// The functions this check really calls, each with its answer to OPTIONS. Keep
// it short: each call starts a copy that holds its CPU for about 15 minutes.
const CALLED = new Map([
  ['sendOtpCode', 204], // sign-in
  ['ticketingCatalog', 204], // the ticket list
  ['bookmarkSession', 204], // the schedule
  // Mail reports. It reads its provider secret before it answers, so it returned
  // 500 on a site whose functions were ready but deployed without their secrets
  // (November 4, 2026). It takes only POST: functions/src/email/send.cjs.
  ['emailDeliveryWebhook', 405],
]);
const REQUEST_TIMEOUT_MS = 10_000;
const READINESS_TIMEOUT_MS = 90_000;
const READINESS_INTERVAL_MS = 2_000;

function usage() {
  return [
    'Usage: node scripts/smoke-test.cjs --region <region> --project-id <id>',
    '         --public-url <url> [--commit <full sha>] [--endpoints-file <path>] [--http-routes-file <path>]',
    '         --version-only checks functions and the Hosting version. The builder checks the public pages.',
  ].join('\n');
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * One check. A read whose connection breaks (ECONNRESET, EPIPE) got no answer,
 * so it is sent again, up to `attempts` times with the Google API backoff
 * (scripts/lib/google-fetch.cjs). An answer, a timeout or a write is final.
 *
 * @param {string} url
 * @param {{ method?: string, expectedStatus?: number, timeoutMs?: number,
 *           attempts?: number, wait?: (ms: number) => Promise<void> }} [opts]
 * @returns {Promise<{ url: string, ok: boolean, status: number|null, error: string|null }>}
 */
async function probe(url, {
  method = 'GET', expectedStatus, timeoutMs = REQUEST_TIMEOUT_MS, attempts = 1, wait = sleep,
} = {}) {
  let timedOut = false;
  const send = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    try {
      const res = await fetch(url, { method, redirect: 'manual', signal: controller.signal });
      return { status: res.status };
    } finally {
      clearTimeout(timer);
      // This status-only check does not consume the response body.
      controller.abort();
    }
  };
  try {
    const { status } = await retryHttp(send, {
      attempts: READ_METHODS.has(method) ? attempts : 1,
      retryStatus: () => false,
      retryError: (err) => !timedOut && transportError(err),
      backoff: (attempt) => FIRST_BACKOFF_MS * 2 ** (attempt - 1),
      sleep: wait,
      onRetry: ({ attempt }) => console.error(`smoke-test: no answer from ${url}; attempt ${attempt} of ${attempts}`),
    });
    // Only known POST-only webhooks have an expected 405 on OPTIONS.
    const ok = status < 400 || status === expectedStatus;
    return { url, ok, status, error: null };
  } catch (err) {
    return { url, ok: false, status: null,
      error: timedOut ? `request timed out after ${timeoutMs} ms` : err.message };
  }
}

/** The function's name: job log readers hide links, so a URL alone may not show it. */
function functionName(url) {
  return new URL(url).pathname.split('/').pop();
}

/** One line for a function that did not answer its first preflight below 500. */
function lateLine({ url, answers, readyAt }, elapsedMs) {
  const seen = [...answers].map(([answer, count]) => `${answer} x${count}`).join(', ');
  const seconds = ((readyAt ?? elapsedMs) / 1000).toFixed(1);
  return `smoke-test: ${functionName(url)} was not ready at first (${seen}); `
    + (readyAt === null ? `still not ready after ${seconds} s` : `ready after ${seconds} s`);
}

// `now` and `wait` default to the real clock; a test passes a virtual one to
// prove where the wait ends without a wall-clock limit.
async function waitForReadiness(urls, {
  timeoutMs = READINESS_TIMEOUT_MS,
  intervalMs = READINESS_INTERVAL_MS,
  now = () => performance.now(),
  wait = sleep,
} = {}) {
  const pending = new Map(urls.map((url) => [url, {
    url, status: null, error: 'readiness deadline reached before first response',
  }]));
  const start = now();
  const deadline = start + timeoutMs;
  const late = new Map();
  while (pending.size > 0 && now() < deadline) {
    // A shared deadline bounds the whole endpoint list, including slow requests.
    const results = await Promise.all([...pending.keys()].map((url) => probe(url, {
      method: 'OPTIONS',
      timeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.max(1, deadline - now())),
    }).then((result) => ({ result, at: now() - start }))));
    for (const { result, at } of results) {
      if (result.status !== null && result.status < 500) {
        pending.delete(result.url);
        if (late.has(result.url)) late.get(result.url).readyAt = at;
        continue;
      }
      pending.set(result.url, result);
      const entry = late.get(result.url) ?? { url: result.url, answers: new Map(), readyAt: null };
      const answer = result.status ?? result.error;
      entry.answers.set(answer, (entry.answers.get(answer) ?? 0) + 1);
      late.set(result.url, entry);
    }
    if (pending.size > 0) {
      const remaining = deadline - now();
      if (remaining <= intervalMs) {
        // A shortened final sleep ends the wait. Timer rounding must not start
        // another preflight with only a fraction of a millisecond remaining.
        if (remaining > 0) await wait(Math.ceil(remaining));
        break;
      }
      await wait(intervalMs);
    }
  }
  for (const entry of late.values()) console.log(lateLine(entry, now() - start));
  return [...pending.values()];
}

async function runChecks(checks, readinessOptions) {
  const notReady = await waitForReadiness(
    checks.filter((check) => check.method === 'OPTIONS').map((check) => check.url),
    readinessOptions,
  );
  if (notReady.length > 0) {
    for (const r of notReady) {
      console.log(`FAIL ${r.status ?? 'ERR'}  ${r.url}${r.error ? `  (${r.error})` : ''}`);
    }
    console.error(`smoke-test: readiness timeout; endpoints never ready: ${notReady.map((r) => r.url).join(', ')}`);
    return 1;
  }

  const results = [];
  for (const check of checks) {
    // Run each check once after every function has answered a preflight. Only a
    // broken connection is sent again; a real error answer is the result.
    const result = await probe(check.url, { ...check, attempts: MAX_ATTEMPTS, wait: readinessOptions?.wait });
    results.push({ ...result, method: check.method });
  }

  const failed = results.filter((r) => !r.ok);
  for (const r of results) {
    const label = r.ok ? 'ok  ' : 'FAIL';
    // The public site has no readiness phase; every function has passed it here.
    const ready = !r.ok && r.method === 'OPTIONS'
      ? `  ${functionName(r.url)} had passed readiness, then failed its one check` : '';
    console.log(`${label} ${r.status ?? 'ERR'}  ${r.url}${r.error ? `  (${r.error})` : ''}${ready}`);
  }

  if (failed.length > 0) {
    console.error(`\nsmoke-test: ${failed.length} of ${results.length} check(s) failed`);
    return 1;
  }
  console.log(`\nsmoke-test: ${results.length} check(s) passed`);
  return 0;
}

function gcloudToken() {
  const result = spawnSync('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8' });
  const token = result.stdout?.trim();
  if (result.error || result.status !== 0 || !token) throw new Error('cannot get a Google access token from gcloud');
  return token;
}

async function main(argv, { readToken = gcloudToken, wait, now, env = process.env } = {}) {
  const args = parseArgv(argv, {
    withValue: ['region', 'project-id', 'public-url', 'commit', 'endpoints-file', 'http-routes-file'],
  });
  const unknown = unknownFlags(args, FLAGS);
  if (args.help) {
    console.log(usage());
    return 0;
  }
  if (unknown.length > 0) {
    console.error(`Unknown flag(s): ${unknown.map((f) => `--${f}`).join(', ')}\n\n${usage()}`);
    return 2;
  }
  for (const required of ['region', 'project-id', 'public-url']) {
    if (typeof args[required] !== 'string' || args[required].trim() === '') {
      console.error(`Missing --${required}\n\n${usage()}`);
      return 2;
    }
  }

  const versionOnly = args['version-only'] === true;
  if ((versionOnly || 'commit' in args) && !/^[0-9a-f]{40}$/.test(args.commit)) {
    console.error(`--commit must be a full commit SHA\n\n${usage()}`);
    return 2;
  }

  const endpointsFile = path.resolve(
    ROOT,
    typeof args['endpoints-file'] === 'string' ? args['endpoints-file'] : '.github/smoke-endpoints.json',
  );
  const routesFile = args['http-routes-file'];
  const routes = httpRoutesFromFile(env.EVENT_HTTP_LAYOUT, routesFile && path.resolve(ROOT, routesFile));
  const { endpoints: endpointNames } = JSON.parse(fs.readFileSync(endpointsFile, 'utf8'));
  const endpoints = routes ? [...new Set(endpointNames.map((name) => {
    if (!Object.hasOwn(routes, name)) throw new Error(`No route for smoke endpoint ${name}.`);
    return routes[name];
  }))] : endpointNames;
  const state = await checkFunctionsState({
    projectId: args['project-id'].trim(), region: args.region.trim(), endpoints, token: readToken(), wait, now,
  });
  if (state.problems.length > 0) {
    for (const problem of state.problems) console.log(`FAIL state  ${problem}`);
    console.error(`smoke-test: ${state.problems.length} function(s) are not ready to serve`);
    return 1;
  }
  console.log(`smoke-test: all ${state.count} functions are ready; the public may call ${endpoints.length} of them`);

  const called = [...CALLED.keys()];
  const functionUrls = buildSmokeUrls({
    region: args.region, projectId: args['project-id'], endpoints: called,
    publicUrl: args['public-url'], hostingSite: env.EVENT_HOSTING_SITE,
    routes: env.EVENT_HTTP_LAYOUT === directLayout ? null : routes,
  });
  if (env.EVENT_HTTP_LAYOUT === directLayout) {
    // A tab open on the grouped release still uses the Hosting address.
    functionUrls.push(browserAddress({
      region: args.region, projectId: args['project-id'], name: 'bookmarkSession',
      publicUrl: args['public-url'], hostingSite: env.EVENT_HOSTING_SITE, routes,
    }));
    called.push('bookmarkSession');
  }
  const checks = [
    ...(versionOnly ? [] : [{ url: args['public-url'], method: 'GET' }]),
    ...functionUrls.map((url, index) => ({ url, method: 'OPTIONS', expectedStatus: CALLED.get(called[index]) })),
  ];

  const code = await runChecks(checks);
  if (code !== 0 || !args.commit) return code;
  const problem = await checkLivePages({ publicUrl: args['public-url'], commit: args.commit, versionOnly });
  if (problem) {
    console.error(`smoke-test: live pages: ${problem}`);
    return 1;
  }
  console.log(versionOnly ? 'smoke-test: Hosting serves this commit' : 'smoke-test: the site serves this commit and its main pages load');
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((err) => {
      console.error(`smoke-test: ${err.message}`);
      process.exitCode = 1;
    });
}

module.exports = { CALLED, buildSmokeUrls, main, probe, runChecks };

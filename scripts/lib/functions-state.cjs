'use strict';

/**
 * Reads from Google whether every deployed function is ready, without calling
 * one. A call starts a copy of the function, and copies stay for about 15
 * minutes: calling all of them after a deploy took a site to 198 of its 200
 * CPUs (#2294). Google marks a revision ready only after its container has
 * loaded the code and opened its port, so a ready revision proves the same.
 */

const { setTimeout: sleep } = require('node:timers/promises');
const { createGoogleFetch } = require('./google-fetch.cjs');

const RUN = 'https://run.googleapis.com/v2';
const REQUEST_TIMEOUT_MS = 30_000;
// Google can report a finished deploy a moment later.
const WAIT_MS = 90_000;
const INTERVAL_MS = 5_000;
const POLICY_READS = 10;

const lastPart = (name) => String(name ?? '').split('/').pop();

/** @returns {string} why the Cloud Run service does not serve its newest revision, or '' */
function serviceProblem(service) {
  if (!service) return 'has no Cloud Run service';
  if (service.terminalCondition?.state !== 'CONDITION_SUCCEEDED') return 'its newest revision is not ready';
  if (!service.latestReadyRevision || service.latestReadyRevision !== service.latestCreatedRevision) {
    return 'an older revision is ready, the newest is not';
  }
  const [traffic, ...more] = service.trafficStatuses ?? [];
  if (more.length || traffic?.percent !== 100 || traffic.type !== 'TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST') {
    return 'its newest revision does not get all requests';
  }
  return '';
}

/** Whether anyone may call the service. Without this Google answers 403 before the function starts. */
function isPublic(service, policy) {
  return service.invokerIamDisabled === true
    || (policy.bindings ?? []).some(({ role, members }) => role === 'roles/run.invoker' && members?.includes('allUsers'));
}

/**
 * @param {{ projectId: string, region: string, endpoints: string[], token: string,
 *           wait?: (ms: number) => Promise<void>, now?: () => number }} opts
 *   `endpoints` are the functions that a browser or another service calls.
 * @returns {Promise<{ count: number, problems: string[] }>}
 */
async function checkFunctionsState({ projectId, region, endpoints, token, wait = sleep, now = () => performance.now() }) {
  const fetch = createGoogleFetch(globalThis.fetch, { pacedOrigins: [], wait });
  async function read(url) {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).hostname} for ${lastPart(new URL(url).pathname)}`);
    return response.json();
  }
  async function list(url, key) {
    const items = [];
    let pageToken = '';
    do {
      const page = await read(`${url}?pageSize=500${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
      if (page.unreachable?.length) throw new Error(`Google could not read every location for ${key}`);
      items.push(...(page[key] ?? []));
      pageToken = page.nextPageToken || '';
    } while (pageToken);
    return items;
  }

  const location = `projects/${projectId}/locations/${region}`;
  const open = new Set();
  async function readOnce() {
    const [functions, services] = await Promise.all([
      list(`https://cloudfunctions.googleapis.com/v2/${location}/functions`, 'functions'),
      list(`${RUN}/${location}/services`, 'services'),
    ]);
    const serviceOf = new Map(services.map((service) => [lastPart(service.name), service]));
    const deployed = new Map(functions.map((fn) => [lastPart(fn.name), fn]));
    const problems = endpoints.filter((name) => !deployed.has(name)).map((name) => `${name}: is not deployed`);
    const unread = [];
    for (const [name, fn] of deployed) {
      const service = serviceOf.get(lastPart(fn.serviceConfig?.service));
      // A first-generation function has no Cloud Run service of its own.
      const reason = fn.state !== 'ACTIVE' ? `its state is ${fn.state}`
        : fn.environment === 'GEN_1' ? '' : serviceProblem(service);
      if (reason) problems.push(`${name}: ${reason}`);
      else if (endpoints.includes(name) && !open.has(name)) unread.push([name, service]);
    }
    async function readPolicies() {
      for (let next = unread.shift(); next; next = unread.shift()) {
        const [name, service] = next;
        if (isPublic(service, await read(`${RUN}/${service.name}:getIamPolicy`))) open.add(name);
        else problems.push(`${name}: the public may not call it, so every request gets 403`);
      }
    }
    await Promise.all(Array.from({ length: POLICY_READS }, readPolicies));
    return { count: functions.length, problems: problems.sort() };
  }

  const deadline = now() + WAIT_MS;
  let result = await readOnce();
  while (result.problems.length > 0 && now() + INTERVAL_MS <= deadline) {
    await wait(INTERVAL_MS);
    result = await readOnce();
  }
  return result;
}

module.exports = { checkFunctionsState };

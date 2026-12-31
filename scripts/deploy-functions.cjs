#!/usr/bin/env node
'use strict';

/**
 * Deploy Functions with two narrowly scoped --force exceptions.
 *
 * firebase-tools requires --force to accept a new retry policy in
 * non-interactive mode. The same flag also accepts deletions and unsafe
 * migrations, so a full `--only functions` deploy must never receive it.
 * A verified-empty bootstrap creates functions in explicit batches. Every
 * forced batch must select only functions that do not exist yet.
 *
 * On any other run, functions that newly enable retry are deployed first
 * with --force and explicit selectors. Existing functions qualify only
 * when their platform, codebase and trigger identity are unchanged. The
 * selectors must reach only intended creates or retry upgrades, without
 * deletions or trigger recreation. The rest deploys without --force.
 * A function whose export left the code stays as it is (lib/firebase-keep-removed.cjs).
 * After the deploy, retire-functions.cjs names it, and deletes it only when asked by name.
 *
 * Every created or updated function starts a copy of one CPU, and starting all
 * of them at once used up the project's Cloud Run CPU limit, so visitors got
 * 503s (#2294). So the first attempt reads that limit. When it is at least
 * neededCpus(), the deploy goes in one batch for each deployOrder. When it is
 * lower, a verified-empty bootstrap can use larger batches for its first
 * 90% of the CPU limit, or one batch per kind if that fits and the limit is
 * at least 250 CPUs. It then returns to BATCH_FUNCTIONS if work remains. Other deploys
 * use BATCH_FUNCTIONS when the limit is too low, cannot be read, or recovery
 * is running. Each batch is one CLI child, which returns only when
 * its functions' new revisions are ready, and the next batch starts then.
 * Background functions go first, then scheduled and queued work, then the
 * functions people call, so a document a new caller writes is read by new
 * code. With proof of a first deployment, Hosting still has no release.
 * Browser handlers can install with event functions. Schedules and handlers
 * with a ticket webhook secret still start after the event functions.
 * Each first-attempt batch keeps the CLI's skip of unchanged functions
 * (lib/firebase-skip-unchanged.cjs), so a function that is
 * already current is skipped, and a rerun after a failed batch moves on to
 * the functions not yet done.
 *
 * Every CLI child paces actual Functions and Cloud Run writes, including
 * invoker policies and HTTP retries.
 *
 * After each deploy, the script reads the complete inventory again. Two
 * outcomes start a fresh guarded deploy of only the unfinished functions,
 * until RECOVERY_DEADLINE_MS after the first one:
 * - A successful CLI exit with missing function state. firebase-tools 15.22.4
 *   can exit 0 with a create still unfinished: after a quota 429, the retry
 *   waits on a source token that only its own first try would have supplied,
 *   the event loop empties, and Node exits 0 with no summary.
 * - A failed CLI exit whose every failed function hit the write quota, or, on
 *   a function that did not exist yet, a permission or service agent that a
 *   new project has not finished setting up (see firebase-deploy.cjs).
 * Any other failure stops, with the failed functions and their causes printed.
 * A complete deploy also fails when a function lacks a secret its code declares.
 */

const { spawnSync } = require('node:child_process');
const { isDeepStrictEqual, parseEnv } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const { requireAuth } = require('firebase-tools/lib/requireAuth.js');
const functionsBackend = require('firebase-tools/lib/deploy/functions/backend.js');
const functionsBuild = require('firebase-tools/lib/deploy/functions/build.js');
const functionsRuntimes = require('firebase-tools/lib/deploy/functions/runtimes/index.js');
const functionsEnv = require('firebase-tools/lib/functions/env.js');
const functionsProjectConfig = require('firebase-tools/lib/functions/projectConfig.js');
const { Client } = require('firebase-tools/lib/apiv2.js');
const { getFirebaseConfig } = require('firebase-tools/lib/functionsConfig.js');
const firebaseLogger = require('firebase-tools/lib/logger.js').logger;
const {
  endpointMatchesFilter,
  parseFunctionSelector,
} = require('firebase-tools/lib/deploy/functions/functionsDeployHelper.js');

const {
  firebaseDeployArgs, runFirebase, describeFailure, printFailure,
} = require('./firebase-deploy.cjs');
const { WRITE_INTERVAL_MS } = require('./lib/google-fetch.cjs');
const { SKIP_UNCHANGED_ENV } = require('./lib/firebase-skip-unchanged.cjs');
const { KEEP_ENV } = require('./lib/firebase-keep-removed.cjs');
const { removedFunctions, requestedNames, refuseRetirement, retireFunctions } = require('./retire-functions.cjs');
const { main: prepareFunctions, SHARED_PREPARED_ENV } = require('./prepare-functions.cjs');
const { scopedFunctionIds } = require('./lib/function-deploy-scope.cjs');
const { callbackEndpoints, groupPrefix } = require('../functions/src/core/httpLayout.json');
const GROUP_ID = new RegExp(`^${groupPrefix}[a-f0-9]{16}$`);

// The directory of firebase.json, which is also each CLI child's working
// directory: the repository root for a client site, console/ for the Console.
const PROJECT_DIR = process.cwd();
// The documented v1 write quota uses a 100-second window. The project can
// also enforce a shorter window, as v2 does.
// Google sends no Retry-After that reaches this process (the CLI exits), so a
// quota failure waits one full window.
const QUOTA_RECOVERY_WAIT_MS = 105_000;
// A new project's Eventarc and build agents need "a few minutes" (firebase-tools'
// own advice). Waits double from 2 minutes to an 8-minute cap.
const PROPAGATION_FIRST_WAIT_MS = 120_000;
const PROPAGATION_MAX_WAIT_MS = 480_000;
// Measured in the Dec. 10, 2026 deploy audit (#1807), from Actions history:
// - Eventarc agent: nclocal run 41870410298 failed its creates at 16:56 UTC on
//   Nov. 4; run 41872779540 created them at 17:04, 8 minutes later.
// - Write quota: bootstraps 41946032124, 42105683812, 43091008410 and
//   43115544091 failed on 429s and succeeded on the next deploy, 5.5 to 5.6
//   minutes later.
// 30 minutes is more than three times the longest recovery seen.
const RECOVERY_DEADLINE_MS = 30 * 60_000;
// Joe's ruling on #2294: 5 to 10 functions at a time, not all at once, while
// the CPU limit is too low for more. Writes need no batch budget or
// wait of their own: each child paces its writes and createDeployRunner
// preserves the gap between children. At most 33 Functions requests start
// in 60 seconds and 55 in 100, within the measured v1 and v2 limits.
const BATCH_FUNCTIONS = 10;
// A first create starts one copy. Limit the larger groups to 90% of the CPU
// quota, then use normal groups while earlier copies are still warm.
const INITIAL_BATCH_FUNCTIONS = 40;
const INITIAL_WIDE_CPU_LIMIT = 250;
// For a moment each function runs its new copy beside the old one, one CPU
// each, and copies stay for about 15 minutes. The deploy may use half of the
// limit; the other half stays free for visitors.
const COPIES_PER_FUNCTION = 2;
const LIMIT_MARGIN = 2;
const neededCpus = (functions) => functions * COPIES_PER_FUNCTION * LIMIT_MARGIN;

function createDeployRunner({ spawn = spawnSync, now = () => performance.now(), wait = defaultWait, prepare = prepareFunctions } = {}) {
  let finishedAt = null;
  let lastFailed = false;
  let sharedPrepared = process.env[SHARED_PREPARED_ENV] === '1';
  return async (args, options) => {
    if (!sharedPrepared) {
      prepare();
      sharedPrepared = true;
    }
    // A child owns its request clock and starts its writes WRITE_INTERVAL_MS
    // apart. After a successful child, the same gap before the next one keeps
    // the same API's writes that far apart across children. A failed child may
    // have stopped on a quota refusal, so its window must expire first.
    if (finishedAt !== null) {
      const gap = lastFailed ? QUOTA_RECOVERY_WAIT_MS : WRITE_INTERVAL_MS;
      const remaining = gap - (now() - finishedAt);
      if (remaining > 0) await wait(remaining);
    }
    // An unforced batch keeps the CLI's skip of unchanged functions
    // (lib/firebase-skip-unchanged.cjs); a forced deploy never asks for it.
    // A batch names only functions in the code, so the CLI plans no deletion
    // of a removed one; the keep list answers its question if it ever asks.
    const env = {
      ...process.env,
      [SHARED_PREPARED_ENV]: '1',
      [SKIP_UNCHANGED_ENV]: options?.skipUnchanged ? '1' : '',
      [KEEP_ENV]: (options?.keep || []).join(','),
    };
    const result = runFirebase(args, { spawn, stdio: options?.stdio, env });
    finishedAt = now();
    lastFailed = failed(result);
    return result;
  };
}

function defaultWait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function failed(result) {
  return result.error || result.status !== 0;
}

function reportFailure(label, result, error) {
  const detail = error?.message || result.error?.message || result.stderr?.trim();
  return detail ? `${label}: ${detail}` : `${label} (exit ${result.status ?? 'unknown'})`;
}

const DIAGNOSTIC_ERROR_TYPES = new Set(['Error', 'FirebaseError', 'FetchError', 'AbortError', 'TypeError', 'SyntaxError', 'ReferenceError', 'RangeError']);
const DIAGNOSTIC_ERROR_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN',
  'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'EPROTO', 'ABORT_ERR',
  'ERR_STREAM_PREMATURE_CLOSE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
  'INVENTORY_NO_AVAILABILITY', 'INVENTORY_UNREACHABLE_REGIONS', 'INVENTORY_BAD_ENDPOINTS',
  'FUNCTIONS_ANALYSIS_FAILED', 'FUNCTIONS_NO_RUNTIME', 'FUNCTIONS_BAD_ENDPOINTS',
  'FUNCTIONS_RETRY_VALUE', 'FUNCTIONS_RETRY_REGIONS',
  'FUNCTIONS_INITIAL_REGIONS', 'FUNCTIONS_INITIAL_SELECTORS', 'FUNCTIONS_INITIAL_BUDGET', 'FUNCTIONS_INITIAL_EXISTS',
  'FUNCTIONS_CONFIG_CODEBASE',
  'MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED',
  'ERR_REQUIRE_ESM', 'ERR_REQUIRE_ASYNC_MODULE', 'ENOENT', 'EACCES',
]);

function diagnosticLocations(message, projectDir) {
  const locations = [];
  const pattern = /(?:^|[\s(/\\])((?:(?:functions|scripts)[/\\]|node_modules[/\\](?:firebase-functions|firebase-tools)[/\\]lib[/\\])[A-Za-z0-9_./\\-]+\.(?:cjs|js)):(\d+)(?::(\d+))?/g;
  for (const match of message.matchAll(pattern)) {
    const file = match[1].replaceAll('\\', '/');
    if (file.split('/').includes('..') || !fs.existsSync(path.join(projectDir, file))) continue;
    locations.push(`${file}:${match[2]}${match[3] ? `:${match[3]}` : ''}`);
    if (locations.length === 3) break;
  }
  return locations;
}

function diagnosticDetail(error, projectDir = PROJECT_DIR) {
  const detail = {};
  if (DIAGNOSTIC_ERROR_TYPES.has(error.name)) detail.type = error.name;
  // FirebaseError defaults this field to 500 even without an HTTP response.
  if (Number.isInteger(error.status) && error.status >= 100 && error.status <= 599) detail.sdkStatus = error.status;
  if (Number.isInteger(error.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599) detail.httpStatus = error.httpStatus;
  if (DIAGNOSTIC_ERROR_CODES.has(error.code)) detail.code = error.code;
  if (['FUNCTIONS_RETRY_VALUE', 'FUNCTIONS_RETRY_REGIONS', 'FUNCTIONS_INITIAL_REGIONS',
    'FUNCTIONS_INITIAL_SELECTORS', 'FUNCTIONS_INITIAL_BUDGET', 'FUNCTIONS_INITIAL_EXISTS'].includes(error.code)
      && typeof error.functionId === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(error.functionId)) {
    detail.function = error.functionId;
  }
  if (error.code === 'INVENTORY_UNREACHABLE_REGIONS' && Array.isArray(error.regions)) {
    detail.regions = error.regions.slice(0, 20).filter((region) => typeof region === 'string' && /^[a-z]+(?:-[a-z]+)+\d{1,2}$/.test(region));
  }
  if (Array.isArray(error.locations)) {
    const text = error.locations.slice(0, 3).filter((entry) => typeof entry === 'string').map((entry) => entry.slice(0, 256)).join('\n');
    const locations = diagnosticLocations(text, projectDir);
    if (locations.length) detail.locations = locations;
  }
  return detail;
}

function diagnosticFailure(label, phase, error) {
  const pending = [error];
  const seen = new Set();
  const causes = [];
  // Firebase wraps transport failures in original; Node errors can use cause.
  // Only fixed diagnostic fields are safe: messages and context can hold tokens or URLs.
  for (let index = 0; index < pending.length && index < 4; index += 1) {
    const current = pending[index];
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const detail = diagnosticDetail(current);
    if (Object.keys(detail).length > 0) causes.push(detail);
    for (const cause of [current.original, current.cause]) {
      if (cause && typeof cause === 'object' && !seen.has(cause)) pending.push(cause);
    }
  }
  const analysis = Array.isArray(error?.analysisDiagnostics)
    ? error.analysisDiagnostics.slice(-8).map((entry) => {
      const detail = diagnosticDetail({ name: entry?.type, code: entry?.code, status: entry?.sdkStatus,
        httpStatus: entry?.httpStatus, locations: entry?.locations });
      if (Object.keys(detail).length && ['sdk', 'firebase-debug.log'].includes(entry?.source)) detail.source = entry.source;
      return detail;
    }).filter((entry) => Object.keys(entry).length > 0)
    : [];
  return `${label}: ${JSON.stringify({ phase, causes, ...(analysis.length ? { analysis } : {}) })}`;
}

/** Arbitrary SDK text can contain credentials. Emit only fixed classifications. */
function sdkDiagnostic(message, projectDir = PROJECT_DIR) {
  if (typeof message !== 'string') return null;
  const text = message.slice(-8192);
  const type = [...DIAGNOSTIC_ERROR_TYPES].find((name) => new RegExp(`\\b${name}:`).test(text));
  const code = [...DIAGNOSTIC_ERROR_CODES].find((name) => new RegExp(`\\b${name}\\b`).test(text));
  const status = message.match(/Got response code ([1-5]\d\d); body /);
  const detail = diagnosticDetail({ name: type, code, httpStatus: status ? Number(status[1]) : undefined,
    locations: diagnosticLocations(text, projectDir) }, projectDir);
  return Object.keys(detail).length ? detail : null;
}

function debugLogDiagnostics(projectDir, discoveryStartedAt) {
  let descriptor;
  try {
    const file = path.join(projectDir, 'firebase-debug.log');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.mtimeMs < discoveryStartedAt) return [];
    descriptor = fs.openSync(file, 'r');
    const size = fs.fstatSync(descriptor).size;
    const buffer = Buffer.alloc(Math.min(size, 32768));
    fs.readSync(descriptor, buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString('utf8').split('\n').slice(-20).map((line) => sdkDiagnostic(line, projectDir)).filter(Boolean)
      .slice(-8).map((detail) => ({ ...detail, source: 'firebase-debug.log' }));
  } catch {
    return [];
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

async function readCompleteInventory(projectId, {
  authenticate = requireAuth,
  loadBackend = functionsBackend.existingBackend,
  allEndpoints = functionsBackend.allEndpoints,
} = {}) {
  await authenticate({ project: projectId, nonInteractive: true });
  const context = { projectId };
  const backend = await loadBackend(context);
  const availability = context.unreachableRegions;
  if (!availability || ['gcfV1', 'gcfV2', 'run'].some((key) => !Array.isArray(availability[key]))) {
    throw Object.assign(new Error('Functions inventory did not report regional availability'), { code: 'INVENTORY_NO_AVAILABILITY' });
  }
  const unreachable = Object.values(availability).flat();
  if (unreachable.length > 0) {
    throw Object.assign(new Error(`Functions inventory is incomplete; unreachable region(s): ${unreachable.join(', ')}`), { code: 'INVENTORY_UNREACHABLE_REGIONS', regions: unreachable });
  }
  const endpoints = allEndpoints(backend);
  if (!Array.isArray(endpoints)) {
    throw Object.assign(new Error('Functions inventory returned an invalid endpoint list'), { code: 'INVENTORY_BAD_ENDPOINTS' });
  }
  return endpoints;
}

/** The project's Cloud Run CPU limit in one region, in CPUs. */
async function readCpuLimit(projectId, region, {
  client = new Client({ urlPrefix: 'https://serviceusage.googleapis.com', apiVersion: 'v1beta1' }),
} = {}) {
  const { body } = await client.get(
    `/projects/${projectId}/services/run.googleapis.com/consumerQuotaMetrics/run.googleapis.com%2Fcpu_allocation`,
  );
  const buckets = (body.consumerQuotaLimits ?? []).flatMap((limit) => limit.quotaBuckets ?? []);
  // The bucket without a region is the default for regions without their own.
  const bucket = buckets.find(({ dimensions }) => dimensions?.region === region) ?? buckets.find(({ dimensions }) => !dimensions?.region);
  const milliCpus = Number(bucket?.effectiveLimit);
  // -1 is Google's word for no limit.
  if (milliCpus === -1) return Infinity;
  if (!(milliCpus > 0)) throw new Error('Google gave no CPU limit');
  return milliCpus / 1000;
}

/** @returns {Promise<{ size: number, initialCreates?: number, order?: Function }>} the batch limits for this attempt */
async function batchLimits({ projectId, localFunctions, targets, readLimit, log, emptyBootstrap = false, firstDeploy = false }) {
  if (targets) return { size: BATCH_FUNCTIONS };
  const needed = neededCpus(localFunctions.length);
  const small = `deploying ${BATCH_FUNCTIONS} functions at a time`;
  const regions = [...new Set(localFunctions.flatMap((fn) => fn.regions ?? []))];
  try {
    const limits = await Promise.all(regions.map((region) => readLimit(projectId, region)));
    const limit = Math.min(...limits);
    const wide = regions.length > 0 && limit >= needed;
    const initialCreates = Math.floor(limit * 0.9);
    if (firstDeploy && regions.length > 0 && initialCreates >= localFunctions.length && limit - initialCreates >= 2 * BATCH_FUNCTIONS) {
      log.log(`deploy-functions: the empty site's CPU limit is ${limit}; installing browser handlers with event functions before schedules and ticket webhooks`);
      return { size: initialCreates, order: firstSiteOrder };
    }
    if (emptyBootstrap && regions.length > 0 && !wide) {
      if (limit >= INITIAL_WIDE_CPU_LIMIT && initialCreates >= localFunctions.length) {
        log.log(`deploy-functions: the empty site's CPU limit is ${limit}; creating one batch for each kind of function`);
        return { size: Infinity };
      }
      if (limit - initialCreates >= 2 * BATCH_FUNCTIONS) {
        log.log(`deploy-functions: the empty site's CPU limit is ${limit}; creating the first ${initialCreates} in batches of up to ${INITIAL_BATCH_FUNCTIONS}, then up to ${BATCH_FUNCTIONS} at a time`);
        return { size: INITIAL_BATCH_FUNCTIONS, initialCreates };
      }
    }
    log.log(`deploy-functions: the site's CPU limit is ${limit}, and ${localFunctions.length} functions in large batches need ${needed}; `
      + (wide ? 'deploying in one batch for each kind of function' : small));
    return { size: wide ? Infinity : BATCH_FUNCTIONS };
  } catch (error) {
    log.log(`deploy-functions: could not read the site's CPU limit (${error.status ?? error.name}); ${small}`);
    return { size: BATCH_FUNCTIONS };
  }
}

function inventoryMetadata(endpoint) {
  const safeText = (value, pattern) => typeof value === 'string' && pattern.test(value) ? value : null;
  const bindings = Array.isArray(endpoint.secretEnvironmentVariables) ? endpoint.secretEnvironmentVariables : [];
  const secretEnvironmentVariables = bindings.flatMap((binding) => {
    const key = safeText(binding?.key, /^[A-Za-z_][A-Za-z0-9_]{0,254}$/);
    const secret = safeText(binding?.secret, /^[A-Za-z0-9_-]{1,255}$/);
    return key && secret ? [{ key, secret }] : [];
  });
  return {
    id: safeText(endpoint.id, /^[A-Za-z][A-Za-z0-9_-]{0,62}$/),
    region: safeText(endpoint.region, /^[a-z]+(?:-[a-z]+)+\d{1,2}$/),
    platform: ['gcfv1', 'gcfv2', 'run'].includes(endpoint.platform) ? endpoint.platform : null,
    serviceAccountEmail: safeText(endpoint.serviceAccount, /^[A-Za-z0-9._-]{1,64}@[a-z0-9.-]{1,150}\.gserviceaccount\.com$/),
    secretEnvironmentVariables,
  };
}

function readFunctionsConfig(projectDir) {
  const firebaseJson = JSON.parse(fs.readFileSync(path.join(projectDir, 'firebase.json'), 'utf8'));
  const config = functionsProjectConfig.normalizeAndValidate(firebaseJson.functions);
  if (config.length !== 1) {
    throw Object.assign(new Error('firebase.json must define exactly one functions codebase'), { code: 'FUNCTIONS_CONFIG_CODEBASE' });
  }
  return config;
}

function literalRegions(endpoint) {
  const regions = endpoint.region;
  if (!Array.isArray(regions) || regions.length === 0) return null;
  const literal = regions.every((region) => typeof region === 'string'
    && region !== functionsBuild.REGION_TBD && /^[a-z0-9-]+$/.test(region));
  return literal ? [...regions] : null;
}

/**
 * The site's settings, as functions-env.cjs wrote them. The code chooses its
 * secrets by provider name, so the list it declares here must not depend on
 * the code loading this file itself: on November 4, 2026 it did not, every
 * function deployed without secrets, and only failed when it ran.
 */
function siteEnv(sourceDir, projectId) {
  const file = path.join(sourceDir, `.env.${projectId}`);
  return fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : {};
}

/** Each deployed function that lacks a secret its code declares, with the names of the secrets. */
function missingSecrets(deployedFunctions, localFunctions) {
  const declared = new Map(localFunctions.map((fn) => [fn.id, fn.secrets ?? []]));
  return deployedFunctions.flatMap((fn) => {
    const bound = new Set((fn.secretEnvironmentVariables ?? []).map((binding) => binding?.key));
    const missing = (declared.get(fn.id) ?? []).filter((key) => !bound.has(key));
    return missing.length ? [`${label(fn)} lacks ${missing.join(', ')}`] : [];
  });
}

/**
 * Discover the local functions the way `firebase deploy` does: the pinned
 * firebase-tools runtime delegate loads functions/ in a child process with
 * the same discovery environment and reads each export's manifest entry.
 * Returns every function with its retry flag; any retry flag or retry
 * function region that is not a literal value fails closed.
 */
async function discoverLocalFunctions(projectId, {
  projectDir = PROJECT_DIR,
  loadFirebaseConfig = () => getFirebaseConfig({ project: projectId }),
  getDelegate = functionsRuntimes.getRuntimeDelegate,
} = {}) {
  const [codebase] = readFunctionsConfig(projectDir);
  const delegate = await getDelegate({
    projectId,
    sourceDir: path.join(projectDir, codebase.source),
    projectDir,
    runtime: codebase.runtime,
  });
  if (!delegate) throw Object.assign(new Error('no functions runtime was found for the functions source'), { code: 'FUNCTIONS_NO_RUNTIME' });
  await delegate.validate();
  await delegate.build();
  const firebaseConfig = await loadFirebaseConfig();
  const diagnostics = [];
  const record = (entry) => {
    const detail = sdkDiagnostic(entry?.message, projectDir);
    if (detail) {
      diagnostics.push({ ...detail, source: 'sdk' });
      if (diagnostics.length > 8) diagnostics.shift();
    }
  };
  const discoveryStartedAt = Date.now();
  firebaseLogger.on('data', record);
  let discovered;
  try {
    discovered = await delegate.discoverBuild({ firebase: firebaseConfig }, {
      ...siteEnv(path.join(projectDir, codebase.source), projectId),
      ...functionsEnv.loadFirebaseEnvs(firebaseConfig, projectId),
      GOOGLE_CLOUD_QUOTA_PROJECT: projectId,
    });
  } catch (cause) {
    throw Object.assign(new Error('Failed to generate manifest from function source', { cause }), {
      code: 'FUNCTIONS_ANALYSIS_FAILED',
      analysisDiagnostics: [...debugLogDiagnostics(projectDir, discoveryStartedAt), ...diagnostics].slice(-8),
    });
  } finally {
    firebaseLogger.off('data', record);
  }
  if (!discovered || typeof discovered.endpoints !== 'object' || discovered.endpoints === null) {
    throw Object.assign(new Error('functions discovery returned no endpoint list'), { code: 'FUNCTIONS_BAD_ENDPOINTS' });
  }

  return Object.entries(discovered.endpoints).map(([id, endpoint]) => {
    const retry = functionsBuild.isEventTriggered(endpoint) ? endpoint.eventTrigger.retry ?? false : false;
    if (typeof retry !== 'boolean') {
      throw Object.assign(new Error(`${id} has a retry setting that is not a literal true or false`), { code: 'FUNCTIONS_RETRY_VALUE', functionId: id });
    }
    const regions = literalRegions(endpoint);
    if (retry && !regions) throw Object.assign(new Error(`${id} has no literal deploy region`), { code: 'FUNCTIONS_RETRY_REGIONS', functionId: id });
    return {
      id, retry, regions, platform: endpoint.platform,
      eventTrigger: functionsBuild.isEventTriggered(endpoint) ? endpoint.eventTrigger : null,
      deployOrder: deployOrder(endpoint),
      secrets: (endpoint.secretEnvironmentVariables ?? []).map(({ key }) => key),
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Batch order: 0 for background functions (document, storage and other event
 * triggers, and blocking auth triggers), 1 for scheduled and queued work, 2
 * for HTTP and callable functions, which people and pages call. Readers of
 * stored documents get new code before the callers that write them.
 */
function deployOrder(endpoint) {
  if (functionsBuild.isEventTriggered(endpoint) || endpoint.blockingTrigger) return 0;
  if (endpoint.scheduleTrigger || endpoint.taskQueueTrigger) return 1;
  return 2;
}

function firstSiteOrder(fn) {
  if (fn.deployOrder === 0) return 0;
  // The Console registers Stripe delivery before deploy. Its direct callback
  // binds the signing secret. Browser handlers can bind the same secret.
  const ticketWebhook = callbackEndpoints.includes(fn.id) && fn.secrets?.includes('TICKETING_WEBHOOK_SECRET');
  return fn.deployOrder === 1 || ticketWebhook ? 1 : 0;
}

const label = ({ id, region }) => `${id}(${region})`;

/**
 * The --only selector of one function, as the pinned CLI parses it: a bare
 * id means the default codebase, so another codebase (the Console's
 * "console") must name itself or the selector matches nothing.
 */
function functionSelector(id, config) {
  const { codebase } = config[0];
  return codebase === functionsProjectConfig.DEFAULT_CODEBASE ? id : `${codebase}:${id}`;
}

// Local functions carry no codebase of their own; they are in the configured one.
const inCodebase = (fn, config) => ({ codebase: config[0].codebase, ...fn });

function triggerIdentity(trigger, inheritedRegion) {
  const identity = { ...trigger };
  delete identity.retry;
  for (const field of ['eventFilters', 'eventFilterPathPatterns']) {
    if (identity[field] && Object.keys(identity[field]).length === 0) delete identity[field];
  }
  // The pinned CLI retains an unspecified trigger region when filters match.
  if (!identity.region && inheritedRegion) identity.region = inheritedRegion;
  return identity;
}

function needsRetryAcceptance(existing, localFunction, codebase) {
  if (!existing) return true;
  if (functionsBackend.isEventTriggered(existing) && existing.eventTrigger.retry === true) return false;
  const sameDeployment = ['gcfv1', 'gcfv2'].includes(localFunction.platform)
    && existing.platform === localFunction.platform
    && (existing.codebase || functionsProjectConfig.DEFAULT_CODEBASE) === codebase;
  const sameTrigger = functionsBackend.isEventTriggered(existing)
    && existing.eventTrigger.retry === false
    && typeof localFunction.eventTrigger?.eventType === 'string'
    && isDeepStrictEqual(
      triggerIdentity(existing.eventTrigger),
      triggerIdentity(localFunction.eventTrigger, existing.eventTrigger.region),
    );
  if (!sameDeployment || !sameTrigger) {
    throw new Error(`cannot safely enable retries for deployed function ${label(existing)}: `
      + 'platform, codebase or trigger identity differs');
  }
  return true;
}

/**
 * Find new retry policies by id/region using the pinned backend's boolean
 * eventTrigger.retry, including unchanged existing triggers. Prove each
 * selector reaches only these creates/upgrades, never collateral functions.
 */
function planNewRetryFunctions(inventory, localFunctions, config, targets = null) {
  const deployedByKey = new Map(inventory.map((fn) => [label(fn), fn]));
  const newRetry = localFunctions
    .filter((fn) => fn.retry && (!targets || targets.has(fn.id)))
    .flatMap((fn) => fn.regions.map((region) => ({ ...fn, region })))
    .filter((fn) => needsRetryAcceptance(deployedByKey.get(label(fn)), fn, config[0].codebase))
    .map(({ id, region }) => ({ id, region }));
  const targetKeys = new Set(newRetry.map(label));
  const ids = [...new Set(newRetry.map((fn) => fn.id))].sort();
  if (ids.length === 0) return { functions: [], selectors: [] };

  const selectors = ids.map((id) => `functions:${functionSelector(id, config)}`);
  const filters = ids.flatMap((id) => parseFunctionSelector(functionSelector(id, config), config));
  const matches = (endpoint) => filters.some((filter) => endpointMatchesFilter(endpoint, filter));

  const deployedHits = inventory.filter((fn) => matches(fn) && !targetKeys.has(label(fn)));
  if (deployedHits.length > 0) {
    throw new Error(`a forced deploy of ${selectors.join(',')} would also change deployed `
      + `function(s): ${deployedHits.map(label).join(', ')}`);
  }
  const localHits = localFunctions.filter((fn) => matches(inCodebase(fn, config)) && !ids.includes(fn.id));
  if (localHits.length > 0) {
    throw new Error(`a forced deploy of ${selectors.join(',')} would also deploy `
      + `function(s): ${localHits.map((fn) => fn.id).join(', ')}`);
  }
  return { functions: newRetry, selectors };
}

/**
 * List each local function, as id(region), that the complete inventory does
 * not hold. A function with no literal region cannot be checked, so it
 * counts as absent.
 */
function absentFunctions(inventory, localFunctions) {
  const deployedKeys = new Set(inventory.map(label));
  return localFunctions.flatMap((fn) => {
    if (!fn.regions) return [`${fn.id}(no literal region)`];
    return fn.regions.map((region) => label({ id: fn.id, region }))
      .filter((key) => !deployedKeys.has(key));
  });
}

function pendingRetryPolicies(inventory, plannedFunctions) {
  const deployedByKey = new Map(inventory.map((fn) => [label(fn), fn]));
  return plannedFunctions.filter((planned) => {
    const endpoint = deployedByKey.get(label(planned));
    return !endpoint
      || !functionsBackend.isEventTriggered(endpoint)
      || endpoint.eventTrigger.retry !== true;
  }).map(label);
}

function deployFailure(deployment) {
  return Number.isInteger(deployment.status) && deployment.status > 0 ? deployment.status : 1;
}

/**
 * Print a failed CLI child's causes and say whether a scoped retry can recover it.
 * `owed` is the work this attempt never reached: null when the whole attempt
 * scope is still owed, or the ids of functions it never deployed.
 */
function cliFailure(message, result, { inventory, localFunctions, log, owed }) {
  const deployedKeys = new Set(inventory.map(label));
  const detail = describeFailure(result.debugLog, { isNew: (id, region) => !deployedKeys.has(label({ id, region })) });
  printFailure(log, message, result, detail);
  return { code: deployFailure(result), recovery: detail.recovery, localFunctions, owed };
}

function incompleteDeployment(deployed, localFunctions, pendingRetry = []) {
  const absent = absentFunctions(deployed, localFunctions);
  const absentKeys = new Set(absent);
  return {
    deployed,
    localFunctions,
    absent,
    pendingRetry: pendingRetry.filter((entry) => !absentKeys.has(entry)),
    recoverable: absent.every((entry) => !entry.endsWith('(no literal region)')),
  };
}

function reportIncompleteDeployment(log, result, suffix) {
  const details = [];
  if (result.absent.length > 0) {
    details.push(`${result.absent.length} function(s) are not deployed: ${result.absent.join(', ')}`);
  }
  if (result.pendingRetry.length > 0) {
    details.push(`${result.pendingRetry.length} retry policy change(s) are not active: ${result.pendingRetry.join(', ')}`);
  }
  log.error(`deploy-functions: Firebase deploy exited 0, but ${details.join('; ')}.${suffix}`);
}

function checkFirstStage(inventory, firstStage, localFunctions, log) {
  const retries = firstStage.filter((fn) => fn.retry).flatMap((fn) => fn.regions.map((region) => ({ id: fn.id, region })));
  const result = incompleteDeployment(inventory, firstStage, pendingRetryPolicies(inventory, retries));
  if (result.absent.length || result.pendingRetry.length) {
    reportIncompleteDeployment(log, result, ' Schedules and ticket webhooks have not started.');
    return { ...incompleteDeployment(inventory, localFunctions, result.pendingRetry), owed: [] };
  }
  const unbound = missingSecrets(inventory, firstStage);
  if (unbound.length) {
    log.error(`deploy-functions: schedules and ticket webhooks need a complete first batch: ${unbound.join('; ')}.`);
    return { code: 1 };
  }
  return null;
}

async function deployRetryPolicies({
  projectId,
  plan,
  inventory,
  localFunctions,
  run,
  verifyCompleteInventory,
  log,
}) {
  if (plan.selectors.length === 0) return null;

  log.log('deploy-functions: accepting new retry policies with a targeted --force deploy: '
    + plan.functions.map(label).join(', '));
  // The same BATCH_FUNCTIONS at a time as every other deploy (#2294).
  for (let start = 0; start < plan.selectors.length; start += BATCH_FUNCTIONS) {
    const selectors = plan.selectors.slice(start, start + BATCH_FUNCTIONS);
    const targeted = await run(firebaseDeployArgs({ projectId, only: selectors.join(','), force: true }), { stdio: 'inherit' });
    if (failed(targeted)) {
      return cliFailure('deploy-functions: targeted deploy of retry policies failed', targeted, { inventory, localFunctions, log, owed: null });
    }
  }

  let targetedInventory;
  try {
    targetedInventory = await verifyCompleteInventory(projectId);
  } catch (error) {
    log.error(diagnosticFailure('deploy-functions: could not verify targeted retry policies', 'post-targeted-inventory', error));
    return { code: 1 };
  }
  const pendingRetry = pendingRetryPolicies(targetedInventory, plan.functions);
  // The attempt's main deploy has not run yet, so its whole scope is still owed.
  return pendingRetry.length > 0
    ? { ...incompleteDeployment(targetedInventory, localFunctions, pendingRetry), owed: null }
    : null;
}

/**
 * One guarded deploy. `targets` is null for the first attempt (every local function, in batches)
 * and a set of function ids for a recovery attempt, which deploys only those.
 */
async function deployAttempt({
  projectId,
  bootstrap,
  inventory,
  targets,
  run,
  verifyCompleteInventory,
  discoverFunctions,
  readConfig,
  readLimit,
  log,
  scopeInputs,
  selectScope,
  firstDeploy,
}) {
  const forceInitialDeploy = bootstrap === 'true' && inventory.length === 0;
  let localFunctions;
  let selected;
  if (forceInitialDeploy) {
    log.log('deploy-functions: bootstrap inventory is empty; creating batches with initial retry and cleanup policies');
    const initial = await deployInitialFunctions({
      projectId, targets, discoverFunctions, readConfig, readLimit, verifyCompleteInventory, run, log, firstDeploy,
    });
    if (initial.code !== undefined || initial.absent) return initial;
    localFunctions = initial.localFunctions;
  } else {
    if (bootstrap === 'true' && !targets) {
      log.log(`deploy-functions: bootstrap inventory has ${inventory.length} function(s); deploying without --force`);
    }
    try {
      localFunctions = await discoverFunctions(projectId);
    } catch (error) {
      log.error(diagnosticFailure('deploy-functions: could not read the local functions', 'pre-deploy-discovery', error));
      return { code: 1 };
    }
    let plan;
    let config;
    try {
      config = readConfig();
      plan = planNewRetryFunctions(inventory, localFunctions, config, targets);
    } catch (error) {
      log.error(reportFailure('deploy-functions: refusing a forced deploy of retry policies', {}, error));
      return { code: 1 };
    }
    const retryResult = await deployRetryPolicies({
      projectId, plan, inventory, localFunctions, run, verifyCompleteInventory, log,
    });
    if (retryResult) return retryResult;

    if (scopeInputs && !targets && !plan.functions.length && !unfinishedIds(inventory, localFunctions).length
      && !missingSecrets(inventory, localFunctions).length) {
      const localIds = new Set(localFunctions.map((fn) => fn.id));
      // A group can return to a previous membership and reuse a retained ID.
      // While an inactive group is present, inventory alone cannot prove which
      // groups belonged to the prior release. Refresh the full active set.
      const inactiveGroup = inventory.some(({ id }) => GROUP_ID.test(id) && !localIds.has(id));
      const scope = inactiveGroup ? null : selectScope({ projectDir: PROJECT_DIR, ...scopeInputs, localIds });
      if (scope?.size && scope.size < localIds.size) {
        selected = scope;
        log.log(`deploy-functions: backing modules changed for ${selected.size} of ${localIds.size} functions`);
      }
    }
    const planned = new Set(plan.functions.map((fn) => fn.id));
    const targetIds = targets || selected;
    const remaining = localFunctions.filter((fn) => (!targetIds || targetIds.has(fn.id)) && !planned.has(fn.id));
    const kind = targets ? 'recovery group' : 'batch';
    const kinds = targets ? 'recovery groups' : 'batches';
    const limits = await batchLimits({ projectId, localFunctions, targets: targetIds, readLimit, log });
    const firstStage = firstDeploy && targets ? localFunctions.filter((fn) => firstSiteOrder(fn) === 0) : null;
    const deferredIds = new Set(firstStage ? remaining.filter((fn) => firstSiteOrder(fn) === 1).map(({ id }) => id) : []);
    let batches;
    try {
      batches = planFunctionBatches(remaining, config, firstStage ? { ...limits, order: firstSiteOrder } : limits, localFunctions);
    } catch (error) {
      log.error(diagnosticFailure(`deploy-functions: could not plan the ${kinds}`, targets ? 'recovery-plan' : 'batch-plan', error));
      return { code: 1 };
    }
    const keep = removedFunctions(inventory, localFunctions, config[0].codebase).map(label);
    for (let index = 0; index < batches.length; index += 1) {
      const batch = batches[index];
      if (deferredIds.has(batch.ids[0])) {
        let current;
        try {
          current = await verifyCompleteInventory(projectId);
        } catch (error) {
          log.error(diagnosticFailure('deploy-functions: could not verify the first stage', 'recovery-first-stage-inventory', error));
          return { code: 1 };
        }
        const result = checkFirstStage(current, firstStage, localFunctions, log);
        if (result) {
          return result.code === undefined
            ? { ...result, owed: batches.slice(index).flatMap(({ ids }) => ids) }
            : result;
        }
        deferredIds.clear();
      }
      log.log(`deploy-functions: ${kind} ${index + 1}/${batches.length}: ${batch.ids.join(', ')}`);
      // A recovery target can carry the new hash with its setup unfinished:
      // the CLI labels a create before it sets the invoker policy or the
      // schedule. So only the first attempt skips unchanged functions, and a
      // recovery group updates every function it names, as the CLI does.
      const deployment = await run(firebaseDeployArgs({ projectId, only: batch.selectors.join(',') }), {
        stdio: 'inherit', skipUnchanged: !targets, keep,
      });
      if (failed(deployment)) {
        // Recovery retries the failures this batch's log names and every
        // function in the batches that never started.
        const done = batches.slice(0, index).flatMap((earlier) => earlier.ids);
        const owed = batches.slice(index + 1).flatMap((later) => later.ids);
        log.error(`deploy-functions: ${kind} ${index + 1}/${batches.length} failed; later ${kinds} did not start.`);
        log.error(`deploy-functions: done (${done.length}): ${done.join(', ') || 'none'}`);
        log.error(`deploy-functions: in the failed ${kind} (${batch.ids.length}): ${batch.ids.join(', ')}`);
        log.error(`deploy-functions: not started (${owed.length}): ${owed.join(', ') || 'none'}`);
        return { ...cliFailure(`deploy-functions: ${kind} failed`, deployment, { inventory, localFunctions, log, owed }), selected };
      }
    }
  }

  let deployed;
  try {
    deployed = await verifyCompleteInventory(projectId);
  } catch (error) {
    log.error(diagnosticFailure('deploy-functions: could not verify the deployed functions', 'post-deploy-inventory', error));
    return { code: 1 };
  }
  return { ...incompleteDeployment(deployed, localFunctions), owed: [], selected };
}

/**
 * Group functions, by deployOrder and then id, into deploys of at most `size`
 * functions, and reject a selector that would also reach another
 * function in `allFunctions` and so leave its batch.
 */
function planFunctionBatches(localFunctions, config, {
  size, initialCreates = Infinity, order = (fn) => fn.deployOrder ?? 2,
}, allFunctions = localFunctions) {
  const batches = [];
  let batch = { selectors: [], filters: [], ids: [] };
  const sorted = [...localFunctions].sort((a, b) => (order(a) - order(b)) || a.id.localeCompare(b.id));
  let previous;
  let maxSize = Math.min(size, initialCreates);
  for (const [index, fn] of sorted.entries()) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(fn.id) || !fn.regions?.length) {
      throw Object.assign(new Error('every initial function must have a valid id and literal regions'), {
        code: 'FUNCTIONS_INITIAL_REGIONS', functionId: fn.id,
      });
    }
    const filters = parseFunctionSelector(functionSelector(fn.id, config), config);
    if (allFunctions.some((other) => other.id !== fn.id
      && filters.some((filter) => endpointMatchesFilter(inCodebase(other, config), filter)))) {
      throw Object.assign(new Error('an initial selector also selects another function'), {
        code: 'FUNCTIONS_INITIAL_SELECTORS', functionId: fn.id,
      });
    }
    // Inside one batch the CLI updates functions side by side, so a large
    // batch must end where the order changes.
    const orderChanged = (size > BATCH_FUNCTIONS || order === firstSiteOrder) && previous && order(previous) !== order(fn);
    previous = fn;
    if (batch.ids.length >= maxSize || orderChanged) {
      batches.push(batch);
      batch = { selectors: [], filters: [], ids: [] };
      maxSize = index < initialCreates ? Math.min(size, initialCreates - index) : BATCH_FUNCTIONS;
    }
    batch.selectors.push(`functions:${functionSelector(fn.id, config)}`);
    batch.filters.push(...filters);
    batch.ids.push(fn.id);
  }
  if (batch.selectors.length) batches.push(batch);
  return batches;
}

/**
 * A new site creates its functions in batches, with --force for
 * their new retry and cleanup policies. Before each later batch, the
 * inventory must show none of its targets, so force only ever creates.
 */
async function deployInitialFunctions({ projectId, targets, discoverFunctions, readConfig, readLimit, verifyCompleteInventory, run, log, firstDeploy }) {
  let localFunctions;
  let batches;
  let firstStage;
  try {
    localFunctions = await discoverFunctions(projectId);
    const limits = await batchLimits({ projectId, localFunctions, targets, readLimit, log, emptyBootstrap: true, firstDeploy });
    batches = planFunctionBatches(localFunctions, readConfig(), limits);
    if (limits.order === firstSiteOrder && batches.length > 1) firstStage = localFunctions.filter((fn) => firstSiteOrder(fn) === 0);
  } catch (error) {
    log.error(diagnosticFailure('deploy-functions: could not plan the initial functions', 'pre-deploy-discovery', error));
    return { code: 1 };
  }
  let inventory = [];
  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index];
    if (index > 0) {
      try {
        inventory = await verifyCompleteInventory(projectId);
        if (firstStage) {
          const result = checkFirstStage(inventory, firstStage, localFunctions, log);
          if (result) return result;
        }
        const existing = inventory.find((fn) => batch.filters.some((filter) => endpointMatchesFilter(fn, filter)));
        if (existing) {
          throw Object.assign(new Error('an initial forced group would change a function that already exists'), {
            code: 'FUNCTIONS_INITIAL_EXISTS', functionId: existing.id,
          });
        }
      } catch (error) {
        log.error(diagnosticFailure('deploy-functions: could not verify a safe initial group', 'initial-group-inventory', error));
        return { code: 1 };
      }
    }
    log.log(`deploy-functions: initial batch ${index + 1}/${batches.length}: ${batch.ids.join(', ')}`);
    const deployment = await run(firebaseDeployArgs({ projectId, only: batch.selectors.join(','), force: true }), { stdio: 'inherit' });
    if (failed(deployment)) {
      // Later groups are creates, so the absent-function check in recovery covers them.
      return cliFailure('deploy-functions: initial function group failed', deployment, { inventory, localFunctions, log, owed: [] });
    }
  }
  return { localFunctions };
}

/** Ids of local functions that are missing in some region or still lack an active retry policy. */
function unfinishedIds(inventory, localFunctions, pendingRetry = []) {
  const deployedKeys = new Set(inventory.map(label));
  const ids = localFunctions
    .filter((fn) => (fn.regions || []).some((region) => !deployedKeys.has(label({ id: fn.id, region }))))
    .map((fn) => fn.id);
  const pending = new Set(pendingRetry);
  ids.push(...localFunctions.filter((fn) => (fn.regions || []).some((region) => pending.has(label({ id: fn.id, region })))).map((fn) => fn.id));
  return ids;
}

async function main({
  env = process.env,
  run = createDeployRunner(),
  verifyCompleteInventory = readCompleteInventory,
  discoverFunctions = discoverLocalFunctions,
  readConfig = () => readFunctionsConfig(PROJECT_DIR),
  readLimit = readCpuLimit,
  wait = defaultWait,
  now = Date.now,
  log = console,
  writeOutput = fs.appendFileSync,
  refuse = refuseRetirement,
  retire = retireFunctions,
  selectScope = scopedFunctionIds,
} = {}) {
  const projectId = env.EVENT_FIREBASE_PROJECT_ID?.trim();
  const bootstrap = env.EVENT_BOOTSTRAP;

  if (!projectId) {
    log.error('deploy-functions: EVENT_FIREBASE_PROJECT_ID is required');
    return 1;
  }
  if (bootstrap !== 'true' && bootstrap !== 'false') {
    log.error('deploy-functions: EVENT_BOOTSTRAP must be true or false');
    return 1;
  }

  let inventory;
  try {
    inventory = await verifyCompleteInventory(projectId);
  } catch (error) {
    log.error(diagnosticFailure('deploy-functions: could not verify a complete functions inventory', 'pre-deploy-inventory', error));
    return 1;
  }
  // Skip legacy data work only for a provision deploy that starts with no
  // recorded production writes and a complete, empty Functions inventory.
  const firstDeploy = bootstrap === 'true' && env.EVENT_NO_PRODUCTION_WRITES === 'true' && inventory.length === 0;
  if (env.GITHUB_OUTPUT && firstDeploy) {
    writeOutput(env.GITHUB_OUTPUT, 'first-deploy=true\n');
  }

  const names = requestedNames(env.EVENT_RETIRE_FUNCTIONS);
  const scopeInputs = bootstrap === 'false' && !names.length && env.EVENT_ALLOW_OLDER_SHA !== 'true' && env.FUNCTION_CHANGED_FILES
    ? { files: env.FUNCTION_CHANGED_FILES, layout: env.EVENT_HTTP_LAYOUT }
    : null;
  if (names.length > 0) {
    let refusal;
    try {
      refusal = refuse({ names, inventory, localFunctions: await discoverFunctions(projectId), codebase: readConfig()[0].codebase, env });
    } catch (error) {
      log.error(diagnosticFailure('deploy-functions: could not read the local functions', 'pre-deploy-discovery', error));
      return 1;
    }
    if (refusal) {
      log.error(`deploy-functions: refusing retire_functions: ${refusal}. No function was deployed or deleted.`);
      return 1;
    }
  }

  // #827: Fresh-client run 43091008410 exited 0 with 17 creates missing after
  // quota exhaustion. Delete that part of this recovery when #827 records a
  // pinned Firebase CLI that completes quota-delayed creates without a fresh process.
  let targets = null;
  let firstFailureAt = null;
  let propagationWaits = 0;
  let waited = 0;
  for (let attempt = 1; ; attempt += 1) {
    const result = await deployAttempt({
      projectId, bootstrap, inventory, targets, run, verifyCompleteInventory, discoverFunctions, readConfig, readLimit, log,
      scopeInputs, selectScope, firstDeploy,
    });
    let waitMs;
    let retryIds;
    if (result.code !== undefined) {
      if (!result.recovery) return result.code;
      if (result.recovery.kind === 'quota') {
        waitMs = QUOTA_RECOVERY_WAIT_MS;
      } else {
        waitMs = Math.min(PROPAGATION_FIRST_WAIT_MS * 2 ** propagationWaits, PROPAGATION_MAX_WAIT_MS);
        propagationWaits += 1;
      }
      retryIds = result.recovery.ids;
    } else {
      if (result.absent.length === 0 && result.pendingRetry.length === 0) {
        for (const endpoint of result.deployed) {
          log.log(`deploy-functions: inventory ${JSON.stringify(inventoryMetadata(endpoint))}`);
        }
        const unbound = missingSecrets(result.deployed, result.localFunctions);
        if (unbound.length > 0) {
          log.error(`deploy-functions: ${unbound.length} function(s) were deployed without a secret that their code needs: ${unbound.join('; ')}.`);
          return 1;
        }
        log.log(`deploy-functions: verified ${result.localFunctions.length} function(s) in the deployed inventory`);
        return retire({
          projectId, names, inventory: result.deployed, localFunctions: result.localFunctions, codebase: readConfig()[0].codebase, verifyCompleteInventory, log,
        });
      }
      if (!result.recoverable) {
        reportIncompleteDeployment(log, result, ' Automatic recovery is unsafe without a literal region for every function.');
        return 1;
      }
      waitMs = QUOTA_RECOVERY_WAIT_MS;
      retryIds = [];
    }

    firstFailureAt ??= now();
    // Summed waits bound the loop even if the clock does not advance.
    if (Math.max(now() - firstFailureAt, waited) + waitMs > RECOVERY_DEADLINE_MS) {
      const message = `deploy-functions: recovery stopped after ${attempt} attempt(s); `
        + `another wait would pass its ${RECOVERY_DEADLINE_MS / 60_000}-minute deadline.`;
      if (result.code !== undefined) {
        log.error(message);
        return result.code;
      }
      reportIncompleteDeployment(log, result, ` ${message.replace('deploy-functions: r', 'R')}`);
      return 1;
    }
    const reason = result.code !== undefined ? `${result.recovery.kind} failure` : 'unfinished deploy';
    log.log(`deploy-functions: ${reason} after attempt ${attempt}; waiting ${waitMs / 1000} seconds before a guarded deploy of the unfinished functions`);
    try {
      await wait(waitMs);
      waited += waitMs;
    } catch (error) {
      log.error(diagnosticFailure('deploy-functions: could not wait for recovery', 'recovery-wait', error));
      return 1;
    }
    try {
      inventory = await verifyCompleteInventory(projectId);
    } catch (error) {
      log.error(diagnosticFailure('deploy-functions: could not verify inventory for recovery', 'recovery-inventory', error));
      return 1;
    }
    // The next scope is what this attempt still owes, its failures, and every unfinished function.
    // A first attempt whose batches never ran stays owed as a whole.
    const extra = [...retryIds, ...unfinishedIds(inventory, result.localFunctions || [], result.pendingRetry)];
    if (result.selected) {
      // A partial release needs a complete pass before the next release can
      // use its revision as the baseline.
      targets = new Set(result.localFunctions.map((fn) => fn.id));
    } else if (result.owed === null) {
      if (targets) targets = new Set([...targets, ...extra]);
    } else {
      targets = new Set([...result.owed, ...extra]);
    }
    log.log(`deploy-functions: recovery attempt ${attempt + 1} targets ${targets ? [...targets].sort().join(', ') || 'no functions' : 'every function'}`);
  }
}

if (require.main === module) {
  // The inventory reads run in this process, outside the CLI child.
  require('./lib/google-fetch.cjs').installGoogleFetch();
  main()
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      console.error(`deploy-functions: unexpected failure: ${error.message}`);
      process.exitCode = 1;
    });
}

module.exports = {
  main,
  readCompleteInventory,
  discoverLocalFunctions,
  planNewRetryFunctions,
  createDeployRunner,
  readFunctionsConfig,
  readCpuLimit,
};

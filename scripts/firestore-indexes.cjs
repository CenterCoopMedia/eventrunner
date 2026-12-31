#!/usr/bin/env node
'use strict';

/**
 * Keeps new functions behind the Firestore indexes they query. A query whose
 * index is still building fails, so the functions of a release must not go
 * live before a real query can use each index (deploy-client.yml, job `functions`).
 *
 *   changed   writes `indexes=false` when firestore.indexes.json is the same
 *             as in every SHA that may have written this environment, and the
 *             project has every declared index READY. Anything else, and
 *             anything that cannot be read, writes `indexes=true`.
 *   wait      waits for the list, then verifies each declared index with a query. It has no time limit:
 *             a build takes as long as the collection is large. It fails when
 *             Google reports a build that failed, or when a declared index is
 *             not in the project. `wait console` waits for the indexes of the
 *             Console (console/firestore.indexes.json, deploy-console.yml).
 */

const { spawnSync } = require('node:child_process');
const { appendFileSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { codeChange } = require('./functions-changed.cjs');
const { retryHttp } = require('../console/functions/src/retryHttp.cjs');

const FILE = 'firestore.indexes.json';
const POLL_MS = 10_000;
/** Reads in a row without a declared index before the wait stops: a new index can be missing from the first list. */
const MISSING_READS = 3;

/** One name for an index, from the file or from Google, which adds `__name__` as the last field. */
function indexName({ collectionGroup, queryScope = 'COLLECTION', fields }) {
  const last = fields.at(-1)?.fieldPath === '__name__' ? -1 : fields.length;
  const names = fields.slice(0, last).map(({ fieldPath, order, arrayConfig, vectorConfig }) => (
    `${fieldPath} ${order || arrayConfig || `VECTOR ${vectorConfig?.dimension}`}`));
  return `${collectionGroup} (${names.join(', ')})${queryScope === 'COLLECTION' ? '' : ` ${queryScope}`}`;
}

const indexSpecs = (root = path.join(__dirname, '..')) => (
  JSON.parse(readFileSync(path.join(root, FILE), 'utf8')).indexes);
const declaredIndexes = (root) => indexSpecs(root).map(indexName);
const indexUrl = (projectId, group) => (
  `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/collectionGroups/${group}/indexes`);
const validProjectId = (id) => /^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(id || '');

function firestoreReader({ run, fetch, sleep }) {
  // Fetch a token for each check. A long index build can outlive one token.
  const token = run('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8' });
  if (token.error || token.status !== 0 || !token.stdout.trim()) throw new Error('cannot get a Google access token');
  return async (url, { json } = {}) => {
    let result;
    // The POST is a read. Also retry if the connection drops during the response.
    const response = await retryHttp(async () => {
      const reply = await fetch(url, {
        headers: { Authorization: `Bearer ${token.stdout.trim()}`, ...(json && { 'Content-Type': 'application/json' }) },
        signal: AbortSignal.timeout(30_000),
        ...(json && { method: 'POST', body: JSON.stringify(json) }),
      });
      if (reply.ok) result = await reply.json();
      return reply;
    }, { attempts: 5, sleep });
    if (!response.ok) result = await response.json().catch(() => null);
    const failure = result?.error || (Array.isArray(result) && result.find((entry) => entry?.error)?.error);
    if (!response.ok || failure) {
      const said = failure?.message;
      const reason = typeof said === 'string' ? `: ${said.replace(/\s+/g, ' ').slice(0, 300)}` : '';
      const operation = json ? 'query' : 'list';
      const error = new Error(`HTTP ${response.status} from the Firestore index ${operation}${reason}`);
      error.status = response.status;
      error.providerCode = failure?.code;
      error.providerStatus = failure?.status;
      throw error;
    }
    return result;
  };
}

/** @returns {Promise<Map<string, string>>} the state of each index in the project, by name */
async function readStates({ projectId, run, fetch, sleep, request }) {
  if (!validProjectId(projectId)) throw new Error('a valid project id is missing');
  const read = request || firestoreReader({ run, fetch, sleep });
  const states = new Map();
  let pageToken = '';
  do {
    // No pageSize: Google answers 400 to any page size on this list.
    const url = indexUrl(projectId, '-') + (pageToken ? `?pageToken=${encodeURIComponent(pageToken)}` : '');
    const page = await read(url);
    for (const index of page.indexes || []) {
      states.set(indexName({ ...index, collectionGroup: index.name.split('/').at(-3) }), index.state);
    }
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  return states;
}

/** Start missing index builds and leave their operations running on Google. */
async function start({ projectId, request, specs = indexSpecs() }) {
  const existing = await readStates({ projectId, request });
  let started = 0;
  for (const spec of specs) {
    if (existing.has(indexName(spec))) continue;
    const { collectionGroup, ...index } = spec;
    const result = await request(indexUrl(projectId, encodeURIComponent(collectionGroup)), {
      method: 'POST', json: index, allow: [409], replay: true,
    });
    if (result) started += 1;
  }
  return started;
}

async function changed({ env = process.env, run = spawnSync, fetch = globalThis.fetch, sleep = delay, writeOutput = appendFileSync, log = console, declared = declaredIndexes() } = {}) {
  let reason;
  try {
    const deployedSHAs = (env.EVENT_DEPLOYED_SHAS || '').split(/\s+/).filter(Boolean);
    reason = codeChange({ deployedSHAs, runSHA: env.EVENT_DEPLOY_SHA, globs: [FILE], run });
    if (!reason) {
      const states = await readStates({ projectId: env.EVENT_FIREBASE_PROJECT_ID, run, fetch, sleep });
      const open = declared.find((name) => states.get(name) !== 'READY');
      if (open) reason = `${open} is ${states.get(open) || 'not in the project'}`;
    }
  } catch (error) {
    reason = `cannot verify (${error.message})`;
  }
  log.log(reason ? `Deploy indexes: ${reason}` : 'Skip index writes: the file is unchanged and Firestore lists every index as READY');
  writeOutput(env.GITHUB_OUTPUT, `indexes=${Boolean(reason)}\n`);
  return 0;
}

function indexQuery({ collectionGroup, queryScope = 'COLLECTION', fields }) {
  if (queryScope !== 'COLLECTION' && queryScope !== 'COLLECTION_GROUP') throw new Error(`Unsupported query scope ${queryScope}`);
  const ordered = fields.filter(({ order }) => order);
  const arrays = fields.filter(({ arrayConfig }) => arrayConfig === 'CONTAINS');
  if (ordered.length + arrays.length !== fields.length || arrays.length > 1) throw new Error('Unsupported index fields');
  const query = {
    from: [{ collectionId: collectionGroup, allDescendants: queryScope === 'COLLECTION_GROUP' }],
    select: { fields: [{ fieldPath: '__name__' }] },
    orderBy: ordered.map(({ fieldPath, order }) => ({ field: { fieldPath }, direction: order })),
    limit: 1,
  };
  if (arrays.length) {
    query.where = { fieldFilter: { field: { fieldPath: arrays[0].fieldPath }, op: 'ARRAY_CONTAINS', value: { stringValue: '__index_readiness__' } } };
  }
  return query;
}

async function queryStillBuilding(spec, projectId, request) {
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery`;
    const result = await request(url, { json: { structuredQuery: indexQuery(spec) } });
    if (!Array.isArray(result) || !result.some((row) => row?.readTime)) throw new Error('Firestore returned no query read time');
    return false;
  } catch (error) {
    const precondition = error.status === 400 || error.providerCode === 9 || error.providerStatus === 'FAILED_PRECONDITION';
    if (precondition && /\bthat index is currently building\b/i.test(error.message)) return true;
    throw new Error(`The Firestore index ${indexName(spec)} did not answer its query (${error.message}).`);
  }
}

async function wait({
  env = process.env, projectId = env.EVENT_FIREBASE_PROJECT_ID, run = spawnSync, fetch = globalThis.fetch,
  sleep = delay, log = console, specs = indexSpecs(), request,
} = {}) {
  if (!validProjectId(projectId)) {
    log.error('::error::Cannot read the Firestore index state (a valid project id is missing).');
    return 1;
  }
  const declared = specs.map(indexName);
  let read;
  let told = '';
  for (let missingReads = 0; ;) {
    let states;
    try {
      read = request || firestoreReader({ run, fetch, sleep });
      states = await readStates({ projectId, request: read });
    } catch (error) {
      log.error(`::error::Cannot read the Firestore index state (${error.message}).`);
      return 1;
    }
    const open = declared.filter((name) => states.get(name) !== 'READY');
    if (open.length === 0) break;
    const missing = open.filter((name) => !states.has(name));
    missingReads = missing.length ? missingReads + 1 : 0;
    const failed = open.filter((name) => states.has(name) && states.get(name) !== 'CREATING');
    if (failed.length || missingReads >= MISSING_READS) {
      for (const name of failed) log.error(`::error::The Firestore index ${name} did not build (${states.get(name)}).`);
      if (missingReads >= MISSING_READS) for (const name of missing) log.error(`::error::The Firestore index ${name} is not in the project.`);
      return 1;
    }
    const building = `Building ${open.length} of ${declared.length} indexes: ${open.join('; ')}`;
    if (building !== told) log.log(building);
    told = building;
    await sleep(POLL_MS);
  }

  let pending = specs;
  while (pending.length) {
    try {
      const waiting = await Promise.all(pending.map((spec) => queryStillBuilding(spec, projectId, read)));
      pending = pending.filter((_, i) => waiting[i]);
      if (pending.length) {
        const message = `Waiting for Firestore index queries: ${pending.map(indexName).join('; ')}`;
        if (message !== told) log.log(message);
        told = message;
        await sleep(POLL_MS);
        read = request || firestoreReader({ run, fetch, sleep });
      }
    } catch (error) {
      log.error(`::error::${error.message}`);
      return 1;
    }
  }
  log.log(`All ${declared.length} indexes are ready.`);
  return 0;
}

if (require.main === module) {
  const command = {
    changed, wait, 'wait console': () => wait({ specs: indexSpecs(path.join(__dirname, '..', 'console')) }),
  }[process.argv.slice(2).join(' ')];
  if (command) {
    command().then((code) => { process.exitCode = code; }, (error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else {
    console.error('usage: firestore-indexes.cjs changed|wait [console]');
    process.exitCode = 64;
  }
}

module.exports = { changed, start, wait, indexName, declaredIndexes };

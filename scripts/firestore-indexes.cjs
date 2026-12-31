#!/usr/bin/env node
'use strict';

/**
 * Keeps new functions behind the Firestore indexes they query. A query whose
 * index is still building fails, so the functions of a release must not go
 * live before its indexes are READY (deploy-client.yml, job `functions`).
 *
 *   changed   writes `indexes=false` when firestore.indexes.json is the same
 *             as in every SHA that may have written this environment, and the
 *             project has every declared index READY. Anything else, and
 *             anything that cannot be read, writes `indexes=true`.
 *   wait      ends when every declared index is READY. It has no time limit:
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

function indexReader({ run, fetch, sleep }) {
  // Read again for each list: a long build outlives one token.
  const token = run('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8' });
  if (token.error || token.status !== 0 || !token.stdout.trim()) throw new Error('cannot get a Google access token');
  return async (url) => {
    const response = await retryHttp(() => fetch(url, {
      headers: { Authorization: `Bearer ${token.stdout.trim()}` }, signal: AbortSignal.timeout(30_000),
    }), { attempts: 5, sleep });
    if (!response.ok) {
      const said = (await response.json().catch(() => null))?.error?.message;
      const reason = typeof said === 'string' ? `: ${said.replace(/\s+/g, ' ').slice(0, 300)}` : '';
      throw new Error(`HTTP ${response.status} from the Firestore index list${reason}`);
    }
    return response.json();
  };
}

/** @returns {Promise<Map<string, string>>} the state of each index in the project, by name */
async function readStates({ projectId, run, fetch, sleep, request }) {
  if (!/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(projectId || '')) throw new Error('a valid project id is missing');
  const read = request || indexReader({ run, fetch, sleep });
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
      method: 'POST', json: index, allow: [409],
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
  log.log(reason ? `Deploy indexes, and hold the functions until they are ready: ${reason}` : 'Skip indexes: the file is unchanged and every index is ready');
  writeOutput(env.GITHUB_OUTPUT, `indexes=${Boolean(reason)}\n`);
  return 0;
}

async function wait({
  env = process.env, projectId = env.EVENT_FIREBASE_PROJECT_ID, run = spawnSync, fetch = globalThis.fetch,
  sleep = delay, log = console, declared = declaredIndexes(), request,
} = {}) {
  let told = '';
  for (let missingReads = 0; ;) {
    let states;
    try {
      states = await readStates({ projectId, run, fetch, sleep, request });
    } catch (error) {
      log.error(`::error::The functions were not deployed: the state of the indexes cannot be read (${error.message}).`);
      return 1;
    }
    const open = declared.filter((name) => states.get(name) !== 'READY');
    if (open.length === 0) {
      log.log(`All ${declared.length} indexes are ready.`);
      return 0;
    }
    const missing = open.filter((name) => !states.has(name));
    missingReads = missing.length ? missingReads + 1 : 0;
    const failed = open.filter((name) => states.has(name) && states.get(name) !== 'CREATING');
    if (failed.length || missingReads >= MISSING_READS) {
      for (const name of failed) log.error(`::error::The functions were not deployed: the index ${name} did not build (${states.get(name)}).`);
      if (missingReads >= MISSING_READS) for (const name of missing) log.error(`::error::The functions were not deployed: the index ${name} is not in the project.`);
      return 1;
    }
    const building = `Building ${open.length} of ${declared.length} indexes: ${open.join('; ')}`;
    if (building !== told) log.log(building);
    told = building;
    await sleep(POLL_MS);
  }
}

if (require.main === module) {
  const command = {
    changed, wait, 'wait console': () => wait({ declared: declaredIndexes(path.join(__dirname, '..', 'console')) }),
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

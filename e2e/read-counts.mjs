// Counts the Firestore documents an operation reads, and compares them with
// e2e/read-counts.json.
//
// The failure it stops: on Dec. 24, 2026 one page view read 74 to 93 documents
// and nobody saw it, because the page looked right. A person who reads the
// usage graph of the Google project can also find such a rise, after the
// release. Delete these counts when each release compares the reads per visit
// of a live site by itself.
//
// Firestore bills one read for each document it returns, and one for a
// missing document or a query without a result. Both counters use that rule.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { expect } from './fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(here, 'read-counts.json');
const COMMAND = 'UPDATE_READ_COUNTS=1 npm run test:e2e -- read-counts';
const UPDATE = process.env.UPDATE_READ_COUNTS === '1';

const total = (reads) => Object.values(reads).reduce((sum, count) => sum + count, 0);
const sorted = (entries) => Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));

/**
 * Compares every operation of one group of the file.
 *
 * @param {string} group
 * @param {Record<string, Record<string, number>>} operations the documents each one read, by collection
 */
export function expectReads(group, operations) {
  const file = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const before = file[group] ?? {};
  const now = sorted(Object.entries(operations).map(([name, reads]) => [name, total(reads)]));
  for (const [name, reads] of Object.entries(operations)) console.log(`[read-counts] ${group}, ${name}: ${now[name]} ${JSON.stringify(reads)}`);
  if (UPDATE) {
    fs.writeFileSync(FILE, `${JSON.stringify(sorted(Object.entries({ ...file, [group]: now })), null, 2)}\n`);
    return;
  }
  const problems = [...new Set([...Object.keys(before), ...Object.keys(now)])]
    .filter((name) => before[name] !== now[name])
    .map((name) => `${group}, ${name}: ${before[name] ?? 'no count'} before, ${now[name] ?? 'no such operation'} now ${JSON.stringify(operations[name] ?? {})}`);
  if (problems.length === 0) return;
  throw new Error(`The number of documents read changed.\n  ${problems.join('\n  ')}\n`
    + 'If a count rose, read less, or give the reason in the pull request. Then write the new counts, also the lower ones:\n'
    + `  ${COMMAND}`);
}

const require = createRequire(import.meta.url);
const JOBS_PROJECT = { functions: 'demo-read-counts', console: 'demo-read-counts-console' };

/** Empties the database of a project, so that a count does not depend on what ran before. */
export async function emptyDatabase(projectId) {
  const answer = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${projectId}/databases/(default)/documents`, { method: 'DELETE' });
  expect(answer.status).toBe(200);
}

/** The empty database of the idle site or Console, apart from the one other specs use. */
export async function jobsDb(codebase) {
  const projectId = JOBS_PROJECT[codebase];
  await emptyDatabase(projectId);
  return getFirestore(getApps().find((app) => app.name === projectId) ?? initializeApp({ projectId }, projectId));
}

/** The settings a script or function needs to use that database. */
export const jobsEnv = (codebase) => ({
  EVENT_FIREBASE_PROJECT_ID: JOBS_PROJECT[codebase], GCLOUD_PROJECT: JOBS_PROJECT[codebase],
  FIREBASE_CONFIG: JSON.stringify({ projectId: JOBS_PROJECT[codebase], storageBucket: `${JOBS_PROJECT[codebase]}.appspot.com` }),
});

/**
 * The reads of an idle run of every scheduled function of a codebase, so a new
 * one needs a count. `variants` runs a job again with other settings.
 */
export function idleJobReads(codebase, env = {}, variants = {}) {
  const jobs = Object.entries(codebase === 'console' ? require('../console/functions/index.js') : require('../functions/index.js'))
    .filter(([, handler]) => handler.__endpoint?.scheduleTrigger).map(([name]) => [name, name, {}]);
  return Object.fromEntries([...jobs, ...Object.entries(variants).map(([label, [name, extra]]) => [label, name, extra])].map(([label, name, extra]) => {
    const run = () => runFunction({ codebase: codebase === 'console' ? 'console/functions' : codebase, name }, { ...jobsEnv(codebase), ...env, ...extra });
    // The first run may have something to do. The second one has not.
    run();
    return [label, run().reads];
  }));
}

/** Runs one function in a cold process (read-counts-run.cjs). */
export function runFunction(input, env = {}) {
  const out = execFileSync('node', [path.join(here, 'read-counts-run.cjs'), JSON.stringify(input)], {
    encoding: 'utf8', env: { ...process.env, METADATA_SERVER_DETECTION: 'none', ...env },
  });
  return JSON.parse(out.trim().split('\n').at(-1));
}

// Runs in the page. Listeners and single reads of the Firestore client share
// one streamed answer, so a copy of that stream holds each document it received.
function watchFirestore() {
  const targets = new Map();
  const names = [];
  // What each listener asked for, for the name of a read that found nothing.
  const asked = new Map();
  const collectionOf = (path) => path.split('/documents/')[1].split('/').filter((_, i) => i % 2 === 0).join('/');
  const ask = (body) => {
    for (const [key, value] of new URLSearchParams(body)) {
      const { targetId, query, documents } = (key.endsWith('___data__') && JSON.parse(value).addTarget) || {};
      if (targetId) asked.set(targetId, query ? query.structuredQuery.from[0].collectionId : collectionOf(documents.documents[0]));
    }
  };
  globalThis.firestoreReads = () => ({
    names,
    waiting: [...targets.values()].filter((target) => !target.current).length,
    targets: targets.size,
  });
  const target = (id) => {
    if (!targets.has(id)) targets.set(id, { current: false, documents: new Map() });
    return targets.get(id);
  };
  const read = ({ documentChange, targetChange }) => {
    for (const id of documentChange?.targetIds ?? []) {
      const { name, updateTime } = documentChange.document;
      // After a change the emulator sends the whole answer of an open listener
      // again. Firestore sends, and bills, only the documents that changed.
      if (target(id).documents.get(name) === updateTime) continue;
      target(id).documents.set(name, updateTime);
      names.push(collectionOf(name));
    }
    for (const id of targetChange?.targetIds ?? []) {
      if (targetChange.targetChangeType === 'REMOVE') targets.delete(id);
      else if (targetChange.targetChangeType === 'CURRENT' && !target(id).current) {
        target(id).current = true;
        if (target(id).documents.size === 0) names.push(`${asked.get(id)} (nothing found)`);
      } else target(id);
    }
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    const url = String(args[0]?.url ?? args[0]);
    // A transaction, and a query of the small client, ask once and get one answer.
    if (/\/documents(?:\/.*)?:(?:batchGet|runQuery)(?:\?|$)/.test(url)) {
      const response = await realFetch(...args);
      const answers = (await response.clone().json().catch(() => [])).map?.((answer) => answer.found?.name ?? answer.missing ?? answer.document?.name);
      for (const name of answers?.filter(Boolean) ?? []) names.push(collectionOf(name));
      if (answers && !answers.some(Boolean)) names.push('query (nothing found)');
      return response;
    }
    const listens = url.includes('/google.firestore.v1.Firestore/Listen/');
    if (listens) ask(args[1]?.body ?? await args[0].clone().text());
    const response = await realFetch(...args);
    if (!listens || !response.body) return response;
    const copy = response.clone().body.pipeThrough(new TextDecoderStream()).getReader();
    (async () => {
      let text = '';
      for (;;) {
        const { done, value } = await copy.read();
        if (done) return;
        text += value;
        // Each message is its length, a line break and that many characters.
        for (;;) {
          const line = text.indexOf('\n');
          const length = Number(text.slice(0, line));
          if (line < 0 || text.length < line + 1 + length) break;
          const message = JSON.parse(text.slice(line + 1, line + 1 + length));
          text = text.slice(line + 1 + length);
          for (const [, changes] of message) if (Array.isArray(changes)) changes.forEach(read);
        }
      }
    })().catch(() => {});
    return response;
  };
}

/** Call before the page opens. */
export async function countPageReads(page) {
  await page.addInitScript(watchFirestore);
}

/** The reads since the page opened, when every listener has its answer and no new one starts. */
export async function pageReads(page) {
  let last = '';
  let since = 0;
  await expect.poll(async () => {
    const state = await page.evaluate(() => globalThis.firestoreReads());
    const seen = `${state.names.length}/${state.targets}/${state.waiting}`;
    if (seen !== last || state.waiting > 0 || state.targets === 0) { last = seen; since = Date.now(); }
    return Date.now() - since;
  }, { intervals: [200], timeout: 30_000 }).toBeGreaterThan(3_000);
  const { names } = await page.evaluate(() => globalThis.firestoreReads());
  const reads = {};
  for (const name of names) reads[name] = (reads[name] ?? 0) + 1;
  return reads;
}

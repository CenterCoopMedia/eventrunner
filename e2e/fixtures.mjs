// Shared test fixtures for every e2e spec (#2118). Specs import `test` and
// `expect` from here instead of '@playwright/test'.
//
// Specs in one shard share one emulator suite, so a document one spec file
// leaves behind is there for every later file. When the first test of a new
// file starts, this removes what the previous file left in two kinds of
// documents that only ever grow during a run:
//
// - Edit holds. Playwright closes a test's pages by closing the context, which
//   fires no pagehide, so the release the app sends when an editor leaves
//   never goes. A normal page close or navigation does release the hold.
//   Holds do not expire, so a later spec that edits the record as another
//   user would get a read-only page.
// - Abuse counters: the OTP send ceiling and every *_rate_limits bucket.
//
// The new file's beforeAll has already run by then, so only documents that
// are unchanged since the previous file's last test ended are removed; what
// the new file wrote stays. Each removed hold is logged with its spec.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { test as base } from '@playwright/test';
import { adminDb } from './helpers.mjs';

export * from '@playwright/test';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isLeftover = (collection) => collection === 'edit_holds' || collection === 'auth_send_ceiling' || collection.endsWith('_rate_limits');

/** Path → content digest of every document in the leftover collections. */
async function leftovers() {
  const state = new Map();
  for (const collection of await adminDb().listCollections()) {
    if (!isLeftover(collection.id)) continue;
    for (const doc of (await collection.get()).docs) state.set(doc.ref.path, digest(doc.data()));
  }
  return state;
}

async function removeLeftovers(file, atEnd) {
  const db = adminDb();
  let counters = 0;
  for (const [docPath, value] of await leftovers()) {
    if (atEnd.get(docPath) !== value) continue;
    await db.doc(docPath).delete();
    if (docPath.startsWith('edit_holds/')) console.log(`[e2e-state] ${file} left edit hold ${docPath.slice('edit_holds/'.length)}; removed`);
    else counters += 1;
  }
  if (counters) console.log(`[e2e-state] ${file} left ${counters} rate-limit documents; removed`);
}

// TEMPORARY (#2118 measurement; removed before merge): config fields that
// differ from their value when this worker's first test started. A boundary
// line names the file before the boundary, but the next file's beforeAll has
// also run by then.
const configStart = new Map();
const configReported = new Set();
async function reportConfig(file) {
  for (const doc of (await adminDb().collection('config').get()).docs) {
    for (const [field, value] of Object.entries(doc.data())) {
      const key = `config/${doc.id}.${field}`;
      if (!configStart.has(key)) configStart.set(key, file ? undefined : digest(value));
      if (file && !configReported.has(key) && configStart.get(key) !== digest(value)) {
        configReported.add(key);
        console.log(`[e2e-config] ${file} left ${key} changed from the run start`);
      }
    }
  }
}

// The fragment-landing run uses no emulator.
const emulated = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
let lastFile = null;
let atLastTestEnd = null;

export const test = base.extend({
  // Playwright reads a fixture's dependencies from its first parameter.
  // eslint-disable-next-line no-empty-pattern
  leftoverState: [async ({}, use, testInfo) => {
    const file = path.basename(testInfo.file);
    if (emulated && file !== lastFile) {
      if (lastFile && atLastTestEnd) await removeLeftovers(lastFile, atLastTestEnd);
      await reportConfig(lastFile);
      lastFile = file;
    }
    await use();
    // Auto fixtures tear down last, after the test's pages have closed.
    if (emulated) atLastTestEnd = await leftovers();
  }, { auto: true }],
  // TEMPORARY (#2118 measurement): config fields still changed when the worker stops.
  // eslint-disable-next-line no-empty-pattern
  configAtEnd: [async ({}, use) => {
    await use();
    if (!emulated || !lastFile) return;
    configReported.clear();
    await reportConfig(`end of run (last ${lastFile})`);
  }, { auto: true, scope: 'worker' }],
});

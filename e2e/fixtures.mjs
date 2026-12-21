// Shared test fixtures for every e2e spec (#2118). Specs import `test` and
// `expect` from here instead of '@playwright/test'.
//
// Specs in one shard share one emulator suite and one dev server. This file
// measures what each spec file leaves behind: when the first test of a new
// file starts, it snapshots the Firestore documents, the Auth users and the
// generated first-paint snapshot files, and logs what changed since the
// previous file started. The change includes the new file's beforeAll writes.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test as base } from '@playwright/test';
import { adminAuth, adminDb } from './helpers.mjs';

export * from '@playwright/test';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

async function firestoreState(state) {
  const walk = async (collections) => {
    for (const collection of collections) {
      for (const doc of (await collection.get()).docs) {
        state.set(`firestore:${doc.ref.path}`, digest(doc.data()));
        await walk(await doc.ref.listCollections());
      }
    }
  };
  await walk(await adminDb().listCollections());
}

async function authState(state) {
  let pageToken;
  do {
    const page = await adminAuth().listUsers(1000, pageToken);
    for (const user of page.users) {
      state.set(`auth:${user.email ?? user.uid}`, digest([user.customClaims ?? null, user.disabled, user.providerData.length]));
    }
    pageToken = page.pageToken;
  } while (pageToken);
}

function generatedState(state) {
  const dir = process.env.E2E_GENERATED_DIR;
  if (!dir || !fs.existsSync(dir)) return;
  for (const file of fs.readdirSync(dir, { recursive: true })) {
    const full = path.join(dir, String(file));
    if (fs.statSync(full).isFile()) state.set(`generated:${file}`, digest(fs.readFileSync(full, 'utf8')));
  }
}

async function snapshot() {
  const state = new Map();
  await firestoreState(state);
  await authState(state);
  generatedState(state);
  return state;
}

// One line per file boundary: each group of keys by collection (or store),
// with the keys themselves when there are three or fewer.
function summarize(mark, keys) {
  const groups = new Map();
  for (const key of keys) {
    const [store, rest] = key.split(':');
    const group = store === 'firestore' ? `${store}:${rest.split('/')[0]}` : store;
    groups.set(group, [...(groups.get(group) ?? []), key]);
  }
  return [...groups].map(([group, members]) => (members.length <= 3
    ? members.map((key) => `${mark}${key}`).join(' ')
    : `${mark}${group}x${members.length}`));
}

function report(file, before, after) {
  const added = [...after.keys()].filter((key) => !before.has(key));
  const removed = [...before.keys()].filter((key) => !after.has(key));
  const changed = [...after.keys()].filter((key) => before.has(key) && before.get(key) !== after.get(key));
  const parts = [...summarize('+', added), ...summarize('~', changed), ...summarize('-', removed)];
  console.log(`[e2e-state] ${file} | ${parts.join(' ') || 'no change'}`);
}

// The fragment-landing run uses no emulator, so it has no state to measure.
const measured = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
let lastFile = null;
let lastState = null;

export const test = base.extend({
  // Playwright reads a fixture's dependencies from its first parameter.
  // eslint-disable-next-line no-empty-pattern
  fileState: [async ({}, use, testInfo) => {
    const file = path.basename(testInfo.file);
    if (measured && file !== lastFile) {
      const state = await snapshot();
      if (lastFile) report(`${lastFile} -> ${file}`, lastState, state);
      lastFile = file;
      lastState = state;
    }
    await use();
  }, { auto: true }],
  // The last file of the run, reported when the worker stops.
  // eslint-disable-next-line no-empty-pattern
  lastFileState: [async ({}, use) => {
    await use();
    if (lastFile) report(`${lastFile} -> end`, lastState, await snapshot());
  }, { auto: true, scope: 'worker' }],
});

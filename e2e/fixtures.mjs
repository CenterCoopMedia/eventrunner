// Shared test fixtures for every e2e spec (#2118). Specs import `test` and
// `expect` from here instead of '@playwright/test'.
//
// Cleaning up what a spec file leaves behind:
//
// Specs in one shard share one emulator suite, so a document one spec file
// leaves behind is there for every later file. When the first test of a new
// file starts, this removes what the previous file left in four kinds of
// documents:
//
// - Edit holds. Playwright closes a test's pages by closing the context, which
//   fires no pagehide, so the release the app sends when an editor leaves
//   never goes. A normal page close or navigation does release the hold.
//   Holds do not expire, so a later spec that edits the record as another
//   user would get a read-only page.
// - Abuse counters: the OTP send ceiling and every *_rate_limits bucket.
// - Public records the seed does not hold: sessions, speakers, sponsors,
//   updates, pages and the other published collections, with their drafts.
//   A later spec would count them or draw them on a page it measures. A
//   seeded record that a spec changes is that spec's own to restore.
// - Tickets. The seed holds none, and the staff screens count every ticket.
//
// The new file's beforeAll has already run by then, so only documents that
// are unchanged since the previous file's last test ended are removed; what
// the new file wrote stays. Each removed hold and record is logged with its
// spec.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test as base } from '@playwright/test';
import { adminDb, isPublicRecord, recordKey, SEEDED_RECORDS_FILE } from './helpers.mjs';

export * from '@playwright/test';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isGrowing = (collection) => collection === 'edit_holds' || collection === 'auth_send_ceiling' || collection.endsWith('_rate_limits');
const isRecord = (collection) => collection === 'tickets' || isPublicRecord(collection);

/** Path → content digest of every document a spec file may have left. */
async function leftovers() {
  const seeded = new Set(JSON.parse(fs.readFileSync(SEEDED_RECORDS_FILE, 'utf8')));
  const collections = (await adminDb().listCollections()).filter(({ id }) => isGrowing(id) || isRecord(id));
  const snapshots = await Promise.all(collections.map((collection) => collection.get()));
  return new Map(snapshots.flatMap(({ docs }) => docs)
    .filter(({ ref }) => !(isPublicRecord(ref.parent.id) && seeded.has(recordKey(ref.path))))
    .map((doc) => [doc.ref.path, digest(doc.data())]));
}

async function removeLeftovers(file, atEnd) {
  const db = adminDb();
  let counters = 0;
  for (const [docPath, value] of await leftovers()) {
    if (atEnd.get(docPath) !== value) continue;
    await db.doc(docPath).delete();
    if (docPath.startsWith('edit_holds/')) console.log(`[e2e-state] ${file} left edit hold ${docPath.slice('edit_holds/'.length)}; removed`);
    else if (isRecord(docPath.split('/')[0])) console.log(`[e2e-state] ${file} left record ${docPath}; removed`);
    else counters += 1;
  }
  if (counters) console.log(`[e2e-state] ${file} left ${counters} rate-limit documents; removed`);
}

// On the built bundle, an automated browser opens editors read-only, as
// production does for agents (#1974). A spec that edits takes the hold the
// way production lets an agent: the session flag (apps/web/src/admin/agentBrowser.js).
export async function editAsAgent(context) {
  await context.addInitScript(() => sessionStorage.setItem('eventrunner:agent-edit', '1'));
}

// The fragment-landing run uses no emulator.
const emulated = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

// Playwright replaces a worker after a failed test, so the state lives in a
// file per parallel slot. Playwright empties outputDir when a run starts.
const statePath = (testInfo) => path.join(testInfo.project.outputDir, `.e2e-state-${testInfo.parallelIndex}.json`);

function readState(testInfo) {
  try {
    const { file, atEnd } = JSON.parse(fs.readFileSync(statePath(testInfo), 'utf8'));
    return { file, atEnd: new Map(atEnd) };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export const test = base.extend({
  // `test.use({ bundled: true })` runs a spec against the built bundle,
  // served by global setup (e2e/bundle.mjs), instead of the dev server.
  bundled: [false, { option: true }],
  baseURL: async ({ baseURL, bundled }, use) => use(bundled ? process.env.E2E_BUNDLE_URL : baseURL),
  // Playwright reads a fixture's dependencies from its first parameter.
  // eslint-disable-next-line no-empty-pattern
  leftoverState: [async ({}, use, testInfo) => {
    if (!emulated) return use();
    const file = path.basename(testInfo.file);
    const last = readState(testInfo);
    if (last && last.file !== file) await removeLeftovers(last.file, last.atEnd);
    await use();
    // Auto fixtures tear down last, after the test's pages have closed.
    fs.mkdirSync(testInfo.project.outputDir, { recursive: true });
    fs.writeFileSync(statePath(testInfo), JSON.stringify({ file, atEnd: [...await leftovers()] }));
  }, { auto: true }],
});

// The whole activation as the runbook writes it (docs/operator/ticket-resource-grants.md):
// an operator's own commands against a site of 112 accounts and 300 tickets on the Firestore
// emulator, from the first inventory to the way back. Synthetic data only.
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const require = createRequire(import.meta.url);
const table = require('../functions/src/ticketing/__fixtures__/ticketAccessAccounts.cjs');
const { decideResourceGrant, decideSessionGrant } = require('../functions/src/ticketing/resourceAccess.cjs');

const PROJECT = 'demo-ticket-grant-rehearsal';
const COPIES = 4; // 112 accounts: more than one page of the sweep.
const WHOLE_SITE = 60_000; // Several commands that each visit every account.
const OLD_IMPORTS = 20;
const PEOPLE = table.crowd(COPIES);
const SESSIONS = Object.keys(table.sessions);
const EVERYTHING = [...SESSIONS, 'directory', 'attendeeUpdates', 'interactions'];
const dir = mkdtempSync(join(tmpdir(), 'ticket-rehearsal-'));
const file = (name) => join(dir, name);
const oldImport = (index) => `old-import-${String(index).padStart(2, '0')}`;
let testEnv;
let app;
let db;

/** One command as the operator types it. It gets this environment and nothing else from the machine. */
function cli(args, env = { EVENT_FIREBASE_PROJECT_ID: PROJECT, ...table.ENV }) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['scripts/ticket-grants.cjs', ...args],
      { env: { PATH: process.env.PATH, FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST, METADATA_SERVER_DETECTION: 'none', ...env } },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
}
const report = (name) => JSON.parse(readFileSync(file(name), 'utf8'));

async function write(documents) {
  const writer = db.bulkWriter();
  for (const [path, data] of Object.entries(documents)) writer.set(db.doc(path), data, { merge: true });
  await writer.close();
}
/** Path to last write time for every document of the site. */
async function writeTimes() {
  const times = {};
  for (const collection of await db.listCollections()) {
    for (const doc of (await collection.get()).docs) times[doc.ref.path] = doc.updateTime.valueOf();
  }
  return times;
}
async function readAll(name) {
  return new Map((await db.collection(name).get()).docs.map((doc) => [doc.id, doc.data()]));
}
/** What each account of the table opens now, by the server's own decision on the stored documents. */
async function expectOpens(expected) {
  const [users, grants, policies] = await Promise.all(['users', 'ticket_access_grants', 'ticket_access_policies'].map(readAll));
  for (const person of PEOPLE.filter(({ admitted }) => admitted)) {
    const access = { control: policies.get('current') ?? null, account: users.get(person.uid), grant: grants.get(person.uid) ?? null };
    const opens = [
      ...SESSIONS.filter((sessionId) => decideSessionGrant({ ...access, sessionId, session: table.sessions[sessionId] }).ok),
      ...['directory', 'attendeeUpdates', 'interactions'].filter((resource) => decideResourceGrant({ ...access, resource }).ok),
    ];
    expect({ name: person.name, opens }).toEqual({ name: person.name, opens: expected(person) });
  }
}

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('This rehearsal runs on the emulator only.');
  testEnv = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
  app = initializeApp({ projectId: PROJECT }, `ticket-grant-rehearsal-${process.pid}`);
  db = getFirestore(app);
  await testEnv.clearFirestore();
  const { 'ticket_access_policies/current': _control, [`ticket_access_policies/revision-${table.policy.revision}`]: _policy, ...site } =
    table.accessDocuments(PEOPLE);
  // Approved before approvalSource existed, with imported tickets from before class IDs were kept.
  for (let index = 0; index < OLD_IMPORTS; index += 1) {
    site[`users/${oldImport(index)}`] = { registrationStatus: 'approved', speakerId: null };
    site[`tickets/${oldImport(index)}`] = { externalId: oldImport(index), provider: 'manual', eventId: table.policy.eventId,
      status: 'valid', claimedByUid: oldImport(index) };
  }
  // Sold and not claimed yet, and tickets of last year's event.
  for (let index = 0; index < 100; index += 1) {
    site[`tickets/unclaimed-${index}`] = { externalId: `unclaimed-${index}`, provider: 'stripe', eventId: table.policy.eventId,
      ticketTypeId: 'full-pass', status: 'valid', claimedByUid: null };
    site[`tickets/last-year-${index}`] = { externalId: `last-year-${index}`, provider: 'stripe', eventId: 'last-year',
      ticketTypeId: 'full-pass', status: 'valid', claimedByUid: null };
  }
  await write(site);
  writeFileSync(file('policy.json'), JSON.stringify(table.policy));
});
afterAll(async () => {
  await testEnv?.cleanup();
  if (app) await deleteApp(app);
  rmSync(dir, { recursive: true });
});

it('a command with a missing part stops before it reads or writes', async () => {
  const policy = ['--policy', file('policy.json')];
  expect(await cli([])).toMatchObject({ code: 1, stderr: expect.stringContaining('inventory|backfill|publish|legacy') });
  expect(await cli(['inventory', ...policy], {})).toMatchObject({ code: 1, stderr: expect.stringContaining('EVENT_FIREBASE_PROJECT_ID') });
  expect(await cli(['inventory', ...policy], { EVENT_FIREBASE_PROJECT_ID: PROJECT }))
    .toMatchObject({ code: 1, stderr: expect.stringContaining('EVENT_TICKETING_PROVIDER') });
  expect(await cli(['publish', ...policy, '--expected-revision', '0', '--apply']))
    .toMatchObject({ code: 1, stderr: expect.stringContaining('--receipt') });
  expect((await db.collection('ticket_access_policies').get()).size).toBe(0);
});

it('the first inventory names what is not ready, and publication refuses it; neither writes', async () => {
  const before = await writeTimes();
  expect(await cli(['inventory', '--policy', file('policy.json'), '--out', file('inventory-1.json')])).toMatchObject({ code: 2, stderr: '' });
  const first = report('inventory-1.json');
  expect(first).toMatchObject({ projectId: PROJECT, control: null, candidateRevision: 1, activationReady: false,
    policy: { source: 'file', issues: [] },
    tickets: { noClassId: OLD_IMPORTS, otherScope: 100, soldForDays: 6 * COPIES, unmappedClassIds: ['gala-pass', 'manual/comp-pass'] } });
  // Counted by hand from the table: 15 approved by ticket, 1 by staff, 5 whose ticket opens no session.
  expect(first.accounts).toEqual({
    approved: 16 * COPIES + OLD_IMPORTS, byApprovalSource: { ticket: 15 * COPIES, admin: COPIES, missing: OLD_IMPORTS },
    speakers: 0, needGrant: 15 * COPIES + OLD_IMPORTS, currentGrant: 0, projectedNoSessions: 5 * COPIES + OLD_IMPORTS,
    removedSpeakersNoSessions: COPIES, staffApprovedLimited: COPIES,
    missingApprovalSource: { count: OLD_IMPORTS, currentGrant: 0, usable: 0,
      unresolvedUids: Array.from({ length: OLD_IMPORTS }, (_, index) => oldImport(index)) } });

  expect(await cli(['publish', '--policy', file('policy.json'), '--expected-revision', '0', '--apply', '--receipt', file('refused.json')]))
    .toMatchObject({ code: 1 });
  expect(report('refused.json')).toMatchObject({ error: expect.stringContaining('no approvalSource'), checks: { activationReady: false } });
  expect(await writeTimes()).toEqual(before);
});

it('after the import supplies the class IDs, the inventory and the dry run pass and still write nothing', async () => {
  await write(Object.fromEntries(Array.from({ length: OLD_IMPORTS }, (_, index) => [`tickets/${oldImport(index)}`, { ticketClassId: 'full-pass' }])));
  const before = await writeTimes();
  expect(await cli(['inventory', '--policy', file('policy.json'), '--out', file('inventory-2.json')])).toMatchObject({ code: 0 });
  expect(report('inventory-2.json')).toMatchObject({ activationReady: true, tickets: { noClassId: 0 },
    accounts: { projectedNoSessions: 5 * COPIES, missingApprovalSource: { usable: OLD_IMPORTS, unresolvedUids: [] } } });
  expect(await cli(['publish', '--policy', file('policy.json'), '--expected-revision', '0', '--receipt', file('publish-dry.json')])).toMatchObject({ code: 0 });
  expect(report('publish-dry.json')).toMatchObject({ mode: 'dry-run', revision: 1, checks: { projectedNoSessions: 5 * COPIES } });
  expect(await writeTimes()).toEqual(before);
  await expectOpens(() => EVERYTHING);
});

it('publication sweeps every page, changes no registration and opens what the table says', async () => {
  const users = await readAll('users');
  expect(await cli(['publish', '--policy', file('policy.json'), '--expected-revision', '0', '--apply', '--receipt', file('publish.json')])).toMatchObject({ code: 0 });
  expect(report('publish.json')).toMatchObject({ mode: 'apply', readback: { effectiveRevision: 1, candidateRevision: null },
    sweep: { complete: true, processed: PEOPLE.length + OLD_IMPORTS, remaining: 0 } });
  expect(await readAll('users')).toEqual(users);
  await expectOpens(({ opens }) => opens);

  // Read back, as section 4 says.
  expect(await cli(['inventory', '--out', file('inventory-3.json')])).toMatchObject({ code: 0 });
  const { control, policy, accounts } = report('inventory-3.json');
  expect(control).toEqual({ effectiveRevision: 1, candidateRevision: null });
  expect(policy).toEqual({ source: 'stored', issues: [] });
  expect(accounts.currentGrant).toBe(accounts.needGrant);
  expect(await cli(['backfill', '--receipt', file('backfill-dry-1.json')])).toMatchObject({ code: 0 });
  expect(report('backfill-dry-1.json').totals).toMatchObject({ accounts: PEOPLE.length + OLD_IMPORTS, grantWrites: 0, accountWrites: 0, invalid: 0 });
}, WHOLE_SITE);

it('the backfill repairs grants that a failed trigger left behind, once', async () => {
  // One on each side of a page of 200, one that is out of date, and one that says too much.
  const uids = [...(await readAll('ticket_access_grants')).keys()].sort();
  const limited = PEOPLE.find(({ name }) => name === 'one-day ticket type').uid;
  const full = PEOPLE.find(({ name }) => name === 'full ticket').uid;
  const [first, last] = uids.filter((uid) => ![limited, full].includes(uid)).filter((_, index, all) => [0, all.length - 1].includes(index));
  const grants = db.collection('ticket_access_grants');
  const good = await readAll('ticket_access_grants');
  await Promise.all([grants.doc(first).delete(), grants.doc(last).delete(), grants.doc(full).update({ policyRevision: 0 }),
    grants.doc(limited).update({ 'resources.sessions.all': true })]);
  const damaged = await writeTimes();
  expect(await cli(['backfill', '--receipt', file('backfill-dry-2.json')])).toMatchObject({ code: 0 });
  expect(report('backfill-dry-2.json').totals).toMatchObject({ grantWrites: 4, accountWrites: 0, invalid: 0 });
  expect(await writeTimes()).toEqual(damaged);
  expect(await cli(['backfill', '--apply', '--receipt', file('backfill.json')])).toMatchObject({ code: 0 });
  expect(report('backfill.json').totals).toMatchObject({ grantWrites: 4, accountWrites: 0 });
  expect(await readAll('ticket_access_grants')).toEqual(good);
  expect(await cli(['backfill', '--apply', '--receipt', file('backfill-again.json')])).toMatchObject({ code: 0 });
  expect(report('backfill-again.json').totals).toMatchObject({ grantWrites: 0, accountWrites: 0 });
  await expectOpens(({ opens }) => opens);
}, WHOLE_SITE);

it('the way back opens everything again and leaves every registration as it was', async () => {
  const users = await readAll('users');
  expect(await cli(['legacy', '--receipt', file('legacy-dry.json')])).toMatchObject({ code: 0 });
  await expectOpens(({ opens }) => opens);
  expect(await cli(['legacy', '--apply', '--receipt', file('legacy.json')])).toMatchObject({ code: 0 });
  expect(report('legacy.json')).toMatchObject({ legacy: true, before: { effectiveRevision: 1 }, after: { effectiveRevision: 0 } });
  await expectOpens(() => EVERYTHING);
  expect(await readAll('users')).toEqual(users);
});

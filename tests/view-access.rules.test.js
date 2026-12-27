// A viewer (config/bootstrap.viewAccess) against the real Firestore emulator:
// it reads what an operator reads and writes nothing an operator may write.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { Timestamp, collection, deleteDoc, doc, getDoc, getDocs, limit, query, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';

const OPERATOR = 'view-ops@example.test';
const VIEWER = 'view-only@example.test';
const RULES = readFileSync('firestore.rules', 'utf8');
// Every top-level collection the rules name.
const COLLECTIONS = [...new Set([...RULES.matchAll(/^ {4}match \/(\w+)\/\{/gm)].map(([, name]) => name))];
// The documents a rule names one by one.
const NAMED = ['config/email', 'config/mail', 'config/providers', 'config/bootstrap', 'cmsMeta/pending'];
const PATHS = [...COLLECTIONS.map((name) => `${name}/seeded`), ...NAMED];

let testEnv;

const client = (email) => testEnv.authenticatedContext(email, { email, email_verified: true }).firestore();
const passes = (promise) => promise.then(() => true, (error) => {
  if (error.code !== 'permission-denied') throw error;
  return false;
});

async function seed(viewAccess) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await Promise.all(PATHS.map((path) => setDoc(doc(db, path), { seeded: true })));
    await setDoc(doc(db, 'config/bootstrap'), { adminEmails: [OPERATOR], staffEmails: [], viewAccess });
  });
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: 'demo-run-of-show', firestore: { rules: RULES } });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seed({ [VIEWER]: null });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

it('a viewer reads each document and list that an operator reads, and no other', async () => {
  expect(COLLECTIONS.length).toBeGreaterThan(60);
  const readable = async (db) => {
    const docs = await Promise.all(PATHS.map(async (path) => (await passes(getDoc(doc(db, path))) ? [path] : [])));
    const lists = await Promise.all(COLLECTIONS.map(async (name) => (await passes(getDocs(query(collection(db, name), limit(1)))) ? [name] : [])));
    return [...docs, ...lists].flat();
  };
  const asViewer = await readable(client(VIEWER));
  expect(asViewer).toEqual(await readable(client(OPERATOR)));
  expect(asViewer).toEqual(expect.arrayContaining(['admin_logs', 'cmsContent_drafts', 'users', 'config/email', 'cmsMeta/pending', 'edit_holds']));
  expect(asViewer).not.toContain('config/bootstrap');
});

it('only a viewer reads cmsMeta/viewOnly, and nobody writes it', async () => {
  const [STAFF, DOOR, ATTENDEE] = ['view-staff@example.test', 'view-door@example.test', 'view-attendee@example.test'];
  await testEnv.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'config/bootstrap'), {
    // An operator or staff member with a leftover view-only right is still an operator or staff member.
    adminEmails: [OPERATOR], staffEmails: [STAFF], doorAccess: { [DOOR]: null }, viewAccess: { [VIEWER]: null, [OPERATOR]: null, [STAFF]: null },
  }));
  const people = { viewer: client(VIEWER), operator: client(OPERATOR), staff: client(STAFF), door: client(DOOR), attendee: client(ATTENDEE), signedOut: testEnv.unauthenticatedContext().firestore() };
  const readers = [];
  for (const [name, db] of Object.entries(people)) {
    const ref = doc(db, 'cmsMeta/viewOnly');
    if (await passes(getDoc(ref))) readers.push(name);
    await assertFails(setDoc(ref, { changed: true }));
    await assertFails(deleteDoc(ref));
  }
  expect(readers).toEqual(['viewer']);
  await seed({ [VIEWER]: Timestamp.fromMillis(Date.now() - 1000) });
  await assertFails(getDoc(doc(client(VIEWER), 'cmsMeta/viewOnly')));
});

it('a viewer creates, changes and deletes nothing', async () => {
  const db = client(VIEWER);
  const written = await Promise.all(PATHS.flatMap((path) => [
    passes(setDoc(doc(db, path.replace(/seeded$/, 'fresh')), { changed: true })),
    passes(updateDoc(doc(db, path), { changed: true })),
    passes(deleteDoc(doc(db, path))),
  ]));
  expect(written.filter(Boolean)).toEqual([]);
});

it('a viewer cannot hold a record that an operator can', async () => {
  const hold = (email) => setDoc(doc(client(email), 'edit_holds/cmsPages__home'), {
    uid: email, tab: 'tab-1', instance: 'editor-1', since: serverTimestamp(),
  });
  await assertFails(hold(VIEWER));
  await assertSucceeds(hold(OPERATOR));
  // Taking over and asking are writes too.
  await assertFails(updateDoc(doc(client(VIEWER), 'edit_holds/cmsPages__home'), { ask: { uid: VIEWER, tab: 'tab-2', instance: 'editor-2', at: serverTimestamp() } }));
  await assertFails(deleteDoc(doc(client(VIEWER), 'edit_holds/cmsPages__home')));
});

it('the right ends at its end time, and one that cannot be read is no right', async () => {
  const draft = () => getDoc(doc(client(VIEWER), 'cmsPages_drafts/seeded'));
  await seed({ [VIEWER]: Timestamp.fromMillis(Date.now() + 60_000) });
  await assertSucceeds(draft());
  for (const viewAccess of [{ [VIEWER]: Timestamp.fromMillis(Date.now() - 1000) }, { [VIEWER]: true }, { [VIEWER]: 'later' }, [VIEWER], {}]) {
    await seed(viewAccess);
    await assertFails(draft());
  }
});

// The script of the live deletion test (#675) with the real job code, on the
// Firestore emulator. DELETE this file together with scripts/retention-test.cjs.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { main, safe } = require('../scripts/retention-test.cjs');
const { runConferenceRetention } = require('../functions/src/maintenance/conferenceRetention.cjs');

const PROJECT = 'demo-retention-test';
const OWNER = 'box+er-test-org@example.org';
const env = { EVENT_FIREBASE_PROJECT_ID: PROJECT, FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST };
const accounts = new Map(['ada', 'bo', 'cy'].map((id) => [`uid-${id}`, `box+deletion-${id}@example.org`]));
const sent = [];
let app;
let db;
const lines = [];

const go = (...args) => main(args, {
  env, firebase: { db }, expected: crypto.createHash('sha256').update(PROJECT).digest('hex'), log: (line) => lines.push(line),
});
const carryOut = (command) => go(command, '--site', 'er-test-org');
const gone = () => Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
const auth = {
  async getUser(uid) {
    if (!accounts.has(uid)) throw gone();
    return { uid, email: accounts.get(uid) };
  },
  async listUsers() { return { users: [...accounts.keys()].map((uid) => ({ uid })) }; },
  async deleteUser(uid) { if (!accounts.delete(uid)) throw gone(); },
};
const job = () => runConferenceRetention({
  db, auth, getBucket: () => ({ async deleteFiles() {}, async getFiles() { return [[]]; } }), deadlineMs: Infinity, log: { error() {}, warn() {}, info() {} },
  getConfig: async () => ({
    tierA: { publicUrl: 'https://er-test-org.example.org' }, bootstrap: (await db.doc('config/bootstrap').get()).data(),
    event: { ...(await db.doc('config/event').get()).data(), sender: { email: 'hello@example.org', name: 'Test' } },
  }),
  sendEmail: async ({ to }) => { sent.push(to); return { status: 'sent' }; },
});
const state = async () => ({ accounts: accounts.size, tickets: (await db.collection('tickets').get()).size, emails: sent.length });

beforeAll(async () => {
  app = initializeApp({ projectId: PROJECT }, 'retention-test');
  db = getFirestore(app);
  for (const collection of await db.listCollections()) await db.recursiveDelete(collection);
  await db.doc('config/event').set({ name: 'Test organization', timezone: 'America/New_York' });
  await db.doc('config/bootstrap').set({ adminEmails: ['someone@example.org'] });
});
afterAll(() => deleteApp(app));

it('refuses another project, another Owner, another site name and a missing test account, and a preview changes nothing', async () => {
  await expect(main(['counts'], { env, firebase: { db }, log() {} })).rejects.toThrow('refused: this is not the test project');
  await expect(carryOut('seed')).rejects.toThrow('is not its test mailbox');
  await db.doc('config/bootstrap').set({ adminEmails: [OWNER] });
  await expect(go('delete', '--site', 'rehearsal-nov4')).rejects.toThrow('not the site name');
  await expect(go('delete', '--force', 'er-test-org')).rejects.toThrow('choose one of');
  await expect(carryOut('seed')).rejects.toThrow('make the test accounts first');
  for (const [uid, email] of accounts) await db.doc(`users/${uid}`).set({ uid, email, registrationStatus: 'approved' });
  await go('guard-two');
  expect((await db.collection('retention_notices').get()).size).toBe(0);
  expect(lines.at(-1)).toBe('Nothing was changed.');
});

it('takes the site through each step, with the real job after it', async () => {
  await carryOut('seed');
  for (const guard of ['guard-off', 'guard-before', 'guard-two']) {
    await carryOut(guard);
    await job();
    expect([guard, await state()]).toEqual([guard, { accounts: 3, tickets: 2, emails: 0 }]);
  }
  await carryOut('first');
  await expect(carryOut('delete')).rejects.toThrow('second email');
  await job();
  await carryOut('second');
  await job();
  expect(sent).toEqual([OWNER, OWNER]);
  await carryOut('late-owner');
  await job();
  expect([sent.at(-1), await state()]).toEqual(['box+er-test-org-late@example.org', { accounts: 3, tickets: 2, emails: 3 }]);
  await expect(carryOut('cleanup')).rejects.toThrow('has not finished');
  await carryOut('delete');
  await job();
  await job();
  expect([[...accounts.keys()], await state()]).toEqual([['uid-cy'], { accounts: 1, tickets: 1, emails: 3 }]);
  await carryOut('settle');
  await job();
  await job();
  await go('counts');
  expect(lines.at(-2)).toMatch(/orders without names: 2 of 2[\s\S]*alert orders: closed/);
  await carryOut('cleanup');
  for (const name of ['users', 'speakers', 'tickets', 'ticket_orders', 'contact_messages', 'session_pitches', 'retention_notices']) {
    expect([name, (await db.collection(name).get()).size]).toEqual([name, 0]);
  }
  expect((await db.doc('config/bootstrap').get()).data().adminEmails).toEqual([OWNER]);
  expect((await db.doc('config/event').get()).data()).toEqual({ name: 'Test organization', timezone: 'America/New_York' });
}, 30_000);

it('puts no address, person or project in the public log', () => {
  expect(lines.join('\n')).not.toMatch(/@|uid-|demo-retention-test/);
  expect(safe(new Error(`no document at projects/${PROJECT}/x for ${OWNER}`), env)).toBe('no document at projects/<project>/x for <address>');
});

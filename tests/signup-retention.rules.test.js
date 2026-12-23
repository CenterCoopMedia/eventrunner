// Deleting old sign-ups against the Firestore emulator (#675); synthetic data only.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const require = createRequire(import.meta.url);
const { runSignupRetention } = require('../functions/src/maintenance/signupRetention.cjs');
const { createEmailCore } = require('../functions/src/email/send.cjs');
const { main: setRetention } = require('../scripts/set-data-retention.cjs');
const PROJECT = 'demo-signup-retention';
const DAY = 86_400_000;
const ON = Date.parse('2027-01-10T00:00:00.000Z');
const END = Date.parse('2027-01-14T20:00:00.000Z');
const due = (days) => END + (365 + days) * DAY;
const OWNERS = ['owner@example.test', 'second@example.test'];
let testEnv;
let app;
let db;
let accepts;
let sent;

const config = {
  tierA: { publicUrl: 'https://events.example.test' }, bootstrap: { adminEmails: OWNERS },
  event: { name: 'Example site', sender: { email: 'hello@example.test', name: 'Example' } },
};
const provider = { capabilities: {}, async send(message) {
  const to = message.to?.email ?? message.to;
  sent.push(to);
  return accepts(to) ? { status: 'sent', providerMessageId: 'm' } : { status: 'failed', providerStatus: 422, error: 'refused', providerMessageId: null };
} };
const log = { error() {}, warn() {}, info() {} };

function run(ms) {
  const { send } = createEmailCore({ db, provider, getConfig: async () => config, sleep: async () => {}, log });
  return runSignupRetention({ db, getConfig: async () => config, sendEmail: send, now: () => ms, deadlineMs: Infinity, log });
}
const turn = (flag, ms) => setRetention(['--actor', 'operator@example.test', flag], {
  stdout() {}, stderr() {}, now: () => new Date(ms), init: () => ({ db, projectId: PROJECT, mode: 'emulator' }),
});
const signupsOf = async (eventId) => (await db.collection('event_signups').where('eventId', '==', eventId).get()).size;
const deletions = async () => (await db.collection('admin_logs').where('action', '==', 'delete-old-event-signups').get()).size;

async function addEvent(id, endsAt, people) {
  const batch = db.batch();
  batch.set(db.collection('cmsEvents').doc(id), { title: id, visible: true, endsAt: new Date(endsAt).toISOString(), timezone: 'America/New_York' });
  batch.set(db.collection('event_signup_totals').doc(id), { registered: people });
  for (let n = 0; n < people; n += 1) {
    batch.set(db.collection('event_signups').doc(`${id}-${n}`), { eventId: id, name: `Person ${n}`, email: `person${n}@example.test`, status: 'registered', submissions: ['k'] });
  }
  await batch.commit();
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
  app = initializeApp({ projectId: PROJECT }, `signup-retention-${process.pid}`);
  db = getFirestore(app);
});
beforeEach(async () => {
  await testEnv.clearFirestore();
  accepts = () => true;
  sent = [];
  await db.collection('config').doc('event').set({ name: 'Example site' });
  await addEvent('before', ON - 1, 3);
  await addEvent('after', END, 205);
});
afterAll(async () => {
  await testEnv?.cleanup();
  if (app) await deleteApp(app);
});

it('deletes a year after the event, never an event that ended before the switch, and once', async () => {
  await run(due(400));
  expect([sent.length, await signupsOf('after')]).toEqual([0, 205]);

  await turn('--on', ON);
  await run(due(-30));
  await run(due(-7));
  expect(sent).toEqual([...OWNERS, ...OWNERS]);
  await run(due(0) - 1);
  expect(await signupsOf('after')).toBe(205);
  await run(due(0));
  expect([await signupsOf('after'), await signupsOf('before'), await deletions()]).toEqual([0, 3, 2]);
  const record = (await db.collection('retention_notices').doc('after').get()).data();
  expect(record.people).toBe(205);

  await run(due(1));
  await run(due(3000));
  expect([await signupsOf('before'), await deletions(), sent.length]).toEqual([3, 2, 4]);
  expect((await db.collection('retention_notices').doc('after').get()).data()).toEqual(record);
  expect((await db.collection('retention_notices').doc('before').get()).exists).toBe(false);
});

it('two passes at the same time count each person once', async () => {
  await turn('--on', ON);
  await run(due(-30));
  await run(due(-7));
  await Promise.all([run(due(0)), run(due(0))]);
  expect([await signupsOf('after'), await deletions()]).toEqual([0, 2]);
  expect((await db.collection('retention_notices').doc('after').get()).data().people).toBe(205);
});

it.each([
  ['the first email to one Owner failed', 0],
  ['the second email to one Owner failed', 1],
])('deletes nothing while %s', async (_name, accepted) => {
  let step = 0;
  accepts = (to) => to !== OWNERS[1] || step < accepted;
  await turn('--on', ON);
  await run(due(-30));
  step = 1;
  for (const day of [-7, 0, 1, 30, 400]) await run(due(day));
  expect([await signupsOf('after'), await deletions()]).toEqual([205, 0]);
});

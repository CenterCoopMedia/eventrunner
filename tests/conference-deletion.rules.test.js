// Deleting the data of a conference against the Firestore emulator (#675); synthetic data only.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const require = createRequire(import.meta.url);
const { runConferenceRetention } = require('../functions/src/maintenance/conferenceRetention.cjs');
const { internals: { COLLECTIONS } } = require('../functions/src/maintenance/retention.cjs');
const { internals: { WHOLE, WITH_SCREENSHOTS, ELSEWHERE, deleteAll, StepDone } } = require('../functions/src/maintenance/conferenceDeletion.cjs');
const { screenshotRef } = require('../packages/shared/src/screenshots.cjs');
const { main: setRetention } = require('../scripts/set-data-retention.cjs');
const PROJECT = 'demo-conference-deletion';
const DAY = 86_400_000;
const HOUR = 3_600_000;
const ON = '2027-01-10T00:00:00.000Z';
// The midnight after the last event day, in New York.
const END = Date.parse('2027-03-13T05:00:00.000Z');
const due = (days) => END + (365 + days) * DAY;
const NAME = 'Ada Lin';
const ADA = 'ada@example.test';
let testEnv;
let app;
let db;
let accounts;
let photos;
let broken;

const config = {
  tierA: { publicUrl: 'https://events.example.test' }, bootstrap: { adminEmails: ['owner@example.test'] },
  event: { name: 'Example summit', sender: { email: 'hello@example.test', name: 'Example' } },
};
const notFound = () => Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
const auth = {
  async getUser(uid) {
    if (!accounts.has(uid)) throw notFound();
    return { uid, email: accounts.get(uid) };
  },
  // Two pages, so the second one is read too.
  async listUsers(_size, token) {
    const users = [...accounts.keys()].map((uid) => ({ uid }));
    return token ? { users: users.slice(2) } : { users: users.slice(0, 2), pageToken: 'next' };
  },
  async deleteUser(uid) {
    if (broken.has(uid)) throw new Error('the sign-in service is down');
    if (!accounts.delete(uid)) throw notFound();
  },
};
const bucket = { async deleteFiles({ prefix }) {
  if (broken.has(prefix)) throw new Error('Storage is down');
  photos = photos.filter((path) => !path.startsWith(prefix));
}, async getFiles({ prefix }) {
  return [photos.filter((path) => path.startsWith(prefix)).map((name) => ({
    name, async delete() { photos = photos.filter((path) => path !== name); },
  }))];
} };
const log = { error() {}, warn() {}, info() {} };

const run = (ms, { deadlineMs = Infinity, now = () => ms, store = db } = {}) => runConferenceRetention({
  db: store, auth, getBucket: () => bucket, getConfig: async () => config, sendEmail: async () => ({ status: 'sent' }), now, deadlineMs, log,
});
const turn = (flag, ms) => setRetention(['--actor', 'operator@example.test', '--conference', flag], {
  stdout() {}, stderr() {}, now: () => new Date(ms), init: () => ({ db, projectId: PROJECT, mode: 'emulator' }),
});
const read = async (path) => (await db.doc(path).get()).data();
const idsOf = async (name) => (await db.collection(name).get()).docs.map(({ id }) => id).sort();
const record = () => read('retention_notices/_conference');
const alerts = async () => (await db.collection('system_errors').get()).docs.map((doc) => doc.data());

/** Every document of the site, with its path. */
async function everything() {
  const all = {};
  const walk = async (collections) => {
    for (const collection of collections) {
      for (const ref of await collection.listDocuments()) {
        const snap = await ref.get();
        if (snap.exists) all[ref.path] = snap.data();
        await walk(await ref.listCollections());
      }
    }
  };
  await walk(await db.listCollections());
  return all;
}

const order = (id, extra = {}) => ({
  id, status: 'paid', purchaserUid: 'ada', purchaserEmail: ADA, totalAmount: 5000, currency: 'usd', stripePaymentIntentId: `pi_${id}`,
  attemptId: `att_${id}`, ticketIds: [`${id}_0`], refunds: [], disputes: [], seats: [{ externalId: `${id}_0`, ticketClass: 'General', name: NAME, email: ADA }], ...extra,
});

async function seed() {
  const docs = {
    'config/event': { name: 'Example summit', timezone: 'America/New_York', days: [{ date: '2027-03-11' }, { date: '2027-03-12' }], historicalDemo: true },
    'config/bootstrap': { adminEmails: ['owner@example.test'], staffEmails: ['desk@example.test'] },
    'users/ada': { email: ADA, displayName: NAME },
    'users/cy': { email: 'cy@example.test', displayName: 'Cy Park', speakerId: 'cy-park' },
    // Signs in with an address on the team list that the profile does not show.
    'users/desk': { email: 'old@example.test', displayName: 'Eli Novak' },
    'users_public/ada': { displayName: NAME },
    'users_public/cy': { displayName: 'Cy Park' },
    'users_public/orphan': { displayName: NAME },
    // Saved sessions under an account record that is gone.
    'users/ghost/bookmarks/s1': { at: 1 },
    'users/ada/bookmarks/s1': { at: 1 },
    'users/ada/sessionNotes/s1': { text: NAME },
    'users/cy/sessionNotes/s1': { text: 'my note' },
    'users/cy/notifications/n1': { from: NAME },
    'sessionBookmarks/s1': { count: 3 },
    'sessionReactions/s1': { counts: { clap: 2 } },
    'sessionReactions/s1/users/ada': { emoji: 'clap' },
    'sessionReactions/s1/users/cy': { emoji: 'clap' },
    'ticket_orders/settled': order('settled'),
    'ticket_orders/disputed': order('disputed', { disputes: [{ id: 'dp_1', status: 'under_review' }] }),
    'tickets/settled_0': { orderId: 'settled', ticketClass: 'General', status: 'valid', quantity: 1, email: ADA },
    'tickets/disputed_0': { orderId: 'disputed', ticketClass: 'General', status: 'valid', quantity: 1, email: ADA },
    'tickets/eventbrite_1': { orderId: '991', ticketClass: 'Student', status: 'valid', quantity: 1, email: ADA },
    'tickets/no_order': { ticketClass: 'Guest', status: 'valid', quantity: 2, email: ADA },
    'ticket_payment_attempts/att_settled': { orderId: 'settled', purchaserEmail: ADA },
    'ticket_payment_attempts/att_disputed': { orderId: 'disputed', purchaserEmail: ADA },
    'ticket_payment_attempts/att_lost': { orderId: 'never-stored', purchaserEmail: ADA },
    'ticket_inventory/current': { sold: 4 },
    ...Object.fromEntries(['purchaser_', 'free_budget_', 'free_recipient_', 'comp_claim_'].map((prefix) => [`ticket_inventory/${prefix}1`, { orderId: 'settled' }])),
    'record_imports/registrations__1': { docId: 'no_order' },
    'record_imports/speakers__1': { docId: 'cy-park' },
    'speakers/cy-park': { name: 'Cy Park', email: 'cy@example.test' },
    'admin_logs/request': { action: 'submitChangeRequest', docPath: 'change_requests/1', uid: 'ada', email: ADA },
    'admin_logs/start': { action: 'startOrganizationRepresentative', docPath: 'organization_representatives/ada', uid: 'ada', email: ADA },
    // An address that waits for its first sign-in (#1780): no account names it.
    'organization_representatives/waiting-0a1b': { waiting: true, email: 'bo@example.test', organizationId: 'org-a' },
    'admin_logs/comp': { action: 'ticketing.comp', orderId: 'settled', uid: 'desk', reason: `Free ticket for ${NAME}` },
    'admin_logs/imported': { action: 'ticketing.tickets-cancelled', docPath: 'tickets/SHEET-7', orderId: null, uid: 'desk', reason: `Sold on by ${NAME}` },
    'admin_logs/staff': { action: 'approveUser', docPath: 'users/ada', uid: 'desk', email: 'desk@example.test' },
    'email_claims/old': { onceKey: `welcome:${ADA}`, createdAt: new Date(END) },
    // The dispute can still change, and the order would send its emails again.
    'email_claims/order': { onceKey: 'ticket-confirmation:disputed:ticket.order_confirmation:hash:initial', createdAt: new Date(END) },
    'email_claims/ticket': { onceKey: 'ticket-cancelled:disputed_0', createdAt: new Date(END) },
    'email_claims/settled': { onceKey: 'ticket-confirmation:settled:ticket.order_confirmation:hash:initial', createdAt: new Date(END) },
    'custom_badge_blocks/ada': { uid: 'ada', labels: ['news nerd'] },
    'custom_badge_blocks/cy': { uid: 'cy', labels: ['news nerd'] },
    'custom_badge_decisions/ada-1': { uid: 'ada', label: 'news nerd' },
    'custom_badge_decisions/cy-1': { uid: 'cy', label: 'news nerd' },
    'email_claims/new': { onceKey: 'event-notice:soon', createdAt: new Date(due(0) - DAY) },
    ...Object.fromEntries([...WHOLE, ...WITH_SCREENSHOTS, 'request_screenshots'].map((name) => [`${name}/1`, { uid: 'ada', email: ADA, text: NAME }])),
  };
  const batch = db.batch();
  for (const [path, data] of Object.entries(docs)) batch.set(db.doc(path), data);
  await batch.commit();
}

async function toTheDate() {
  await turn('--on', Date.parse(ON));
  await run(due(-30));
  await run(due(-7));
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
  app = initializeApp({ projectId: PROJECT }, `conference-deletion-${process.pid}`);
  db = getFirestore(app);
});
beforeEach(async () => {
  await testEnv.clearFirestore();
  accounts = new Map([['ada', ADA], ['cy', 'cy@example.test'], ['desk', 'Desk@example.test'], ['never-finished', 'bo@example.test']]);
  photos = ['profile-photos/ada/1.jpg', 'profile-photos/cy/1.jpg', 'speaker-photos/cy-park/1.jpg'];
  broken = new Set();
  await seed();
});
afterAll(async () => {
  await testEnv?.cleanup();
  if (app) await deleteApp(app);
});

it('has a decision for every collection with personal data', () => {
  const byHand = [
    'users', 'users/*/bookmarks', 'users/*/sessionNotes', 'users/*/notifications', 'users_public', 'sessionReactions/*/users',
    'tickets', 'ticket_orders', 'ticket_payment_attempts', 'ticket_inventory', 'record_imports', 'admin_logs', 'email_claims',
    'custom_badge_blocks', 'custom_badge_decisions',
  ];
  const listed = Object.entries(COLLECTIONS).filter(([, { use }]) => use === 'covered' || use === 'partly').map(([path]) => path);
  expect([...WHOLE, ...WITH_SCREENSHOTS, 'request_screenshots', ...ELSEWHERE, ...byHand].sort()).toEqual(listed.sort());
});

it('is off without the switch, deletes nothing before the date, and never without both emails', async () => {
  const before = await everything();
  await run(due(400));
  // Only the note that a conference ended.
  expect(await everything()).toEqual({ ...before, 'retention_notices/_ended': { endsAt: new Date(END).toISOString() } });
  await toTheDate();
  await run(due(0) - 1);
  expect([await idsOf('tickets'), accounts.size, (await record()).startedAt]).toEqual([['disputed_0', 'eventbrite_1', 'no_order', 'settled_0'], 4, undefined]);
});

it('deletes the attendees, keeps the program, the team and the money, and lets an open dispute wait', async () => {
  await toTheDate();
  await run(due(0));
  // The receipt of an order that was cleared just now can still be on its way.
  expect(await idsOf('email_claims')).toEqual(['new', 'old', 'order', 'settled', 'ticket']);
  await run(due(0) + HOUR / 2);

  expect(await read('config/event')).toMatchObject({ accountsDeletedOn: '2028-03-12' });
  expect([...accounts.keys()]).toEqual(['cy', 'desk']);
  expect(photos).toEqual(['profile-photos/cy/1.jpg', 'speaker-photos/cy-park/1.jpg']);
  expect([await idsOf('users'), await idsOf('users_public')]).toEqual([['cy', 'desk'], ['cy']]);
  expect(await read('ticket_orders/settled')).toMatchObject({ totalAmount: 5000, stripePaymentIntentId: 'pi_settled', seats: [{ externalId: 'settled_0', ticketClass: 'General' }] });
  expect([await idsOf('tickets'), await idsOf('ticket_payment_attempts')]).toEqual([['disputed_0'], ['att_disputed']]);
  expect(await read('ticket_orders/disputed')).toMatchObject({ purchaserEmail: ADA });
  expect((await record()).waiting).toEqual({ since: new Date(due(0)).toISOString(), orders: 1 });
  expect(await alerts()).toMatchObject([{ step: 'orders', resolved: false, message: expect.stringMatching(/names on 1 order waits for an open payment, refund or dispute/) }]);

  // Nothing else on the site still names an attendee.
  const { 'ticket_orders/disputed': _order, 'tickets/disputed_0': _ticket, 'ticket_payment_attempts/att_disputed': _attempt, ...rest } = await everything();
  expect(JSON.stringify(rest)).not.toMatch(/ada@example|Ada Lin|bo@example/);
  expect(Object.keys(rest).filter((path) => /\/(bookmarks|sessionNotes|notifications)\/|^sessionReactions\/.*\/users\//.test(path))).toEqual([]);
  expect(rest).toMatchObject({
    'sessionBookmarks/s1': { count: 3 }, 'sessionReactions/s1': { counts: { clap: 2 } }, 'ticket_inventory/current': { sold: 4 },
    'record_imports/speakers__1': {}, 'speakers/cy-park': { email: 'cy@example.test' }, 'email_claims/new': {},
    'admin_logs/request': { uid: 'ada', email: null }, 'admin_logs/start': { uid: 'ada', email: null }, 'admin_logs/comp': { uid: 'desk', reason: null }, 'admin_logs/imported': { uid: 'desk', reason: null }, 'admin_logs/staff': { email: 'desk@example.test' },
  });
  expect(await idsOf('ticket_inventory')).toEqual(['current']);
  expect(await idsOf('email_claims')).toEqual(['new', 'order', 'ticket']);
  expect([await idsOf('custom_badge_blocks'), await idsOf('custom_badge_decisions')]).toEqual([['cy'], ['cy-1']]);

  // A message that arrives while the order waits is not part of this deletion.
  await db.doc('contact_messages/later').set({ text: 'hello' });
  await run(due(0) + HOUR);
  expect(await idsOf('contact_messages')).toEqual(['later']);

  await db.doc('ticket_orders/disputed').update({ disputes: [{ id: 'dp_1', status: 'lost' }] });
  await run(due(3) - HOUR);
  expect([await idsOf('email_claims'), (await record()).deletedAt]).toEqual([['new', 'order', 'ticket'], undefined]);
  await run(due(3));
  const done = await record();
  expect(done).toMatchObject({
    deletedAt: new Date(due(3)).toISOString(),
    counts: {
      accounts: { go: 2, staff: 0, speakers: 1 }, orders: { go: 1, wait: 1, done: 0 },
      admissions: [{ type: 'General', status: 'valid', count: 2 }, { type: 'Guest', status: 'valid', count: 2 }, { type: 'Student', status: 'valid', count: 1 }],
    },
  });
  expect(done).not.toHaveProperty('accountsPass');
  expect([done.waiting, done.done, await idsOf('tickets'), await idsOf('ticket_payment_attempts'), await idsOf('contact_messages')]).toEqual([undefined, undefined, [], [], ['later']]);
  expect(await idsOf('email_claims')).toEqual(['new']);
  expect(await alerts()).toMatchObject([{ resolved: true }]);
  expect(JSON.stringify(await everything())).not.toMatch(/ada@example|Ada Lin/);

  const after = await everything();
  await run(due(30));
  expect(await everything()).toEqual(after);
});

it('goes on after a run that was cut off, and after an account that failed', async () => {
  await toTheDate();
  broken.add('ada');
  await run(due(0));
  expect([accounts.has('ada'), accounts.has('never-finished'), (await record()).deletedAt]).toEqual([true, false, undefined]);
  expect((await alerts()).filter(({ resolved }) => !resolved).map(({ step }) => step).sort()).toEqual(['failed', 'orders']);
  // A run that ends before the step cannot say that the failure is over.
  await run(due(0) + HOUR / 2, { deadlineMs: 0 });
  expect((await alerts()).filter(({ resolved }) => !resolved).map(({ step }) => step).sort()).toEqual(['failed', 'orders']);
  broken.clear();
  await run(due(0) + HOUR);
  expect(accounts.has('ada')).toBe(false);
  expect((await alerts()).filter(({ resolved }) => !resolved).map(({ step }) => step)).toEqual(['orders']);
});

it('finds an account without a sign-in again when its photos could not be deleted', async () => {
  await toTheDate();
  accounts.delete('ada');
  broken.add('profile-photos/ada/');
  await run(due(0));
  expect(photos).toContain('profile-photos/ada/1.jpg');
  broken.clear();
  await run(due(0) + HOUR);
  expect([photos, await idsOf('users')]).toEqual([['profile-photos/cy/1.jpg', 'speaker-photos/cy-park/1.jpg'], ['cy', 'desk']]);
});

it('deletes a photo only after the account, because a new speaker link can keep both until then', async () => {
  await toTheDate();
  const { deleteFiles } = bucket;
  const left = [];
  bucket.deleteFiles = async (args) => {
    left.push([args.prefix, (await read(`users/${args.prefix.split('/')[1]}`)) ?? null]);
    return deleteFiles(args);
  };
  try {
    await run(due(0));
  } finally {
    bucket.deleteFiles = deleteFiles;
  }
  expect(left).toContainEqual(['profile-photos/ada/', null]);
  expect(left.every(([, user]) => user === null)).toBe(true);
});

it('keeps the photo and the badge choice of a team member who signs in while the rest goes', async () => {
  await toTheDate();
  const { getFiles } = bucket;
  bucket.getFiles = async (args) => {
    await db.doc('users/new-staff').set({ email: 'new-staff@example.org' });
    await db.doc('custom_badge_blocks/new-staff').set({ uid: 'new-staff' });
    photos.push('profile-photos/new-staff/1.jpg');
    return getFiles(args);
  };
  try {
    await run(due(0));
  } finally {
    bucket.getFiles = getFiles;
  }
  expect(photos).toContain('profile-photos/new-staff/1.jpg');
  expect(await idsOf('custom_badge_blocks')).toContain('new-staff');
});

it('keeps a request and its screenshot that came after the old ones went, also when the screenshots fail once', async () => {
  await toTheDate();
  await screenshotRef(db, 'change_requests', '1', 0).set({ uid: 'ada', image: NAME });
  let requestsGone = false;
  const store = Object.assign(Object.create(db), {
    collection(name) {
      if (requestsGone && name === 'request_screenshots') throw new Error('the database is busy');
      return db.collection(name);
    },
    async runTransaction(work) {
      const result = await db.runTransaction(work);
      requestsGone ||= (await db.collection('change_requests').get()).empty && (await db.collection('feedback').get()).empty;
      return result;
    },
  });
  await run(due(0), { store });
  expect([requestsGone, (await idsOf('request_screenshots')).length]).toEqual([true, 2]);
  const fresh = screenshotRef(db, 'change_requests', 'new-request', 0);
  await db.batch().set(db.doc('change_requests/new-request'), { uid: 'desk' }).set(fresh, { uid: 'desk', image: 'x' }).commit();
  await db.doc('feedback/new-feedback').set({ uid: 'desk' });
  await run(due(0) + HOUR);
  expect([await idsOf('change_requests'), await idsOf('feedback'), await idsOf('request_screenshots')]).toEqual([['new-request'], ['new-feedback'], [fresh.id]]);
});

it('deletes a screenshot also when its request could not be deleted at first', async () => {
  await toTheDate();
  await screenshotRef(db, 'change_requests', '1', 0).set({ uid: 'ada', image: NAME });
  let counted = false;
  let failed = false;
  const store = Object.assign(Object.create(db), {
    collection(name) {
      // Only the delete fails. The screenshot step reads the requests after it.
      if (counted && !failed && name === 'change_requests') {
        failed = true;
        throw new Error('the database is busy');
      }
      return db.collection(name);
    },
    async runTransaction(work) {
      const result = await db.runTransaction(work);
      counted ||= Boolean((await record()).counts);
      return result;
    },
  });
  await run(due(0), { store });
  expect([await idsOf('change_requests'), await idsOf('feedback')]).toEqual([['1'], []]);
  await run(due(0) + HOUR);
  expect([await idsOf('change_requests'), await idsOf('request_screenshots')]).toEqual([[], []]);
});

it('many orders that wait do not keep the rest from going', async () => {
  await toTheDate();
  const batch = db.batch();
  for (let n = 0; n < 60; n += 1) batch.set(db.doc(`ticket_orders/open-${n}`), order(`open-${n}`, { status: 'pending' }));
  await batch.commit();
  // Fifty looks at the clock, fewer than there are orders that wait.
  for (let hour = 0; hour < 10 && accounts.has('ada'); hour += 1) {
    let clock = due(0) + hour * HOUR;
    await run(clock, { deadlineMs: clock + 50_000, now: () => (clock += 1000) });
  }
  expect(accounts.has('ada')).toBe(false);
});

it('many accounts that stay do not keep the later ones from going', async () => {
  await toTheDate();
  const batch = db.batch();
  for (let n = 100; n < 160; n += 1) batch.set(db.doc(`users/a-${n}`), { email: `s${n}@example.test`, speakerId: `s-${n}` });
  await batch.commit();
  // 150 looks at the clock for each run. The accounts that stay need eight each, so 480.
  for (let hour = 0; hour < 12 && accounts.has('ada'); hour += 1) {
    let clock = due(0) + hour * HOUR;
    await run(clock, { deadlineMs: clock + 150_000, now: () => (clock += 1000) });
  }
  expect(accounts.has('ada')).toBe(false);
  await run(due(1));
  expect((await idsOf('users')).length).toBe(62);
});

it('a slower run leaves what came after another run finished the step', async () => {
  await toTheDate();
  await run(due(0));
  await db.doc('contact_messages/later').set({ text: 'hello' });
  const slower = { db, now: () => due(0) + HOUR, deadlineMs: Infinity, step: 'contact_messages' };
  await expect(deleteAll(slower, db.collection('contact_messages'))).rejects.toBeInstanceOf(StepDone);
  expect(await idsOf('contact_messages')).toEqual(['later']);
});

it('deletes long session pitches in batches that Firestore takes', async () => {
  await toTheDate();
  for (let from = 0; from < 200; from += 50) {
    const batch = db.batch();
    for (let n = from; n < from + 50; n += 1) batch.set(db.doc(`session_pitches/long-${n}`), { abstract: 'x'.repeat(60_000) });
    await batch.commit();
  }
  await run(due(0));
  expect([await idsOf('session_pitches'), (await record()).done.includes('session_pitches')]).toEqual([[], true]);
});

it('stops at its deadline and finishes in later runs', async () => {
  await toTheDate();
  await db.doc('ticket_orders/disputed').update({ disputes: [] });
  // More than one batch.
  const batch = db.batch();
  for (let n = 0; n < 230; n += 1) batch.set(db.doc(`feedback/more-${n}`), { text: NAME });
  await batch.commit();
  let runs = 0;
  while (!(await record()).deletedAt) {
    runs += 1;
    expect(runs).toBeLessThan(20);
    // Each look at the clock takes a second, and a run has forty.
    const start = due(0) + runs * HOUR;
    let clock = start;
    await run(start, { deadlineMs: start + 40_000, now: () => (clock += 1000) });
  }
  expect(runs).toBeGreaterThan(2);
  expect((await record()).counts.accounts.go).toBe(2);
  expect(JSON.stringify(await everything())).not.toMatch(/ada@example|Ada Lin/);
});

it('opens the alert of an order that waits again when the switch is on again', async () => {
  await toTheDate();
  await run(due(0));
  await turn('--off', due(0) + HOUR);
  await run(due(0) + HOUR);
  expect(await alerts()).toMatchObject([{ step: 'orders', resolved: true }]);
  await turn('--on', due(0) + 2 * HOUR);
  await run(due(0) + 2 * HOUR);
  expect(await alerts()).toMatchObject([{ step: 'orders', resolved: false }]);
});

// The second run is a whole one inside the first, at a fixed place. Two that race lock each other out for seconds at a time.
it.each([
  ['has only closed the site', (state) => Boolean(state.startedAt)],
  ['has saved the counts', (state) => Boolean(state.counts)],
  ['is halfway through the steps', (state) => state.done?.length >= 12],
  ['is about to delete the screenshots', (state) => state.done?.includes('feedback')],
  ['has deleted the first accounts', (state) => Boolean(state.accountsPass)],
])('two runs end the same way when the second one comes while the first %s', async (_name, reached) => {
  await toTheDate();
  await db.doc('ticket_orders/disputed').update({ disputes: [] });
  let second = null;
  const store = Object.assign(Object.create(db), {
    collection: (name) => db.collection(name),
    async runTransaction(work) {
      const result = await db.runTransaction(work);
      if (!second && reached(await record())) second = run(due(0));
      await second;
      return result;
    },
  });
  await run(due(0), { store });
  expect(second).not.toBe(null);
  // The run that comes behind says nothing about a failure (#2501).
  expect((await alerts()).filter(({ step }) => step === 'failed')).toEqual([]);
  await run(due(0) + HOUR);
  expect((await record()).deletedAt).toBeTruthy();
  expect((await record()).counts.accounts.go).toBe(2);
  expect(JSON.stringify(await everything())).not.toMatch(/ada@example|Ada Lin/);
});

it.each([
  ['a new date', () => db.doc('config/event').update({ days: [{ date: '2029-03-12' }] })],
  ['the switch', () => turn('--off', due(0))],
])('%s stops a deletion that began', async (_name, stop) => {
  await toTheDate();
  // The run stops before the accounts, and the change comes then.
  const { listUsers } = auth;
  auth.listUsers = async (...args) => {
    await stop();
    return listUsers(...args);
  };
  try {
    await run(due(0));
  } finally {
    auth.listUsers = listUsers;
  }
  expect([accounts.size, await idsOf('users'), (await record()).deletedAt]).toEqual([4, ['ada', 'cy', 'desk'], undefined]);
  await run(due(1));
  expect(accounts.size).toBe(4);
});

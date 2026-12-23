'use strict';

/** After a site deletes its attendee accounts (issue #675), no path stores a person again. */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { createChallenge } = require('../auth/challenges.cjs');
const { createVerifyOtpHandler } = require('../auth/otp.cjs');
const { createAccount, createOnUserCreated } = require('../users/lifecycle.cjs');
const { createTicketingImportCsvHandler } = require('../ticketing/csvImport.cjs');
const { createTicketingVerifyOrderHandler, createCreateUserFromTicketHandler } = require('../ticketing/registration.cjs');
const { createTicketingWebhookHandler } = require('../ticketing/webhook.cjs');
const { runFullSync, drainTicketSyncQueue, upsertTickets } = require('../ticketing/sync.cjs');
const { createFakeTicketingProvider, buildDelivery } = require('../ticketing/ticketingFake.cjs');
const { internals: { assertWritableEvent } } = require('../ticketing/stripeCheckout.cjs');

const SENTENCE = 'This event is over, and the accounts were deleted on October 21, 2027.';
const CLOSED = { name: 'Example event', timezone: 'America/New_York', days: [{ date: '2026-10-21' }], accountsDeletedOn: '2027-10-21' };
const REOPENED = { ...CLOSED, days: [{ date: '2028-10-19' }] };
const LOG = { warn() {}, error() {}, info() {} };
const TICKET = { externalId: 'ticket-1', orderId: 'order-1', email: 'ada@example.test', status: 'valid' };

const site = (event = CLOSED, more = {}) => makeFakeDb({
  'config/event': event,
  'config/bootstrap': { adminEmails: ['owner@example.test'], staffEmails: ['desk@example.test'] },
  ...more,
});
function answer() {
  const res = { statusCode: 200, body: null, set: () => res, status: (code) => { res.statusCode = code; return res; }, json: (body) => { res.body = body; return res; } };
  return res;
}
function fakeAuth(accounts = {}, caller = {}) {
  const notFound = Object.assign(new Error('none'), { code: 'auth/user-not-found' });
  const auth = {
    created: [], deleted: [],
    getUserByEmail: async (email) => { if (!accounts[email]) throw notFound; return { uid: accounts[email], email, emailVerified: true }; },
    createUser: async ({ email }) => { auth.created.push(email); return { uid: 'new', email, emailVerified: true }; },
    createCustomToken: async (uid) => `token-${uid}`,
    deleteUser: async (uid) => { auth.deleted.push(uid); },
    verifyIdToken: async () => ({ uid: 'caller', email_verified: true, ...caller }),
  };
  return auth;
}
const asOwner = () => fakeAuth({}, { email: 'owner@example.test' });
const post = (body) => ({ method: 'POST', headers: { authorization: 'Bearer token' }, body });
async function call(handler, req) {
  const res = answer();
  await handler(req, res);
  return res;
}
async function signIn(db, auth, email) {
  const { token } = await createChallenge({ db, email, code: '123456' });
  return call(createVerifyOtpHandler({ db, auth, log: LOG }), post({ challengeId: token, email, code: '123456' }));
}

test('an emailed code opens no new attendee account, and says why', async () => {
  const db = site();
  const auth = fakeAuth();
  const res = await signIn(db, auth, 'ada@example.test');
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, { error: { code: 'accounts-deleted', message: SENTENCE } });
  assert.deepEqual([auth.created, db.ids('auth_challenges')], [[], []], 'the address does not stay either');
});

test('a kept account and the listed team still sign in, and a wrong code tells nothing', async () => {
  const db = site();
  const auth = fakeAuth({ 'speaker@example.test': 'speaker' });
  assert.equal((await signIn(db, auth, 'speaker@example.test')).body.token, 'token-speaker');
  assert.equal((await signIn(db, auth, 'Desk@example.test')).body.token, 'token-new');
  const { token } = await createChallenge({ db, email: 'ada@example.test', code: '123456' });
  const wrong = await call(createVerifyOtpHandler({ db, auth, log: LOG }), post({ challengeId: token, email: 'ada@example.test', code: '000000' }));
  assert.deepEqual([wrong.statusCode, wrong.body.error.code], [401, 'invalid-code']);
});

test('a Google sign-in that made an account loses it, unless it is the team', async () => {
  const db = site();
  const auth = fakeAuth();
  const created = createOnUserCreated({ db, auth, log: LOG });
  assert.deepEqual(await created({ uid: 'ada', email: 'ada@example.test' }), { created: false, reason: 'accounts-deleted' });
  assert.deepEqual([auth.deleted, db.ids('users')], [['ada'], []]);
  assert.deepEqual(await created({ uid: 'owner', email: 'owner@example.test' }), { created: true });
  assert.deepEqual([auth.deleted, db.ids('users')], [['ada'], ['owner']]);
});

test('a call that saw the site open cannot store an account after the deletion', async () => {
  const db = site();
  const make = (uid) => createAccount({ db, authUser: { uid, email: `${uid}@example.test` }, now: new Date() });
  assert.deepEqual(await make('ada'), { created: false, reason: 'accounts-deleted' });
  assert.deepEqual(await make('desk'), { created: true });
  assert.deepEqual(db.ids('users'), ['desk']);
});

test('a late delivery for an attendee whose record is not deleted yet removes the sign-in', async () => {
  const db = site(CLOSED, { 'users/ada': { email: 'ada@example.test', speakerId: null } });
  const auth = fakeAuth();
  await createOnUserCreated({ db, auth, log: LOG })({ uid: 'ada', email: 'ada@example.test' });
  assert.deepEqual(auth.deleted, ['ada']);
});

test('a late or repeated delivery leaves a kept account alone', async () => {
  const db = site(CLOSED, { 'users/speaker': { email: 'speaker@example.test', speakerId: 'sp-1' } });
  const auth = fakeAuth();
  await createOnUserCreated({ db, auth, log: LOG })({ uid: 'speaker', email: 'speaker@example.test' });
  assert.deepEqual([auth.deleted, db.read('users', 'speaker').speakerId], [[], 'sp-1']);
});

test('a lookup that was waiting for the provider when the accounts went stores no ticket', async () => {
  const db = site({ ...CLOSED, accountsDeletedOn: undefined });
  const fake = createFakeTicketingProvider({ orders: { 'order-1': { tickets: [TICKET] } } });
  const provider = {
    ...fake,
    lookupByOrderNumber: async (...args) => {
      await db.collection('config').doc('event').set(CLOSED);
      return fake.lookupByOrderNumber(...args);
    },
  };
  const auth = fakeAuth({}, { email: 'ada@example.test' });
  const res = await call(createTicketingVerifyOrderHandler({ db, provider, auth, log: LOG }), post({ orderNumber: 'order-1' }));
  assert.deepEqual([res.statusCode, res.body.error.code], [403, 'accounts-deleted']);
  assert.deepEqual(db.ids('tickets'), []);
});

test('a read-only site also loses the account that Google made', async () => {
  const auth = fakeAuth();
  await createOnUserCreated({ db: site({ ...CLOSED, historicalDemo: true }), auth, log: LOG })({ uid: 'ada', email: 'ada@example.test' });
  assert.deepEqual(auth.deleted, ['ada']);
});

test('the sync, its queue and the webhook store no ticket', async () => {
  const db = site(CLOSED, { 'ticket_sync_queue/order-1': { orderId: 'order-1', status: 'pending', readyAt: new Date(0), attempts: 0 } });
  const provider = createFakeTicketingProvider({ pages: [{ tickets: [TICKET] }], orders: { 'order-1': { tickets: [TICKET] } } });
  assert.equal((await runFullSync({ db, provider, log: LOG })).skippedReason, 'accounts-deleted');
  assert.equal((await drainTicketSyncQueue({ db, provider, log: LOG })).scanned, 0);
  const { rawBody, headers, body } = buildDelivery({ deliveryId: 'd-1', orderId: 'order-1', eventId: 'evt-1' });
  const res = await call(createTicketingWebhookHandler({ db, provider, log: LOG }), { method: 'POST', headers, body, rawBody });
  assert.deepEqual([res.statusCode, res.body], [200, { ok: true, ignored: true }]);
  // A sync that was already reading when the accounts went.
  assert.equal((await upsertTickets({ db, tickets: [TICKET], providerName: 'eventbrite', respectDemoPolicy: true })).blocked, true);
  assert.deepEqual([db.ids('tickets'), db.ids('ticket_webhook_deliveries')], [[], []]);
});

test('Stripe refunds and disputes still reach the site', async () => {
  const db = site();
  const provider = { ...createFakeTicketingProvider({ name: 'stripe' }), ownsTicketPersistence: true };
  const { rawBody, headers, body } = buildDelivery({ deliveryId: 'd-1', orderId: 'order-1', eventId: 'evt-1' });
  const res = await call(createTicketingWebhookHandler({ db, provider, log: LOG }), { method: 'POST', headers, body, rawBody });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.ids('ticket_sync_queue'), ['order-1']);
});

test('staff cannot import, look up or turn a ticket into an account', async () => {
  const db = site(CLOSED, { 'tickets/ticket-1': { ...TICKET, claimedByUid: null } });
  const getConfig = async () => ({});
  const body = { mapping: { email: 'Email', id: 'Order' }, rows: [{ Email: 'bo@example.test', Order: 'ticket-2' }] };
  const importer = createTicketingImportCsvHandler({ db, auth: asOwner(), getConfig, log: LOG });
  const auth = asOwner();
  for (const res of [
    await call(importer, post(body)),
    await call(importer, post({ ...body, dryRun: false, expectedVersion: 'any' })),
    await call(createTicketingVerifyOrderHandler({ db, provider: createFakeTicketingProvider(), auth, log: LOG }), post({ orderNumber: 'order-1' })),
    await call(createCreateUserFromTicketHandler({ db, auth, getConfig, log: LOG }), post({ externalId: 'ticket-1' })),
  ]) assert.deepEqual([res.statusCode, res.body.error], [403, { code: 'accounts-deleted', message: SENTENCE }]);
  assert.deepEqual([db.ids('tickets'), db.ids('users'), auth.created], [['ticket-1'], [], []]);
});

test('no ticket is sold, and a later event date opens everything again', async () => {
  assert.throws(() => assertWritableEvent(CLOSED), { code: 'accounts-deleted' });
  assert.doesNotThrow(() => assertWritableEvent(REOPENED));
  const db = site(REOPENED);
  const auth = fakeAuth();
  assert.equal((await signIn(db, auth, 'ada@example.test')).body.token, 'token-new');
  assert.equal((await runFullSync({ db, provider: createFakeTicketingProvider({ pages: [{ tickets: [TICKET] }] }), log: LOG })).created, 1);
});

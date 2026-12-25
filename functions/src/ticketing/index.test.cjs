'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb: makeBareFakeDb } = require('../cms/firestoreFake.cjs');

// requireAdmin reads config/bootstrap LIVE from the db it is handed (issue
// #186 review: it fails closed on an absent document), so every fake this
// file builds carries the document the file's getConfig describes.
const BOOTSTRAP_DOC = { adminEmails: ['admin@example.com'] };
const makeFakeDb = (seed = {}) => makeBareFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC, ...seed });
const {
  readTicketingStatus,
  createGetTicketingStatusHandler,
  getTicketingProvider,
  internals,
} = require('./index.cjs');
const { createFakeTicketingProvider } = require('./ticketingFake.cjs');
const { evaluateReadiness } = require('../../../scripts/lib/readiness.cjs');

const T0 = new Date('2026-08-20T10:00:00.000Z');
const ADMIN = 'admin@example.com';

test('ticketing dependency construction and disabled alerts never read email credentials', async () => {
  const env = { EVENT_OPERATOR_NOTIFIER: 'none', EVENT_EMAIL_PROVIDER: 'postmark' };
  Object.defineProperty(env, 'EMAIL_PROVIDER_API_KEY', {
    get() { throw new Error('This endpoint has no email secret binding.'); },
  });
  const notify = internals.createLazyTicketingNotifier({ db: makeFakeDb(), env,
    getConfig: async () => { throw new Error('A disabled notifier should not load config.'); } });
  assert.deepEqual(await notify({ kind: 'error', title: 'fixture' }), { delivered: false, sink: 'none' });
});

function makeRes() {
  const res = {
    statusCode: null, body: null, headers: {},
    set(n, v) { res.headers[n] = v; return res; },
    status(c) { res.statusCode = c; return res; },
    json(p) { res.body = p; return res; },
  };
  return res;
}

const auth = {
  async verifyIdToken(token) {
    if (token === 'admin') return { uid: 'admin-1', email: ADMIN, email_verified: true };
    if (token === 'ada') return { uid: 'uid-ada', email: 'ada@example.com', email_verified: true };
    throw new Error('invalid token');
  },
};

test('isSafeDocId rejects everything that could escape a collection', () => {
  const { isSafeDocId, safeDocId } = internals;
  assert.equal(isSafeDocId('ord-1'), true);
  assert.equal(isSafeDocId(' ord-1 '), true);
  assert.equal(safeDocId(' ord-1 '), 'ord-1');
  for (const bad of ['', '   ', '.', '..', 'a/b', '../config/bootstrap', 'x'.repeat(201), 'a\u0000b', 'a\u007fb', null, 42, {}]) {
    assert.equal(isSafeDocId(bad), false, `${JSON.stringify(bad)} should be rejected`);
    assert.equal(safeDocId(bad), null);
  }
});

test('status reports capability, not enablement (§3.3)', async () => {
  const db = makeFakeDb();
  const getConfig = async () => ({ providers: { ticketing: {} } });

  const manualish = await readTicketingStatus({
    db,
    provider: createFakeTicketingProvider({ name: 'manual', externalEventId: null }),
    getConfig,
    now: () => T0,
  });
  assert.equal(manualish.webhookSupported, false);
  assert.equal(manualish.webhookRegisteredAt, null);
  assert.equal(manualish.externalEventId, null);

  const eventbriteish = await readTicketingStatus({
    db,
    provider: createFakeTicketingProvider({ withRegisterWebhook: true }),
    getConfig,
    now: () => T0,
  });
  assert.equal(eventbriteish.webhookSupported, true);
});

test('status offers a full sync only to a provider with a webhook to recover', async () => {
  const db = makeFakeDb();
  const getConfig = async () => ({ providers: { ticketing: {} } });
  const statusOf = (provider) => readTicketingStatus({ db, provider, getConfig, now: () => T0 });

  assert.equal((await statusOf(createFakeTicketingProvider({ withRegisterWebhook: true }))).fullSyncSupported, true);
  assert.equal((await statusOf(createFakeTicketingProvider({ name: 'manual' }))).fullSyncSupported, false);
  // The real adapters: manual reads its own rows back, none has no tickets.
  const { createManualProvider } = require('./providers/manual.cjs');
  const { createNoneProvider } = require('./providers/none.cjs');
  assert.equal((await statusOf(createManualProvider({ env: {}, db, getConfig }))).fullSyncSupported, false);
  assert.equal((await statusOf(createNoneProvider({ env: {} }))).fullSyncSupported, false);
  const { createEventbriteProvider } = require('./providers/eventbrite.cjs');
  const { createStripeProvider } = require('./providers/stripe.cjs');
  let credentialRequests = 0;
  const eventbrite = createEventbriteProvider({
    env: { TICKETING_API_TOKEN: 'token', EVENT_TICKETING_EVENT_ID: 'evt-1' },
    fetchImpl: async () => {
      credentialRequests += 1;
      return Response.json({ id: 'account-1' });
    },
  });
  assert.equal((await statusOf(eventbrite)).fullSyncSupported, true);
  assert.equal(credentialRequests, 0);
  const stripe = createStripeProvider({
    env: { EVENT_TICKETING_EVENT_ID: 'conference-1', EVENT_STRIPE_ACCOUNT_ID: 'acct_fixture', EVENT_STRIPE_MODE: 'test' },
    db, getConfig, stripeClient: {},
  });
  assert.equal((await statusOf(stripe)).fullSyncSupported, true);
});

test('status reports the registration config readiness.cjs reads, and the queue', async () => {
  const db = makeFakeDb({
    'ticket_sync_queue/ord-1': { orderId: 'ord-1', status: 'pending', readyAt: new Date('2026-08-20T09:00:00.000Z') },
    'ticket_sync_queue/ord-2': { orderId: 'ord-2', status: 'pending', readyAt: new Date('2026-08-20T09:30:00.000Z') },
    'ticket_sync_queue/ord-3': { orderId: 'ord-3', status: 'exhausted', attempts: 6 },
    'ticket_webhook_deliveries/del-1': { deliveryId: 'del-1', receivedAt: new Date('2026-08-19T00:00:00.000Z') },
    'ticket_webhook_deliveries/del-2': { deliveryId: 'del-2', receivedAt: new Date('2026-08-20T08:00:00.000Z') },
  });
  const status = await readTicketingStatus({
    db,
    provider: createFakeTicketingProvider({ withRegisterWebhook: true }),
    getConfig: async () => ({
      providers: {
        ticketing: {
          provider: 'eventbrite',
          webhookRegisteredAt: '2026-08-01T00:00:00.000Z',
          webhookId: 'hook-1',
        },
      },
    }),
    now: () => T0,
  });

  assert.equal(status.provider, 'eventbrite');
  assert.equal(status.externalEventId, 'evt-1');
  assert.equal(status.webhookRegisteredAt, '2026-08-01T00:00:00.000Z');
  assert.equal(status.webhookId, 'hook-1');
  assert.equal(status.lastDeliveryAt, '2026-08-20T08:00:00.000Z');
  assert.deepEqual(status.queue, {
    pending: 2,
    pendingCapped: false,
    exhausted: 1,
    exhaustedCapped: false,
    oldestReadyAt: '2026-08-20T09:00:00.000Z',
  });
  assert.equal(status.checkedAt, T0.toISOString());
});

test('status reads the Firestore Timestamps the Admin SDK returns for stored dates', async () => {
  const stored = (iso) => ({ toMillis: () => Date.parse(iso), toDate: () => new Date(iso) });
  const db = makeFakeDb({
    'ticket_sync_queue/ord-1': { orderId: 'ord-1', status: 'pending', readyAt: stored('2026-08-20T09:00:00.000Z') },
    'ticket_webhook_deliveries/del-1': { deliveryId: 'del-1', receivedAt: stored('2026-08-20T08:00:00.000Z') },
  });
  const status = await readTicketingStatus({
    db,
    provider: createFakeTicketingProvider({ withRegisterWebhook: true }),
    getConfig: async () => ({ providers: { ticketing: { webhookRegisteredAt: stored('2026-08-01T00:00:00.000Z') } } }),
    now: () => T0,
  });
  assert.equal(status.lastDeliveryAt, '2026-08-20T08:00:00.000Z');
  assert.equal(status.queue.oldestReadyAt, '2026-08-20T09:00:00.000Z');
  assert.equal(status.webhookRegisteredAt, '2026-08-01T00:00:00.000Z');
});

test('the status queue counts say so when they are capped', async () => {
  const seed = {};
  for (let i = 0; i < internals.STATUS_SCAN_LIMIT + 5; i += 1) {
    seed[`ticket_sync_queue/ord-${i}`] = { orderId: `ord-${i}`, status: 'pending', readyAt: T0 };
  }
  const status = await readTicketingStatus({
    db: makeFakeDb(seed),
    provider: createFakeTicketingProvider(),
    getConfig: async () => ({}),
    now: () => T0,
  });
  assert.equal(status.queue.pending, internals.STATUS_SCAN_LIMIT);
  assert.equal(status.queue.pendingCapped, true);
});

test('the same config drives readiness.cjs, so the two agree about "no webhook to register"', async () => {
  const providersDoc = { ticketing: { provider: 'none' } };
  const status = await readTicketingStatus({
    db: makeFakeDb(),
    provider: getTicketingProvider({ env: { EVENT_TICKETING_PROVIDER: 'none' } }),
    getConfig: async () => ({ providers: providersDoc }),
    now: () => T0,
  });
  const row = evaluateReadiness({
    event: null, providers: providersDoc, theme: null, bootstrap: null, seededContentCount: 0,
  }).find((r) => r.id === 'ticketing');

  assert.equal(status.webhookSupported, false);
  assert.equal(row.ok, true);
  assert.match(row.detail, /no webhook to register/);
});

test('getTicketingStatus is admin-gated', async () => {
  let checks = 0;
  const deps = {
    db: makeFakeDb(),
    provider: {
      ...createFakeTicketingProvider(),
      async checkCredential() { checks += 1; return 'accepted'; },
    },
    auth,
    getConfig: async () => ({ bootstrap: { adminEmails: [ADMIN] }, providers: {} }),
    now: () => T0,
  };
  const handler = createGetTicketingStatusHandler(deps);

  const anon = makeRes();
  await handler({ method: 'GET', headers: {} }, anon);
  assert.equal(anon.statusCode, 401);

  const attendee = makeRes();
  await handler({ method: 'GET', headers: { authorization: 'Bearer ada' } }, attendee);
  assert.equal(attendee.statusCode, 403);

  const wrongMethod = makeRes();
  await handler({ method: 'DELETE', headers: { authorization: 'Bearer admin' } }, wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(checks, 0);

  const admin = makeRes();
  await handler({ method: 'GET', headers: { authorization: 'Bearer admin' } }, admin);
  assert.equal(admin.statusCode, 200);
  assert.equal(admin.body.provider, 'eventbrite');
  assert.equal(checks, 1);
});

test('getTicketingStatus reads Stripe charge availability for the configured account', async () => {
  const Stripe = require('stripe');
  const { createStripeProvider } = require('./providers/stripe.cjs');
  const env = {
    EVENT_TICKETING_EVENT_ID: 'sample-event',
    EVENT_STRIPE_ACCOUNT_ID: 'acct_Sample',
    EVENT_STRIPE_MODE: 'test',
  };
  const cases = [
    [{ id: 'acct_Sample', charges_enabled: false, business_profile: { name: 'Riverside Press' }, requirements: { currently_due: ['external_account', 'person_1a.dob.day'] } },
      { chargesEnabled: false, name: 'Riverside Press', missing: ['person', 'bank'] }],
    [{ id: 'acct_Sample', charges_enabled: true, settings: { dashboard: { display_name: 'Riverside' } }, requirements: { currently_due: ['external_account'] } },
      { chargesEnabled: true, name: 'Riverside', missing: [] }],
    [{ id: 'acct_Sample' }, null],
    [{ id: 'acct_Other', charges_enabled: true }, null],
    [new Error('private-provider-detail'), null],
    [{ error: { message: 'private-provider-detail' } }, null, 401],
  ];
  const calls = [];
  const stripeClient = new Stripe('sk_test_fixture', {
    httpClient: Stripe.createFetchHttpClient(async (url, { method }) => {
      const [account, , status = 200] = cases[calls.length];
      calls.push([url, method]);
      if (account instanceof Error) throw account;
      return Response.json(account, { status });
    }),
  });
  const provider = createStripeProvider({ env, stripeClient });
  const handler = createGetTicketingStatusHandler({
    db: makeFakeDb(), provider, auth, now: () => T0,
    getConfig: async () => ({ bootstrap: { adminEmails: [ADMIN] } }),
  });

  const attendee = makeRes();
  await handler({ method: 'GET', headers: { authorization: 'Bearer ada' } }, attendee);
  assert.equal(attendee.statusCode, 403);
  assert.deepEqual(calls, []);

  for (const [, expected] of cases) {
    const res = makeRes();
    await handler({ method: 'GET', headers: { authorization: 'Bearer admin' } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.stripeAccount, expected);
    assert.doesNotMatch(JSON.stringify(res.body), /acct_Sample|acct_Other|private-provider-detail/);
  }
  assert.deepEqual(calls, cases.map(() => ['https://api.stripe.com/v1/account', 'GET']));
});

test('getTicketingStatus reports Eventbrite credential rejection separately from an unavailable check', async () => {
  const { createEventbriteProvider } = require('./providers/eventbrite.cjs');
  const cases = [
    [200, { id: 'private-account-id' }, 'accepted'],
    [200, {}, 'unavailable'],
    [400, { error: 'INVALID_AUTH' }, 'rejected'],
    [400, { error: 'INVALID_AUTH_HEADER' }, 'rejected'],
    [400, { error: 'BAD_REQUEST' }, 'unavailable'],
    [401, { error: 'ACCESS_DENIED' }, 'rejected'],
    [403, {}, 'rejected'],
    [404, {}, 'unavailable'],
    [429, {}, 'unavailable'],
    [503, {}, 'unavailable'],
    [null, null, 'unavailable'],
  ];

  for (const [status, payload, expected] of cases) {
    const requests = [];
    const provider = createEventbriteProvider({
      env: { TICKETING_API_TOKEN: 'synthetic-token' },
      fetchImpl: async (url, options) => {
        requests.push({ url, options });
        if (status === null) throw new Error('Provider unreachable');
        return Response.json({ ...payload, error_description: 'private-provider-detail' }, { status });
      },
    });
    const webhookRegisteredAt = T0.toISOString();
    const handler = createGetTicketingStatusHandler({
      db: makeFakeDb(), provider, auth, now: () => T0,
      getConfig: async () => ({ providers: { ticketing: { webhookRegisteredAt } } }),
    });
    const res = makeRes();
    await handler({ method: 'GET', headers: { authorization: 'Bearer admin' } }, res);

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://www.eventbriteapi.com/v3/users/me/');
    assert.equal(requests[0].options.method, 'GET');
    assert.equal(requests[0].options.headers.Authorization, 'Bearer synthetic-token');
    assert.ok(requests[0].options.signal instanceof AbortSignal);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.credentialCheck, expected, `Eventbrite HTTP ${status}`);
    assert.equal(res.body.webhookRegisteredAt, webhookRegisteredAt);
    assert.equal(res.body.fullSyncSupported, true);
    assert.doesNotMatch(JSON.stringify(res.body), /private-account-id|private-provider-detail|synthetic-token/);
  }
});

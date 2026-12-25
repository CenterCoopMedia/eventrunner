'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Stripe = require('stripe');
const { makeFakeDb } = require('../../cms/firestoreFake.cjs');
const { createStripeProvider, stripeScope, internals } = require('./stripe.cjs');
const { getTicketingProvider, ticketingSecretNames, providerNameSupportsWebhooks } = require('./index.cjs');
const { createTicketingWebhookHandler } = require('../webhook.cjs');
const { readTicketingCatalog } = require('../stripeCheckout.cjs');
const { catalog, checkout, response, setup, QUIET } = require('../commerceTestKit.cjs');

const ENV = {
  EVENT_TICKETING_PROVIDER: 'stripe', EVENT_TICKETING_EVENT_ID: 'conference-1',
  EVENT_STRIPE_ACCOUNT_ID: 'acct_fixture', EVENT_STRIPE_MODE: 'test',
  TICKETING_WEBHOOK_SECRET: 'whsec_fixture', EVENT_PUBLIC_URL: 'https://event.example',
};
const ORDER = {
  id: 'ord_fixture', attemptId: 'att_fixture', eventId: 'conference-1', provider: 'stripe',
  stripeAccountId: 'acct_fixture', livemode: false, stripeSessionId: 'cs_test_fixture',
};
const METADATA = { eventRunnerOrderId: ORDER.id, eventRunnerEventId: ORDER.eventId, eventRunnerAttemptId: ORDER.attemptId };
const EVENT = { id: 'evt_fixture', object: 'event', type: 'checkout.session.completed', livemode: false,
  data: { object: { id: 'cs_test_fixture', object: 'checkout.session', metadata: METADATA } } };
const PAYMENT_PAGE = { mode: 'payment', ui_mode: 'hosted_page', allowed_payment_method_types: ['card', 'link', 'us_bank_account'],
  payment_method_options: { us_bank_account: { verification_method: 'instant' } },
  adaptive_pricing: { enabled: false }, metadata: METADATA, payment_intent_data: { metadata: METADATA } };
const sdk = new Stripe('sk_test_fixture');

function signed(event = EVENT) {
  const rawBody = Buffer.from(JSON.stringify(event, null, 2));
  return { rawBody, body: event,
    headers: { 'stripe-signature': sdk.webhooks.generateTestHeaderString({ payload: rawBody, secret: ENV.TICKETING_WEBHOOK_SECRET }) } };
}

function fixture({ order = ORDER, event = EVENT, accountId = ENV.EVENT_STRIPE_ACCOUNT_ID, env = ENV } = {}) {
  const db = makeFakeDb({ 'config/event': { historicalDemo: false }, [`ticket_orders/${ORDER.id}`]: order,
    [`ticket_payment_attempts/${ORDER.attemptId}`]: { id: ORDER.attemptId, orderId: ORDER.id } });
  const calls = { events: [], create: [] };
  const stripeClient = {
    on() {}, off() {},
    webhooks: sdk.webhooks,
    accounts: { retrieve: async () => ({ id: accountId }) },
    events: { retrieve: async (id) => { calls.events.push(id); return event; } },
    paymentIntents: { retrieve: async () => ({ id: 'pi_fixture', metadata: METADATA }) },
    checkout: { sessions: { create: async (...args) => { calls.create.push(args); return { id: 'cs_test_fixture' }; } } },
    webhookEndpoints: { list: async () => ({ data: [], has_more: false }) },
  };
  return { db, stripeClient, calls, provider: createStripeProvider({ env, db, stripeClient }) };
}

test('Stripe registry and deploy secret capability preserve legacy providers', () => {
  const provider = getTicketingProvider({ env: ENV });
  assert.equal(provider.name, 'stripe');
  assert.equal(provider.stripeAccountId, ENV.EVENT_STRIPE_ACCOUNT_ID);
  assert.equal(provider.livemode, false);
  assert.equal(provider.requiresRawBody, true);
  assert.equal(providerNameSupportsWebhooks('stripe'), true);
  assert.deepEqual(ticketingSecretNames(ENV), ['TICKETING_API_TOKEN', 'TICKETING_WEBHOOK_SECRET']);
  assert.deepEqual(ticketingSecretNames({ EVENT_TICKETING_PROVIDER: 'none' }), []);
});

test('local payment readiness requires a nonempty secret key in the configured mode', () => {
  for (const [mode, token, expected] of [
    ['test', undefined, false], ['test', 'sk_test_', false],
    ['test', 'pk_test_fixture', false], ['test', 'sk_live_fixture', false],
    ['test', 'sk_test_fixture', true], ['test', 'rk_test_fixture', true],
    ['live', 'sk_test_fixture', false], ['live', 'sk_live_fixture', true],
    ['live', 'rk_live_fixture', true],
  ]) {
    const provider = createStripeProvider({ env: { ...ENV, EVENT_STRIPE_MODE: mode, TICKETING_API_TOKEN: token } });
    assert.equal(provider.hasPaymentCredentials, expected);
  }
});

test('Stripe account, event and explicit test/live mode are required; live is barred from demo/emulators', () => {
  for (const field of ['EVENT_STRIPE_ACCOUNT_ID', 'EVENT_TICKETING_EVENT_ID', 'EVENT_STRIPE_MODE']) {
    assert.throws(() => stripeScope({ ...ENV, [field]: '' }));
  }
  assert.throws(() => stripeScope({ ...ENV, EVENT_STRIPE_MODE: 'live', FUNCTIONS_EMULATOR: 'true' }), /live mode/);
  assert.throws(() => stripeScope({ ...ENV, EVENT_STRIPE_MODE: 'live', EVENT_FIREBASE_PROJECT_ID: 'demo-stripe' }), /live mode/);
});

test('registration prompts suppress entitled users for every trigger before reading configuration', async () => {
  const provider = createStripeProvider({
    env: ENV,
    getConfig: async () => assert.fail('An entitled user must not require configuration or Stripe credentials.'),
  });
  for (const context of [{ isSpeaker: true }, { hasClaimedTicket: true }]) {
    for (const trigger of ['account_created', 'ticket_unclaimed', 'admin_resend']) {
      const prompt = await provider.getRegistrationPrompt({ ...context, trigger });
      assert.equal(prompt.send, false);
      assert.equal(prompt.templateId, null);
      assert.equal(prompt.ctaUrl, null);
      assert.equal(prompt.action, null);
    }
  }
});

test('official SDK verifies exact bytes, and independent account-scoped retrieval binds the order', async () => {
  const { provider, calls } = fixture();
  const delivery = signed();
  const result = await provider.verifyWebhook(delivery.rawBody, delivery.headers);
  assert.equal(result.valid, true);
  assert.equal(result.resourceId, ORDER.id);
  assert.match(result.deliveryId, /^stripe_[a-f0-9]{64}$/);
  assert.deepEqual(calls.events, [EVENT.id]);
  assert.equal((await provider.verifyWebhook(Buffer.from(JSON.stringify(EVENT)), delivery.headers)).valid, false);
  assert.equal((await provider.verifyWebhook(null, delivery.headers)).valid, false);
});

// The delayed-payment Session events carry a checkout.session object
// (https://docs.stripe.com/api/events/types, checkout.session.async_payment_*;
// event shape https://docs.stripe.com/api/events/object).
test('each bank-payment Session event wakes its order through the same verified route', async () => {
  for (const type of ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed']) {
    const event = { id: `evt_${type.split('.').at(-1)}`, object: 'event', api_version: '2026-09-30.endive', created: 1765400000,
      type, livemode: false, pending_webhooks: 1, request: { id: null, idempotency_key: null },
      data: { object: { id: 'cs_test_fixture', object: 'checkout.session', mode: 'payment', status: 'complete',
        payment_status: type.endsWith('succeeded') ? 'paid' : 'unpaid', payment_intent: 'pi_fixture',
        payment_method_types: ['card', 'link', 'us_bank_account'], metadata: METADATA } } };
    const { provider } = fixture({ event });
    const delivery = signed(event);
    const result = await provider.verifyWebhook(delivery.rawBody, delivery.headers);
    assert.deepEqual([result.valid, result.eventType, result.resourceId], [true, 'order.updated', ORDER.id], type);
  }
});

test('missing rawBody fails closed before provider verification even if reserialized body matches signature', async () => {
  const { db, provider } = fixture();
  const delivery = signed();
  let status;
  const res = { set() {}, status(value) { status = value; return res; }, json() { return res; } };
  await createTicketingWebhookHandler({ db, provider })({ method: 'POST', headers: delivery.headers, body: EVENT }, res);
  assert.equal(status, 401);
  assert.equal(db.ids('ticket_sync_queue').length, 0);
});

test('signed deliveries for another account, mode, conference or payment attempt cannot enqueue', async () => {
  const variants = [
    { ...EVENT, account: 'acct_other' },
    { ...EVENT, livemode: true },
    { ...EVENT, data: { object: { ...EVENT.data.object, metadata: { ...METADATA, eventRunnerEventId: 'other' } } } },
    { ...EVENT, data: { object: { ...EVENT.data.object, metadata: { ...METADATA, eventRunnerAttemptId: 'att_other' } } } },
    { ...EVENT, data: { object: { ...EVENT.data.object, id: 'cs_test_other' } } },
  ];
  for (const event of variants) {
    const { provider } = fixture({ event });
    const delivery = signed(event);
    assert.equal((await provider.verifyWebhook(delivery.rawBody, delivery.headers)).valid, false);
  }
  const { provider } = fixture({ accountId: 'acct_other' });
  const delivery = signed();
  await assert.rejects(provider.verifyWebhook(delivery.rawBody, delivery.headers), /account/);
});

test('a verified deauthorization closes paid Checkout for a revoked key and replay keeps existing orders', async () => {
  const { db, provider, stripeClient, calls } = fixture();
  await db.collection('ticket_catalog').doc('current').set(catalog());
  await db.collection('users').doc('uid-ada').set({ registrationStatus: 'pending' });
  const now = () => new Date('2026-10-12T16:00:00Z');
  const handler = createTicketingWebhookHandler({ db, provider, now, log: QUIET });
  const event = { ...EVENT, type: 'account.application.deauthorized', account: ENV.EVENT_STRIPE_ACCOUNT_ID };
  let accountReads = 0;
  stripeClient.accounts.retrieveCurrent = async () => {
    accountReads += 1;
    throw Object.assign(new Error('Revoked key'), { statusCode: 401 });
  };
  const deliver = async (request) => {
    const res = response();
    await handler({ method: 'POST', ...request }, res);
    return res;
  };

  assert.equal((await readTicketingCatalog({ db, provider, now })).salesEnabled, true);
  assert.equal((await deliver({ ...signed(event), headers: {} })).statusCode, 401);
  assert.equal((await deliver(signed({ ...event, account: 'acct_other' }))).body.ignored, 'wrong_event');
  assert.equal(accountReads, 0);
  assert.equal(db.read('ticket_catalog', 'connection'), undefined);

  const first = await deliver(signed(event));
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body, { ok: true, ended: true });
  assert.equal((await readTicketingCatalog({ db, provider, now })).salesEnabled, false);
  const attemptedCheckout = await checkout({ ...setup().deps, db, provider, now });
  assert.equal(attemptedCheckout.statusCode, 503);
  assert.equal(attemptedCheckout.body.error.code, 'ticketing-unavailable');
  const writes = db.writes.length;
  assert.deepEqual((await deliver(signed(event))).body, { ok: true, ended: false });
  assert.equal(db.writes.length, writes);
  assert.deepEqual(db.read('ticket_orders', ORDER.id), ORDER);
  assert.deepEqual(db.ids('ticket_sync_queue'), []);
  assert.deepEqual(calls.events, []);
  assert.deepEqual(calls.create, []);
});

test('a failed credential read retries and a working replacement key keeps paid sales open', async () => {
  const { db, provider, stripeClient } = fixture();
  const event = { ...EVENT, type: 'account.application.deauthorized', account: ENV.EVENT_STRIPE_ACCOUNT_ID };
  const handler = createTicketingWebhookHandler({ db, provider, log: QUIET });
  const deliver = async () => {
    const res = response();
    await handler({ method: 'POST', ...signed(event) }, res);
    return res;
  };
  stripeClient.accounts.retrieveCurrent = async () => { throw new Error('Stripe temporarily unavailable'); };
  assert.equal((await deliver()).statusCode, 500);
  stripeClient.accounts.retrieveCurrent = async () => ({ id: ENV.EVENT_STRIPE_ACCOUNT_ID });
  assert.equal((await deliver()).body.ignored, 'not_actionable');
  assert.equal(db.read('ticket_catalog', 'connection'), undefined);
});

test('verified Session delivery recovers a lost creation response only for the durable attempt', async () => {
  const { db, provider } = fixture({ order: { ...ORDER, stripeSessionId: null } });
  const delivery = signed();
  assert.equal((await provider.verifyWebhook(delivery.rawBody, delivery.headers)).valid, true);
  assert.equal(db.read('ticket_orders', ORDER.id).stripeSessionId, EVENT.data.object.id);
  assert.equal(db.read('ticket_payment_attempts', ORDER.attemptId).stripeSessionId, EVENT.data.object.id);
});

test('a frozen archive cannot read Stripe or recover a Session from a signed webhook', async () => {
  const { db, provider, calls } = fixture({ order: { ...ORDER, stripeSessionId: null } });
  await db.collection('config').doc('event').set({ historicalDemo: true });
  const delivery = signed();
  assert.equal((await provider.verifyWebhook(delivery.rawBody, delivery.headers)).eventType, 'ignored');
  assert.deepEqual(calls.events, []);
  assert.equal(db.read('ticket_orders', ORDER.id).stripeSessionId, null);
});

test('a freeze racing webhook Session recovery leaves the saved attempt unchanged', async () => {
  const { db, provider } = fixture({ order: { ...ORDER, stripeSessionId: null } });
  const attempt = db.read('ticket_payment_attempts', ORDER.attemptId);
  db.beforeCommit = async () => db.collection('config').doc('event').set({ historicalDemo: true });
  const delivery = signed();
  await provider.verifyWebhook(delivery.rawBody, delivery.headers);
  assert.equal(db.read('ticket_orders', ORDER.id).stripeSessionId, null);
  assert.deepEqual(db.read('ticket_payment_attempts', ORDER.attemptId), attempt);
});

test('refund deliveries follow their PaymentIntent metadata, not an arbitrary caller address', async () => {
  const event = { ...EVENT, type: 'refund.updated', data: { object: { id: 're_fixture', payment_intent: 'pi_fixture', metadata: {} } } };
  const { provider } = fixture({ event });
  const delivery = signed(event);
  assert.equal((await provider.verifyWebhook(delivery.rawBody, delivery.headers)).resourceId, ORDER.id);
});

test('hosted creation offers exactly the site payment methods, uses current SDK v23 parameters and persisted idempotency key', async () => {
  const { provider, calls } = fixture();
  const params = PAYMENT_PAGE;
  await provider.createCheckoutSession(params, { idempotencyKey: 'order-attempt-key' });
  assert.deepEqual(calls.create, [[params, { idempotencyKey: 'order-attempt-key' }]]);
  for (const change of [
    { ui_mode: 'embedded_page' }, { ui_mode: 'hosted' },
    { allowed_payment_method_types: ['card', 'link', 'us_bank_account', 'klarna'] }, { allowed_payment_method_types: [] },
    { allowed_payment_method_types: ['card', 'card'] },
    { allowed_payment_method_types: undefined }, { payment_method_types: ['card', 'link', 'us_bank_account'] },
    // A bank debit verified by microdeposits waits days on the buyer.
    { payment_method_options: undefined }, { payment_method_options: { us_bank_account: { verification_method: 'automatic' } } },
    { adaptive_pricing: { enabled: true } },
    { payment_intent_data: { metadata: METADATA, transfer_data: { destination: 'acct_other' } } },
  ]) await assert.rejects(provider.createCheckoutSession({ ...params, ...change }, { idempotencyKey: 'same' }));
  assert.equal(calls.create.length, 1);
  // An attempt saved under the earlier card-only list replays unchanged.
  const saved = { ...params, allowed_payment_method_types: ['card'] };
  await provider.createCheckoutSession(saved, { idempotencyKey: 'saved-attempt-key' });
  assert.deepEqual(calls.create[1], [saved, { idempotencyKey: 'saved-attempt-key' }]);
});

test('an error says how often the Stripe client sent the request', async () => {
  const answer = (status, body) => ({ getStatusCode: () => status, getHeaders: () => ({}), getRawResponse: () => ({}), toJSON: async () => body });
  const refusal = answer(400, { error: { type: 'invalid_request_error', message: 'refused' } });
  // The client sends again after a closed connection, and after a server error.
  const closed = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  const failure = answer(500, { error: { type: 'api_error' } });
  for (const [answers, sends, account = answer(200, { id: ENV.EVENT_STRIPE_ACCOUNT_ID, object: 'account' })] of [[[refusal], 1], [[closed, refusal], 2], [[failure, refusal], 2], [[], 0, refusal]]) {
    const stripeClient = new Stripe('sk_test_fixture', { maxNetworkRetries: 1, httpClient: {
      getClientName: () => 'fixture',
      async makeRequest(host, port, path, method) {
        if (method === 'GET') return account;
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next;
      },
    } });
    const provider = createStripeProvider({ env: ENV, db: makeFakeDb({}), stripeClient });
    await assert.rejects(provider.createCheckoutSession(PAYMENT_PAGE, { idempotencyKey: 'order-attempt-key' }), (err) => {
      assert.deepEqual([err.statusCode, err.sends], [400, sends]);
      return true;
    });
    assert.equal(answers.length, 0);
  }
});

test('webhook verification requires a precreated endpoint and never discards a generated secret', async () => {
  const { provider, stripeClient } = fixture();
  await assert.rejects(provider.registerWebhook({ callbackUrl: 'https://event.example/ticketingWebhook' }), /generated signing secret/);
  stripeClient.webhookEndpoints.list = async () => ({ data: [{ id: 'we_fixture', url: 'https://event.example/ticketingWebhook',
    status: 'enabled', livemode: false, enabled_events: internals.WEBHOOK_EVENTS }], has_more: false });
  assert.deepEqual(await provider.registerWebhook({ callbackUrl: 'https://event.example/ticketingWebhook' }), { webhookId: 'we_fixture' });
});

test('provider pagination is bounded and cannot silently omit refunds', async () => {
  let n = 0;
  await assert.rejects(internals.allProviderPages(async () => ({ data: [{ id: `re_${n++}` }], has_more: true }), {}), /bounded page limit/);
  assert.equal(n, 10);
});

// ------------------------------------------------------- invoice pay links (#519)

const INVOICE_ID = 'inv_0123456789abcdef0123';
const INVOICE_METADATA = { eventRunnerInvoiceId: INVOICE_ID, eventRunnerEventId: 'conference-1', eventRunnerPayLinkId: 'pl_000000000000000000000001' };
function invoiceParams(patch = {}) {
  return {
    mode: 'payment', ui_mode: 'hosted_page', allowed_payment_method_types: ['card', 'link'],
    adaptive_pricing: { enabled: false }, automatic_tax: { enabled: false }, allow_promotion_codes: false,
    client_reference_id: INVOICE_ID,
    line_items: [{ price_data: { currency: 'usd', unit_amount: 450000, product_data: { name: 'Invoice INV-0007' } }, quantity: 1 }],
    metadata: INVOICE_METADATA,
    payment_intent_data: { metadata: INVOICE_METADATA, description: 'Invoice INV-0007' },
    expires_at: 1761000000, success_url: 'https://event.example/', cancel_url: 'https://event.example/',
    ...patch,
  };
}

test('an invoice Checkout Session is one fixed amount for one invoice of this event, and nothing else', async () => {
  const { provider, calls } = fixture();
  await provider.createInvoiceCheckoutSession(invoiceParams(), { idempotencyKey: 'invoice-pay-link:key' });
  assert.equal(calls.create.length, 1);
  assert.deepEqual(calls.create[0][1], { idempotencyKey: 'invoice-pay-link:key' });
  for (const change of [
    { ui_mode: 'embedded_page' }, { mode: 'subscription' },
    { allowed_payment_method_types: ['card', 'link', 'affirm'] }, { allowed_payment_method_types: [] },
    // A bank account is verified at once, or not offered.
    { allowed_payment_method_types: ['card', 'link', 'us_bank_account'] },
    { allowed_payment_method_types: undefined }, { payment_method_types: ['card', 'link'] },
    { adaptive_pricing: { enabled: true } },
    { automatic_tax: { enabled: true } }, { allow_promotion_codes: true },
    { line_items: [{ price_data: { currency: 'usd', unit_amount: 450000, product_data: { name: 'x' } }, quantity: 2 }] },
    { line_items: [{ price: 'price_123', quantity: 1 }] },
    { line_items: [...invoiceParams().line_items, ...invoiceParams().line_items] },
    { metadata: { ...INVOICE_METADATA, eventRunnerEventId: 'other' } },
    { metadata: { ...INVOICE_METADATA, eventRunnerOrderId: ORDER.id } },
    { metadata: { ...INVOICE_METADATA, eventRunnerInvoiceId: '../x' } },
    { payment_intent_data: { metadata: { ...INVOICE_METADATA, eventRunnerPayLinkId: 'pl_other' } } },
    { payment_intent_data: { metadata: INVOICE_METADATA, transfer_data: { destination: 'acct_other' } } },
    { payment_intent_data: { metadata: INVOICE_METADATA, application_fee_amount: 100 } },
  ]) {
    await assert.rejects(provider.createInvoiceCheckoutSession(invoiceParams(change), { idempotencyKey: 'same' }), JSON.stringify(change));
  }
  await assert.rejects(provider.createInvoiceCheckoutSession(invoiceParams(), {}));
  // The ticket policy refuses an invoice request, and the invoice policy refuses a ticket request.
  await assert.rejects(provider.createCheckoutSession(invoiceParams(), { idempotencyKey: 'same' }));
  assert.equal(calls.create.length, 1);
  await provider.createInvoiceCheckoutSession(invoiceParams({
    allowed_payment_method_types: ['card', 'link', 'us_bank_account'], payment_method_options: { us_bank_account: { verification_method: 'instant' } },
  }), { idempotencyKey: 'with-bank' });
  assert.equal(calls.create.length, 2);
  // A link request saved under the earlier card-only list replays unchanged.
  await provider.createInvoiceCheckoutSession(invoiceParams({ allowed_payment_method_types: ['card'] }), { idempotencyKey: 'saved-link-key' });
  assert.equal(calls.create.length, 3);
});

test('a Session event for an invoice routes to the invoice, and its PaymentIntent events are acknowledged only', async () => {
  const session = { id: 'cs_test_invoice', object: 'checkout.session', metadata: INVOICE_METADATA };
  const event = { ...EVENT, id: 'evt_invoice', data: { object: session } };
  const { provider } = fixture({ event });
  const delivery = signed(event);
  const result = await provider.verifyWebhook(delivery.rawBody, delivery.headers);
  assert.equal(result.valid, true);
  assert.equal(result.eventType, 'invoice.checkout');
  assert.equal(result.resourceId, INVOICE_ID);
  assert.equal(result.sessionId, 'cs_test_invoice');
  assert.match(result.deliveryId, /^stripe_[a-f0-9]{64}$/);

  const otherEvent = { ...event, id: 'evt_invoice_other', data: { object: { ...session, metadata: { ...INVOICE_METADATA, eventRunnerEventId: 'other' } } } };
  const other = fixture({ event: otherEvent });
  const refused = signed(otherEvent);
  assert.deepEqual(await other.provider.verifyWebhook(refused.rawBody, refused.headers), { valid: false, reason: 'wrong_event' });

  const intent = { ...EVENT, id: 'evt_pi', type: 'payment_intent.succeeded', data: { object: { id: 'pi_invoice', metadata: INVOICE_METADATA } } };
  const pi = fixture({ event: intent });
  const piDelivery = signed(intent);
  const acknowledged = await pi.provider.verifyWebhook(piDelivery.rawBody, piDelivery.headers);
  assert.equal(acknowledged.valid, true);
  assert.equal(acknowledged.eventType, 'ignored');
});

test('listTickets refuses an unusable page token with a code the full sync can act on', async () => {
  const { provider } = fixture();
  await assert.rejects(() => provider.listTickets({ pageToken: '../ticket_orders' }), (err) => err.code === 'invalid-page-token');
});

/** Three in-scope orders and a reconcile stub that records each order it starts. */
function listFixture(reconcile) {
  const ids = ['ord_a', 'ord_b', 'ord_c'];
  const db = makeFakeDb({ 'config/event': { historicalDemo: false },
    ...Object.fromEntries(ids.map((id) => [`ticket_orders/${id}`, { ...ORDER, id }])) });
  const provider = createStripeProvider({ env: ENV, db, stripeClient: {} });
  const started = [];
  provider.reconcileOrder = async (orderId) => {
    started.push(orderId);
    return reconcile ? reconcile(orderId) : { complete: true, tickets: [{ externalId: `t_${orderId}` }] };
  };
  return { provider, started };
}

test('listTickets stops before the next order once the deadline passes and resumes at the first order it did not process', async () => {
  const { provider, started } = listFixture();
  let stop = false;
  const shouldStop = () => stop;
  provider.reconcileOrder = ((reconcile) => async (orderId) => { stop = true; return reconcile(orderId); })(provider.reconcileOrder);

  const first = await provider.listTickets({ shouldStop });
  assert.deepEqual(first.tickets.map((t) => t.externalId), ['t_ord_a']);
  assert.equal(first.stoppedEarly, true);
  assert.equal(first.nextPageToken, 'ord_a');

  stop = false;
  const rest = await provider.listTickets({ pageToken: first.nextPageToken, shouldStop: () => false });
  assert.deepEqual(rest.tickets.map((t) => t.externalId), ['t_ord_b', 't_ord_c']);
  assert.equal(rest.stoppedEarly, undefined);
  assert.equal(rest.nextPageToken, null);
  // No order skipped, none repeated.
  assert.deepEqual(started, ['ord_a', 'ord_b', 'ord_c']);
});

test('listTickets always finishes one order, so a run past its deadline still makes progress', async () => {
  const { provider, started } = listFixture();
  const page = await provider.listTickets({ shouldStop: () => true });
  assert.deepEqual(started, ['ord_a']);
  assert.equal(page.nextPageToken, 'ord_a');
  assert.equal(page.stoppedEarly, true);
});

test('listTickets reports the orders it committed when a later order is still reconciling', async () => {
  const { provider } = listFixture((orderId) => (orderId === 'ord_b'
    ? { complete: false, retryWithoutAttempt: true, tickets: [] }
    : { complete: true, tickets: [{ externalId: `t_${orderId}` }] }));
  await assert.rejects(() => provider.listTickets(), (err) => {
    assert.deepEqual(err.partialProgress.tickets.map((t) => t.externalId), ['t_ord_a']);
    // Resume after ord_a: ord_b is the first order this page did not finish.
    assert.equal(err.partialProgress.nextPageToken, 'ord_a');
    // A busy order writes nothing, so the committed list is the whole story.
    assert.equal(err.partialProgress.outcomeKnown, true);
    return true;
  });
});

test('listTickets reports partial progress when an order fails, and says the failed order may be written', async () => {
  const { provider } = listFixture((orderId) => {
    if (orderId === 'ord_c') throw new Error('Stripe reconciliation is temporarily unavailable.');
    return { complete: true, tickets: [{ externalId: `t_${orderId}` }] };
  });
  await assert.rejects(() => provider.listTickets({ pageToken: 'ord_0' }), (err) => {
    assert.deepEqual(err.partialProgress.tickets.map((t) => t.externalId), ['t_ord_a', 't_ord_b']);
    assert.equal(err.partialProgress.nextPageToken, 'ord_b');
    assert.equal(err.partialProgress.outcomeKnown, false);
    assert.match(err.cause.message, /temporarily unavailable/);
    return true;
  });
});

test('listTickets keeps the page token it was given when the first order of a page fails', async () => {
  const { provider } = listFixture(() => { throw new Error('Stripe reconciliation is temporarily unavailable.'); });
  await assert.rejects(() => provider.listTickets({ pageToken: 'ord_0' }), (err) => err.partialProgress.nextPageToken === 'ord_0' &&
    err.partialProgress.tickets.length === 0);
  await assert.rejects(() => provider.listTickets(), (err) => err.partialProgress.nextPageToken === null);
});

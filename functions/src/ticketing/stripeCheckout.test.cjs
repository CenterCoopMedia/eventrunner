'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reconcileStripeOrder } = require('./stripeReconcile.cjs');
const {
  createTicketingCatalogHandler, reserveCommerceOrder, recoverCheckoutAttempt, createCompOrder: issueComp, readTicketingCatalog,
} = require('./stripeCheckout.cjs');
const { inventoryTransitionPatch, transitionOrderInventory, SAFE_RETRY_MS, checkoutRequestFor, orderIdFor, priceSelections } = require('./stripeCommerce.cjs');
const { MAX_CHECKS } = require('./promoCodes.cjs');
const { claimTicketsForUser } = require('./registration.cjs');
const { validateTicketCatalog } = require('shared/ticketCommerce');
const { createStripeProvider } = require('./providers/stripe.cjs');
const { drainTicketSyncQueue } = require('./sync.cjs');

/** A comp issued from an up-to-date ticket setup, unless the caller says otherwise. */
const createCompOrder = (args) => issueComp({
  expectedRevision: validateTicketCatalog(args.db.read('ticket_catalog', 'current')).value?.revision, ...args,
});

const {
  START, ADA, BOB, PERSON, QUIET, catalog, request, response, setup, makeSession, checkout, status,
} = require('./commerceTestKit.cjs');

test('Stripe refusing the key closes paid tickets for the next buyer, and a lost answer does not', async () => {
  const lost = setup({ create() { throw new Error('Lost creation response'); } });
  await checkout(lost.deps, request({}));
  assert.equal((await readTicketingCatalog(lost.deps)).ticketTypes.find((type) => type.id === 'general').available, true);
  const ended = setup({ create() { throw Object.assign(new Error('Expired API Key provided'), { statusCode: 401 }); } });
  await checkout(ended.deps, request({}));
  const shown = await readTicketingCatalog(ended.deps);
  assert.equal(shown.ticketTypes.find((type) => type.id === 'general').available, false);
  // A buyer with the old page open holds no seats.
  const held = ended.db.read('ticket_inventory', 'current').held;
  const stale = await checkout(ended.deps, request(), 'bob');
  assert.equal(stale.statusCode, 503);
  assert.equal(ended.db.read('ticket_inventory', 'current').held, held);
});

test('a refused key alerts the operator once while paid sales are open', async () => {
  const { alertEndedStripeConnection, endStripeConnection } = require('./stripeConnection.cjs');
  const refuse = () => { throw Object.assign(new Error('Expired API Key provided'), { statusCode: 401 }); };
  const ended = setup({ create: refuse });
  const alerts = [];
  const notifyOperator = async (event) => { alerts.push(event); return { delivered: true, sink: 'webhook' }; };
  const alert = () => alertEndedStripeConnection({ ...ended.deps, notifyOperator });
  assert.equal(await alert(), false);
  await checkout(ended.deps, request({}));
  assert.equal(await alert(), true);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].kind, 'stripe-connection-ended');
  assert.equal(alerts[0].fields.endedAt, START.toISOString());
  // Another refusal for the same ended state keeps the first record and its alert.
  assert.equal(await endStripeConnection(ended.db, ended.deps.now), false);
  assert.equal(await alert(), false);
  assert.equal(alerts.length, 1);
  // A connection that ends after paid sales close does not alert.
  const closed = setup({ create: refuse });
  await checkout(closed.deps, request({}));
  await closed.db.collection('ticket_catalog').doc('current').set({ salesPaused: true }, { merge: true });
  assert.equal(await alertEndedStripeConnection({ ...closed.deps, notifyOperator }), false);
  // Nor does one where a new key is on its way, is checked, or cannot take payments yet: Stripe did not refuse it.
  for (const state of ['moving', 'ready', 'waiting']) {
    const again = setup();
    await again.db.collection('ticket_catalog').doc('connection').set({ ended: true, at: START, reconnect: { state, at: START } });
    assert.equal(await alertEndedStripeConnection({ ...again.deps, notifyOperator }), false, state);
  }
  assert.equal(alerts.length, 1);
  // Nor does one that ends after registration closes.
  const over = setup({ create: refuse });
  await checkout(over.deps, request({}));
  await over.db.collection('config').doc('event').set({ timezone: 'UTC', registration: { closesAt: '2026-10-12T00:00' } }, { merge: true });
  assert.equal(await alertEndedStripeConnection({ ...over.deps, notifyOperator }), false);
  assert.equal(alerts.length, 1);
});

test('a run with a working connection reads its state once and stops there', async () => {
  const { checkStripeConnection } = require('./stripeConnection.cjs');
  const reads = [];
  const db = {
    collection: (name) => ({ doc: (id) => ({ get: async () => { reads.push(`${name}/${id}`); return { data: () => undefined }; } }) }),
    runTransaction: async () => assert.fail('nothing to check'),
  };
  await checkStripeConnection({ db, provider: { name: 'stripe' }, notifyOperator: async () => assert.fail('nothing to say') });
  assert.deepEqual(reads, ['ticket_catalog/connection']);
});

const stripeSays = (statusCode, type) => Object.assign(new Error('private refusal text'), { statusCode, type });
const general = async (deps) => (await readTicketingCatalog(deps)).ticketTypes.find((type) => type.id === 'general').available;

test('a payment page that Stripe refuses gives its seats and its promo use back, and the buyer can order again', async () => {
  const answers = [stripeSays(400, 'StripeInvalidRequestError'), stripeSays(403, 'StripePermissionError'), stripeSays(401, 'StripeAuthenticationError')];
  for (const refusal of answers) {
    const seed = { 'ticket_promo_codes/EARLY': { code: 'EARLY', kind: 'percent', value: 20, ticketTypeIds: [], maxUses: null, maxPerOrder: null, startsAt: null, endsAt: null, active: true, used: 4 } };
    const { deps, db, calls } = setup({ seed, create({ params, calls: seen }) {
      if (seen.length === 1) throw refusal;
      return makeSession(params);
    } });
    const refused = await checkout(deps, request({ promoCode: 'early' }));
    assert.deepEqual([refused.statusCode, refused.body.error.code], [409, 'checkout-refused']);
    assert.doesNotMatch(JSON.stringify(refused.body), /private/);
    const [id] = db.ids('ticket_orders');
    const { status: orderStatus, paymentStatus, inventoryState } = db.read('ticket_orders', id);
    assert.deepEqual([orderStatus, paymentStatus, inventoryState], ['expired', 'expired', 'released']);
    assert.deepEqual([db.read('ticket_inventory', 'current').held, db.read('ticket_inventory', 'current').types.general.held], [0, 0]);
    assert.equal(db.read('ticket_promo_codes', 'EARLY').used, 4);
    assert.equal(db.read('admin_logs', `ticketing_refused_${id}`).action, 'ticketing.checkout-refused');
    // The same request, from a double click or a lost answer, hears the same and asks Stripe nothing.
    assert.equal((await checkout(deps, request({ promoCode: 'early' }))).body.error.code, 'checkout-refused');
    assert.equal(calls.length, 1);
    const queued = await reconcileStripeOrder({ db, provider: deps.provider, orderId: id, now: deps.now, log: QUIET });
    assert.equal(queued.complete, true, 'the queue has nothing left to do');
    assert.equal(calls.length, 1);
    if (refusal.statusCode === 401) continue;
    const again = await checkout(deps, request({ requestId: 'checkout-request-0002' }));
    assert.equal(again.statusCode, 200);
    assert.equal(db.read('ticket_inventory', 'current').held, 1);
  }
});

test('the free tickets of a refused order can be ordered again, and other free tickets stay counted', async () => {
  const DAYS = ['day-one', 'day-two'];
  const type = (id, unitAmount, dayIds) => ({ id, name: id, unitAmount, capacity: 100, ...(dayIds ? { dayIds } : {}) });
  const line = (ticketTypeId, ...emails) => ({ ticketTypeId, quantity: emails.length, attendees: emails.map((email) => ({ ...PERSON, email })) });
  const refusing = async (types) => {
    let refuse = true;
    const context = setup({ catalogPatch: { ticketTypes: [type('general', 1000), ...types] }, create({ params }) {
      if (refuse) throw stripeSays(400, 'StripeInvalidRequestError');
      return makeSession(params);
    } });
    await context.db.collection('config').doc('event').set({ days: DAYS.map((id, index) => ({ id, date: `2026-10-${17 + index}`, label: id })) }, { merge: true });
    const order = async (requestId, ...lines) => (await checkout(context.deps, request({ requestId, lines }))).statusCode;
    const free = () => Object.fromEntries(context.db.ids('ticket_inventory').filter((id) => id.startsWith('free_'))
      .map((id) => [id.split('_')[1], context.db.read('ticket_inventory', id)]).map(([kind, doc]) => [kind, kind === 'budget' ? doc.allocated : doc.dayIds]));
    return { order, free, allow: () => { refuse = false; } };
  };
  const whole = await refusing([type('guest', 0)]);
  const cart = [line('general', 'ada@example.com'), line('guest', 'guest@example.com')];
  assert.equal(await whole.order('refused-free-order-1', ...cart), 409);
  assert.deepEqual(whole.free(), { budget: 0 });
  whole.allow();
  assert.equal(await whole.order('refused-free-order-2', ...cart), 200);
  assert.deepEqual(whole.free(), { budget: 1, recipient: undefined });

  // The same guest has a free ticket for the first day already.
  const daily = await refusing([type('first', 0, ['day-one']), type('second', 0, ['day-two'])]);
  assert.equal(await daily.order('free-day-one-order-1', line('first', 'guest@example.com')), 200);
  assert.equal(await daily.order('refused-day-two-0001', line('general', 'ada@example.com'), line('second', 'guest@example.com')), 409);
  assert.deepEqual(daily.free(), { budget: 1, recipient: ['day-one'] });
});

test('seats stay held while a payment page can exist', async () => {
  // Another request holds or used the key, or Stripe did not decide.
  const sentAgain = Object.assign(stripeSays(400, 'StripeInvalidRequestError'), { sends: 2 });
  for (const answer of [stripeSays(409, 'StripeInvalidRequestError'), stripeSays(400, 'StripeIdempotencyError'), stripeSays(429, 'StripeRateLimitError'), stripeSays(500, 'StripeAPIError'), sentAgain]) {
    const { deps, db } = setup({ create() { throw answer; } });
    assert.equal((await checkout(deps)).statusCode, 202);
    assert.equal(db.read('ticket_inventory', 'current').held, 1);
  }
  // A lost answer first: the refusal of the second try does not say what the first one made.
  const answers = [new Error('Lost creation response'), stripeSays(400, 'StripeInvalidRequestError')];
  const { deps, db, calls, advance } = setup({ create() { throw answers.shift(); } });
  await checkout(deps);
  advance(6000);
  assert.equal((await checkout(deps)).statusCode, 202);
  assert.equal(calls.length, 2);
  assert.equal(db.read('ticket_inventory', 'current').held, 1);
});

test('a try that never reached Stripe does not hold the seats after a refusal', async () => {
  // The check of the account failed twice, so the first request for a payment page is the refused one.
  const unsent = () => Object.assign(new Error('No answer about the account'), { sends: 0 });
  const answers = [unsent(), unsent(), Object.assign(stripeSays(400, 'StripeInvalidRequestError'), { sends: 1 })];
  const { deps, db, advance } = setup({ create() { throw answers.shift(); } });
  for (const [status, held] of [[202, 1], [202, 1], [409, 0]]) {
    assert.equal((await checkout(deps)).statusCode, status);
    assert.equal(db.read('ticket_inventory', 'current').held, held);
    advance(6000);
  }
});

test('a refusal says when the request left no order or hold, and only then', async () => {
  const types = [
    { id: 'general', name: 'Free pass', unitAmount: 0, capacity: 100 },
    { id: 'staff', name: 'Staff pass', unitAmount: 0, capacity: 1, emailEndings: ['example.org'] },
    { id: 'paid', name: 'Paid pass', unitAmount: 1000, capacity: 100 },
  ];
  const line = (ticketTypeId, ...emails) => ({ ticketTypeId, quantity: emails.length, attendees: emails.map((email) => ({ ...PERSON, email })) });
  const answers = [stripeSays(400, 'StripeInvalidRequestError'), new Error('Lost creation response')];
  const { deps, db } = setup({ catalogPatch: { maxPerOrder: 2, ticketTypes: types }, create() { throw answers.shift(); } });
  const refusalOf = async (body) => { const { error } = (await checkout(deps, body)).body; return [error.code, error.nothingHeld]; };
  assert.deepEqual(await refusalOf(request({ lines: [line('general', 'a@example.com', 'a@example.com')] })), ['duplicate-free-recipient', true]);
  assert.deepEqual(await refusalOf(request({ lines: [line('staff', 'a@example.com')] })), ['email-ending-required', true]);
  assert.deepEqual(await refusalOf(request({ lines: [line('staff', 'a@example.org', 'b@example.org')] })), ['sold-out', true]);
  assert.deepEqual(await refusalOf(request({ catalogRevision: 9 })), ['catalog-changed', true]);
  assert.deepEqual(await refusalOf(request({ lines: [] })), ['invalid-checkout', true]);
  assert.equal(db.ids('ticket_orders').length, 0);
  assert.equal((await checkout(deps, request({ lines: [line('general', 'a@example.com', 'b@example.com')] }))).statusCode, 200);
  assert.deepEqual(await refusalOf(request({ requestId: 'checkout-request-0002', lines: [line('general', 'c@example.com')] })), ['free-seat-limit', true]);
  // Stripe refused the payment page, so this order gave its seats back. A repeat hears the same.
  const paid = (requestId) => request({ requestId, lines: [line('paid', 'c@example.com')] });
  assert.deepEqual(await refusalOf(paid('checkout-request-0003')), ['checkout-refused', true]);
  assert.deepEqual(await refusalOf(paid('checkout-request-0003')), ['checkout-refused', true]);
  // An order that is still held, another order under this request, and an order that a resume cannot see.
  assert.equal((await checkout(deps, paid('checkout-request-0004'))).statusCode, 202);
  assert.deepEqual(await refusalOf({ ...paid('checkout-request-0004'), lines: [] }), ['invalid-checkout', undefined]);
  const promoBudget = `promo_checks_${orderIdFor(ADA.uid, 'promo-checks').slice(4)}`;
  await db.collection('ticket_inventory').doc(promoBudget).set({ windowStart: deps.now(), checks: MAX_CHECKS });
  assert.deepEqual(await refusalOf({ ...paid('checkout-request-0004'), promoCode: 'NEWS' }), ['rate-limited', undefined]);
  assert.deepEqual(await refusalOf({ ...paid('checkout-request-0007'), promoCode: 'NEWS' }), ['rate-limited', true]);
  assert.deepEqual(await refusalOf(paid('checkout-request-0005')), ['purchase-in-progress', undefined]);
  assert.deepEqual(await refusalOf(request()), ['idempotency-conflict', undefined]);
  assert.deepEqual(await refusalOf({ requestId: 'checkout-request-0006', resume: true }), ['not-found', undefined]);
});

test('a refusal closes paid tickets only when Stripe says that the account takes no payments', async () => {
  for (const [account, closed] of [[{ chargesEnabled: false }, true], [{ chargesEnabled: true }, false], [null, false]]) {
    const { deps, db } = setup({ create() { throw stripeSays(400, 'StripeInvalidRequestError'); } });
    deps.provider.checkAccount = async () => account;
    await checkout(deps);
    assert.equal(await general(deps), !closed);
    // The two-minute job tells the Owners and opens sales again (stripeReconnect.test.cjs).
    assert.deepEqual(db.read('ticket_catalog', 'connection'), closed ? { ended: true, at: START, reconnect: { state: 'ready', at: START } } : undefined);
  }
});

const PAST_EVENT = {
  name: 'Example event', historicalDemo: false, timezone: 'UTC',
  announcedAt: '2026-10-01T00:00', archivedAt: null,
  days: [{ id: 'day-one', date: '2026-10-12', startTime: '09:00', endTime: '18:00' }],
};

test('checkout persists the registration language through a repeat request', async () => {
  const { db, deps } = setup();
  await db.collection('config').doc('event').set({ contentLanguages: { default: 'en', available: ['en', 'es'] } }, { merge: true });
  const first = await checkout(deps, request({ lang: 'es' }));
  assert.equal(first.statusCode, 200);
  const replay = await checkout(deps, request({ lang: 'en' }));
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.orderId, first.body.orderId);
  assert.equal(db.read('ticket_orders', first.body.orderId).registrationLanguage, 'es');
});

test('a new order needs each last name, and a retry of an order made before that rule still finds it', async () => {
  const { db, deps } = setup();
  const nameless = request({ lines: [{ ticketTypeId: 'general', quantity: 1, attendees: [{ ...PERSON, lastName: '' }] }] });
  const refused = await checkout(deps, nameless);
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.body.error.message, 'Enter each attendee’s last name.');

  // An order accepted before last names were required: same request, stored fingerprint.
  const first = await checkout(deps, request());
  assert.equal(first.statusCode, 200);
  const { validateCheckoutRequest } = require('shared/ticketCommerce');
  const { requestFingerprint } = require('./stripeCommerce.cjs');
  await db.collection('ticket_orders').doc(first.body.orderId)
    .set({ requestFingerprint: requestFingerprint(validateCheckoutRequest(nameless).value) }, { merge: true });
  const replay = await checkout(deps, nameless);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.orderId, first.body.orderId);
});

test('past events close paid and free checkout even when the catalog has no deadline', async () => {
  for (const daysAfter of [31, 366]) {
    for (const archived of [false, true]) {
      for (const unitAmount of [2500, 0]) {
        const { deps, db, calls, advance } = setup({
          seed: { 'config/event': { ...PAST_EVENT, archivedAt: archived ? '2026-10-13T00:00' : null } },
          catalogPatch: { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount }] },
        });
        advance(daysAfter * 24 * 60 * 60 * 1000);
        const shown = await readTicketingCatalog(deps);
        assert.equal(shown.salesEnabled, false);
        assert.equal(shown.ticketTypes[0].available, false);
        const refused = await checkout(deps);
        assert.equal(refused.statusCode, 409);
        assert.equal(refused.body.error.code, 'sales-closed');
        for (const collection of ['ticket_orders', 'ticket_payment_attempts', 'ticket_inventory', 'tickets', 'ticket_sync_queue', 'admin_logs']) {
          assert.equal(db.ids(collection).length, 0, collection);
        }
        assert.equal(calls.length, 0);
      }
    }
  }
});

test('the closing date of registration closes public checkout on the event’s clock, and staff can still issue a ticket', async () => {
  for (const unitAmount of [2500, 0]) {
    const { deps, db, calls, advance } = setup({
      // 12:30 in New York is 30 minutes after the test clock starts.
      seed: { 'config/event': { name: 'Example event', timezone: 'America/New_York', registration: { closesAt: '2026-10-12T12:30' } } },
      catalogPatch: { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount }] },
    });
    advance(29 * 60 * 1000);
    assert.equal((await readTicketingCatalog(deps)).salesEnabled, true);
    const opened = await checkout(deps);
    assert.equal(opened.statusCode, 200);

    advance(60 * 1000);
    const shown = await readTicketingCatalog(deps);
    assert.equal(shown.salesEnabled, false);
    assert.equal(shown.ticketTypes[0].available, false);
    const refused = await checkout(deps, request(), 'bob');
    assert.equal(refused.statusCode, 409);
    assert.equal(refused.body.error.code, 'sales-closed');
    assert.equal(db.ids('ticket_orders').length, 1);

    // The buyer who opened a checkout before the date can finish it.
    const resumed = await checkout(deps, { orderId: opened.body.orderId, resume: true });
    assert.equal(resumed.statusCode, 200);
    assert.deepEqual(resumed.body, opened.body);
    assert.equal(calls.length, unitAmount ? 1 : 0);

    const comp = await createCompOrder({
      ...deps, actorUid: 'organizer-uid', ticketTypeId: 'general', attendees: [{ ...PERSON, email: 'press@example.org' }],
      requestId: 'organizer-comp-0001', reason: 'Approved press access',
    });
    assert.equal(comp.status, 'free');
  }
});

test('an existing order and its tickets remain readable after the event closes new checkout', async () => {
  const { deps, db, calls, advance } = setup({
    seed: { 'config/event': PAST_EVENT },
    catalogPatch: { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount: 0 }] },
  });
  const first = await checkout(deps);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.ticketIds.length, 1);
  advance(366 * 24 * 60 * 60 * 1000);
  assert.equal((await readTicketingCatalog(deps)).salesEnabled, false);
  const replay = await checkout(deps);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.orderId, first.body.orderId);
  assert.deepEqual(replay.body.ticketIds, first.body.ticketIds);
  const owned = await status(deps, { orderId: first.body.orderId });
  assert.equal(owned.statusCode, 200);
  assert.deepEqual(owned.body.ticketIds, first.body.ticketIds);
  assert.equal(db.ids('ticket_orders').length, 1);
  assert.equal(db.ids('tickets').length, 1);
  assert.equal(calls.length, 0);
});

test('paid checkout reserves inventory before external creation and freezes exact card-only prices', async () => {
  const { deps, db, calls } = setup({ create({ db: current, params }) {
    assert.equal(current.read('ticket_inventory', 'current').held, 2);
    assert.equal(current.ids('tickets').length, 0);
    assert.equal(current.ids('ticket_payment_attempts').length, 1);
    return makeSession(params);
  } });
  const res = await checkout(deps, request({ lines: [{ ticketTypeId: 'general', quantity: 2, attendees: [PERSON, { ...PERSON, email: BOB.email }] }] }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, 'pending');
  assert.equal(res.body.paymentStatus, 'pending');
  assert.equal(res.body.checkoutUrl, 'https://checkout.stripe.com/c/pay/example');
  assert.deepEqual(res.body.ticketIds, []);
  const order = db.read('ticket_orders', res.body.orderId);
  assert.equal(order.totalAmount, 5000);
  assert.equal(order.taxAmount, 0);
  assert.equal(order.feeAmount, 0);
  assert.equal(order.discountAmount, 0);
  assert.deepEqual(order.seats.map((seat) => seat.email), [ADA.email, BOB.email]);
  assert.deepEqual(calls[0].params.allowed_payment_method_types, ['card', 'link', 'us_bank_account']);
  assert.deepEqual(calls[0].params.payment_method_options, { us_bank_account: { verification_method: 'instant' } });
  assert.equal(calls[0].params.ui_mode, 'hosted_page');
  assert.deepEqual(calls[0].params.adaptive_pricing, { enabled: false });
  assert.deepEqual(calls[0].params.automatic_tax, { enabled: false });
  assert.equal(calls[0].params.allow_promotion_codes, false);
  assert.deepEqual(calls[0].params.payment_intent_data.metadata, calls[0].params.metadata);
  assert.equal(calls[0].params.line_items[0].price_data.product_data.metadata.eventRunnerTicketTypeId, 'general');
  // #1516: with no organizer text the payment is described by the event name,
  // and metadata names the event and ticket types but no attendee.
  assert.equal(calls[0].params.payment_intent_data.description, 'Example event');
  assert.equal(calls[0].params.line_items[0].price_data.product_data.description, 'Example event');
  assert.equal(calls[0].params.metadata.eventName, 'Example event');
  assert.equal(calls[0].params.metadata.ticketTypes, order.lines[0].name);
  assert.doesNotMatch(JSON.stringify([calls[0].params.metadata, calls[0].params.line_items]), /@/);
  const orderPage = `https://event.example.com/tickets/status?orderId=${order.id}`;
  assert.equal(calls[0].params.success_url, `${orderPage}&completed=1`);
  assert.equal(calls[0].params.cancel_url, `${orderPage}&cancelled=1`);
  assert.equal(db.read('ticket_sync_queue', order.id).status, 'pending');
  assert.equal(db.ids('admin_logs').length, 1);
});

test('paid checkout sends mounted success and cancel URLs to the provider', async () => {
  const { deps, calls } = setup();
  deps.env.EVENT_PUBLIC_URL = 'https://event.example.com/events/conference/';
  const res = await checkout(deps);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.checkoutUrl, 'https://checkout.stripe.com/c/pay/example');
  assert.equal(calls.length, 1);
  const { success_url: success, cancel_url: cancel } = calls[0].params;
  const orderPage = `${deps.env.EVENT_PUBLIC_URL}tickets/status?orderId=${res.body.orderId}`;
  assert.equal(success, `${orderPage}&completed=1`);
  assert.equal(cancel, `${orderPage}&cancelled=1`);
});

test('missing or unverified authentication and client-supplied pricing cannot reserve or pay', async () => {
  for (const [body, token, expected] of [[request(), 'invalid', 401], [request(), 'unverified', 403], [request({ totalAmount: 1 }), 'ada', 400]]) {
    const { deps, db, calls } = setup();
    const res = await checkout(deps, body, token);
    assert.equal(res.statusCode, expected);
    assert.equal(db.ids('ticket_orders').length, 0);
    assert.equal(db.ids('ticket_payment_attempts').length, 0);
    assert.equal(calls.length, 0);
  }
});

test('new paid and free purchases require a valid accepted catalog revision before any mutation', async () => {
  for (const unitAmount of [2500, 0]) {
    for (const catalogRevision of [undefined, null, -1, 0.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
      const { deps, db, calls } = setup({ catalogPatch: { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount }] } });
      const body = request({ catalogRevision });
      if (catalogRevision === undefined) delete body.catalogRevision;
      const res = await checkout(deps, body);
      assert.equal(res.statusCode, 400, `${unitAmount}:${catalogRevision}`);
      assert.equal(res.body.error.code, 'invalid-checkout');
      for (const collection of ['ticket_orders', 'ticket_payment_attempts', 'ticket_inventory', 'tickets', 'ticket_sync_queue', 'admin_logs']) {
        assert.equal(db.ids(collection).length, 0, collection);
      }
      assert.equal(calls.length, 0);
    }
  }
});

test('changed prices or refund terms require renewed acceptance for paid and free purchases', async () => {
  for (const unitAmount of [2500, 0]) {
    for (const change of ['price', 'policy']) {
      const { deps, db, calls } = setup({ catalogPatch: { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount }] } });
      const shown = await readTicketingCatalog(deps);
      const nextAmount = change === 'price' ? unitAmount + 500 : unitAmount;
      const nextPolicy = change === 'policy' ? 'Refunds require organizer approval.' : catalog().refundPolicy;
      await db.collection('ticket_catalog').doc('current').update({
        revision: 2, refundPolicy: nextPolicy,
        ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount: nextAmount }],
      });
      const refused = await checkout(deps, request({ catalogRevision: shown.catalogRevision }));
      assert.equal(refused.statusCode, 409, `${unitAmount}:${change}`);
      assert.equal(refused.body.error.code, 'catalog-changed');
      for (const collection of ['ticket_orders', 'ticket_payment_attempts', 'ticket_inventory', 'tickets', 'ticket_sync_queue', 'admin_logs']) {
        assert.equal(db.ids(collection).length, 0, collection);
      }
      assert.equal(calls.length, 0);
      const refreshed = await readTicketingCatalog(deps);
      const accepted = await checkout(deps, request({ catalogRevision: refreshed.catalogRevision }));
      assert.equal(accepted.statusCode, 200);
      const order = db.read('ticket_orders', accepted.body.orderId);
      assert.equal(order.catalogRevision, 2);
      assert.equal(order.totalAmount, nextAmount);
      assert.equal(order.refundPolicy, nextPolicy);
      const pointer = db.ids('ticket_inventory').find((id) => id.startsWith('purchaser_'));
      assert.equal(db.read('ticket_inventory', pointer).ordersInWindow, 1, 'the rejected request did not spend quota');
    }
  }
});

test('a catalog price or policy change racing reservation commit aborts paid and free orders', async () => {
  for (const unitAmount of [2500, 0]) {
    for (const patch of [
      { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount: 9900 }] },
      { refundPolicy: 'Refunds require organizer approval.' },
    ]) {
      const { deps, db, calls } = setup({ catalogPatch: { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount }] } });
      db.beforeCommit = async () => db.collection('ticket_catalog').doc('current').update({ ...patch, revision: 2 });
      const res = await checkout(deps);
      assert.equal(res.statusCode, 409);
      assert.equal(res.body.error.code, 'catalog-changed');
      for (const collection of ['ticket_orders', 'ticket_payment_attempts', 'ticket_inventory', 'tickets', 'ticket_sync_queue', 'admin_logs']) {
        assert.equal(db.ids(collection).length, 0, collection);
      }
      assert.equal(calls.length, 0);
    }
  }
});

test('reservation cannot bypass revision acceptance by calling the internal public-order helper', async () => {
  const { deps, db, calls } = setup();
  const body = request();
  delete body.catalogRevision;
  await assert.rejects(reserveCommerceOrder({ ...deps, actor: ADA, request: body }), { code: 'invalid-checkout', status: 400 });
  assert.equal(db.ids('ticket_orders').length, 0);
  assert.equal(db.ids('ticket_inventory').length, 0);
  assert.equal(calls.length, 0);
});

test('missing provider identity and a non-HTTPS return origin refuse creation', async () => {
  const a = setup();
  a.provider.stripeAccountId = '';
  assert.equal((await checkout(a.deps)).statusCode, 503);
  assert.equal(a.db.ids('ticket_orders').length, 0);
  const b = setup();
  b.deps.env.EVENT_PUBLIC_URL = 'https://event.example.com@evil.example/path?redirect=anything';
  assert.equal((await checkout(b.deps)).statusCode, 503);
  assert.equal(b.calls.length, 0);
});

test('missing or mismatched Stripe keys close paid sales before reserving any inventory', async () => {
  for (const token of [undefined, 'sk_live_fixture', 'sk_test_']) {
    const { deps, db } = setup();
    const env = {
      ...deps.env, EVENT_TICKETING_EVENT_ID: 'example-event', EVENT_STRIPE_ACCOUNT_ID: 'acct_example',
      EVENT_STRIPE_MODE: 'test', TICKETING_API_TOKEN: token,
    };
    deps.provider = createStripeProvider({ env, db });
    const catalog = await readTicketingCatalog(deps);
    const res = await checkout(deps);
    assert.equal(catalog.salesEnabled, false);
    assert.ok(catalog.ticketTypes.every((type) => !type.available));
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error.code, 'ticketing-unavailable');
    for (const collection of ['ticket_orders', 'ticket_payment_attempts', 'ticket_inventory', 'ticket_sync_queue', 'admin_logs']) {
      assert.equal(db.ids(collection).length, 0, collection);
    }
  }
});

test('missing payment keys leave free sales and comps usable while paid types remain closed', async () => {
  const { deps, db } = setup({ catalogPatch: { ticketTypes: [
    { id: 'general', name: 'Free event pass', unitAmount: 0, capacity: 100 },
    { id: 'student', name: 'Paid event pass', unitAmount: 1000, capacity: 100 },
  ] } });
  const env = { ...deps.env, EVENT_TICKETING_EVENT_ID: 'example-event', EVENT_STRIPE_ACCOUNT_ID: 'acct_example', EVENT_STRIPE_MODE: 'test' };
  deps.provider = createStripeProvider({ env, db });
  const catalog = await readTicketingCatalog(deps);
  assert.equal(catalog.salesEnabled, true);
  assert.equal(catalog.ticketTypes.find((type) => type.id === 'general').available, true);
  assert.equal(catalog.ticketTypes.find((type) => type.id === 'student').available, false);
  const free = await checkout(deps);
  assert.equal(free.statusCode, 200);
  assert.equal(free.body.status, 'free');
  const comp = await createCompOrder({ ...deps, actorUid: 'organizer', ticketTypeId: 'student', attendees: [PERSON], requestId: 'organizer-comp-0001', reason: 'Approved press access' });
  assert.equal(comp.status, 'free');
  assert.equal(db.read('ticket_inventory', 'current').sold, 2);
});

test('a regular price and a group are shown and never reach the order', async () => {
  const { deps, db } = setup({ catalogPatch: { showHomePrice: true, ticketTypes: [
    { id: 'general', name: 'Early bird', unitAmount: 2000, regularAmount: 2500, group: 'Whole event', capacity: 100 },
  ] } });
  const shown = await readTicketingCatalog(deps);
  assert.equal(shown.showHomePrice, true);
  assert.equal(shown.ticketTypes[0].regularAmount, 2500);
  assert.equal(shown.ticketTypes[0].group, 'Whole event');
  assert.equal((await checkout(deps, request())).statusCode, 200);
  const [orderId] = db.ids('ticket_orders');
  const order = db.read('ticket_orders', orderId);
  assert.equal(order.totalAmount, 2000);
  assert.equal(/regularAmount|Whole event/.test(JSON.stringify(order)), false);
});

test('an absent catalog remains closed without requiring a Stripe client or payment key', async () => {
  const { deps, db } = setup();
  await db.collection('ticket_catalog').doc('current').delete();
  const env = { ...deps.env, EVENT_TICKETING_EVENT_ID: 'example-event', EVENT_STRIPE_ACCOUNT_ID: 'acct_example', EVENT_STRIPE_MODE: 'test' };
  deps.provider = createStripeProvider({ env, db });
  const catalog = await readTicketingCatalog(deps);
  assert.equal(catalog.salesEnabled, false);
  assert.deepEqual(catalog.ticketTypes, []);
  assert.equal(catalog.closedReason, 'Tickets are not on sale yet.');
  assert.equal(db.ids('ticket_orders').length, 0);
});

test('a catalog that is not published tells visitors that tickets are not on sale yet', async () => {
  const { deps, db } = setup();
  await db.collection('ticket_catalog').doc('current').set({ published: false }, { merge: true });
  const catalog = await readTicketingCatalog(deps);
  assert.equal(catalog.salesEnabled, false);
  assert.deepEqual(catalog.ticketTypes, []);
  assert.equal(catalog.closedReason, 'Tickets are not on sale yet.');
});

test('public catalog availability never requests Stripe account or financial data', async () => {
  const { deps, db } = setup();
  const stripeClient = {};
  Object.defineProperty(stripeClient, 'accounts', { get() { throw new Error('Catalog must not call Stripe.'); } });
  const env = { ...deps.env, EVENT_TICKETING_EVENT_ID: 'example-event', EVENT_STRIPE_ACCOUNT_ID: 'acct_example', EVENT_STRIPE_MODE: 'test' };
  deps.provider = createStripeProvider({ env, db, stripeClient });
  const catalog = await readTicketingCatalog(deps);
  assert.equal(catalog.salesEnabled, true);
  assert.ok(catalog.ticketTypes.every((type) => type.available));
});

test('an existing unknown attempt with unavailable credentials remains unchanged until safe retry', async () => {
  const { deps, db, advance } = setup({ create() { throw new Error('Lost creation response'); } });
  const initial = await checkout(deps);
  const attemptId = db.ids('ticket_payment_attempts')[0];
  const attempt = db.read('ticket_payment_attempts', attemptId);
  advance(6000);
  const env = { ...deps.env, EVENT_TICKETING_EVENT_ID: 'example-event', EVENT_STRIPE_ACCOUNT_ID: 'acct_example', EVENT_STRIPE_MODE: 'test' };
  deps.provider = createStripeProvider({ env, db });
  const resumed = await checkout(deps, { orderId: initial.body.orderId, resume: true });
  assert.equal(resumed.statusCode, 503);
  assert.deepEqual(db.read('ticket_payment_attempts', attemptId), attempt);
  assert.equal(db.read('ticket_inventory', 'current').held, 1);
});

test('historical demo policy is read live even when the cached configuration describes a live event', async () => {
  const { deps, db, calls } = setup({ seed: { 'config/event': { historicalDemo: true } } });
  const res = await checkout(deps);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.code, 'read-only-demo');
  assert.equal(db.ids('ticket_orders').length, 0);
  assert.equal(calls.length, 0);
});

test('a demo freeze racing the Stripe creation response prevents local payment writes', async () => {
  let beforeFreeze;
  const { deps, db, calls } = setup({ create({ db: current, params }) {
    beforeFreeze = {
      order: current.read('ticket_orders', params.metadata.eventRunnerOrderId),
      attempt: current.read('ticket_payment_attempts', params.metadata.eventRunnerAttemptId),
      inventory: current.read('ticket_inventory', 'current'),
    };
    current.beforeCommit = async () => current.collection('config').doc('event').set({ historicalDemo: true });
    return makeSession(params);
  } });
  const res = await checkout(deps);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.code, 'read-only-demo');
  assert.equal(calls.length, 1);
  assert.deepEqual(db.read('ticket_orders', beforeFreeze.order.id), beforeFreeze.order);
  assert.deepEqual(db.read('ticket_payment_attempts', beforeFreeze.order.attemptId), beforeFreeze.attempt);
  assert.deepEqual(db.read('ticket_inventory', 'current'), beforeFreeze.inventory);
  assert.equal(db.ids('tickets').length, 0);
});

test('a verified account waits for its profile before creating a checkout', async () => {
  const { deps, db, calls } = setup();
  await db.collection('users').doc(ADA.uid).delete();
  const pending = await checkout(deps);
  assert.equal(pending.statusCode, 503);
  assert.equal(pending.body.error.code, 'account-not-ready');
  assert.equal(db.ids('ticket_orders').length, 0);
  assert.equal(db.ids('ticket_payment_attempts').length, 0);
  assert.equal(db.ids('ticket_inventory').length, 0);
  assert.equal(db.ids('admin_logs').length, 0);
  assert.equal(calls.length, 0);
  await db.collection('users').doc(ADA.uid).set({ registrationStatus: 'pending', approvalSource: null });
  assert.equal((await checkout(deps)).statusCode, 200);
  assert.equal(calls.length, 1);
});

test('profile deletion races abort new reservations before any payment or order data can be written', async () => {
  const { deps, db, calls } = setup();
  db.beforeCommit = async () => db.collection('users').doc(ADA.uid).delete();
  const res = await checkout(deps);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error.code, 'account-not-ready');
  assert.equal(db.ids('ticket_orders').length, 0);
  assert.equal(db.ids('ticket_payment_attempts').length, 0);
  assert.equal(db.ids('ticket_inventory').length, 0);
  assert.equal(db.ids('ticket_sync_queue').length, 0);
  assert.equal(db.ids('admin_logs').length, 0);
  assert.equal(calls.length, 0);
});

test('a missing purchaser profile blocks resume while operator comps need no purchaser profile', async () => {
  const { deps, db, calls, advance } = setup({ create() { throw new Error('Unknown provider outcome'); } });
  await checkout(deps);
  await db.collection('users').doc(ADA.uid).delete();
  advance(6000);
  const resume = await checkout(deps, { requestId: request().requestId, resume: true });
  assert.equal(resume.statusCode, 503);
  assert.equal(resume.body.error.code, 'account-not-ready');
  assert.equal(calls.length, 1);
  assert.equal(db.read('ticket_inventory', 'current').held, 1);
  const comp = await createCompOrder({ ...deps, actorUid: 'organizer-with-no-profile', ticketTypeId: 'general', attendees: [PERSON], requestId: 'organizer-comp-0001', reason: 'Approved press access' });
  assert.equal(comp.status, 'free');
  assert.equal(calls.length, 1);
});

test('concurrent purchasers racing the last seat cannot oversell event capacity', async () => {
  const { deps, db, calls } = setup({ catalogPatch: { capacity: 1 } });
  const results = await Promise.all([
    checkout(deps),
    checkout(deps, request({ requestId: 'checkout-request-0002' }), 'bob'),
  ]);
  assert.deepEqual(results.map((res) => res.statusCode).sort(), [200, 409]);
  assert.equal(results.find((res) => res.statusCode === 409).body.error.code, 'sold-out');
  assert.equal(db.read('ticket_inventory', 'current').held, 1);
  assert.equal(db.ids('ticket_orders').length, 1);
  assert.equal(calls.length, 1);
});

test('concurrent retries of one request reserve one order and call Stripe once', async () => {
  const { deps, db, calls } = setup();
  const results = await Promise.all([checkout(deps), checkout(deps), checkout(deps)]);
  assert.equal(new Set(results.map((res) => res.body.orderId)).size, 1);
  assert.equal(db.ids('ticket_orders').length, 1);
  assert.equal(db.ids('ticket_payment_attempts').length, 1);
  assert.equal(db.read('ticket_inventory', 'current').held, 1);
  assert.equal(calls.length, 1);
});

test('a second distinct held checkout is blocked for the same purchaser', async () => {
  const { deps, db } = setup();
  assert.equal((await checkout(deps)).statusCode, 200);
  const second = await checkout(deps, request({ requestId: 'checkout-request-0002' }));
  assert.equal(second.statusCode, 409);
  assert.equal(second.body.error.code, 'purchase-in-progress');
  assert.equal(db.ids('ticket_orders').length, 1);
});

test('an order whose payment is under way or done opens no second payment', async () => {
  for (const [patch, statusCode] of [
    [{ checkoutStatus: 'open', paymentStatus: 'unpaid' }, 200],
    [{ checkoutStatus: 'complete', paymentStatus: 'pending', checkoutUrl: null }, 202],
    [{ checkoutStatus: 'complete', status: 'paid', paymentStatus: 'succeeded', inventoryState: 'sold', checkoutUrl: null }, 200],
  ]) {
    const { deps, db, calls } = setup();
    const first = await checkout(deps);
    await db.collection('ticket_orders').doc(first.body.orderId).set(patch, { merge: true });
    for (const again of [{ orderId: first.body.orderId, resume: true }, request()]) {
      const result = await checkout(deps, again);
      assert.equal(result.statusCode, statusCode);
      assert.equal(result.body.orderId, first.body.orderId);
      assert.equal(result.body.checkoutUrl, patch.checkoutUrl === null ? null : first.body.checkoutUrl);
    }
    if (!patch.inventoryState) {
      const other = await checkout(deps, request({ requestId: 'checkout-request-0002' }));
      assert.equal(other.body.error.code, 'purchase-in-progress');
    }
    assert.equal(calls.length, 1);
  }
});

test('a purchaser on another device can locate the held order and resume its existing Session', async () => {
  const { deps, db, calls } = setup();
  const first = await checkout(deps);
  const blocked = await checkout(deps, request({ requestId: 'different-device-0002' }));
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.body.error.existingOrderId, first.body.orderId);
  const recovered = await checkout(deps, { orderId: first.body.orderId, resume: true });
  assert.equal(recovered.statusCode, 200);
  assert.equal(recovered.body.checkoutUrl, first.body.checkoutUrl);
  assert.equal(calls.length, 1);
  assert.equal(db.ids('ticket_orders').length, 1);
});

test('cross-device resume replays unknown creation and hides another purchaser’s order', async () => {
  const { deps, db, calls, advance } = setup({ create({ params, options, calls: seen, sessions }) {
    if (!sessions.has(options.idempotencyKey)) sessions.set(options.idempotencyKey, makeSession(params));
    if (seen.length === 1) throw new Error('Connection lost after Session creation.');
    return sessions.get(options.idempotencyKey);
  } });
  const initial = await checkout(deps);
  const lookup = { orderId: initial.body.orderId };
  assert.equal((await status(deps, lookup)).body.canRecoverCheckout, true);
  advance(6000);
  const foreign = await checkout(deps, { orderId: initial.body.orderId, resume: true }, 'bob');
  const missing = await checkout(deps, { orderId: `ord_${'f'.repeat(40)}`, resume: true }, 'bob');
  assert.equal(foreign.statusCode, 404);
  assert.deepEqual(foreign.body, missing.body);
  assert.equal(calls.length, 1);
  const recovered = await checkout(deps, { orderId: initial.body.orderId, resume: true });
  assert.equal(recovered.statusCode, 200);
  assert.equal(recovered.body.orderId, initial.body.orderId);
  const owned = await status(deps, lookup);
  assert.equal(owned.body.canRecoverCheckout, false);
  assert.equal(owned.body.checkoutUrl, recovered.body.checkoutUrl);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(db.ids('ticket_orders').length, 1);
});

test('a corrupt purchaser pointer never discloses the other owner’s order reference', async () => {
  const { deps, db } = setup();
  const first = await checkout(deps);
  await db.collection('ticket_orders').doc(first.body.orderId).set({ purchaserUid: BOB.uid }, { merge: true });
  const response = await checkout(deps, request({ requestId: 'different-device-0002' }));
  assert.equal(response.statusCode, 503);
  assert.equal(response.body.error.existingOrderId, undefined);
  assert.equal(JSON.stringify(response.body).includes(first.body.orderId), false);
});

test('free orders have a per-purchaser hourly ceiling and old retries spend no quota', async () => {
  const { deps, db, advance } = setup({ catalogPatch: { ticketTypes: [{ id: 'general', name: 'Full event pass', unitAmount: 0, capacity: 100 }] } });
  const first = await checkout(deps);
  for (let i = 2; i <= 5; i += 1) {
    assert.equal((await checkout(deps, freeRequest(`checkout-request-000${i}`, 1))).statusCode, 200);
  }
  const retry = await checkout(deps);
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.body.orderId, first.body.orderId);
  const denied = await checkout(deps, freeRequest('checkout-request-0006', 1));
  assert.equal(denied.statusCode, 429);
  assert.equal(denied.body.error.code, 'rate-limited');
  assert.equal(denied.body.error.retryAfterSeconds, 3600);
  assert.equal(denied.headers['Retry-After'], '3600');
  assert.equal(db.ids('ticket_orders').length, 5);
  assert.equal(db.read('ticket_inventory', 'current').sold, 5);
  assert.equal((await checkout(deps, freeRequest('checkout-request-0006', 1, 'bob-other'), 'bob')).statusCode, 200);
  advance(3600000);
  assert.equal((await checkout(deps, freeRequest('checkout-request-0006', 1))).statusCode, 200);
});

test('concurrent last-quota free orders consume one slot and failed selections do not spend it', async () => {
  const { deps, db } = setup({ catalogPatch: { ticketTypes: [{ id: 'general', name: 'Full event pass', unitAmount: 0, capacity: 100 }] } });
  for (let i = 1; i <= 4; i += 1) await checkout(deps, freeRequest(`checkout-request-000${i}`, 1));
  const invalid = await checkout(deps, request({ requestId: 'checkout-request-bad0', lines: [{ ticketTypeId: 'unknown', quantity: 1, attendees: [PERSON] }] }));
  assert.equal(invalid.statusCode, 409);
  const results = await Promise.all([
    checkout(deps, freeRequest('checkout-request-0005', 1)),
    checkout(deps, freeRequest('checkout-request-0006', 1)),
  ]);
  assert.deepEqual(results.map((result) => result.statusCode).sort(), [200, 429]);
  assert.equal(db.ids('ticket_orders').length, 5);
  assert.equal(db.read('ticket_inventory', 'current').sold, 5);
});

test('staff comps are exempt from the public purchaser rate ceiling', async () => {
  const { deps, db } = setup();
  for (let i = 1; i <= 6; i += 1) {
    const attendee = { ...PERSON, email: `press${i}@example.org` };
    const result = await createCompOrder({ ...deps, actorUid: 'organizer-uid', ticketTypeId: 'general', attendees: [attendee], requestId: `organizer-comp-000${i}`, reason: 'Approved press access' });
    assert.equal(result.status, 'free');
  }
  assert.equal(db.ids('ticket_orders').length, 6);
  assert.equal(db.read('ticket_inventory', 'current').sold, 6);
  assert.equal(db.ids('admin_logs').length, 6);
});

// #1790: the comp request id was minted per form, so a reload, a second tab
// or a second staff member issued the same person a second comp.
test('a comp for the same person and type from a double submit, two tabs or two staff issues one ticket; a cancelled one is replaced', async () => {
  const { deps, db } = setup();
  const issue = (actorUid, requestId) => createCompOrder({
    ...deps, actorUid, ticketTypeId: 'general', attendees: [PERSON], requestId, reason: 'Approved press access',
  }).then((value) => ({ value }), (error) => ({ error }));
  const results = await Promise.all([
    issue('organizer-uid', 'organizer-comp-tab1'),
    issue('organizer-uid', 'organizer-comp-tab1'),
    issue('organizer-uid', 'organizer-comp-tab2'),
    issue('second-organizer', 'organizer-comp-tab3'),
  ]);
  const issued = new Set(results.filter((result) => result.value).map((result) => result.value.orderId));
  assert.equal(issued.size, 1);
  for (const { error } of results.filter((result) => result.error)) assert.equal(error.code, 'comp-exists');
  assert.equal(db.ids('ticket_orders').length, 1);
  assert.equal(db.read('ticket_inventory', 'current').sold, 1);

  const [ticketId] = db.ids('tickets');
  await db.collection('tickets').doc(ticketId).set({ status: 'cancelled' }, { merge: true });
  const replacement = await issue('organizer-uid', 'organizer-comp-tab4');
  assert.equal(replacement.value.status, 'free');
  assert.equal(db.ids('ticket_orders').length, 2);

  // An attendee correction that moves the comp to another address frees
  // this address for a comp of its own.
  const [held] = db.ids('tickets').filter((id) => db.read('tickets', id).status !== 'cancelled');
  await db.collection('tickets').doc(held).set({ email: 'someone.else@example.org' }, { merge: true });
  const afterMove = await issue('organizer-uid', 'organizer-comp-tab5');
  assert.equal(afterMove.value.status, 'free');
  assert.equal(db.ids('ticket_orders').length, 3);
  const again = await issue('organizer-uid', 'organizer-comp-tab6');
  assert.equal(again.error.code, 'comp-exists');
});

test('an unknown create result retains the reservation and replays the exact stored request', async () => {
  const { deps, db, calls, advance } = setup({ create({ params, options, calls: seen, sessions }) {
    if (!sessions.has(options.idempotencyKey)) sessions.set(options.idempotencyKey, makeSession(params));
    if (seen.length === 1) throw new Error('The connection closed after Stripe created the Session.');
    return sessions.get(options.idempotencyKey);
  } });
  const first = await checkout(deps);
  assert.equal(first.statusCode, 202);
  assert.equal(first.body.checkoutUrl, null);
  assert.equal(first.body.status, 'pending');
  await db.collection('ticket_catalog').doc('current').set({ revision: 2, refundPolicy: 'New refund terms.', ticketTypes: [{ id: 'general', name: 'New price', capacity: 100, unitAmount: 9900 }] }, { merge: true });
  advance(6000);
  const retry = await checkout(deps, { requestId: request().requestId, resume: true });
  assert.equal(retry.body.orderId, first.body.orderId);
  assert.equal(retry.statusCode, 200);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(db.read('ticket_orders', first.body.orderId).totalAmount, 2500);
  assert.equal(db.read('ticket_orders', first.body.orderId).catalogRevision, 1);
  assert.equal(db.read('ticket_orders', first.body.orderId).refundPolicy, catalog().refundPolicy);
  assert.equal(db.read('ticket_inventory', 'current').held, 1);
  const originalBodyRetry = await checkout(deps, request());
  assert.equal(originalBodyRetry.statusCode, 200);
  assert.equal(originalBodyRetry.body.orderId, first.body.orderId);
  assert.equal(calls.length, 2, 'a saved Session does not create another payment');
  const changedAcceptance = await checkout(deps, request({ catalogRevision: 2 }));
  assert.equal(changedAcceptance.statusCode, 409);
  assert.equal(changedAcceptance.body.error.code, 'idempotency-conflict');
  assert.equal(calls.length, 2);
});

test('a process crash after the reservation is recovered without another order or cart', async () => {
  const { deps, db, calls } = setup();
  const reserved = await reserveCommerceOrder({ ...deps, actor: ADA, request: request() });
  assert.equal(calls.length, 0);
  const recovered = await recoverCheckoutAttempt({ ...deps, orderId: reserved.order.id });
  assert.ok(recovered.stripeSessionId);
  assert.equal(calls.length, 1);
  assert.equal(db.ids('ticket_orders').length, 1);
});

test('the existing queue recovers a crash before Stripe creation while the frozen expiry is still valid', async () => {
  const { deps, db, provider, calls, advance } = setup({ create({ params }) {
    if (params.expires_at * 1000 - deps.now().getTime() < 30 * 60_000) throw new Error('Stripe requires at least 30 minutes before expiry.');
    return makeSession(params);
  } });
  const reserved = await reserveCommerceOrder({ ...deps, actor: ADA, request: request() });
  const row = db.read('ticket_sync_queue', reserved.order.id);
  advance(row.readyAt.getTime() - deps.now().getTime());
  provider.fetchOrder = async (id) => {
    const recovered = await recoverCheckoutAttempt({ ...deps, orderId: id });
    return { complete: Boolean(recovered.stripeSessionId), tickets: [], paymentPending: Boolean(recovered.stripeSessionId),
      nextReconciliationAt: new Date(recovered.expiresAt) };
  };
  await drainTicketSyncQueue({ ...deps, log: QUIET });
  assert.equal(calls.length, 1);
  assert.ok(db.read('ticket_orders', reserved.order.id).stripeSessionId);
  assert.deepEqual(db.read('ticket_sync_queue', reserved.order.id).readyAt, new Date(reserved.order.expiresAt));
  assert.equal(db.ids('ticket_orders').length, 1);
});

test('verified Stripe Session URLs may use organizer custom domains but never insecure or credential URLs', async () => {
  for (const [url, accepted] of [
    ['https://payments.event.example/c/pay/session', true],
    ['http://payments.event.example/c/pay/session', false],
    ['https://user:secret@payments.event.example/c/pay/session', false],
    ['javascript:alert(1)', false],
  ]) {
    const { deps } = setup({ create({ params }) { return makeSession(params, { url }); } });
    const result = await checkout(deps);
    assert.equal(result.body.checkoutUrl, accepted ? url : null);
  }
});

test('a changed cart cannot reuse an old payment request ID', async () => {
  const { deps, calls } = setup();
  await checkout(deps);
  const res = await checkout(deps, request({ lines: [{ ticketTypeId: 'student', quantity: 1, attendees: [PERSON] }] }));
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'idempotency-conflict');
  assert.equal(calls.length, 1);
});

test('never recreate an ambiguous payment after the idempotency retention safety window', async () => {
  const { deps, db, calls, advance } = setup({ create() { throw new Error('Unknown network outcome.'); } });
  const initial = await checkout(deps);
  advance(SAFE_RETRY_MS);
  const retried = await checkout(deps, { requestId: request().requestId, resume: true });
  assert.equal(retried.body.status, 'exception');
  assert.equal(calls.length, 1);
  assert.equal(db.read('ticket_inventory', 'current').held, 1);
  assert.equal(db.read('ticket_orders', initial.body.orderId).inventoryState, 'held');
  assert.equal(db.ids('tickets').length, 0);
});

test('a mismatched Stripe amount, account mode, or metadata never delivers tickets or a redirect', async () => {
  for (const patch of [{ amount_total: 1 }, { livemode: true }, { metadata: { eventRunnerOrderId: 'another-order' } }]) {
    const { deps, db } = setup({ create({ params }) { return makeSession(params, patch); } });
    const res = await checkout(deps);
    assert.equal(res.body.status, 'exception');
    assert.equal(res.body.checkoutUrl, null);
    assert.equal(db.ids('tickets').length, 0);
    assert.equal(db.read('ticket_inventory', 'current').held, 1);
  }
});

test('free multi-seat orders deliver one stable email-bound ticket per attendee without Stripe', async () => {
  const { deps, db, calls } = setup({ catalogPatch: { ticketTypes: [{ id: 'general', name: 'Full event pass', unitAmount: 0, capacity: 100 }] } });
  const body = request({ lines: [{ ticketTypeId: 'general', quantity: 2, attendees: [PERSON, { ...PERSON, email: BOB.email }] }] });
  const res = await checkout(deps, body);
  assert.equal(res.body.status, 'free');
  assert.equal(res.body.paymentStatus, 'succeeded');
  assert.equal(calls.length, 0);
  assert.equal(db.ids('tickets').length, 2);
  assert.equal(db.read('ticket_inventory', 'current').sold, 2);
  assert.equal(db.read('ticket_inventory', 'current').held, 0);
  const retry = await checkout(deps, body);
  assert.deepEqual(retry.body.ticketIds, res.body.ticketIds);
  assert.equal(db.ids('tickets').length, 2);
  const claim = await claimTicketsForUser({ ...deps, uid: ADA.uid, email: ADA.email, externalIds: res.body.ticketIds });
  assert.equal(claim.claimed.length, 1);
  assert.equal(claim.refused[0].reason, 'email_mismatch');
  assert.equal(db.read('users', ADA.uid).registrationStatus, 'ticketed');
  assert.equal(db.read('users', BOB.uid).registrationStatus, 'pending');
});

test('comps may use hidden tickets while sales are paused but still consume capacity with an audit reason', async () => {
  const { deps, db, calls } = setup({ catalogPatch: {
    published: false, salesPaused: true,
    ticketTypes: [{ id: 'press', name: 'Press full event pass', unitAmount: 2500, capacity: 2, visibility: 'hidden' }],
  } });
  const result = await createCompOrder({ ...deps, actorUid: 'organizer-uid', ticketTypeId: 'press', attendees: [PERSON], requestId: 'organizer-comp-0001', reason: 'Approved press access' });
  assert.equal(result.status, 'free');
  assert.equal(result.order.source, 'comp');
  assert.equal(result.order.totalAmount, 0);
  assert.equal(result.order.lines[0].originalUnitAmount, 2500);
  assert.equal(db.read('ticket_inventory', 'current').sold, 1);
  assert.equal(calls.length, 0);
  const log = db.read('admin_logs', db.ids('admin_logs')[0]);
  assert.equal(log.action, 'ticketing.comp');
  assert.equal(log.reason, 'Approved press access');
  assert.equal(JSON.stringify(log).includes(PERSON.email), false);
  const same = await createCompOrder({ ...deps, actorUid: 'organizer-uid', ticketTypeId: 'press', attendees: [PERSON], requestId: 'organizer-comp-0001', reason: 'Approved press access' });
  assert.equal(same.orderId, result.orderId);
  assert.equal(db.ids('tickets').length, 1);
});

test('sales windows, unpublished catalogs, hidden types, and per-type quantities are server enforced', async () => {
  const cases = [
    { published: false }, { salesPaused: true },
    { salesStartAt: '2026-10-13T16:00:00Z' }, { salesEndAt: START.toISOString() },
    { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount: 2500, visibility: 'hidden' }] },
    { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount: 2500, active: false }] },
    { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount: 2500, minPerOrder: 2 }] },
    { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount: 2500, salesEndAt: START.toISOString() }] },
  ];
  for (const catalogPatch of cases) {
    const { deps, db, calls } = setup({ catalogPatch });
    const res = await checkout(deps);
    assert.ok(res.statusCode === 400 || res.statusCode === 409, JSON.stringify(catalogPatch));
    assert.equal(db.ids('ticket_orders').length, 0);
    assert.equal(calls.length, 0);
  }
});

test('two ticket types share the event ceiling while retaining individual type capacities', async () => {
  const { deps, db } = setup({ catalogPatch: { capacity: 3 } });
  const res = await checkout(deps, request({ lines: [
    { ticketTypeId: 'student', quantity: 2, attendees: [PERSON, PERSON] },
    { ticketTypeId: 'general', quantity: 2, attendees: [PERSON, PERSON] },
  ] }));
  assert.equal(res.statusCode, 409);
  assert.equal(db.ids('ticket_orders').length, 0);
  const limited = setup({ catalogPatch: { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 1, unitAmount: 2500 }] } });
  assert.equal((await checkout(limited.deps, request({ lines: [{ ticketTypeId: 'general', quantity: 2, attendees: [PERSON, PERSON] }] }))).body.error.code, 'sold-out');
});

test('integer totals include free and paid types and enforce the supported charge minimum', async () => {
  const tooSmall = setup({ catalogPatch: { ticketTypes: [{ id: 'general', name: 'Pass', capacity: 100, unitAmount: 1 }] } });
  assert.equal((await checkout(tooSmall.deps)).body.error.code, 'amount-too-small');
  assert.equal(tooSmall.calls.length, 0);
  const mixed = setup({ catalogPatch: { ticketTypes: [
    { id: 'general', name: 'Pass', capacity: 100, unitAmount: 333 },
    { id: 'student', name: 'Free pass', capacity: 100, unitAmount: 0 },
  ] } });
  const res = await checkout(mixed.deps, request({ lines: [
    { ticketTypeId: 'general', quantity: 3, attendees: [PERSON, PERSON, PERSON] },
    { ticketTypeId: 'student', quantity: 1, attendees: [PERSON] },
  ] }));
  assert.equal(res.statusCode, 200);
  assert.equal(mixed.db.read('ticket_orders', res.body.orderId).totalAmount, 999);
  assert.equal(mixed.db.ids('tickets').length, 0, 'free seats in a paid order also wait for payment');
});

test('public catalog exposes normalized overall windows without organizer-only data', async () => {
  const { deps } = setup({ catalogPatch: {
    salesStartAt: '2026-10-12T10:00:00-04:00', salesEndAt: '2026-10-13T18:00:00+02:00',
    updatedByUid: 'organizer-uid',
    ticketTypes: [{ id: 'general', name: 'Pass', capacity: 5, unitAmount: 2500,
      salesStartAt: '2026-10-12T15:00:00Z', salesEndAt: '2026-10-13T20:00:00Z' }],
  } });
  const res = response();
  await createTicketingCatalogHandler(deps)({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.salesStartAt, '2026-10-12T14:00:00.000Z');
  assert.equal(res.body.salesEndAt, '2026-10-13T16:00:00.000Z');
  assert.equal(res.body.ticketTypes[0].salesStartAt, '2026-10-12T15:00:00.000Z');
  assert.equal(res.body.ticketTypes[0].salesEndAt, '2026-10-13T20:00:00.000Z');
  assert.equal(res.body.salesEnabled, true);
  for (const field of ['capacity', 'revision', 'updatedByUid', 'commercialTermsConfirmed', 'stripeAccountId']) {
    assert.equal(Object.hasOwn(res.body, field), false, field);
  }
  assert.equal(Object.hasOwn(res.body.ticketTypes[0], 'capacity'), false);
});

test('public catalog uses null overall windows when unset and never exposes unpublished deadlines', async () => {
  for (const catalogPatch of [
    {},
    { published: false, salesStartAt: '2026-10-12T14:00:00Z', salesEndAt: '2026-10-13T16:00:00Z' },
    { salesStartAt: 'not-a-date' },
  ]) {
    const { deps } = setup({ catalogPatch });
    const res = response();
    await createTicketingCatalogHandler(deps)({ method: 'GET' }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.salesStartAt, null);
    assert.equal(res.body.salesEndAt, null);
    if (Object.keys(catalogPatch).length) assert.deepEqual(res.body.ticketTypes, []);
  }
});

test('public catalog omits unpublished, inactive, hidden, and organizer-only data', async () => {
  const { deps } = setup({ catalogPatch: { ticketTypes: [
    { id: 'general', name: 'Pass', capacity: 5, unitAmount: 2500 },
    { id: 'press', name: 'Private comp', capacity: 5, unitAmount: 0, visibility: 'hidden' },
    { id: 'old', name: 'Retired pass', capacity: 5, unitAmount: 2500, active: false },
  ] } });
  const res = response();
  await createTicketingCatalogHandler(deps)({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.mode, 'test');
  assert.equal(res.body.catalogRevision, 1);
  assert.deepEqual(res.body.ticketTypes.map((type) => type.id), ['general']);
  assert.equal(JSON.stringify(res.body).includes('acct_example'), false);
  assert.equal(res.body.ticketTypes[0].remaining, 5);
  assert.equal(res.body.taxAmount, 0);
  const unpublished = setup({ catalogPatch: { published: false } });
  const closed = await readTicketingCatalog(unpublished.deps);
  assert.deepEqual(closed.ticketTypes, []);
  assert.equal(closed.catalogRevision, null);
});

test('the catalog carries the registration questions only when the ticket page asks for them', async () => {
  const { deps, db } = setup();
  const read = async (query, over = {}) => {
    const res = response();
    await createTicketingCatalogHandler({ ...deps, ...over })({ method: 'GET', headers: {}, query }, res);
    assert.equal(res.statusCode, 200);
    assert.ok(res.body.ticketTypes.some((type) => type.id === 'general'));
    return res.body;
  };
  assert.equal((await read({ questions: '1' })).registrationForm, null);
  const form = { standard: { organization: { enabled: true, required: true, label: { es: 'Organización' } } }, custom: [], revision: 7 };
  await db.collection('config').doc('registration_form').set({ ...form, updatedAt: START });
  assert.deepEqual((await read({ questions: '1' })).registrationForm, form);
  assert.equal('registrationForm' in await read({}), false);
  // A failed read of the questions never hides the tickets.
  const broken = Object.assign(Object.create(db), {
    collection: (name) => (name === 'config' ? { doc: (id) => (id === 'registration_form' ? { get: async () => { throw new Error('unavailable'); } } : db.collection(name).doc(id)) } : db.collection(name)),
  });
  assert.equal('registrationForm' in await read({ questions: '1' }, { db: broken, log: { error() {} } }), false);
});

test('a signed-out catalog read carries only public types, with the before-sign-in setting', async () => {
  const types = [
    { id: 'general', name: 'Pass', capacity: 5, unitAmount: 2500, emailEndings: ['example.edu'] },
    { id: 'press', name: 'Private comp', description: 'Organizer only', capacity: 5, unitAmount: 0, visibility: 'hidden' },
    { id: 'old', name: 'Retired pass', capacity: 5, unitAmount: 1500, active: false },
  ];
  for (const showBeforeSignIn of [undefined, false, true]) {
    const { deps } = setup({ catalogPatch: { ticketTypes: types, ...(showBeforeSignIn === undefined ? {} : { showBeforeSignIn }) } });
    await deps.db.collection('ticket_promo_codes').doc('INSIDER').set({ kind: 'percent', value: 100, ticketTypeIds: ['general'], active: true });
    const res = response();
    // No Authorization header: the request a signed-out visitor's page makes.
    await createTicketingCatalogHandler(deps)({ method: 'GET', headers: {} }, res);
    assert.equal(res.statusCode, 200);
    // Existing catalogs have no setting and stay off.
    assert.equal(res.body.showBeforeSignIn, showBeforeSignIn === true);
    assert.deepEqual(res.body.ticketTypes.map(({ id, name, unitAmount, emailEndings }) => ({ id, name, unitAmount, emailEndings })),
      [{ id: 'general', name: 'Pass', unitAmount: 2500, emailEndings: ['example.edu'] }]);
    const sent = JSON.stringify(res.body);
    for (const secret of ['press', 'Private comp', 'Organizer only', 'Retired pass', 'INSIDER', 'acct_example']) {
      assert.equal(sent.includes(secret), false, `${secret} stays on the server`);
    }
  }
  const invalid = validateTicketCatalog({ ...setup().catalog, showBeforeSignIn: 'yes' });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.issues.some((issue) => issue.path === 'showBeforeSignIn'));
});

test('order status is owner and verified-email scoped before any provider work', async () => {
  const { deps, provider } = setup();
  const created = await checkout(deps);
  let reconciles = 0;
  provider.reconcileOrder = async () => { reconciles += 1; };
  const denied = await status(deps, { orderId: created.body.orderId }, 'bob');
  assert.equal(denied.statusCode, 404);
  assert.equal(reconciles, 0);
  assert.equal((await status(deps, { orderId: created.body.orderId }, 'unverified')).statusCode, 403);
  const owned = await status(deps, { orderId: created.body.orderId });
  assert.equal(owned.statusCode, 200);
  assert.equal(owned.body.totalAmount, 2500);
  assert.equal(owned.body.status, 'pending');
  assert.equal(owned.body.tickets.length, 0);
  assert.equal(reconciles, 1);
  for (let index = 0; index < 10; index += 1) {
    assert.equal((await status(deps, { orderId: created.body.orderId })).statusCode, 200);
  }
  assert.equal(reconciles, 1, 'serial polling serves durable state during the cooldown');
  assert.equal((await status(deps, { orderId: '../config/bootstrap' })).statusCode, 404);
});

test('recover by request ID requires the same purchaser without exposing attempt payloads', async () => {
  const { deps } = setup();
  const created = await checkout(deps);
  const own = await status(deps, { requestId: request().requestId });
  assert.equal(own.body.orderId, created.body.orderId);
  assert.equal(own.body.stripeRequest, undefined);
  assert.equal(own.body.purchaserUid, undefined);
  assert.equal((await status(deps, { requestId: request().requestId }, 'bob')).statusCode, 404);
});

test('only provider-confirmed hold transitions change inventory; paid refunds do not restock', async () => {
  const { deps, db } = setup();
  const created = await checkout(deps);
  const orderId = created.body.orderId;
  await transitionOrderInventory({ ...deps, orderId, to: 'sold', patch: { status: 'paid', paymentStatus: 'succeeded' } });
  await transitionOrderInventory({ ...deps, orderId, to: 'sold' });
  assert.equal(db.read('ticket_inventory', 'current').held, 0);
  assert.equal(db.read('ticket_inventory', 'current').sold, 1);
  assert.throws(() => inventoryTransitionPatch({ order: db.read('ticket_orders', orderId), inventory: db.read('ticket_inventory', 'current'), to: 'released' }), /organizer review/);
  const other = setup();
  const pending = await checkout(other.deps);
  await transitionOrderInventory({ ...other.deps, orderId: pending.body.orderId, to: 'released', patch: { status: 'expired', paymentStatus: 'expired' } });
  await transitionOrderInventory({ ...other.deps, orderId: pending.body.orderId, to: 'released' });
  assert.equal(other.db.read('ticket_inventory', 'current').held, 0);
  assert.equal(other.db.read('ticket_inventory', 'current').sold, 0);
  await assert.rejects(transitionOrderInventory({ ...other.deps, orderId: pending.body.orderId, to: 'sold' }), /organizer review/);
});

test('an in-flight API response cannot regress a webhook-confirmed paid order', async () => {
  const { deps, db } = setup({ async create({ db: current, params }) {
    await transitionOrderInventory({ db: current, orderId: params.metadata.eventRunnerOrderId, to: 'sold', patch: {
      status: 'paid', paymentStatus: 'succeeded', stripeSessionId: 'cs_test_confirmed',
    } });
    return makeSession(params);
  } });
  const result = await checkout(deps);
  assert.equal(result.body.status, 'paid');
  assert.equal(db.read('ticket_orders', result.body.orderId).stripeSessionId, 'cs_test_confirmed');
  assert.equal(db.read('ticket_inventory', 'current').sold, 1);
});

function freeRequest(requestId, quantity, prefix = requestId) {
  return request({ requestId, lines: [{ ticketTypeId: 'general', quantity,
    attendees: Array.from({ length: quantity }, (_, i) => ({ ...PERSON, email: `${prefix}-${i}@example.com` })),
  }] });
}

const FREE_CATALOG = { ticketTypes: [{ id: 'general', name: 'Free pass', unitAmount: 0, capacity: 100 }] };

test('permanent free seat budget stops repeated maximum orders after the hourly window and account recreation', async () => {
  const { deps, db, advance } = setup({ catalogPatch: FREE_CATALOG });
  const body = freeRequest('free-budget-first-0001', 20);
  const first = await checkout(deps, body);
  assert.equal(first.statusCode, 200);
  const writes = db.writes.length;
  const denied = await checkout(deps, freeRequest('free-budget-next-0002', 20));
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.body.error.code, 'free-seat-limit');
  assert.equal(db.writes.length, writes);
  advance(3600001);
  assert.equal((await checkout(deps, freeRequest('free-budget-next-0003', 1))).statusCode, 403);
  assert.equal((await checkout(deps, body)).body.orderId, first.body.orderId);
  await db.collection('users').doc('recreated-user').set({});
  await assert.rejects(reserveCommerceOrder({ ...deps, actor: { uid: 'recreated-user', email: 'ADA@EXAMPLE.COM' },
    request: freeRequest('free-budget-next-0004', 1) }), { code: 'free-seat-limit' });
  assert.equal(db.read('ticket_inventory', 'current').sold, 20);
  assert.equal(db.ids('tickets').length, 20);
});

test('concurrent free orders cannot exceed remaining seat budget and rejected inventory spends no budget', async () => {
  const { deps, db } = setup({ catalogPatch: FREE_CATALOG });
  assert.equal((await checkout(deps, freeRequest('free-budget-initial1', 19))).statusCode, 200);
  const results = await Promise.all([
    checkout(deps, freeRequest('free-budget-racing01', 1)),
    checkout(deps, freeRequest('free-budget-racing02', 1)),
  ]);
  assert.deepEqual(results.map((res) => res.statusCode).sort(), [200, 403]);
  assert.equal(db.read('ticket_inventory', 'current').sold, 20);
  const other = setup({ catalogPatch: { ...FREE_CATALOG, capacity: 1 } });
  assert.equal((await checkout(other.deps, freeRequest('free-budget-too-big', 2))).statusCode, 409);
  assert.equal(other.db.ids('ticket_inventory').length, 0);
  assert.equal((await checkout(other.deps, freeRequest('free-budget-valid01', 1))).statusCode, 200);
});

test('duplicate free recipients are rejected within and across orders and purchasers without disclosing ownership', async () => {
  const { deps, db } = setup({ catalogPatch: FREE_CATALOG });
  const duplicate = request({ lines: [{ ticketTypeId: 'general', quantity: 2,
    attendees: [PERSON, { ...PERSON, email: 'ADA@EXAMPLE.COM' }] }] });
  assert.equal((await checkout(deps, duplicate)).body.error.code, 'duplicate-free-recipient');
  assert.equal(db.ids('tickets').length, 0);
  const first = await checkout(deps);
  const writes = db.writes.length;
  const denied = await checkout(deps, request({ requestId: 'free-duplicate-other' }), 'bob');
  assert.equal(denied.body.error.code, 'duplicate-free-recipient');
  assert.equal(JSON.stringify(denied.body).includes(first.body.orderId), false);
  assert.equal(db.writes.length, writes);
});

test('free seats in mixed paid orders spend the same budget and malformed counters fail closed', async () => {
  const { deps, db } = setup({ catalogPatch: { ticketTypes: [
    ...FREE_CATALOG.ticketTypes,
    { id: 'student', name: 'Paid pass', unitAmount: 1000, capacity: 100 },
  ] } });
  assert.equal((await checkout(deps, freeRequest('mixed-budget-first01', 20))).statusCode, 200);
  const mixed = freeRequest('mixed-budget-second1', 1);
  mixed.lines.push({ ticketTypeId: 'student', quantity: 1, attendees: [PERSON] });
  assert.equal((await checkout(deps, mixed)).body.error.code, 'free-seat-limit');
  const budgetId = db.ids('ticket_inventory').find((id) => id.startsWith('free_budget_'));
  await db.collection('ticket_inventory').doc(budgetId).set({ allocated: -1 });
  assert.equal((await checkout(deps, freeRequest('mixed-budget-corrupt', 1))).statusCode, 503);
});

test('the catalog can lower the cumulative free budget and duplicates cannot hide in another type', async () => {
  const { deps, db } = setup({ catalogPatch: { maxPerOrder: 2, ticketTypes: [
    ...FREE_CATALOG.ticketTypes,
    { id: 'student', name: 'Other free pass', unitAmount: 0, capacity: 100 },
  ] } });
  const duplicate = request({ lines: [
    { ticketTypeId: 'general', quantity: 1, attendees: [PERSON] },
    { ticketTypeId: 'student', quantity: 1, attendees: [PERSON] },
  ] });
  assert.equal((await checkout(deps, duplicate)).body.error.code, 'duplicate-free-recipient');
  assert.equal((await checkout(deps, freeRequest('catalog-budget-first', 2))).statusCode, 200);
  assert.equal((await checkout(deps, freeRequest('catalog-budget-next1', 1))).body.error.code, 'free-seat-limit');
  assert.equal(db.read('ticket_inventory', 'current').sold, 2);
});

// ADR 0008 §5: answers given at checkout wait on the order's seats until claim.
const FORM = {
  standard: { organization: { enabled: true, required: false }, phone: { enabled: true }, dietary: { enabled: true, required: false } },
  custom: [], revision: 2,
};
const ANSWERS = { organization: ' Gazette ', phone: '+1 (201) 555-0123', dietary: { choices: ['Vegan'] } };
const CHECKED = { organization: 'Gazette', phone: { entered: '+1 (201) 555-0123', normalized: '+12015550123' }, dietary: { choices: ['Vegan'], other: null } };
const answered = (patch = {}, answers = ANSWERS) => request({
  formRevision: 2,
  lines: [{ ticketTypeId: 'general', quantity: 2, attendees: [{ ...PERSON, answers }, { ...PERSON, email: BOB.email }] }],
  ...patch,
});

test('checkout from a Spanish page keeps the questions in the Spanish words the purchaser saw', async () => {
  const { deps, db } = setup({ seed: { 'config/registration_form': FORM } });
  await db.collection('config').doc('event').set({ contentLanguages: { default: 'en', available: ['en', 'es'] } }, { merge: true });
  const res = await checkout(deps, answered({ lang: 'es' }));
  assert.equal(res.statusCode, 200);
  const questions = db.read('ticket_orders', res.body.orderId).registrationQuestions;
  assert.deepEqual(questions.map((question) => [question.label, question.language]), [
    ['Organización', 'es'], ['Número de teléfono', 'es'], ['Necesidades alimentarias', 'es'],
  ]);
});

test('checkout answers are checked against the live form and held only on the order seats', async () => {
  const { deps, db, calls } = setup({ seed: { 'config/registration_form': FORM } });
  const res = await checkout(deps, answered());
  assert.equal(res.statusCode, 200);
  const order = db.read('ticket_orders', res.body.orderId);
  assert.deepEqual(order.seats[0].answers, CHECKED);
  assert.equal(Object.hasOwn(order.seats[1], 'answers'), false);
  assert.equal(order.registrationFormRevision, 2);
  assert.deepEqual(order.registrationQuestions.map((question) => question.id), ['organization', 'phone', 'dietary']);
  // Never sent to Stripe or stored on the payment attempt.
  assert.equal(JSON.stringify(calls[0].params).includes('Gazette'), false);
  assert.equal(JSON.stringify(db.read('ticket_payment_attempts', order.attemptId)).includes('Gazette'), false);
  for (const phone of [ANSWERS.phone, CHECKED.phone.normalized]) {
    assert.equal(JSON.stringify(calls[0].params).includes(phone), false);
    assert.equal(JSON.stringify(db.read('ticket_payment_attempts', order.attemptId)).includes(phone), false);
  }
});

test('checkout without answers needs no registration form and adds no answer fields', async () => {
  const { deps, db } = setup();
  const res = await checkout(deps);
  const order = db.read('ticket_orders', res.body.orderId);
  assert.equal(Object.hasOwn(order, 'registrationFormRevision'), false);
  assert.equal(Object.hasOwn(order, 'registrationQuestions'), false);
  assert.equal(Object.hasOwn(order.seats[0], 'answers'), false);
});

test('checkout never requires the photo and directory answers, and drops one that a page still sends', async () => {
  const form = { ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: true, required: true }, directoryListing: { enabled: true, required: true } } };
  const { deps, db } = setup({ seed: { 'config/registration_form': form } });
  const res = await checkout(deps, request({ formRevision: 2, lines: [{ ticketTypeId: 'general', quantity: 2, attendees: [
    { ...PERSON, answers: ANSWERS }, { ...PERSON, email: BOB.email, answers: { organization: 'Ledger', photoConsent: false, directoryListing: 'public' } },
  ] }] }));
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const order = db.read('ticket_orders', res.body.orderId);
  assert.deepEqual(order.seats.map((seat) => seat.answers), [CHECKED, { organization: 'Ledger' }]);
  assert.deepEqual(order.registrationQuestions.map((question) => question.id), ['organization', 'phone', 'dietary']);
});

test('checkout answers against a changed form are refused before anything is reserved', async () => {
  for (const body of [answered({ formRevision: 1 }), (({ formRevision, ...rest }) => rest)(answered())]) {
    const { deps, db, calls } = setup({ seed: { 'config/registration_form': FORM } });
    const res = await checkout(deps, body);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.error.code, 'form-changed');
    assert.match(res.body.error.message, /questions changed/);
    assert.equal(db.ids('ticket_orders').length, 0);
    assert.equal(db.read('ticket_inventory', 'current'), undefined);
    assert.equal(calls.length, 0);
  }
});

test('invalid checkout answers are refused by seat and question', async () => {
  const { deps, db } = setup({ seed: { 'config/registration_form': FORM } });
  const res = await checkout(deps, request({ formRevision: 2, lines: [{ ticketTypeId: 'general', quantity: 2, attendees: [
    PERSON, { ...PERSON, email: BOB.email, answers: { jobTitle: 'Editor', organization: 'x'.repeat(201) } },
  ] }] }));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message,
    'lines.0.attendees.1.answers.jobTitle: This question is no longer asked.; lines.0.attendees.1.answers.organization: Use at most 200 characters.');
  assert.equal(db.ids('ticket_orders').length, 0);
});

test('blank checkout answers leave the seat to be answered later', async () => {
  const { deps, db } = setup({ seed: { 'config/registration_form': FORM } });
  const res = await checkout(deps, answered({}, { organization: '  ' }));
  const order = db.read('ticket_orders', res.body.orderId);
  assert.equal(Object.hasOwn(order.seats[0], 'answers'), false);
  assert.deepEqual(order.registrationQuestions, []);
});

test('a retry with different answers is a different request and cannot reuse the request ID', async () => {
  const { deps, db, calls } = setup({ seed: { 'config/registration_form': FORM } });
  const first = await checkout(deps, answered());
  const same = await checkout(deps, answered());
  assert.equal(same.body.orderId, first.body.orderId);
  const changed = await checkout(deps, answered({}, { ...ANSWERS, organization: 'Ledger' }));
  assert.equal(changed.statusCode, 409);
  assert.equal(changed.body.error.code, 'idempotency-conflict');
  assert.equal(calls.length, 1);
  assert.equal(db.read('ticket_orders', first.body.orderId).seats[0].answers.organization, 'Gazette');
});

test('free orders and comps hold answers the same way and the claim moves them to the attendee record', async () => {
  const { deps, db } = setup({
    seed: { 'config/registration_form': FORM },
    catalogPatch: { ticketTypes: [{ id: 'general', name: 'Full event pass', unitAmount: 0, capacity: 100 }] },
  });
  const res = await checkout(deps, answered());
  assert.equal(res.body.status, 'free');
  const ticketId = res.body.ticketIds[0];
  assert.equal(JSON.stringify(db.read('tickets', ticketId)).includes('Gazette'), false);
  await claimTicketsForUser({ ...deps, uid: ADA.uid, email: ADA.email, externalIds: [ticketId] });
  const record = db.read('ticket_answers', ticketId);
  assert.deepEqual(record.answers, CHECKED);
  assert.equal(record.uid, ADA.uid);
  assert.equal(Object.hasOwn(db.read('ticket_orders', res.body.orderId).seats[0], 'answers'), false);

  const comp = await createCompOrder({
    ...deps, actorUid: 'organizer-uid', ticketTypeId: 'general', attendees: [{ ...PERSON, email: 'cy@example.com', answers: ANSWERS }],
    requestId: 'organizer-comp-0002', reason: 'Speaker guest', formRevision: 2,
  });
  assert.deepEqual(comp.order.seats[0].answers, CHECKED);
  assert.equal(comp.order.registrationFormRevision, 2);
  await assert.rejects(createCompOrder({
    ...deps, actorUid: 'organizer-uid', ticketTypeId: 'general', attendees: [{ ...PERSON, email: 'di@example.com', answers: ANSWERS }],
    requestId: 'organizer-comp-0003', reason: 'Speaker guest', formRevision: 1,
  }), (err) => err.code === 'form-changed' && err.status === 409);
});

test('the organizer Stripe description replaces the event name and stays within Stripe limits (issue 1516)', () => {
  const order = {
    id: 'ord_1', eventId: 'evt', attemptId: 'att_1', currency: 'usd', purchaserEmail: 'ada@example.com',
    expiresAt: new Date(0).toISOString(), lines: [{ ticketTypeId: 'general', name: 'Full pass', unitAmount: 100, quantity: 1 }],
  };
  const params = checkoutRequestFor(order, 'https://event.example.com', {
    stripeDescription: '  Summit 2026  ', eventName: 'x'.repeat(600), siteId: 'er-example',
  });
  assert.equal(params.payment_intent_data.description, 'Summit 2026');
  assert.equal(params.line_items[0].price_data.product_data.description, 'Summit 2026');
  assert.equal(params.metadata.eventName.length, 500);
  assert.equal(params.metadata.siteId, 'er-example');
  assert.equal(params.metadata.eventRunnerOrderId, 'ord_1');
  assert.deepEqual(params.payment_intent_data.metadata, params.metadata);
});

test('a ticket type limited to email endings refuses other attendee emails, and staff comps skip it', async () => {
  const STUDENT = { id: 'student', name: 'Student', unitAmount: 0, capacity: 50, emailEndings: ['edu'] };
  const { deps, db } = setup({ catalogPatch: { ticketTypes: [{ id: 'general', name: 'Full event pass', unitAmount: 2500, capacity: 100 }, STUDENT] } });
  const student = (requestId, email) => request({ requestId, lines: [{ ticketTypeId: 'student', quantity: 1, attendees: [{ ...PERSON, email }] }] });

  const shown = (await readTicketingCatalog(deps)).ticketTypes.find((type) => type.id === 'student');
  assert.deepEqual(shown.emailEndings, ['edu']);

  for (const [requestId, email] of [['ending-refused-0001', 'ada@example.com'], ['ending-refused-0002', 'ada@edu.fake.com'], ['ending-refused-0003', 'ada@school.notedu']]) {
    const refused = await checkout(deps, student(requestId, email));
    assert.equal(refused.statusCode, 400);
    assert.equal(refused.body.error.code, 'email-ending-required');
    assert.equal(refused.body.error.message, 'Student tickets are only for email addresses ending in .edu.');
  }
  assert.equal(db.ids('ticket_orders').length, 0);

  const accepted = await checkout(deps, student('ending-accepted-0001', 'Ada@Dept.School.EDU'));
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.body.status, 'free');

  const comp = await createCompOrder({ ...deps, actorUid: 'organizer', ticketTypeId: 'student', attendees: [{ ...PERSON, email: 'press@example.com' }], requestId: 'organizer-comp-ending-0001', reason: 'Approved press access' });
  assert.equal(comp.status, 'free');

  // A promo preview prices placeholder seats with no emails; the rule waits for the reservation.
  const saved = validateTicketCatalog(db.read('ticket_catalog', 'current')).value;
  assert.equal(priceSelections({ catalog: saved, at: START, request: { lines: [{ ticketTypeId: 'student', quantity: 1, attendees: [{}] }] } }).totalAmount, 0);
});

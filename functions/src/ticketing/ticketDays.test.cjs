'use strict';

// The days a ticket admits on, from its type to the sold ticket (#2454).
const test = require('node:test');
const assert = require('node:assert/strict');
const { PERSON, catalog, request, setup, makeSession, checkout } = require('./commerceTestKit.cjs');
const { readTicketingCatalog, createCompOrder } = require('./stripeCheckout.cjs');
const { reconcileStripeOrder } = require('./stripeReconcile.cjs');

const EVENT = {
  name: 'Example event', historicalDemo: false, timezone: 'America/New_York',
  days: [
    { id: 'fri', label: 'Friday', date: '2026-10-16', startTime: '09:00', endTime: '17:00' },
    { id: 'sat', label: 'Saturday', date: '2026-10-17', startTime: '09:00', endTime: '17:00' },
  ],
};
const HOUR = 60 * 60 * 1000;
const typesOf = (patch) => ({ ticketTypes: catalog().ticketTypes.map((type) => (type.id === 'general' ? { ...type, ...patch } : type)) });
const withDays = (dayIds, patch = {}) => setup({ catalogPatch: typesOf({ dayIds, ...patch }), seed: { 'config/event': EVENT } });
const setType = (db, patch) => db.collection('ticket_catalog').doc('current').set(catalog({ revision: 2, ...typesOf(patch) }));

/** The provider's answer once the buyer has paid the order's Checkout Session. */
function paidProvider(provider, order) {
  const metadata = { eventRunnerOrderId: order.id, eventRunnerEventId: order.eventId, eventRunnerAttemptId: order.attemptId };
  return { ...provider, readFinancialState: async () => ({
    session: { ...makeSession({ metadata, line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: order.totalAmount } }], expires_at: 1 }),
      id: order.stripeSessionId, ui_mode: 'hosted_page', payment_method_types: ['card'], payment_intent: 'pi_days',
      total_details: { amount_discount: 0, amount_tax: 0, amount_shipping: 0 }, status: 'complete', payment_status: 'paid' },
    lineItems: [{ id: 'li_days', quantity: 1, amount_subtotal: order.totalAmount, amount_total: order.totalAmount, amount_tax: 0, amount_discount: 0,
      currency: 'usd', price: { unit_amount: order.totalAmount, currency: 'usd', recurring: null, product: { id: 'prod_days', metadata: { eventRunnerTicketTypeId: 'general' } } } }],
    paymentIntent: { id: 'pi_days', metadata, livemode: false, currency: 'usd', amount: order.totalAmount, status: 'succeeded', amount_received: order.totalAmount, latest_charge: 'ch_days' },
    refunds: [], disputes: [],
  }) };
}

test('a paid ticket keeps the days it was sold with when the type changes before payment and on every replay', async () => {
  const { deps, db, provider } = withDays(['fri']);
  const placed = await checkout(deps);
  assert.equal(placed.statusCode, 200, JSON.stringify(placed.body));
  await setType(db, { dayIds: ['sat'] });
  const order = db.read('ticket_orders', placed.body.orderId);
  const reconcile = () => reconcileStripeOrder({ db, provider: paidProvider(provider, order), orderId: order.id, now: deps.now });
  for (let pass = 0; pass < 2; pass += 1) {
    const result = await reconcile();
    assert.equal(result.exception, undefined);
    assert.deepEqual(db.read('tickets', order.ticketIds[0]).dayIds, ['fri']);
  }
  await setType(db, { dayIds: null });
  await reconcile();
  assert.deepEqual(db.read('tickets', order.ticketIds[0]).dayIds, ['fri']);
});

test('free and complimentary tickets take the days of their type; a type without days writes none', async () => {
  const free = withDays(['fri', 'sat'], { unitAmount: 0 });
  const placed = await checkout(free.deps);
  assert.deepEqual(free.db.read('tickets', placed.body.ticketIds[0]).dayIds, ['fri', 'sat']);

  const comp = withDays(['sat']);
  const issue = (ticketTypeId) => createCompOrder({ ...comp.deps, actorUid: 'operator', ticketTypeId, attendees: [PERSON],
    requestId: `comp-request-${ticketTypeId}`, reason: 'Guest', expectedRevision: 1 });
  assert.deepEqual(comp.db.read('tickets', (await issue('general')).ticketIds[0]).dayIds, ['sat']);
  assert.equal('dayIds' in comp.db.read('tickets', (await issue('student')).ticketIds[0]), false);
});

test('a ticket type stops selling when its last day ends, while the event goes on', async () => {
  const { deps, advance } = withDays(['fri']);
  const typeNow = async () => (await readTicketingCatalog(deps)).ticketTypes.find((type) => type.id === 'general');
  // Friday 5:00 PM in New York, the minute the day ends.
  advance(Date.parse('2026-10-16T21:00:00Z') - deps.now().getTime());
  assert.deepEqual([(await typeNow()).available, (await typeNow()).dayIds], [true, ['fri']]);
  advance(HOUR);
  assert.equal((await typeNow()).available, false);
  const late = await checkout(deps);
  assert.deepEqual([late.statusCode, late.body.error.code], [409, 'ticket-unavailable']);
  const whole = await checkout(deps, request({ lines: [{ ticketTypeId: 'student', quantity: 1, attendees: [PERSON] }] }));
  assert.equal(whole.statusCode, 200, JSON.stringify(whole.body));
});

test('one email holds one free ticket for each day, and none beside a free ticket for the whole event', async () => {
  const types = [['fri', ['fri']], ['sat', ['sat']], ['both', ['fri', 'sat']], ['whole', null]]
    .map(([id, dayIds]) => ({ ...catalog().ticketTypes[0], id, name: id, unitAmount: 0, dayIds }));
  const buyer = () => {
    const { deps, db } = setup({ catalogPatch: { ticketTypes: types }, seed: { 'config/event': EVENT } });
    let orders = 0;
    return { db, async order(...ids) {
      orders += 1;
      const res = await checkout(deps, request({ requestId: `free-days-request-${orders}`, lines: ids.map((ticketTypeId) => ({ ticketTypeId, quantity: 1, attendees: [PERSON] })) }));
      return res.statusCode === 200 ? 'ok' : res.body.error.code;
    } };
  };
  const refused = 'duplicate-free-recipient';
  const apart = buyer();
  assert.deepEqual([await apart.order('fri'), await apart.order('fri'), await apart.order('both'), await apart.order('whole'), await apart.order('sat'), await apart.order('sat')],
    ['ok', refused, refused, refused, 'ok', refused]);
  assert.equal(apart.db.ids('tickets').length, 2);
  const together = buyer();
  assert.deepEqual([await together.order('fri', 'both'), await together.order('fri', 'whole'), await together.order('fri', 'sat')], [refused, refused, 'ok']);
  const whole = buyer();
  assert.deepEqual([await whole.order('whole'), await whole.order('sat')], ['ok', refused]);
});

test('bank payment is offered only while it can clear before the first day that the tickets admit', async () => {
  const types = [['fri', ['fri']], ['sat', ['sat']], ['whole', null]].map(([id, dayIds]) => ({ ...catalog().ticketTypes[0], id, name: id, dayIds }));
  // Friday, October 16 is five business days after Friday, October 9.
  for (const [bought, lines, offered] of [
    ['2026-10-08T16:00:00Z', ['whole'], true],
    ['2026-10-09T02:00:00Z', ['fri'], true], // Thursday evening on the event's clock
    ['2026-10-09T03:30:00Z', ['fri'], false], // The hold ends on Friday in the event's time zone.
    ['2026-10-09T16:00:00Z', ['fri'], false],
    ['2026-10-09T16:00:00Z', ['whole'], false],
    ['2026-10-09T16:00:00Z', ['sat'], true],
    ['2026-10-09T16:00:00Z', ['fri', 'sat'], false],
    ['2026-10-10T16:00:00Z', ['sat'], true], // The weekend before does not count
    ['2026-10-12T16:00:00Z', ['sat'], false],
    ['2026-10-16T16:00:00Z', ['whole'], false],
  ]) {
    const { deps, calls, advance } = setup({ catalogPatch: { ticketTypes: types }, seed: { 'config/event': EVENT } });
    advance(Date.parse(bought) - deps.now().getTime());
    const placed = await checkout(deps, request({ lines: lines.map((ticketTypeId) => ({ ticketTypeId, quantity: 1, attendees: [PERSON] })) }));
    assert.equal(placed.statusCode, 200, JSON.stringify(placed.body));
    const { allowed_payment_method_types: methods, payment_method_options: options } = calls[0].params;
    assert.deepEqual([methods, options], offered
      ? [['card', 'link', 'us_bank_account'], { us_bank_account: { verification_method: 'instant' } }]
      : [['card', 'link'], undefined], `${bought} ${lines}`);
  }
});

test('a past event day does not stop bank payment for a later day', async () => {
  const event = { ...EVENT, days: [EVENT.days[0], { ...EVENT.days[1], date: '2026-10-31' }] };
  const { deps, calls, advance } = setup({ seed: { 'config/event': event } });
  advance(Date.parse('2026-10-17T16:00:00Z') - deps.now().getTime());
  const placed = await checkout(deps);
  assert.equal(placed.statusCode, 200, JSON.stringify(placed.body));
  assert.ok(calls[0].params.allowed_payment_method_types.includes('us_bank_account'));
});

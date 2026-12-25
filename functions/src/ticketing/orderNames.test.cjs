'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { orderWithoutNames, isOrderSettled, internals: { KEPT, REMOVED, KEPT_ON_SEAT } } = require('./orderNames.cjs');
const { reconcileStripeOrder } = require('./stripeReconcile.cjs');
const { sendOrderConfirmations } = require('./commerceEmail.cjs');
const { setup, catalog, checkout, request, makeSession, PERSON } = require('./commerceTestKit.cjs');

const AT = new Date('2027-11-01T00:00:00.000Z');
const NAMES = /ada@|"Ada"|"Example"|grace|hopper|uid-/i;

/** A paid order of a Friday ticket for two people, made by the real checkout and the real reconcile. */
async function paidOrder() {
  const site = setup({
    catalogPatch: { ticketTypes: catalog().ticketTypes.map((type) => (type.id === 'general' ? { ...type, dayIds: ['fri'] } : type)) },
    seed: { 'config/event': {
      name: 'Example event', historicalDemo: false, timezone: 'America/New_York',
      days: [{ id: 'fri', label: 'Friday', date: '2026-10-16', startTime: '09:00', endTime: '17:00' }],
    } },
  });
  const answer = await checkout(site.deps, request({
    lines: [{ ticketTypeId: 'general', quantity: 2, attendees: [PERSON, { firstName: 'Grace', lastName: 'Hopper', email: 'grace@example.com' }] }],
  }));
  assert.equal(answer.statusCode, 200, JSON.stringify(answer.body));
  const [id] = site.db.ids('ticket_orders');
  const order = site.db.read('ticket_orders', id);
  const { params } = site.calls[0];
  const state = {
    session: makeSession(params, { status: 'complete', payment_status: 'paid', payment_intent: 'pi_1', ui_mode: 'hosted_page', payment_method_types: ['card'], total_details: {} }),
    lineItems: params.line_items.map((line) => ({
      quantity: line.quantity, amount_subtotal: line.quantity * line.price_data.unit_amount, amount_total: line.quantity * line.price_data.unit_amount, currency: 'usd',
      price: { unit_amount: line.price_data.unit_amount, currency: 'usd', recurring: null, product: { metadata: line.price_data.product_data.metadata } },
    })),
    paymentIntent: { id: 'pi_1', metadata: params.metadata, livemode: false, currency: 'usd', amount: order.totalAmount, amount_received: order.totalAmount, status: 'succeeded', latest_charge: 'ch_1' },
    refunds: [], disputes: [],
  };
  const reconcile = () => reconcileStripeOrder({ db: site.db, orderId: id, provider: { ...site.provider, readFinancialState: async () => state }, now: () => AT });
  assert.equal((await reconcile()).status, 'paid');
  return { ...site, id, state, reconcile, order: () => site.db.read('ticket_orders', id) };
}

const refund = (id, amount, status = 'succeeded') => ({ id, amount, status, currency: 'usd', payment_intent: 'pi_1', created: 1 });

const notListed = (order) => Object.keys(order).filter((field) => ![...KEPT, ...REMOVED, 'seats'].includes(field));

test('every field of a paid order is listed as kept or removed', async () => {
  const site = await paidOrder();
  assert.deepEqual(notListed(site.order()), []);
  assert.deepEqual(KEPT.filter((field) => REMOVED.includes(field)), []);
  assert.deepEqual(Object.keys(site.order().seats[0]).filter((field) => !KEPT_ON_SEAT.includes(field)).sort(), ['email', 'firstName', 'lastName']);
});

test('an order without names keeps its money, and later refunds and disputes bring no ticket or email back', async () => {
  const site = await paidOrder();
  const before = site.order();
  await site.db.collection('ticket_orders').doc(site.id).set(orderWithoutNames(before, AT));
  for (const ticketId of before.ticketIds) await site.db.collection('tickets').doc(ticketId).delete();
  assert.doesNotMatch(JSON.stringify(site.order()), NAMES);
  assert.deepEqual(site.order().seats.map(({ dayIds }) => dayIds), [['fri'], ['fri']]);
  for (const field of ['totalAmount', 'currency', 'lines', 'stripePaymentIntentId', 'stripeChargeId', 'paidAt', 'createdAt']) assert.deepEqual(site.order()[field], before[field], field);

  site.state.refunds = [refund('re_1', 1000)];
  assert.equal((await site.reconcile()).complete, true);
  assert.deepEqual([site.order().refundStatus, site.order().refundedAmount, site.order().reconciliationException], ['partial', 1000, null]);
  site.state.disputes = [{ id: 'dp_1', amount: 100, currency: 'usd', status: 'needs_response', payment_intent: 'pi_1', livemode: false }];
  assert.equal((await site.reconcile()).exception.code, 'payment-disputed');
  site.state.refunds = [refund('re_1', 1000), refund('re_2', before.totalAmount - 1000)];
  site.state.disputes = [];
  await site.reconcile();
  assert.equal(site.order().status, 'refunded');

  assert.deepEqual(site.db.ids('tickets'), []);
  assert.doesNotMatch(JSON.stringify(site.order()), NAMES);
  const answer = await sendOrderConfirmations({
    db: site.db, orderId: site.id, getConfig: site.deps.getConfig, sendEmail: async () => assert.fail('no email'),
    env: { EVENT_STRIPE_MODE: 'test', EVENT_TICKETING_EVENT_ID: before.eventId, EVENT_STRIPE_ACCOUNT_ID: before.stripeAccountId },
  });
  assert.equal(answer.sent, 0);
});

test('an order that Stripe refused stays finished without its names', async () => {
  const { db, deps, provider } = setup({ create() { throw Object.assign(new Error('Refused'), { statusCode: 400, type: 'StripeInvalidRequestError' }); } });
  assert.equal((await checkout(deps)).body.error.code, 'checkout-refused');
  const [id] = db.ids('ticket_orders');
  const order = db.read('ticket_orders', id);
  assert.equal(isOrderSettled(order), true);
  assert.deepEqual(notListed(order), []);
  await db.collection('ticket_orders').doc(id).set(orderWithoutNames(order, AT));
  assert.equal((await reconcileStripeOrder({ db, orderId: id, provider, now: () => AT })).complete, true);
});

test('an order waits while its money is not final', () => {
  const paid = { status: 'paid', inventoryState: 'sold', refunds: [], disputes: [] };
  const cases = [
    [paid, true], [{ status: 'free', inventoryState: 'sold' }, true], [{ ...paid, status: 'refunded' }, true], [{ status: 'expired', inventoryState: 'released' }, true],
    [{ ...paid, status: 'pending', inventoryState: 'held' }, false], [{ ...paid, status: 'exception' }, false], [{ ...paid, inventoryState: 'held' }, false],
    [{ ...paid, refunds: [{ status: 'succeeded' }, { status: 'failed' }] }, true], [{ ...paid, refunds: [{ status: 'pending' }] }, false], [{ ...paid, refunds: [{ status: 'requires_action' }] }, false],
    [{ ...paid, disputes: [{ status: 'lost' }, { status: 'won' }] }, true], [{ ...paid, disputes: [{ status: 'under_review' }] }, false], [{ ...paid, disputes: [{ status: 'something_new' }] }, false],
  ];
  for (const [order, settled] of cases) assert.equal(isOrderSettled(order), settled, JSON.stringify(order));
});

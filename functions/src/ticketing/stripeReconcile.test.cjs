'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { reconcileStripeOrder } = require('./stripeReconcile.cjs');
const { drainTicketSyncQueue } = require('./sync.cjs');
const { recomputeEntitlement } = require('./entitlement.cjs');
const { publishTicketAccessPolicy } = require('./resourceGrants.cjs');

const T0 = new Date('2026-10-13T00:00:00.000Z');
const SCOPE = { name: 'stripe', externalEventId: 'conference-1', stripeAccountId: 'acct_fixture', livemode: false };
const ORDER = {
  id: 'ord_fixture', provider: 'stripe', eventId: 'conference-1', stripeAccountId: 'acct_fixture', livemode: false,
  attemptId: 'att_fixture', stripeSessionId: 'cs_test_fixture', stripePaymentIntentId: null,
  currency: 'usd', subtotalAmount: 3000, totalAmount: 3000, discountAmount: 0, taxAmount: 0, feeAmount: 0,
  lines: [{ ticketTypeId: 'general', ticketClass: 'General admission', name: 'General admission', quantity: 2, unitAmount: 1500, lineAmount: 3000 }],
  seats: [
    { externalId: 'ord_fixture_0_0', ticketTypeId: 'general', ticketClass: 'General admission', email: 'attendee@example.org', firstName: 'First', lastName: 'Guest', lineIndex: 0, seatIndex: 0 },
    { externalId: 'ord_fixture_0_1', ticketTypeId: 'general', ticketClass: 'General admission', email: 'other@example.org', firstName: 'Second', lastName: 'Guest', lineIndex: 0, seatIndex: 1 },
  ],
  ticketIds: ['ord_fixture_0_0', 'ord_fixture_0_1'], purchaserUid: 'purchaser', purchaserEmail: 'buyer@example.org',
  status: 'pending', paymentStatus: 'unpaid', inventoryState: 'held', createdAt: T0, source: 'checkout',
};
const METADATA = { eventRunnerOrderId: ORDER.id, eventRunnerEventId: ORDER.eventId, eventRunnerAttemptId: ORDER.attemptId };

function state() {
  return {
    session: { id: ORDER.stripeSessionId, metadata: METADATA, livemode: false, mode: 'payment', ui_mode: 'hosted_page',
      payment_method_types: ['card', 'link', 'us_bank_account'], payment_intent: 'pi_fixture', currency: 'usd', amount_total: 3000,
      amount_subtotal: 3000, total_details: { amount_discount: 0, amount_tax: 0, amount_shipping: 0 },
      status: 'complete', payment_status: 'paid', expires_at: T0.getTime() / 1000 + 3600,
      customer_details: { email: 'not-the-identity@example.org' }, client_secret: 'do-not-store' },
    lineItems: [{ id: 'li_fixture', quantity: 2, amount_subtotal: 3000, amount_total: 3000, amount_tax: 0, amount_discount: 0,
      currency: 'usd', price: { unit_amount: 1500, currency: 'usd', recurring: null,
        product: { id: 'prod_fixture', metadata: { eventRunnerTicketTypeId: 'general' } } } }],
    paymentIntent: { id: 'pi_fixture', metadata: METADATA, livemode: false, currency: 'usd', amount: 3000,
      status: 'succeeded', amount_received: 3000, latest_charge: 'ch_fixture' },
    refunds: [], disputes: [],
  };
}

function refund({ id = 're_fixture', amount = 3000, status = 'succeeded' } = {}) {
  return { id, amount, status, payment_intent: 'pi_fixture', currency: 'usd', created: T0.getTime() / 1000,
    metadata: { private: 'never-copy-refund-metadata' } };
}

function fixture({ order = ORDER } = {}) {
  const db = makeFakeDb({ 'config/event': { historicalDemo: false }, 'ticket_orders/ord_fixture': order,
    'ticket_inventory/current': { eventId: ORDER.eventId, held: 2, sold: 0, types: { general: { held: 2, sold: 0 } } } });
  const provider = { ...SCOPE, readFinancialState: async () => state() };
  const reconcile = () => reconcileStripeOrder({ db, provider, orderId: ORDER.id, now: () => T0 });
  return { db, provider, reconcile };
}

test('paid group order atomically converts its hold into individual tickets; replay preserves assignments and counts', async () => {
  const { db, reconcile } = fixture();
  const first = await reconcile();
  assert.equal(first.complete, true);
  assert.equal(first.tickets.length, 2);
  assert.equal(db.read('ticket_orders', ORDER.id).paymentStatus, 'succeeded');
  assert.deepEqual(db.read('ticket_inventory', 'current'), { eventId: ORDER.eventId, held: 0, sold: 2, types: { general: { held: 0, sold: 2 } } });
  assert.equal(first.tickets[0].email, 'attendee@example.org');
  assert.equal(first.tickets[1].email, 'other@example.org');
  assert.ok(first.tickets.every((ticket) => ticket.quantity === 1 && ticket.claimedByUid === null));
  await db.collection('tickets').doc(ORDER.ticketIds[0]).set({ claimedByUid: 'attendee', claimedAt: T0, checkedInAt: T0,
    email: 'corrected@example.org', firstName: 'Corrected' }, { merge: true });
  await reconcile();
  assert.equal(db.ids('tickets').length, 2);
  const ticket = db.read('tickets', ORDER.ticketIds[0]);
  assert.equal(ticket.claimedByUid, 'attendee');
  assert.equal(ticket.email, 'corrected@example.org');
  assert.deepEqual(ticket.checkedInAt, T0);
  assert.equal(db.read('ticket_inventory', 'current').sold, 2);
  const persisted = JSON.stringify({ order: db.read('ticket_orders', ORDER.id), ticket });
  assert.doesNotMatch(persisted, /do-not-store|not-the-identity/);
});

test('successful full refund invalidates every seat, keeps sold capacity, and preserves admin grants', async () => {
  const { db, provider, reconcile } = fixture();
  await reconcile();
  await db.collection('tickets').doc(ORDER.ticketIds[0]).set({ claimedByUid: 'attendee' }, { merge: true });
  await db.collection('tickets').doc(ORDER.ticketIds[1]).set({ claimedByUid: 'press' }, { merge: true });
  await db.collection('users').doc('attendee').set({ registrationStatus: 'approved', approvalSource: 'ticket' });
  await db.collection('users').doc('press').set({ registrationStatus: 'approved', approvalSource: 'admin' });
  await db.collection('config').doc('features').set({ autoApproveTicketHolders: true });
  await db.collection('config').doc('event').set({ days: [{ id: 'friday' }] }, { merge: true });
  await db.collection('cmsSchedule').doc('workshop').set({ dayId: 'friday' });
  const policy = { ...structuredClone(require('./__fixtures__/resource-policy.json')), provider: 'stripe', eventId: ORDER.eventId };
  const env = { EVENT_TICKETING_PROVIDER: 'stripe', EVENT_TICKETING_EVENT_ID: ORDER.eventId };
  const purchased = db.read('ticket_orders', ORDER.id);
  await publishTicketAccessPolicy({ db, policy, expectedRevision: 0, env });
  assert.deepEqual(db.read('ticket_access_grants', 'attendee').classIds, ['day']);
  assert.deepEqual(db.read('ticket_orders', ORDER.id), purchased);
  provider.readFinancialState = async () => ({ ...state(), refunds: [refund()] });
  const result = await reconcile();
  assert.ok(result.tickets.every((ticket) => ticket.status === 'refunded'));
  assert.equal(db.read('ticket_orders', ORDER.id).refundedAmount, 3000);
  assert.equal(db.read('ticket_orders', ORDER.id).status, 'refunded');
  assert.equal(db.read('ticket_inventory', 'current').sold, 2);
  await recomputeEntitlement({ db, uid: 'attendee', env });
  await recomputeEntitlement({ db, uid: 'press', env });
  assert.equal(db.read('users', 'attendee').registrationStatus, 'revoked');
  assert.equal(db.read('users', 'press').registrationStatus, 'approved');
  assert.deepEqual(db.read('ticket_access_grants', 'attendee').classIds, []);
  assert.deepEqual(db.read('ticket_access_grants', 'press').classIds, []);
});

// #1804: a site that imported its list before it sold tickets.
test('a person with an imported ticket buys a second one, and keeps access until both are gone', async () => {
  const { db, provider, reconcile } = fixture();
  const imported = { externalId: 'SHEET-7', orderId: 'SHEET-7', provider: 'manual', eventId: null, ticketClass: 'Member', email: 'attendee@example.org',
    firstName: 'First', lastName: 'Guest', status: 'valid', claimedByUid: 'attendee', checkedInAt: null, createdAt: T0, updatedAt: T0 };
  await db.collection('tickets').doc('SHEET-7').set(imported);
  await db.collection('users').doc('attendee').set({ registrationStatus: 'ticketed', approvalSource: null });
  const access = async () => {
    await recomputeEntitlement({ db, uid: 'attendee' });
    return db.read('users', 'attendee').registrationStatus;
  };
  await reconcile();
  await db.collection('tickets').doc(ORDER.ticketIds[0]).set({ claimedByUid: 'attendee' }, { merge: true });
  assert.equal(db.ids('tickets').length, 3);
  assert.deepEqual(db.read('tickets', 'SHEET-7'), imported, 'the sale changes nothing on the imported ticket');
  assert.equal(await access(), 'ticketed');

  // The money for the bought one goes back.
  provider.readFinancialState = async () => ({ ...state(), refunds: [refund()] });
  await reconcile();
  assert.equal(db.read('tickets', ORDER.ticketIds[0]).status, 'refunded');
  assert.deepEqual(db.read('tickets', 'SHEET-7'), imported);
  assert.equal(await access(), 'ticketed');

  // The other way round: staff cancel the imported one, and the bought one is valid.
  await db.collection('tickets').doc('SHEET-7').set({ status: 'cancelled' }, { merge: true });
  await db.collection('tickets').doc(ORDER.ticketIds[0]).set({ status: 'valid' }, { merge: true });
  assert.equal(await access(), 'ticketed');
  await db.collection('tickets').doc(ORDER.ticketIds[0]).set({ status: 'cancelled' }, { merge: true });
  assert.equal(await access(), 'revoked');
});

test('a successful full refund supersedes old failed refund attention but retains history and disputes', async () => {
  const { db, provider, reconcile } = fixture();
  const refunds = [refund({ id: 're_old', status: 'failed' }), refund({ id: 're_retry' })];
  provider.readFinancialState = async () => ({ ...state(), refunds });
  await reconcile();
  const order = db.read('ticket_orders', ORDER.id);
  assert.equal(order.refundStatus, 'full');
  assert.equal(order.refundedAmount, order.totalAmount);
  assert.equal(order.refunds.find((item) => item.id === 're_old').status, 'failed');
  assert.equal(order.reconciliationException, null);
  provider.readFinancialState = async () => ({ ...state(), refunds, disputes: [{ id: 'du_active', status: 'needs_response',
    payment_intent: 'pi_fixture', amount: 3000, currency: 'usd', livemode: false }] });
  assert.equal((await reconcile()).exception.code, 'payment-disputed');
});

test('partial successful refunds retain conservative attention for another failed refund', async () => {
  const { provider, reconcile } = fixture();
  provider.readFinancialState = async () => ({ ...state(), refunds: [
    refund({ id: 're_old', status: 'failed' }), refund({ id: 're_retry', amount: 500 }),
  ] });
  assert.equal((await reconcile()).exception.code, 'refund-needs-attention');
});

test('a known PaymentIntent cannot disappear or change before an expired hold is released', async () => {
  for (const paymentIntent of [null, 'pi_other']) {
    const { db, provider, reconcile } = fixture({ order: { ...ORDER, stripePaymentIntentId: 'pi_fixture', paymentStatus: 'pending',
      refunds: [{ id: 're_known', amount: 500, currency: 'usd', status: 'pending' }] } });
    provider.readFinancialState = async () => {
      const data = state();
      return { ...data, session: { ...data.session, status: 'expired', payment_status: 'unpaid', payment_intent: paymentIntent },
        paymentIntent: paymentIntent ? { ...data.paymentIntent, id: paymentIntent, status: 'canceled', amount_received: 0 } : null };
    };
    const result = await reconcile();
    assert.ok(result.exception);
    const order = db.read('ticket_orders', ORDER.id);
    assert.equal(order.stripePaymentIntentId, 'pi_fixture');
    assert.equal(order.refunds[0].id, 're_known');
    assert.equal(order.inventoryState, 'held');
    assert.equal(db.read('ticket_inventory', 'current').held, 2);
  }
});

test('historical demos refuse reconciliation before Stripe reads or order writes', async () => {
  const { db, provider, reconcile } = fixture();
  await db.collection('config').doc('event').set({ historicalDemo: true });
  let reads = 0;
  provider.readFinancialState = async () => { reads += 1; return state(); };
  const before = db.read('ticket_orders', ORDER.id);
  assert.equal((await reconcile()).writeBlocked, true);
  assert.equal(reads, 0);
  assert.deepEqual(db.read('ticket_orders', ORDER.id), before);
  assert.equal(db.ids('tickets').length, 0);
});

test('a demo freeze during the financial commit aborts ticket and inventory writes', async () => {
  const { db, provider, reconcile } = fixture();
  provider.readFinancialState = async () => {
    db.beforeCommit = async () => db.collection('config').doc('event').set({ historicalDemo: true });
    return state();
  };
  assert.equal((await reconcile()).writeBlocked, true);
  assert.equal(db.ids('tickets').length, 0);
  assert.equal(db.read('ticket_orders', ORDER.id).status, 'pending');
  assert.equal(db.read('ticket_inventory', 'current').held, 2);
});

test('amount-only partial refund requires an allocation and never guesses an attendee', async () => {
  const { db, provider, reconcile } = fixture();
  await reconcile();
  provider.readFinancialState = async () => ({ ...state(), refunds: [refund({ amount: 500 })] });
  const pending = await reconcile();
  assert.equal(pending.exception.code, 'refund-allocation-required');
  assert.ok(pending.tickets.every((ticket) => ticket.status === 'valid'));
  await db.collection('ticket_orders').doc(ORDER.id).set({ refundAllocations: { re_fixture: [ORDER.ticketIds[1]] } }, { merge: true });
  const allocated = await reconcile();
  assert.equal(allocated.tickets[0].status, 'valid');
  assert.equal(allocated.tickets[1].status, 'refunded');
  assert.equal(allocated.exception, undefined);
});

test('explicit preserve-admission allocation is honored only with its recorded decision', async () => {
  const { db, provider, reconcile } = fixture();
  provider.readFinancialState = async () => ({ ...state(), refunds: [refund({ amount: 500 })] });
  await db.collection('ticket_orders').doc(ORDER.id).set({ refundAllocations: { re_fixture: [] } }, { merge: true });
  assert.equal((await reconcile()).exception.code, 'refund-allocation-required');
  await db.collection('ticket_orders').doc(ORDER.id).set({ refundAllocationDecisions: { re_fixture: { preserveAdmission: true } } }, { merge: true });
  const result = await reconcile();
  assert.equal(result.exception, undefined);
  assert.ok(result.tickets.every((ticket) => ticket.status === 'valid'));
});

test('a later failed refund updates financial history without reviving invalidated admission', async () => {
  const { db, provider, reconcile } = fixture();
  provider.readFinancialState = async () => ({ ...state(), refunds: [refund()] });
  await reconcile();
  provider.readFinancialState = async () => ({ ...state(), refunds: [refund({ status: 'failed' })] });
  const result = await reconcile();
  assert.equal(db.read('ticket_orders', ORDER.id).refundedAmount, 0);
  assert.equal(result.exception.code, 'refund-needs-attention');
  assert.ok(result.tickets.every((ticket) => ticket.status === 'refunded'));
  assert.doesNotMatch(JSON.stringify(db.read('ticket_orders', ORDER.id)), /never-copy-refund-metadata/);
});

test('pending and requires-action refunds retain admission and expose their distinct financial states', async () => {
  for (const status of ['pending', 'requires_action', 'canceled']) {
    const { db, provider, reconcile } = fixture();
    provider.readFinancialState = async () => ({ ...state(), refunds: [refund({ status })] });
    const result = await reconcile();
    assert.ok(result.tickets.every((ticket) => ticket.status === 'valid'));
    assert.equal(db.read('ticket_orders', ORDER.id).refunds[0].status, status);
    assert.equal(db.read('ticket_orders', ORDER.id).refundedAmount, 0);
  }
});

test('confirmed unpaid expiration releases a hold exactly once without issuing tickets', async () => {
  const { db, provider, reconcile } = fixture();
  provider.readFinancialState = async () => {
    const data = state();
    return { ...data, session: { ...data.session, payment_status: 'unpaid', payment_intent: null, status: 'expired' }, paymentIntent: null };
  };
  await reconcile();
  await reconcile();
  assert.equal(db.ids('tickets').length, 0);
  assert.equal(db.read('ticket_orders', ORDER.id).inventoryState, 'released');
  assert.equal(db.read('ticket_orders', ORDER.id).status, 'expired');
  assert.equal(db.read('ticket_inventory', 'current').held, 0);
  assert.equal(db.read('ticket_inventory', 'current').sold, 0);
});

test('an expired hold gives its promo code uses back once; a paid order keeps them', async () => {
  const promo = { code: 'EARLY', kind: 'percent', value: 20, discountedSeats: 2, discountAmount: 600 };
  const expired = fixture({ order: { ...ORDER, promo } });
  await expired.db.collection('ticket_promo_codes').doc('EARLY').set({ code: 'EARLY', used: 3 });
  expired.provider.readFinancialState = async () => {
    const data = state();
    return { ...data, session: { ...data.session, payment_status: 'unpaid', payment_intent: null, status: 'expired' }, paymentIntent: null };
  };
  await expired.reconcile();
  await expired.reconcile();
  assert.equal(expired.db.read('ticket_promo_codes', 'EARLY').used, 1);

  const paid = fixture({ order: { ...ORDER, promo } });
  await paid.db.collection('ticket_promo_codes').doc('EARLY').set({ code: 'EARLY', used: 3 });
  await paid.reconcile();
  assert.equal(paid.db.read('ticket_promo_codes', 'EARLY').used, 3);
});

test('a released hold whose promo code was removed still releases', async () => {
  const { db, provider, reconcile } = fixture({ order: { ...ORDER, promo: { code: 'GONE', discountedSeats: 2 } } });
  provider.readFinancialState = async () => {
    const data = state();
    return { ...data, session: { ...data.session, payment_status: 'unpaid', payment_intent: null, status: 'expired' }, paymentIntent: null };
  };
  await reconcile();
  assert.equal(db.read('ticket_orders', ORDER.id).inventoryState, 'released');
  assert.equal(db.ids('ticket_promo_codes').length, 0);
});

// ACH Direct Debit through Checkout. Shapes and states follow Stripe's docs:
// the Checkout Session object (https://docs.stripe.com/api/checkout/sessions/object:
// `complete` with `unpaid` means "funds are not yet available"), delayed
// fulfillment (https://docs.stripe.com/checkout/fulfillment), and the ACH
// PaymentIntent, which "transitions to `processing`", then to `succeeded`, or to
// `requires_payment_method` if the bank rejects the debit
// (https://docs.stripe.com/payments/ach-direct-debit/accept-a-payment?payment-ui=checkout).
// A refused debit carries `last_payment_error`
// (https://docs.stripe.com/api/payment_intents/object#payment_intent_object-last_payment_error).
const REFUSED = { type: 'invalid_request_error', code: 'payment_intent_payment_attempt_failed' };
function achState(paymentIntentStatus, { paid = false, error = null } = {}) {
  const data = state();
  return { ...data,
    session: { ...data.session, payment_method_types: ['card', 'link', 'us_bank_account'],
      status: 'complete', payment_status: paid ? 'paid' : 'unpaid' },
    paymentIntent: { ...data.paymentIntent, payment_method_types: ['us_bank_account'], status: paymentIntentStatus,
      last_payment_error: error, amount_received: paid ? 3000 : 0 } };
}

test('a settling bank debit holds its seats, issues no ticket and waits for the webhook instead of polling', async () => {
  const { db, provider, reconcile } = fixture({ order: { ...ORDER, checkoutUrl: 'https://checkout.stripe.com/c/pay/example' } });
  provider.readFinancialState = async () => achState('processing');
  const result = await reconcile();
  assert.equal(result.paymentPending, false);
  assert.equal(db.ids('tickets').length, 0);
  const order = db.read('ticket_orders', ORDER.id);
  assert.equal(order.status, 'pending');
  assert.equal(order.paymentStatus, 'pending');
  assert.equal(order.checkoutStatus, 'complete');
  assert.equal(order.checkoutUrl, null);
  assert.equal(order.inventoryState, 'held');
  assert.equal(db.read('ticket_inventory', 'current').held, 2);
});

test('a completed Session waiting on the buyer is not reported as a settling bank debit', async () => {
  const { db, provider, reconcile } = fixture();
  provider.readFinancialState = async () => achState('requires_action');
  await reconcile();
  const order = db.read('ticket_orders', ORDER.id);
  assert.equal(order.status, 'pending');
  assert.equal(order.paymentStatus, 'unpaid');
  assert.equal(order.inventoryState, 'held');
  assert.equal(db.ids('tickets').length, 0);
});

test('a payment with no failed attempt never reads as failed, for a card or a bank debit', async () => {
  for (const sessionStatus of ['open', 'complete']) {
    for (const [intentStatus, paymentStatus] of [['requires_payment_method', 'unpaid'], ['requires_confirmation', 'unpaid'], ['requires_action', 'unpaid'], ['processing', 'pending']]) {
      for (const methods of [['card'], ['us_bank_account']]) {
        const { db, provider, reconcile } = fixture();
        provider.readFinancialState = async () => {
          const data = achState(intentStatus);
          return { ...data, session: { ...data.session, status: sessionStatus },
            paymentIntent: { ...data.paymentIntent, payment_method_types: methods } };
        };
        await reconcile();
        const order = db.read('ticket_orders', ORDER.id);
        const where = `${sessionStatus} ${intentStatus} ${methods[0]}`;
        assert.equal(order.status, 'pending', where);
        assert.equal(order.paymentStatus, paymentStatus, where);
        assert.equal(order.inventoryState, 'held', where);
      }
    }
  }
});

test('a payment read before its attempt finished keeps its seats and then gets its tickets', async () => {
  const { db, provider, reconcile } = fixture();
  provider.readFinancialState = async () => achState('requires_payment_method');
  await reconcile();
  assert.equal(db.read('ticket_inventory', 'current').held, 2);
  provider.readFinancialState = async () => achState('succeeded', { paid: true });
  await reconcile();
  const order = db.read('ticket_orders', ORDER.id);
  assert.equal(order.status, 'paid');
  assert.equal(order.reconciliationException, null);
  assert.equal(db.ids('tickets').length, 2);
});

test('a failed attempt on an open checkout reads as failed and keeps its seats for another try', async () => {
  const { db, provider, reconcile } = fixture();
  provider.readFinancialState = async () => {
    const data = achState('requires_payment_method', { error: REFUSED });
    return { ...data, session: { ...data.session, status: 'open' } };
  };
  await reconcile();
  const order = db.read('ticket_orders', ORDER.id);
  assert.equal(order.status, 'pending');
  assert.equal(order.paymentStatus, 'failed');
  assert.equal(order.inventoryState, 'held');
});

test('a settled bank debit issues the tickets once, whatever order its events arrive in', async () => {
  const { db, provider, reconcile } = fixture();
  provider.readFinancialState = async () => achState('processing');
  await reconcile();
  provider.readFinancialState = async () => achState('succeeded', { paid: true });
  for (let i = 0; i < 3; i += 1) await reconcile();
  // checkout.session.completed delivered last still reads the settled Session.
  await reconcile();
  const order = db.read('ticket_orders', ORDER.id);
  assert.equal(order.status, 'paid');
  assert.equal(order.paymentStatus, 'succeeded');
  assert.equal(order.inventoryState, 'sold');
  assert.equal(db.ids('tickets').length, 2);
  assert.deepEqual(db.read('ticket_inventory', 'current'), { eventId: ORDER.eventId, held: 0, sold: 2, types: { general: { held: 0, sold: 2 } } });
});

test('a refused bank debit fails the order and releases its seats and promo use once', async () => {
  const promo = { code: 'EARLY', kind: 'percent', value: 20, discountedSeats: 2, discountAmount: 600 };
  const { db, provider, reconcile } = fixture({ order: { ...ORDER, promo } });
  await db.collection('ticket_promo_codes').doc('EARLY').set({ code: 'EARLY', used: 3 });
  provider.readFinancialState = async () => achState('processing');
  await reconcile();
  provider.readFinancialState = async () => achState('requires_payment_method', { error: REFUSED });
  const first = await reconcile();
  assert.equal(first.paymentPending, false);
  for (let i = 0; i < 2; i += 1) await reconcile();
  const order = db.read('ticket_orders', ORDER.id);
  assert.equal(order.status, 'failed');
  assert.equal(order.paymentStatus, 'failed');
  assert.equal(order.inventoryState, 'released');
  assert.equal(db.ids('tickets').length, 0);
  assert.equal(db.read('ticket_promo_codes', 'EARLY').used, 1);
  assert.deepEqual(db.read('ticket_inventory', 'current'), { eventId: ORDER.eventId, held: 0, sold: 0, types: { general: { held: 0, sold: 0 } } });
});

test('a refused bank debit read before its completion event leaves no seat held', async () => {
  const { db, provider, reconcile } = fixture();
  provider.readFinancialState = async () => achState('requires_payment_method', { error: REFUSED });
  await reconcile();
  provider.readFinancialState = async () => achState('requires_payment_method', { error: REFUSED });
  await reconcile();
  assert.equal(db.read('ticket_orders', ORDER.id).status, 'failed');
  assert.equal(db.read('ticket_inventory', 'current').held, 0);
  assert.equal(db.ids('tickets').length, 0);
});

test('an expired Session with an unresolved or received payment cannot release held capacity', async () => {
  for (const paymentStatus of ['processing', 'succeeded', 'requires_action', 'requires_capture']) {
    const { db, provider, reconcile } = fixture();
    provider.readFinancialState = async () => {
      const data = state();
      return { ...data, session: { ...data.session, payment_status: 'unpaid', status: 'expired' },
        paymentIntent: { ...data.paymentIntent, status: paymentStatus } };
    };
    const result = await reconcile();
    assert.equal(result.exception.code, 'expiration-payment-conflict');
    assert.equal(db.read('ticket_inventory', 'current').held, 2);
    assert.equal(db.read('ticket_orders', ORDER.id).inventoryState, 'held');
    assert.equal(db.ids('tickets').length, 0);
  }
});

test('late payment after a released hold is an operator exception and cannot oversell', async () => {
  const { db, reconcile } = fixture({ order: { ...ORDER, inventoryState: 'released' } });
  const result = await reconcile();
  assert.equal(result.exception.code, 'payment-after-capacity-release');
  assert.equal(db.ids('tickets').length, 0);
  assert.equal(db.read('ticket_orders', ORDER.id).inventoryState, 'released');
});

test('Session association, currency, price, quantity and unsupported methods fail closed', async () => {
  const mutations = [
    (data) => { data.session.currency = 'eur'; },
    (data) => { data.session.metadata = { ...METADATA, eventRunnerAttemptId: 'another' }; },
    (data) => { data.session.id = 'cs_test_other'; },
    (data) => { data.session.amount_total = 1; },
    (data) => { data.session.payment_status = 'no_payment_required'; },
    (data) => { data.lineItems[0].price.unit_amount = 1; },
    (data) => { data.lineItems[0].quantity = 1; },
    (data) => { data.session.payment_method_types = ['card', 'klarna']; },
    (data) => { data.session.payment_method_types = []; },
  ];
  for (const mutate of mutations) {
    const { db, provider, reconcile } = fixture();
    provider.readFinancialState = async () => { const data = state(); mutate(data); return data; };
    const result = await reconcile();
    assert.ok(result.exception);
    assert.equal(db.ids('tickets').length, 0);
    assert.equal(db.read('ticket_inventory', 'current').held, 2);
  }
});

test('an expired reconciliation worker cannot overwrite a newer refund result', async () => {
  const { db, provider } = fixture();
  let entered;
  let release;
  const reading = new Promise((resolve) => { entered = resolve; });
  const delayed = new Promise((resolve) => { release = resolve; });
  let n = 0;
  provider.readFinancialState = async () => {
    n += 1;
    if (n === 1) { entered(); return delayed; }
    return { ...state(), refunds: [refund()] };
  };
  const first = reconcileStripeOrder({ db, provider, orderId: ORDER.id, now: () => T0 });
  await reading;
  const busy = await reconcileStripeOrder({ db, provider, orderId: ORDER.id, now: () => T0 });
  assert.equal(busy.complete, false);
  assert.equal(n, 1);
  await reconcileStripeOrder({ db, provider, orderId: ORDER.id, now: () => new Date(T0.getTime() + 6 * 60_000) });
  release(state());
  assert.equal((await first).complete, false);
  assert.equal(db.read('ticket_orders', ORDER.id).refundedAmount, 3000);
  assert.equal(db.read('tickets', ORDER.ticketIds[0]).status, 'refunded');
});

test('the queue retries when a superseded Stripe read reports a mismatch', async () => {
  const { db, provider } = fixture();
  const queue = db.collection('ticket_sync_queue').doc(ORDER.id);
  await queue.set({ orderId: ORDER.id, status: 'pending', provider: 'stripe', readyAt: T0, attempts: 0 });
  let at = T0;
  const now = () => at;
  const log = { error() {}, warn() {} };
  const reconcile = () => reconcileStripeOrder({ db, provider, orderId: ORDER.id, now, log });
  provider.ownsTicketPersistence = true;
  provider.fetchOrder = reconcile;
  provider.readFinancialState = async () => {
    at = new Date(T0.getTime() + 6 * 60_000);
    provider.readFinancialState = async () => { throw new Error('Stripe read failed'); };
    await assert.rejects(reconcile(), /Stripe reconciliation is temporarily unavailable/);
    const delayed = state();
    delayed.session.currency = 'eur';
    return delayed;
  };
  const alerts = [];
  const drain = () => drainTicketSyncQueue({ db, provider, now, log, notifyOperator: (event) => alerts.push(event) });

  const interrupted = await drain();
  assert.equal(interrupted.completed, 0);
  assert.equal(interrupted.retried, 1);
  const pending = (await queue.get()).data();
  assert.equal(pending.status, 'pending');
  assert.equal(pending.attempts, 0);
  assert.equal(db.read('ticket_orders', ORDER.id).reconciliationException, undefined);
  assert.deepEqual(alerts, []);

  provider.readFinancialState = async () => state();
  at = pending.readyAt;
  assert.equal((await drain()).completed, 1);
  assert.equal((await queue.get()).exists, false);
  assert.equal(db.read('ticket_orders', ORDER.id).paymentStatus, 'succeeded');
  assert.equal(db.read('ticket_inventory', 'current').sold, 2);
  assert.deepEqual(db.ids('tickets').sort(), ORDER.ticketIds);
});

test('a local cancellation racing with provider retrieval remains cancelled', async () => {
  const { db, provider, reconcile } = fixture();
  await reconcile();
  provider.readFinancialState = async () => {
    await db.collection('tickets').doc(ORDER.ticketIds[0]).set({ status: 'cancelled' }, { merge: true });
    return state();
  };
  await reconcile();
  assert.equal(db.read('tickets', ORDER.ticketIds[0]).status, 'cancelled');
});

test('disputes produce an operator exception without silently inventing an admission policy', async () => {
  const { provider, reconcile } = fixture();
  provider.readFinancialState = async () => ({ ...state(), disputes: [{ id: 'du_fixture', status: 'needs_response',
    payment_intent: 'pi_fixture', amount: 3000, currency: 'usd', livemode: false }] });
  const result = await reconcile();
  assert.equal(result.exception.code, 'payment-disputed');
  assert.ok(result.tickets.every((ticket) => ticket.status === 'valid'));
});

test('provider outage clears the lease and returns a redacted retryable error', async () => {
  const { db, provider, reconcile } = fixture();
  provider.readFinancialState = async () => { throw new Error('private provider failure content'); };
  await assert.rejects(reconcile(), (err) => err.message === 'Stripe reconciliation is temporarily unavailable.');
  assert.equal(db.read('ticket_orders', ORDER.id).reconciliationLease, null);
  assert.equal(db.ids('tickets').length, 0);
});

function refusedKey() {
  return Object.assign(new Error('Invalid API Key provided'), { statusCode: 401, type: 'StripeAuthenticationError' });
}

test('a refused key marks a pending order for staff, keeps its hold, and ends the connection', async () => {
  const { db, provider, reconcile } = fixture();
  provider.readFinancialState = async () => { throw refusedKey(); };
  const result = await reconcile();
  assert.equal(result.complete, true);
  assert.equal(result.exception.code, 'stripe-connection-ended');
  const order = db.read('ticket_orders', ORDER.id);
  assert.equal(order.status, 'exception');
  assert.equal(order.paymentStatus, 'unpaid');
  assert.equal(order.inventoryState, 'held');
  assert.equal(order.reconciliationException.code, 'stripe-connection-ended');
  assert.equal(order.reconciliationLease, null);
  assert.deepEqual(db.read('ticket_inventory', 'current'), { eventId: ORDER.eventId, held: 2, sold: 0, types: { general: { held: 2, sold: 0 } } });
  assert.equal(db.ids('tickets').length, 0);
  assert.equal(db.read('ticket_catalog', 'connection').ended, true);

  // After the key is replaced, the next reconcile reads the payment and clears the exception.
  provider.readFinancialState = async () => state();
  const recovered = await reconcile();
  assert.equal(recovered.complete, true);
  const paid = db.read('ticket_orders', ORDER.id);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.reconciliationException, null);
  assert.equal(db.ids('tickets').length, 2);
});

test('a refused key leaves a paid order paid and its tickets unchanged, with the exception for staff', async () => {
  const { db, provider, reconcile } = fixture();
  await reconcile();
  provider.readFinancialState = async () => { throw refusedKey(); };
  const result = await reconcile();
  assert.equal(result.exception.code, 'stripe-connection-ended');
  assert.equal(result.tickets.length, 2);
  const order = db.read('ticket_orders', ORDER.id);
  assert.equal(order.status, 'paid');
  assert.equal(order.paymentStatus, 'succeeded');
  assert.equal(order.reconciliationException.code, 'stripe-connection-ended');
  assert.ok(result.tickets.every((ticket) => ticket.status === 'valid'));
  assert.equal(db.read('ticket_inventory', 'current').sold, 2);
});

test('a refused key stays retryable when the connection marker cannot be written', async () => {
  const connection = require('./stripeConnection.cjs');
  const original = connection.endStripeConnection;
  connection.endStripeConnection = async () => { throw new Error('marker write failed'); };
  try {
    const { db, provider, reconcile } = fixture();
    provider.readFinancialState = async () => { throw refusedKey(); };
    await assert.rejects(reconcile(), (err) => err.message === 'Stripe reconciliation is temporarily unavailable.');
    const order = db.read('ticket_orders', ORDER.id);
    assert.equal(order.status, 'pending');
    assert.equal(order.reconciliationException, undefined);
    assert.equal(order.reconciliationLease, null);
  } finally {
    connection.endStripeConnection = original;
  }
});

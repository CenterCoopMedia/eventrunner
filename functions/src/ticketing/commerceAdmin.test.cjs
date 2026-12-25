'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { createTicketingCommerceAdminHandler, createTicketingCheckInHandler, createTicketingMyTicketsHandler } = require('./commerceAdmin.cjs');

const NOW = new Date('2026-10-13T12:00:00Z');
const provider = { name: 'stripe', externalEventId: 'synthetic-event', stripeAccountId: 'acct_synthetic', livemode: false };
const order = {
  id: 'order-1', provider: 'stripe', eventId: provider.externalEventId, stripeAccountId: provider.stripeAccountId, livemode: false,
  purchaserUid: 'buyer', purchaserEmail: 'buyer@example.org', currency: 'usd', totalAmount: 10000, subtotalAmount: 10000,
  paymentStatus: 'succeeded', status: 'paid', inventoryState: 'sold', refundStatus: 'none',
  stripePaymentIntentId: 'pi_synthetic', ticketIds: ['ticket-1', 'ticket-2'],
  seats: [{ externalId: 'ticket-1', email: 'first@example.org' }, { externalId: 'ticket-2', email: 'second@example.org' }],
  lines: [{ ticketTypeId: 'general', quantity: 2, unitAmount: 5000 }], createdAt: NOW, updatedAt: NOW,
};
const ticket = { externalId: 'ticket-1', provider: 'stripe', orderId: 'order-1', ticketTypeId: 'general', ticketClass: 'General', email: 'first@example.org', firstName: 'First', lastName: 'Guest', status: 'valid', claimedByUid: null, createdAt: NOW };
const getConfig = async () => ({ event: { historicalDemo: false } });
const auth = { async verifyIdToken(token) {
  if (token === 'missing') throw new Error('unauthorized');
  return { uid: token, email: `${token}@example.org`, email_verified: token !== 'unverified' };
} };
function dbFor(extra = {}) {
  return makeFakeDb({
    'config/bootstrap': { adminEmails: ['operator@example.org'], staffEmails: ['staff@example.org'] },
    'config/event': { historicalDemo: false }, 'ticket_orders/order-1': order,
    'tickets/ticket-1': ticket,
    'tickets/ticket-2': { ...ticket, externalId: 'ticket-2', email: 'second@example.org', firstName: 'Second' },
    'ticket_inventory/current': { eventId: provider.externalEventId, held: 0, sold: 2, types: { general: { held: 0, sold: 2 } } },
    ...extra,
  });
}
function resOf() {
  return { statusCode: 0, body: null, headers: {}, set(key, value) { this.headers[key] = value; return this; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
async function call(handler, body, user = 'staff', method = 'POST') {
  const res = resOf();
  await handler({ method, body, headers: { authorization: `Bearer ${user}` } }, res);
  return res;
}
function admin(db, extra = {}) { return createTicketingCommerceAdminHandler({ db, provider, auth, getConfig, now: () => NOW, log: { error() {} }, ...extra }); }
function checkIn(db) { return createTicketingCheckInHandler({ db, provider, auth, getConfig, now: () => NOW, log: { error() {} } }); }
/** The version an admin's order view confirms, read the way the page reads it. */
async function versionOf(db, orderId = 'order-1') {
  const view = await call(admin(db), { action: 'order', orderId });
  assert.equal(view.statusCode, 200, JSON.stringify(view.body));
  return view.body.confirmationVersion;
}
/** The version a check-in screen confirms for a correction: the scanned ticket's. */
async function ticketVersionOf(db, ticketId = 'ticket-1') {
  return (await call(checkIn(db), { action: 'checkIn', ticketId })).body.ticket.confirmationVersion;
}
function catalog(patch = {}) {
  return {
    schemaVersion: 1, revision: 1, published: false, salesPaused: false,
    commercialTermsConfirmed: true, currency: 'usd', capacity: 20, maxPerOrder: 20,
    refundPolicy: 'Contact the organizer before the event.', taxTreatment: 'not_collected',
    ticketTypes: [{ id: 'general', name: 'Full event pass', unitAmount: 5000, capacity: 20, active: true, visibility: 'public' }],
    ...patch,
  };
}

test('commerce roles are live, verified, and financial/catalog operations require an operator', async () => {
  const db = dbFor();
  for (const user of ['stranger', 'unverified']) {
    assert.equal((await call(admin(db), { action: 'orders' }, user)).statusCode, 403);
  }
  assert.equal((await call(admin(db), { action: 'orders' }, 'missing')).statusCode, 401);
  assert.equal((await call(admin(db), { action: 'issueComp' })).statusCode, 403);
  assert.equal((await call(admin(db), { action: 'pauseSales' })).statusCode, 403);
  assert.equal((await call(admin(db), { action: 'allocateRefund' })).statusCode, 403);
  await db.collection('config').doc('bootstrap').set({ adminEmails: [], staffEmails: [] });
  assert.equal((await call(admin(db), { action: 'orders' }, 'operator')).statusCode, 403);
});

test('the admin catalog reports a recorded Stripe disconnect to staff', async () => {
  const published = catalog({ published: true });
  const db = dbFor({ 'ticket_catalog/current': published });
  const handler = admin(db);
  const body = { action: 'catalog' };
  assert.equal((await call(handler, body)).body.connectionEnded, false);

  await db.collection('ticket_catalog').doc('connection').set({ ended: true, at: NOW });
  const response = await call(handler, body);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.connectionEnded, true);
  assert.deepEqual(response.body.catalog, published);
  assert.equal(response.body.inventory.sold, 2);
  assert.equal((await call(handler, body, 'stranger')).statusCode, 403);
});

test('a promo redemption report counts completed tickets by historical type and buyer across pages', async () => {
  const discounted = { ...order, promo: { code: 'EARLY', discountedSeats: 2 },
    lines: [
      { name: 'Original pass', ticketTypeId: 'general', quantity: 2, unitAmount: 4000, listUnitAmount: 5000 },
      { name: 'Other pass', ticketTypeId: 'other', quantity: 1, unitAmount: 5000 },
    ],
  };
  const holds = Object.fromEntries(Array.from({ length: 49 }, (_, index) => [
    `ticket_orders/held-${String(index).padStart(2, '0')}`, { ...discounted, inventoryState: 'held', paymentStatus: 'pending' },
  ]));
  const db = dbFor({ ...holds,
    'ticket_orders/elsewhere': { ...discounted, stripeAccountId: 'acct_other' },
    'ticket_orders/order-1': { ...discounted, checkoutUrl: 'private-attempt-fixture', purchaserUid: 'buyer-1',
      seats: [{ externalId: 'order-1_0_0', email: 'BUYER@example.org', answers: { organization: ' Gazette ' } }] },
    'ticket_orders/order-2': { ...discounted, purchaserEmail: 'second@example.org', refundStatus: 'full', status: 'refunded', purchaserUid: 'buyer-2',
      seats: [{ externalId: 'order-2_0_0', email: 'second@example.org' }, { externalId: 'order-2_0_1', email: 'second@example.org', answers: { organization: 'Gazette' } }] },
    'ticket_orders/order-4': { ...discounted, purchaserEmail: 'third@example.org', purchaserUid: 'buyer-3', seats: [
      { externalId: 'order-4_0_0', email: 'third@example.org', answers: { organization: 'Gazette' } },
      { externalId: 'order-4_0_1', email: 'third@example.org', answers: { organization: 'Ledger' } },
    ] },
    'ticket_answers/order-2_0_0': { answers: {} },
    'users/buyer-1': { organization: 'Profile News' },
    'users/buyer-2': { organization: 'Ledger' },
    'ticket_orders/order-3': { ...discounted, promo: { code: 'PRESS', discountedSeats: 2 } },
  });
  const handler = admin(db);
  const body = { action: 'promoRedemptions', code: 'early' };
  assert.equal((await call(handler, body, 'stranger')).statusCode, 403);
  const first = await call(handler, body);
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body, { redemptions: [], nextCursor: 'held-48' });
  const second = await call(handler, { ...body, cursor: first.body.nextCursor });
  const type = { id: 'general', name: 'Original pass', quantity: 2 };
  assert.equal(second.headers['Cache-Control'], 'private, no-store');
  assert.deepEqual(second.body, { redemptions: [
    { orderId: 'order-1', purchaserEmail: 'buyer@example.org', purchaserOrganization: 'Gazette', count: 2, types: [type] },
    { orderId: 'order-2', purchaserEmail: 'second@example.org', purchaserOrganization: 'Ledger', count: 2, types: [type] },
    { orderId: 'order-4', purchaserEmail: 'third@example.org', purchaserOrganization: '', count: 2, types: [type] },
  ], nextCursor: null });
  // After the buyer claims their seat, the answer lives in ticket_answers.
  await db.collection('ticket_orders').doc('order-1').set({ ...discounted, purchaserUid: 'buyer-1', seats: [{ externalId: 'order-1_0_0', email: 'buyer@example.org' }] });
  await db.collection('ticket_answers').doc('order-1_0_0').set({ answers: { organization: 'Claimed Press' } });
  const claimed = await call(handler, { ...body, cursor: first.body.nextCursor });
  assert.equal(claimed.body.redemptions[0].purchaserOrganization, 'Claimed Press');
});

test('order reads redact attempt/session credentials and isolate account/event/mode', async () => {
  const db = dbFor({ 'ticket_orders/order-1': { ...order, checkoutUrl: 'private-checkout', clientSecret: 'private-value', requestId: 'private-id' } });
  const own = await call(admin(db), { action: 'order', orderId: 'order-1' });
  assert.equal(own.statusCode, 200);
  assert.equal(own.body.tickets.length, 2);
  assert.equal(own.body.stripeDashboardUrl, 'https://dashboard.stripe.com/acct_synthetic/test/payments/pi_synthetic');
  assert.doesNotMatch(JSON.stringify(own.body), /private-value|private-checkout|private-id/);
  assert.equal(own.headers['Cache-Control'], 'private, no-store');
  for (const mismatch of [{ eventId: 'another-event' }, { stripeAccountId: 'acct_other' }, { livemode: true }]) {
    await db.collection('ticket_orders').doc('order-1').set({ ...order, ...mismatch });
    assert.equal((await call(admin(db), { action: 'order', orderId: 'order-1' })).statusCode, 404);
  }
});

test('order confirmation refuses a changed ticket before cancellation or resend', async () => {
  const db = dbFor();
  const orderId = 'order-1';
  const delivered = [];
  const handler = admin(db, { sendConfirmations: async ({ confirmedOrder }) => {
    delivered.push(confirmedOrder.tickets[0].email);
    return { sent: 1 };
  } });
  const get = () => call(handler, { action: 'order', orderId });
  const original = (await get()).body.confirmationVersion;
  await db.collection('tickets').doc('ticket-1').update({ email: 'replacement@example.test' });
  const before = db.writes.length;
  const cancel = { action: 'cancelTickets', orderId, ticketIds: ['ticket-1'], confirmed: true, reason: 'Attendee requested cancellation.' };
  const resend = { action: 'resend', orderId, resendsSeen: 0 };
  for (const body of [cancel, resend]) {
    const stale = await call(handler, { ...body, expectedVersion: original });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.body.error.code, 'stale-confirmation');
  }
  assert.equal(db.writes.length, before);
  assert.deepEqual(delivered, []);
  const expectedVersion = (await get()).body.confirmationVersion;
  assert.equal((await call(handler, { ...resend, expectedVersion })).statusCode, 200);
  assert.deepEqual(delivered, ['replacement@example.test']);
  assert.equal((await call(handler, { ...cancel, expectedVersion })).statusCode, 200);
  assert.equal(db.read('tickets', 'ticket-1').status, 'cancelled');
});

test('an order without names says when they went, and emails nobody', async () => {
  const { orderWithoutNames } = require('./orderNames.cjs');
  const db = dbFor({ 'ticket_orders/order-1': orderWithoutNames(order, NOW) });
  const sent = [];
  const handler = admin(db, { sendConfirmations: async (args) => { sent.push(args); return {}; } });
  const { body } = await call(handler, { action: 'order', orderId: 'order-1' });
  assert.deepEqual([body.order.namesDeletedAt, body.order.purchaserEmail], [NOW.toISOString(), '']);
  const res = await call(handler, { action: 'resend', orderId: 'order-1', resendsSeen: 0, expectedVersion: body.confirmationVersion });
  assert.deepEqual([res.statusCode, res.body.error.code, sent], [409, 'names-deleted', []]);
});

// #1790: the resend key was a request id minted in the browser, so a reload,
// a second tab or a second staff member sent every confirmation again.
test('a resend from one view is one round: a double, concurrent or second-staff press sends once; the next view sends again', async () => {
  const db = dbFor({ 'ticket_orders/order-1': { ...order, inventoryState: 'sold', status: 'paid' } });
  const keys = [];
  const handler = admin(db, { sendConfirmations: async ({ resendKey }) => {
    keys.push(resendKey);
    return { sent: 1 };
  } });
  const view = (await call(handler, { action: 'order', orderId: 'order-1' })).body;
  assert.equal(view.order.confirmationResends, 0);
  const resend = { action: 'resend', orderId: 'order-1', resendsSeen: view.order.confirmationResends, expectedVersion: view.confirmationVersion };
  const presses = await Promise.all([call(handler, resend), call(handler, resend), call(handler, resend, 'operator')]);
  assert.deepEqual(presses.map((res) => res.statusCode), [200, 200, 200]);
  assert.deepEqual([...new Set(keys)], ['resend-1']);
  const next = (await call(handler, { action: 'order', orderId: 'order-1' })).body;
  assert.equal(next.order.confirmationResends, 1);
  // The resend leaves the order's review version alone.
  assert.equal(next.confirmationVersion, view.confirmationVersion);
  await call(handler, { ...resend, resendsSeen: 1 });
  assert.equal(keys.at(-1), 'resend-2');
  assert.equal((await call(handler, { ...resend, resendsSeen: 5 })).statusCode, 409);
  assert.equal((await call(handler, { action: 'resend', orderId: 'order-1' })).statusCode, 400);
});

test('the order shows a failed cancellation email, and staff send it again to the address on the order', async () => {
  const noticeId = require('node:crypto').createHash('sha256').update('ticket-cancelled:ticket-1').digest('hex');
  const db = dbFor({
    'tickets/ticket-1': { ...ticket, status: 'cancelled' },
    [`admin_logs/${noticeId}`]: { action: 'ticketing.cancellation-notice-needs-attention', orderId: 'order-1', ticketIds: ['ticket-1'], at: NOW, uid: null, actorUid: null, reason: 'Refused.', details: { failed: 1, round: 0, unknown: false } },
  });
  const sent = [];
  const handler = admin(db, {
    env: { EVENT_TICKETING_PROVIDER: 'stripe', EVENT_PUBLIC_URL: 'https://event.example.org', EVENT_TICKETING_EVENT_ID: provider.externalEventId, EVENT_STRIPE_ACCOUNT_ID: provider.stripeAccountId, EVENT_STRIPE_MODE: 'test' },
    sendEmail: async (message) => { sent.push(message); return { status: 'sent' }; },
  });
  const view = (await call(handler, { action: 'order', orderId: 'order-1' })).body;
  assert.deepEqual(view.audit.map(({ id, resend }) => [id, resend]), [[noticeId, { kind: 'cancellation', round: 0, mayHaveArrived: false }]]);
  const body = { action: 'resendNotice', orderId: 'order-1', noticeId, seenRound: 0, expectedVersion: view.confirmationVersion };
  assert.equal((await call(handler, body, 'visitor')).statusCode, 403);
  assert.equal((await call(handler, { ...body, seenRound: undefined })).statusCode, 400);
  assert.equal((await call(handler, { ...body, expectedVersion: 'old' })).statusCode, 409);
  assert.equal(sent.length, 0);
  const answer = await call(handler, body);
  assert.deepEqual([answer.statusCode, answer.body.outcome, answer.body.audit[0].resend], [200, 'sent', null]);
  assert.deepEqual(sent.map(({ to }) => to), ['first@example.org']);
  const again = await call(handler, body);
  assert.deepEqual([again.statusCode, again.body.error.code], [409, 'resend-nothing']);
  assert.equal(sent.length, 1);
});

test('refresh reports an incomplete payment check and returns current details on retry', async () => {
  const orderId = 'order-1';
  const db = dbFor();
  let reconciliation = { complete: false, retryWithoutAttempt: true, tickets: [] };
  const handler = admin(db, {
    provider: { ...provider, async reconcileOrder(id) {
      assert.equal(id, orderId);
      return reconciliation;
    } },
  });
  const body = { action: 'reconcile', orderId };

  const incomplete = await call(handler, body);
  assert.equal(incomplete.statusCode, 409);
  assert.equal(incomplete.body.error.code, 'order-refresh-incomplete');
  assert.match(incomplete.body.error.message, /Refresh the order again/);

  await db.collection('ticket_orders').doc(orderId).update({ refundStatus: 'pending' });
  reconciliation = { complete: true, tickets: [] };
  const refreshed = await call(handler, body);
  assert.equal(refreshed.statusCode, 200);
  assert.equal(refreshed.body.order.refundStatus, 'pending');
  assert.equal(refreshed.body.tickets.length, 2);
});

test('cancellation requires confirmation, preserves money and capacity, and records an atomic audit', async () => {
  const db = dbFor();
  const body = { action: 'cancelTickets', orderId: 'order-1', ticketIds: ['ticket-1'], reason: 'Attendee requested cancellation.' };
  assert.equal((await call(admin(db), body)).statusCode, 400);
  assert.equal((await call(admin(db), { ...body, confirmed: true, expectedVersion: await versionOf(db) })).statusCode, 200);
  assert.equal((await db.collection('tickets').doc('ticket-1').get()).data().status, 'cancelled');
  assert.equal((await db.collection('tickets').doc('ticket-2').get()).data().status, 'valid');
  const updated = (await db.collection('ticket_orders').doc('order-1').get()).data();
  assert.equal(updated.totalAmount, 10000);
  assert.equal(updated.paymentStatus, 'succeeded');
  assert.equal((await db.collection('ticket_inventory').doc('current').get()).data().sold, 2);
  const audit = await db.collection('admin_logs').get();
  assert.equal(audit.size, 1);
  assert.equal(audit.docs[0].data().action, 'ticketing.tickets-cancelled');
});

test('a cancellation with no reviewed order version is refused and changes nothing', async () => {
  const db = dbFor();
  const before = db.writes.length;
  const body = { action: 'cancelTickets', orderId: 'order-1', ticketIds: ['ticket-1'], reason: 'Attendee requested cancellation.', confirmed: true };
  const refused = await call(admin(db), body, 'operator');
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.error.code, 'stale-confirmation');
  assert.equal(db.writes.length, before);
  assert.equal(db.read('tickets', 'ticket-1').status, 'valid');
  assert.deepEqual(db.read('ticket_orders', 'order-1'), order);
  assert.equal((await db.collection('admin_logs').get()).size, 0);
});

test('a failed ticket transaction cannot leave an audit or partial cancellation', async () => {
  const db = dbFor();
  const response = await call(admin(db), { action: 'cancelTickets', orderId: 'order-1', ticketIds: ['ticket-1', 'foreign-ticket'], reason: 'Correction', confirmed: true });
  assert.equal(response.statusCode, 404);
  assert.equal((await db.collection('tickets').doc('ticket-1').get()).data().status, 'valid');
  assert.equal((await db.collection('admin_logs').get()).size, 0);
});

test('claimed identity cannot be transferred through the attendee correction form', async () => {
  const db = dbFor({ 'tickets/ticket-1': { ...ticket, claimedByUid: 'first' } });
  const body = { action: 'updateAttendee', ticketId: 'ticket-1', firstName: 'Corrected', lastName: 'Guest', email: 'other@example.org', reason: 'Name correction' };
  assert.equal((await call(admin(db), body)).statusCode, 409);
  const allowed = await call(admin(db), { ...body, email: 'first@example.org' });
  assert.equal(allowed.statusCode, 200);
  assert.equal((await db.collection('tickets').doc('ticket-1').get()).data().firstName, 'Corrected');
  assert.equal((await db.collection('ticket_orders').doc('order-1').get()).data().seats[0].firstName, 'Corrected');
});

test('a new attendee email removes the answers staff entered for the first person', async () => {
  const held = { 'ticket_answer_holds/ticket-1': { answers: { organization: 'First News' }, holderEmail: ticket.email } };
  const db = dbFor(held);
  const body = { action: 'updateAttendee', ticketId: 'ticket-1', firstName: 'New', lastName: 'Guest', reason: 'Correction' };
  assert.equal((await call(admin(db), { ...body, email: ticket.email })).statusCode, 200);
  assert.ok(db.read('ticket_answer_holds', 'ticket-1'));
  assert.equal((await call(admin(db), { ...body, email: 'other@example.org' })).statusCode, 200);
  assert.equal(db.read('ticket_answer_holds', 'ticket-1'), undefined);
});

test('a ticket given to another person keeps its days', async () => {
  const db = dbFor({ 'tickets/ticket-1': { ...ticket, dayIds: ['fri'] }, 'ticket_orders/order-1': { ...order, seats: [{ ...order.seats[0], dayIds: ['fri'] }, order.seats[1]] } });
  const moved = await call(admin(db), { action: 'updateAttendee', ticketId: 'ticket-1', email: 'new@example.org', firstName: 'New', lastName: 'Guest', reason: 'Transfer' });
  assert.equal(moved.statusCode, 200, JSON.stringify(moved.body));
  assert.deepEqual([db.read('tickets', 'ticket-1').email, db.read('tickets', 'ticket-1').dayIds], ['new@example.org', ['fri']]);
  assert.deepEqual(db.read('ticket_orders', 'order-1').seats[0].dayIds, ['fri']);
});

test('two attendee corrections of different fields both keep their work', async () => {
  const db = dbFor();
  const expected = { email: ticket.email, firstName: ticket.firstName, lastName: ticket.lastName };
  const base = { action: 'updateAttendee', ticketId: 'ticket-1', email: ticket.email, reason: 'Correction', expected };
  assert.equal((await call(admin(db), { ...base, firstName: 'Corrected', lastName: ticket.lastName })).statusCode, 200);
  assert.equal((await call(admin(db), { ...base, firstName: ticket.firstName, lastName: 'Fixed' })).statusCode, 200);
  const saved = (await db.collection('tickets').doc('ticket-1').get()).data();
  assert.equal(saved.firstName, 'Corrected');
  assert.equal(saved.lastName, 'Fixed');
});

test('a stale attendee correction of the same field is refused and nothing is written', async () => {
  const db = dbFor();
  const expected = { email: ticket.email, firstName: ticket.firstName, lastName: ticket.lastName };
  const base = { action: 'updateAttendee', ticketId: 'ticket-1', email: ticket.email, lastName: ticket.lastName, reason: 'Correction', expected };
  assert.equal((await call(admin(db), { ...base, firstName: 'Corrected' })).statusCode, 200);
  const before = (await db.collection('tickets').doc('ticket-1').get()).data();
  const response = await call(admin(db), { ...base, firstName: 'Other' });
  assert.equal(response.statusCode, 409);
  assert.equal(response.body.error.code, 'edit-conflict');
  assert.deepEqual(response.body.error.fields, ['firstName']);
  assert.deepEqual((await db.collection('tickets').doc('ticket-1').get()).data(), before);
  assert.equal((await db.collection('admin_logs').get()).size, 1);
});

test('an attendee correction without expected overwrites as before', async () => {
  const db = dbFor();
  const base = { action: 'updateAttendee', ticketId: 'ticket-1', email: ticket.email, lastName: ticket.lastName, reason: 'Correction' };
  assert.equal((await call(admin(db), { ...base, firstName: 'Corrected' })).statusCode, 200);
  assert.equal((await call(admin(db), { ...base, firstName: 'Other' })).statusCode, 200);
  assert.equal((await db.collection('tickets').doc('ticket-1').get()).data().firstName, 'Other');
});

test('a seat given to another person loses the first person\'s registration answers; a name fix keeps them', async () => {
  const db = dbFor();
  const orderRef = db.collection('ticket_orders').doc('order-1');
  const order = (await orderRef.get()).data();
  await orderRef.update({ seats: order.seats.map((seat) => (seat.externalId === 'ticket-1' ? { ...seat, answers: { accessNeeds: 'Step-free stage.' } } : seat)) });
  const base = { action: 'updateAttendee', ticketId: 'ticket-1', firstName: 'Corrected', lastName: 'Guest', reason: 'Correction' };
  assert.equal((await call(admin(db), { ...base, lastName: ' ', email: ticket.email })).statusCode, 400, 'a last name is required');
  assert.equal((await call(admin(db), { ...base, email: ticket.email })).statusCode, 200);
  const seatOf = async () => (await orderRef.get()).data().seats.find((seat) => seat.externalId === 'ticket-1');
  assert.deepEqual((await seatOf()).answers, { accessNeeds: 'Step-free stage.' }, 'same person, same answers');
  assert.equal((await call(admin(db), { ...base, email: 'someone-else@example.org' })).statusCode, 200);
  assert.equal(Object.hasOwn(await seatOf(), 'answers'), false, 'answers never pass to a new holder');
});

test('a scan that is not a ticket code names the code field (issue 2622)', async () => {
  for (const ticketId of ['https://example.test/tickets/1', 'x'.repeat(201)]) {
    const refused = await call(checkIn(dbFor()), { action: 'checkIn', ticketId });
    assert.equal(refused.statusCode, 400);
    assert.equal(refused.body.error.message, 'ticketId: This is not a ticket code. Scan or enter the code again.');
  }
});

test('check-in is atomic under concurrent scans and only writes one admission audit', async () => {
  const db = dbFor();
  const handler = checkIn(db);
  const results = await Promise.all([call(handler, { action: 'checkIn', ticketId: 'ticket-1' }), call(handler, { action: 'checkIn', ticketId: 'ticket-1' })]);
  assert.deepEqual(results.map((result) => result.body.result).sort(), ['already_checked_in', 'checked_in']);
  assert.equal((await db.collection('admin_logs').get()).size, 1);
});

test('invalid, unpaid, refunded, and explicitly revoked admission is refused, and says why', async () => {
  for (const [why, extra] of Object.entries({
    cancelled: { 'tickets/ticket-1': { ...ticket, status: 'cancelled' } },
    refunded: { 'tickets/ticket-1': { ...ticket, status: 'refunded' } },
    unknown: { 'tickets/ticket-1': { ...ticket, status: null } },
    unpaid: { 'ticket_orders/order-1': { ...order, paymentStatus: 'unpaid' } },
    revoked: { 'tickets/ticket-1': { ...ticket, claimedByUid: 'revoked' }, 'users/revoked': { registrationStatus: 'revoked' } },
  })) {
    const db = dbFor(extra);
    const { result, why: given } = (await call(checkIn(db), { action: 'checkIn', ticketId: 'ticket-1' })).body;
    assert.deepEqual([result, given], ['invalid', why]);
    assert.equal((await db.collection('admin_logs').get()).size, 0);
  }
});

test('a correction of another person’s check-in is operator-only, explicit, and audited', async () => {
  const db = dbFor({ 'tickets/ticket-1': { ...ticket, checkedInAt: NOW } });
  const body = { action: 'undo', ticketId: 'ticket-1', reason: 'Scanned the wrong ticket.', confirmed: true };
  assert.equal((await call(checkIn(db), body)).statusCode, 403);
  assert.equal((await call(checkIn(db), { ...body, confirmed: false }, 'operator')).statusCode, 400);
  // A correction confirms the ticket the check-in screen showed.
  const unconfirmed = await call(checkIn(db), body, 'operator');
  assert.equal(unconfirmed.statusCode, 409);
  assert.equal(unconfirmed.body.error.code, 'stale-confirmation');
  assert.deepEqual(db.read('tickets', 'ticket-1').checkedInAt, NOW);
  assert.equal((await call(checkIn(db), { ...body, expectedVersion: await ticketVersionOf(db) }, 'operator')).body.result, 'corrected');
  assert.equal((await db.collection('tickets').doc('ticket-1').get()).data().checkedInAt, null);
  assert.equal((await db.collection('admin_logs').get()).docs[0].data().action, 'ticketing.check-in-corrected');
});

test('a volunteer takes back only their own latest check-in, and the history keeps both steps', async () => {
  const boot = { 'config/bootstrap': { adminEmails: ['operator@example.org'], staffEmails: ['staff@example.org', 'other@example.org'] }, 'config/event': EVENT_DAYS };
  const db = dbFor(boot);
  const scan = async (user, at = NOW) => (await call(checkInAt(db, at), SCAN, user)).body;
  const undo = (user, expectedVersion, over) => call(checkIn(db), { ...SCAN, action: 'undo', confirmed: true, expectedVersion, ...over }, user);
  const mine = (await scan('staff')).ticket;
  assert.equal(mine.undo, 'own');
  const theirs = (await scan('other')).ticket;
  assert.equal(theirs.undo, null);
  assert.equal((await scan('operator')).ticket.undo, 'operator');
  assert.equal((await undo('other', theirs.confirmationVersion)).statusCode, 403);
  assert.equal((await undo('staff', mine.confirmationVersion, { confirmed: false })).statusCode, 400);
  const answers = await Promise.all([undo('staff', mine.confirmationVersion), undo('staff', mine.confirmationVersion)]);
  assert.deepEqual(answers.map((answer) => answer.statusCode).sort(), [200, 409]);
  assert.equal(db.read('tickets', 'ticket-1').checkedInAt, null);
  const log = (await db.collection('admin_logs').get()).docs.map((doc) => doc.data());
  assert.deepEqual(log.map((row) => [row.action, row.actorUid, Boolean(row.at)]).sort(), [['ticketing.check-in-corrected', 'staff', true], ['ticketing.checked-in', 'staff', true]]);

  // Once another person checks the ticket in on a later day, the first person's arrival is not the latest.
  await scan('staff', '2027-05-13T14:00:00Z');
  await scan('other', '2027-05-14T14:00:00Z');
  const later = (await scan('staff', '2027-05-14T14:05:00Z')).ticket;
  assert.equal(later.undo, null);
  assert.equal((await undo('staff', later.confirmationVersion)).statusCode, 403);
  assert.equal(db.read('tickets', 'ticket-1').arrivals.length, 2);
});

test('check-in correction refuses a new scan under the confirmed ticket ID', async () => {
  const db = dbFor({ 'tickets/ticket-1': { ...ticket, checkedInAt: NOW } });
  const handler = checkIn(db);
  const scan = { action: 'checkIn', ticketId: 'ticket-1' };
  const undo = { action: 'undo', ticketId: scan.ticketId, reason: 'Scanned the wrong ticket.', confirmed: true };
  const original = (await call(handler, scan)).body.ticket.confirmationVersion;
  const checkedInAt = new Date(NOW.getTime() + 1000);
  await db.collection('tickets').doc('ticket-1').update({ checkedInAt });
  const before = db.writes.length;
  const stale = await call(handler, { ...undo, expectedVersion: original }, 'operator');
  assert.equal(stale.statusCode, 409);
  assert.equal(db.writes.length, before);
  assert.deepEqual(db.read('tickets', 'ticket-1').checkedInAt, checkedInAt);
  const expectedVersion = (await call(handler, scan)).body.ticket.confirmationVersion;
  assert.equal((await call(handler, { ...undo, expectedVersion }, 'operator')).statusCode, 200);
  assert.equal(db.read('tickets', 'ticket-1').checkedInAt, null);
});

const EVENT_DAYS = { historicalDemo: false, timezone: 'America/New_York', days: [{ id: 'one', date: '2027-05-13' }, { id: 'two', date: '2027-05-14' }] };
/** Check-in at a moment of its own, for an event with these days. */
function checkInAt(db, instant) {
  return createTicketingCheckInHandler({ db, provider, auth, getConfig, now: () => new Date(instant), log: { error() {} } });
}
const SCAN = { action: 'checkIn', ticketId: 'ticket-1' };
const arrivalTimes = (db) => (db.read('tickets', 'ticket-1').arrivals || []).map(({ at }) => new Date(at).toISOString());

test('a ticket is checked in once for each event day', async () => {
  const db = dbFor({ 'config/event': EVENT_DAYS });
  const scan = async (instant) => (await call(checkInAt(db, instant), SCAN)).body;
  assert.equal((await scan('2027-05-13T13:00:00Z')).result, 'checked_in');
  // 11:30 PM in New York is still day one, although it is May 14 in UTC.
  assert.equal((await scan('2027-05-14T03:30:00Z')).result, 'already_checked_in');
  const second = await scan('2027-05-14T13:00:00Z');
  assert.equal(second.result, 'checked_in');
  assert.deepEqual(second.ticket.arrivals, ['2027-05-13T13:00:00.000Z', '2027-05-14T13:00:00.000Z']);
  assert.equal(second.ticket.checkedInAt, '2027-05-14T13:00:00.000Z');
  // After midnight on the last day the event has no new day to admit for.
  assert.equal((await scan('2027-05-15T05:00:00Z')).result, 'already_checked_in');
  assert.deepEqual(arrivalTimes(db), ['2027-05-13T13:00:00.000Z', '2027-05-14T13:00:00.000Z']);
  assert.equal((await db.collection('admin_logs').get()).size, 2);
});

test('a check-in before the event counts for its first day', async () => {
  const db = dbFor({ 'config/event': EVENT_DAYS });
  assert.equal((await call(checkInAt(db, '2027-05-12T22:00:00Z'), SCAN)).body.result, 'checked_in');
  assert.equal((await call(checkInAt(db, '2027-05-13T13:00:00Z'), SCAN)).body.result, 'already_checked_in');
  assert.equal((await call(checkInAt(db, '2027-05-14T13:00:00Z'), SCAN)).body.result, 'checked_in');
});

test('an evening that runs past midnight counts as the day it started', async () => {
  const scans = async (days, instants) => {
    const db = dbFor({ 'config/event': { ...EVENT_DAYS, days } });
    const results = [];
    for (const instant of instants) results.push((await call(checkInAt(db, instant), SCAN)).body.result);
    return results;
  };
  const day = (id, date, startTime) => ({ id, date, startTime, endTime: '23:59' });
  // New York: 11 PM on day one, then 12:30, 3:59 and 4:00 AM on day two.
  assert.deepEqual(await scans([day('one', '2027-05-13', '09:00'), day('two', '2027-05-14', '09:00')],
    ['2027-05-14T03:00:00Z', '2027-05-14T04:30:00Z', '2027-05-14T07:59:00Z', '2027-05-14T08:00:00Z']),
  ['checked_in', 'already_checked_in', 'already_checked_in', 'checked_in']);
  // A day that starts at 3 AM opens then.
  assert.deepEqual(await scans([day('one', '2027-05-13', '09:00'), day('two', '2027-05-14', '03:00')],
    ['2027-05-14T03:00:00Z', '2027-05-14T06:59:00Z', '2027-05-14T07:00:00Z']),
  ['checked_in', 'already_checked_in', 'checked_in']);
});

test('a main day and an evening event on one date are two event days', async () => {
  const days = [{ id: 'main', date: '2027-05-13', startTime: '08:30', endTime: '17:00' },
    { id: 'evening', date: '2027-05-13', startTime: '17:30', endTime: '19:30' }, { id: 'two', date: '2027-05-14', startTime: '09:00', endTime: '17:00' }];
  const db = dbFor({ 'config/event': { ...EVENT_DAYS, days } });
  const results = [];
  // New York: 8 AM, 4:59 PM, 5:10 PM before the evening starts, 7 PM, and 8 AM on day two, before its start.
  for (const instant of ['2027-05-13T12:00:00Z', '2027-05-13T20:59:00Z', '2027-05-13T21:10:00Z', '2027-05-13T23:00:00Z', '2027-05-14T12:00:00Z']) {
    results.push((await call(checkInAt(db, instant), SCAN)).body.result);
  }
  assert.deepEqual(results, ['checked_in', 'already_checked_in', 'checked_in', 'already_checked_in', 'checked_in']);
});

test('a day that opens inside the repeated autumn hour admits a ticket once', async () => {
  const days = [{ id: 'late', date: '2027-11-07', startTime: '00:00', endTime: '01:30' }, { id: 'later', date: '2027-11-07', startTime: '01:30', endTime: '04:00' }];
  const db = dbFor({ 'config/event': { ...EVENT_DAYS, days } });
  const results = [];
  // New York reads 1:10, 1:40, then 1:10 and 1:40 again.
  for (const instant of ['2027-11-07T05:10:00Z', '2027-11-07T05:40:00Z', '2027-11-07T06:10:00Z', '2027-11-07T06:40:00Z']) {
    results.push((await call(checkInAt(db, instant), SCAN)).body.result);
  }
  assert.deepEqual(results, ['checked_in', 'checked_in', 'already_checked_in', 'already_checked_in']);
});

test('a ticket checked in before arrivals were listed keeps its arrival', async () => {
  const old = { ...ticket, checkedInAt: new Date('2027-05-13T13:00:00Z'), checkedInByUid: 'staff' };
  const db = dbFor({ 'config/event': EVENT_DAYS, 'tickets/ticket-1': old });
  const same = (await call(checkInAt(db, '2027-05-13T14:00:00Z'), SCAN)).body;
  assert.equal(same.result, 'already_checked_in');
  assert.deepEqual(same.ticket.arrivals, ['2027-05-13T13:00:00.000Z']);
  assert.equal((await call(checkInAt(db, '2027-05-14T13:00:00Z'), SCAN)).body.result, 'checked_in');
  assert.deepEqual(arrivalTimes(db), ['2027-05-13T13:00:00.000Z', '2027-05-14T13:00:00.000Z']);
  assert.equal(db.read('tickets', 'ticket-1').arrivals[0].byUid, 'staff');
});

test('an undo removes the latest arrival, keeps the earlier day and lets the ticket in again', async () => {
  const db = dbFor({ 'config/event': EVENT_DAYS });
  await call(checkInAt(db, '2027-05-13T13:00:00Z'), SCAN);
  const dayTwo = checkInAt(db, '2027-05-14T13:00:00Z');
  const { ticket: scanned } = (await call(dayTwo, SCAN)).body;
  const undo = { ...SCAN, action: 'undo', reason: 'Scanned the wrong ticket.', confirmed: true, expectedVersion: scanned.confirmationVersion };
  const undone = (await call(dayTwo, undo, 'operator')).body;
  assert.equal(undone.result, 'corrected');
  assert.deepEqual(undone.ticket.arrivals, ['2027-05-13T13:00:00.000Z']);
  assert.equal(undone.ticket.checkedInAt, '2027-05-13T13:00:00.000Z');
  // A repeated undo carries the old version, so it cannot remove day one.
  assert.equal((await call(dayTwo, undo, 'operator')).statusCode, 409);
  const log = (await db.collection('admin_logs').get()).docs.map((doc) => doc.data()).find((row) => row.action === 'ticketing.check-in-corrected');
  assert.equal(log.details.arrival, '2027-05-14T13:00:00.000Z');
  assert.equal((await call(dayTwo, SCAN)).body.result, 'checked_in');
});

test('two scans at the same moment on day two record one arrival', async () => {
  const db = dbFor({ 'config/event': EVENT_DAYS });
  await call(checkInAt(db, '2027-05-13T13:00:00Z'), SCAN);
  const dayTwo = checkInAt(db, '2027-05-14T13:00:00Z');
  const results = await Promise.all([call(dayTwo, SCAN), call(dayTwo, SCAN)]);
  assert.deepEqual(results.map((result) => result.body.result).sort(), ['already_checked_in', 'checked_in']);
  assert.equal(arrivalTimes(db).length, 2);
});

// Friday, May 14 is day two in EVENT_DAYS; the ticket is for day one only.
const DAY_ONE = { ...ticket, dayIds: ['one'] };
const ON_DAY_ONE = '2027-05-13T13:00:00Z';
const ON_DAY_TWO = '2027-05-14T13:00:00Z';
const logsOf = async (db) => (await db.collection('admin_logs').get()).docs.map((doc) => doc.data());

test('a day ticket admits on its day, and a wrong day checks nobody in without a reason', async () => {
  const db = dbFor({ 'config/event': EVENT_DAYS, 'tickets/ticket-1': DAY_ONE });
  const right = (await call(checkInAt(db, ON_DAY_ONE), SCAN)).body;
  assert.deepEqual([right.result, right.today], ['checked_in', 'one']);
  // 12:30 AM in New York still belongs to day one.
  assert.equal((await call(checkInAt(db, '2027-05-14T04:30:00Z'), SCAN)).body.result, 'already_checked_in');
  const wrong = (await call(checkInAt(db, ON_DAY_TWO), SCAN)).body;
  assert.deepEqual([wrong.result, wrong.today, wrong.ticket.dayIds], ['wrong_day', 'two', ['one']]);
  assert.equal(arrivalTimes(db).length, 1);
  assert.equal((await logsOf(db)).length, 1);
});

test('a wrong-day admission needs a reason and the ticket staff saw, and keeps reason, person and time', async () => {
  const db = dbFor({ 'config/event': EVENT_DAYS, 'tickets/ticket-1': DAY_ONE });
  const door = checkInAt(db, ON_DAY_TWO);
  const { ticket: seen } = (await call(door, SCAN)).body;
  const admit = { ...SCAN, reason: 'The day one workshop was full.', expectedVersion: seen.confirmationVersion };
  assert.equal((await call(door, { ...admit, reason: '  ' })).statusCode, 400);
  assert.equal((await call(door, { ...admit, expectedVersion: undefined })).statusCode, 409);
  assert.equal(arrivalTimes(db).length, 0);
  const admitted = (await call(door, admit)).body;
  assert.equal(admitted.result, 'checked_in');
  const wrongDays = [{ at: '2027-05-14T13:00:00.000Z', day: 'two', reason: admit.reason }];
  assert.deepEqual(admitted.ticket.wrongDays, wrongDays);
  const order = (await call(admin(db), { action: 'order', orderId: 'order-1' })).body;
  assert.deepEqual(order.tickets.find(({ id }) => id === 'ticket-1').wrongDays, wrongDays);
  const { id: _id, resend: _resend, ...entry } = order.audit.find(({ action }) => action === 'ticketing.admitted-wrong-day');
  assert.deepEqual(entry, {
    action: 'ticketing.admitted-wrong-day', actorUid: 'staff', actorEmail: 'staff@example.org', at: '2027-05-14T13:00:00.000Z',
    reason: admit.reason, ticketIds: ['ticket-1'], dayIds: ['one'], day: 'two',
  });
  // Undo removes this arrival and its reason from the ticket; the audit trail keeps both.
  const undone = (await call(door, { ...SCAN, action: 'undo', reason: 'Wrong person.', confirmed: true, expectedVersion: admitted.ticket.confirmationVersion }, 'operator')).body;
  assert.deepEqual([undone.ticket.arrivals, undone.ticket.wrongDays], [[], []]);
  assert.equal((await logsOf(db)).length, 2);
});

test('a double press or a retry of a wrong-day admission records one arrival', async () => {
  const db = dbFor({ 'config/event': EVENT_DAYS, 'tickets/ticket-1': DAY_ONE });
  const door = checkInAt(db, ON_DAY_TWO);
  const { ticket: seen } = (await call(door, SCAN)).body;
  const admit = { ...SCAN, reason: 'Moved by the organizers.', expectedVersion: seen.confirmationVersion };
  const pressed = await Promise.all([call(door, admit), call(door, admit)]);
  assert.deepEqual(pressed.map(({ body }) => body.result).sort(), ['already_checked_in', 'checked_in']);
  assert.equal((await call(door, admit)).body.result, 'already_checked_in');
  assert.equal((await call(door, SCAN)).body.result, 'already_checked_in');
  assert.equal(arrivalTimes(db).length, 1);
  assert.equal((await logsOf(db)).length, 1);
});

test('a reason never admits a refunded ticket, and is not kept when the day is right', async () => {
  const refunded = dbFor({ 'config/event': EVENT_DAYS, 'tickets/ticket-1': { ...DAY_ONE, status: 'refunded' } });
  assert.equal((await call(checkInAt(refunded, ON_DAY_TWO), { ...SCAN, reason: 'Let in.' })).body.result, 'invalid');
  const db = dbFor({ 'config/event': EVENT_DAYS, 'tickets/ticket-1': DAY_ONE });
  assert.deepEqual((await call(checkInAt(db, ON_DAY_ONE), { ...SCAN, reason: 'Let in.' })).body.ticket.wrongDays, []);
});

test('a wrong-day scan offers the other ticket of the same person for today', async () => {
  const other = (extra) => ({ 'tickets/ticket-2': { ...ticket, externalId: 'ticket-2', ticketClass: 'Day two', dayIds: ['two'], ...extra } });
  const offered = async (extra) => (await call(checkInAt(
    dbFor({ 'config/event': EVENT_DAYS, 'tickets/ticket-1': DAY_ONE, ...other(extra) }), ON_DAY_TWO), SCAN)).body.otherTicket;
  assert.deepEqual(await offered({}), { id: 'ticket-2', ticketClass: 'Day two' });
  assert.deepEqual(await offered({ dayIds: null }), { id: 'ticket-2', ticketClass: 'Day two' });
  // One address can hold tickets for several people.
  assert.equal(await offered({ firstName: 'Someone else' }), null);
  assert.equal(await offered({ dayIds: ['one'] }), null);
  assert.equal(await offered({ status: 'cancelled' }), null);
  assert.equal(await offered({ checkedInAt: new Date('2027-05-14T12:00:00Z') }), null);
});

test('the door reads which event day counts now', async () => {
  const today = async (event, instant) => (await call(checkInAt(dbFor({ 'config/event': event }), instant), { action: 'today' })).body.today;
  assert.equal(await today(EVENT_DAYS, '2027-05-14T07:59:00Z'), 'one');
  assert.equal(await today(EVENT_DAYS, '2027-05-14T08:00:00Z'), 'two');
  assert.equal(await today({ historicalDemo: false }, ON_DAY_ONE), null);
});

test('staff read how many valid tickets name an event day', async () => {
  const db = dbFor({ 'tickets/a': DAY_ONE, 'tickets/b': { ...DAY_ONE, dayIds: ['one', 'two'] }, 'tickets/c': { ...DAY_ONE, status: 'void' }, 'tickets/d': ticket, 'tickets/ticket-1': { ...DAY_ONE, dayIds: ['two'] } });
  const count = (dayId) => call(createTicketingCommerceAdminHandler({ db, provider, auth }), { action: 'dayTickets', dayId }, 'staff');
  assert.deepEqual((await count('one')).body, { count: 2 });
  assert.equal((await count(undefined)).statusCode, 400);
});

test('an attendee reads the days of a ticket, never a wrong-day reason or who gave it', async () => {
  const held = { ...DAY_ONE, claimedByUid: 'holder', checkedInAt: NOW, checkedInByUid: 'staff', arrivals: [{ at: NOW, byUid: 'staff', wrongDay: { day: 'two', reason: 'Private note.' } }] };
  const db = dbFor({ 'tickets/ticket-1': held });
  const res = await call(createTicketingMyTicketsHandler({ db, provider, auth }), {}, 'holder');
  assert.deepEqual(res.body.tickets[0].dayIds, ['one']);
  assert.doesNotMatch(JSON.stringify(res.body), /Private note|wrongDay|"staff"/);
});

test('staff cannot cancel a used ticket and demos cannot mutate admission', async () => {
  const body = { action: 'cancelTickets', orderId: 'order-1', ticketIds: ['ticket-1'], reason: 'Requested', confirmed: true };
  const used = dbFor({ 'tickets/ticket-1': { ...ticket, checkedInAt: NOW } });
  const usedRefused = await call(admin(used), { ...body, expectedVersion: await versionOf(used) });
  assert.equal(usedRefused.statusCode, 403);
  assert.equal(usedRefused.body.error.code, 'forbidden');
  const demo = dbFor({ 'config/event': { historicalDemo: true } });
  assert.equal((await call(admin(demo), { ...body, expectedVersion: await versionOf(demo) }, 'operator')).statusCode, 403);
  assert.equal((await call(checkIn(demo), { action: 'checkIn', ticketId: 'ticket-1' })).statusCode, 403);
});

test('partial refunds require a successful provider record and explicit admission allocation', async () => {
  const db = dbFor({ 'ticket_orders/order-1': { ...order, refundStatus: 'partial', refundedAmount: 1000, refunds: [{ id: 're_synthetic', amount: 1000, currency: 'usd', status: 'succeeded' }], reconciliationException: { code: 'refund-allocation-required' } } });
  const body = { action: 'allocateRefund', orderId: 'order-1', refundId: 're_synthetic', ticketIds: [], preserveAdmission: true, reason: 'Price adjustment; attendee keeps access.', confirmed: true };
  const response = await call(admin(db), { ...body, expectedVersion: await versionOf(db) }, 'operator');
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.tickets[0].status, 'valid');
  assert.deepEqual(response.body.order.refundAllocations.re_synthetic, []);
  assert.equal(response.body.order.reconciliationException, null);
  const again = await call(admin(db), { ...body, expectedVersion: await versionOf(db) }, 'operator');
  assert.equal(again.statusCode, 409);
  assert.equal(again.body.error.code, 'conflict');
  const pending = dbFor({ 'ticket_orders/order-1': { ...order, refunds: [{ id: 're_synthetic', amount: 1000, currency: 'usd', status: 'pending' }] } });
  const unsettled = await call(admin(pending), { ...body, ticketIds: ['ticket-1'], preserveAdmission: false, expectedVersion: await versionOf(pending) }, 'operator');
  assert.equal(unsettled.statusCode, 409);
  assert.equal(unsettled.body.error.code, 'conflict');
});

test('filtered pagination advances through examined rows without leaking another account', async () => {
  const at = (minutes) => new Date(NOW.getTime() + minutes * 60000);
  // Id order (1, 3, 5) differs from creation order, so an id-ordered list fails here.
  const db = dbFor({
    'ticket_orders/order-1': { ...order, createdAt: at(4) },
    'ticket_orders/order-2': { ...order, id: 'order-2', paymentStatus: 'unpaid', createdAt: at(3) },
    'ticket_orders/order-3': { ...order, id: 'order-3', createdAt: at(1) },
    'ticket_orders/order-4': { ...order, id: 'order-4', stripeAccountId: 'acct_other', createdAt: at(0) },
    'ticket_orders/order-5': { ...order, id: 'order-5', createdAt: at(1) },
  });
  const pages = async (body) => {
    const ids = [];
    let cursor;
    do {
      const res = await call(admin(db), { action: 'orders', limit: 1, paymentStatus: 'succeeded', ...body, ...(cursor ? { cursor } : {}) });
      assert.equal(res.statusCode, 200);
      ids.push(...res.body.orders.map((row) => row.id));
      cursor = res.body.nextCursor;
    } while (cursor);
    return ids;
  };
  // Newest first by default; equal times break on the id in the same direction.
  assert.deepEqual(await pages({}), ['order-1', 'order-5', 'order-3']);
  assert.deepEqual(await pages({ created: 'newest' }), ['order-1', 'order-5', 'order-3']);
  assert.deepEqual(await pages({ created: 'oldest' }), ['order-3', 'order-5', 'order-1']);
  // The newest-first scan ends on another account's order: an empty last page that ends the list.
  const last = await call(admin(db), { action: 'orders', limit: 1, paymentStatus: 'succeeded', cursor: { createdAt: at(1).toISOString(), id: 'order-3' } });
  assert.deepEqual(last.body.orders, []);
  assert.equal(last.body.nextCursor, null);
  const first = await call(admin(db), { action: 'orders', limit: 1 });
  assert.deepEqual(first.body.nextCursor, { createdAt: at(4).toISOString(), id: 'order-1' });
  for (const bad of [{ created: 'id' }, { cursor: 'order-1' }, { cursor: { createdAt: 'later', id: 'order-1' } }, { cursor: { createdAt: NOW.toISOString(), id: 'a/b' } }]) {
    assert.equal((await call(admin(db), { action: 'orders', ...bad })).statusCode, 400);
  }
});

test('a search reads every order and ticket before it answers', async () => {
  const seed = {};
  for (let i = 0; i < 600; i += 1) {
    const n = String(i).padStart(3, '0');
    const last = i === 599;
    seed[`ticket_orders/sale-${n}`] = { ...order, id: `sale-${n}`, purchaserEmail: last ? 'late@example.org' : 'crowd@example.org', createdAt: new Date(NOW.getTime() - i * 1000) };
    seed[`tickets/seat-${n}`] = { ...ticket, externalId: `seat-${n}`, orderId: `sale-${n}`, email: last ? 'nunez@example.org' : 'crowd@example.org', firstName: last ? 'Ana' : 'Guest', lastName: last ? 'Núñez' : 'Crowd' };
  }
  const db = dbFor(seed);
  const find = async (action, body) => (await call(admin(db), { action, ...body })).body;
  for (const search of ['nunez ana', 'nunez@example.org', 'seat-599', 'sale-599']) {
    const { tickets, nextCursor } = await find('tickets', { search });
    assert.deepEqual([tickets.map((row) => row.id), nextCursor], [['seat-599'], null], search);
  }
  for (const search of ['late@example.org', 'sale-599']) {
    const { orders, nextCursor } = await find('orders', { search });
    assert.deepEqual([orders.map((row) => row.id), nextCursor], [['sale-599'], null], search);
  }
  assert.deepEqual(await find('tickets', { search: 'nobody' }), { tickets: [], nextCursor: null });
  // A search with many matches still answers one page at a time, each ticket once.
  const ids = [];
  let cursor;
  do {
    const page = await find('tickets', { search: 'crowd', limit: 50, ...(cursor ? { cursor } : {}) });
    ids.push(...page.tickets.map((row) => row.id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual([ids.length, new Set(ids).size], [599, 599]);
});

test('My tickets requires verified identity and returns only that identity without purchaser data', async () => {
  const db = dbFor({ 'tickets/ticket-1': { ...ticket, claimedByUid: 'first' }, 'tickets/ticket-2': { ...ticket, externalId: 'ticket-2', claimedByUid: 'second' } });
  const handler = createTicketingMyTicketsHandler({ db, provider, auth });
  assert.equal((await call(handler, {}, 'unverified')).statusCode, 403);
  const result = await call(handler, {}, 'first');
  assert.equal(result.body.tickets.length, 1);
  assert.equal(result.body.tickets[0].externalId, 'ticket-1');
  assert.doesNotMatch(JSON.stringify(result.body), /buyer@example|10000|stripeAccountId|second@example/);
});

test('My tickets batches unique Stripe order reads for the claimed page and still checks order scope', async () => {
  const rows = Array.from({ length: 52 }, (_, index) => {
    const id = `claimed-${String(index).padStart(2, '0')}`;
    return [`tickets/${id}`, { ...ticket, externalId: id, claimedByUid: 'first', orderId: '../invalid' }];
  });
  const setOrder = (index, orderId, extra) => Object.assign(rows[index][1], { orderId }, extra);
  setOrder(0, 'order-1');
  setOrder(1, 'wrong-event');
  setOrder(2, 'order-2');
  setOrder(3, 'order-1');
  setOrder(4, 'missing');
  setOrder(5, 'wrong-account');
  setOrder(6, 'wrong-mode');
  setOrder(7, 'manual-order', { provider: 'manual' });
  setOrder(8, 'second-account-order', { claimedByUid: 'second' });
  setOrder(51, 'next-page-order');
  const db = dbFor({ ...Object.fromEntries(rows),
    'ticket_orders/order-2': { ...order, id: 'order-2' },
    'ticket_orders/wrong-event': { ...order, eventId: 'elsewhere' },
    'ticket_orders/wrong-account': { ...order, stripeAccountId: 'acct_elsewhere' },
    'ticket_orders/wrong-mode': { ...order, livemode: true },
    'ticket_orders/next-page-order': { ...order, id: 'next-page-order' },
  });
  const getAll = db.getAll.bind(db);
  const batches = [];
  db.getAll = (...refs) => {
    batches.push(refs.map((ref) => ref.id));
    return getAll(...refs);
  };
  const handler = createTicketingMyTicketsHandler({ db, provider, auth });
  const first = await call(handler, {}, 'first');
  assert.deepEqual(first.body.tickets.map((entry) => entry.externalId), ['claimed-00', 'claimed-02', 'claimed-03', 'claimed-07']);
  assert.equal(first.body.nextCursor, 'claimed-50');
  assert.deepEqual(batches, [['order-1', 'wrong-event', 'order-2', 'missing', 'wrong-account', 'wrong-mode']]);

  const second = await call(handler, { cursor: first.body.nextCursor }, 'first');
  assert.deepEqual(second.body.tickets.map((entry) => entry.externalId), ['claimed-51']);
  assert.equal(second.body.nextCursor, null);
  assert.deepEqual(batches[1], ['next-page-order']);
});

// A site that starts to sell tickets keeps the ones its organizer imported before (#1804).
test('every reader of a ticket takes an imported one beside a sold one', async () => {
  const { createTicketingVerifyOrderHandler } = require('./registration.cjs');
  const { createStripeProvider } = require('./providers/stripe.cjs');
  const { internals: { readEventStats } } = require('../admin/eventStats.cjs');
  const { createExportEventDataHandler } = require('../admin/dataExport.cjs');
  const imported = {
    externalId: 'SHEET-7', orderId: 'SHEET-7', provider: 'manual', eventId: null, ticketClass: 'Member', email: 'ida@example.org',
    firstName: 'Ida', lastName: 'Import', quantity: 1, status: 'valid', claimedByUid: null, claimedAt: null, createdAt: NOW, updatedAt: NOW,
  };
  const db = dbFor({
    'tickets/ticket-1': { ...ticket, claimedByUid: 'ida' },
    'tickets/SHEET-7': imported,
    'tickets/SHEET-8': { ...imported, externalId: 'SHEET-8', orderId: 'SHEET-8', email: 'off@example.org', status: 'cancelled' },
    'users/ida': { email: 'ida@example.org', registrationStatus: 'pending', approvalSource: null },
  });

  // Claimed by the attendee, by the number in the organizer's list.
  const live = createStripeProvider({ db, env: { EVENT_TICKETING_EVENT_ID: provider.externalEventId, EVENT_STRIPE_ACCOUNT_ID: provider.stripeAccountId, EVENT_STRIPE_MODE: 'test' } });
  const verify = createTicketingVerifyOrderHandler({ db, provider: live, auth, getConfig, now: () => NOW, log: { error() {}, warn() {} } });
  assert.equal((await call(verify, { orderNumber: 'SHEET-7' }, 'first')).statusCode, 404, 'another address claims nothing');
  assert.equal((await call(verify, { orderNumber: 'SHEET-8' }, 'off')).statusCode, 404, 'a cancelled ticket is not claimed');
  assert.equal((await call(verify, { orderNumber: 'SHEET-7' }, 'ida')).body.claimed, 1);
  assert.equal(db.read('users', 'ida').registrationStatus, 'ticketed');

  // The attendee's ticket page.
  const mine = await call(createTicketingMyTicketsHandler({ db, provider, auth }), {}, 'ida');
  assert.deepEqual(mine.body.tickets.map((entry) => entry.externalId), ['SHEET-7', 'ticket-1']);

  // The door.
  const scan = (ticketId) => call(checkIn(db), { action: 'checkIn', ticketId });
  const first = await scan('SHEET-7');
  assert.equal(first.body.result, 'checked_in');
  assert.equal(first.body.ticket.firstName, 'Ida');
  assert.equal((await scan('SHEET-7')).body.result, 'already_checked_in');
  assert.equal((await scan('ticket-1')).body.result, 'checked_in');
  assert.equal((await scan('SHEET-8')).body.result, 'invalid');
  const log = (await db.collection('admin_logs').get()).docs.map((doc) => doc.data()).find((row) => row.ticketIds?.includes('SHEET-7'));
  assert.deepEqual([log.action, log.docPath, log.orderId], ['ticketing.checked-in', 'tickets/SHEET-7', null]);

  // The staff ticket list, by name, page by page.
  const list = (body) => call(admin(db), { action: 'tickets', ...body });
  assert.deepEqual((await list({ search: 'import', status: 'valid' })).body.tickets.map((row) => [row.id, row.imported]), [['SHEET-7', true]]);
  const page = (await list({ limit: 2 })).body;
  assert.deepEqual(page.tickets.map((row) => row.id), ['SHEET-7', 'SHEET-8']);
  assert.deepEqual((await list({ limit: 2, cursor: page.nextCursor })).body.tickets.map((row) => [row.id, row.imported]), [['ticket-1', false], ['ticket-2', false]]);

  // The counts and the admissions export.
  const stats = await readEventStats({ db, now: () => NOW.getTime() });
  assert.deepEqual([stats.tickets.total, stats.tickets.byStatus.valid, stats.tickets.unclaimed], [4, 3, 1]);
  const exporter = createExportEventDataHandler({ db, auth, getConfig, now: () => NOW, log: { info() {}, warn() {}, error() {} } });
  const file = await call(exporter, { dataset: 'admissions' }, 'operator');
  assert.equal(file.statusCode, 200, JSON.stringify(file.body));
  assert.match(JSON.stringify(file.body), /SHEET-7/);
  assert.match(JSON.stringify(file.body), /ticket-1/);

  // An operator takes back an arrival.
  const { confirmationVersion } = (await scan('SHEET-7')).body.ticket;
  const undone = await call(checkIn(db), { action: 'undo', ticketId: 'SHEET-7', reason: 'Wrong person.', confirmed: true, expectedVersion: confirmationVersion }, 'operator');
  assert.equal(undone.body.result, 'corrected');
  assert.equal(db.read('tickets', 'SHEET-7').checkedInAt, null);
});

test('every read action is a read for the retry and replay code too', () => {
  const { isSiteReadCall } = require('shared/siteReadCalls');
  const { internals: { READ_ACTIONS } } = require('./commerceAdmin.cjs');
  assert.deepEqual([...READ_ACTIONS].filter((action) => !isSiteReadCall('ticketingCommerceAdmin', { action })), []);
});

const sheetTicket = {
  externalId: 'SHEET-7', orderId: 'LIST/7', provider: 'manual', eventId: null, ticketClass: 'Member', email: 'ida@example.org',
  firstName: 'Ida', lastName: null, status: 'valid', claimedByUid: null, checkedInAt: null, createdAt: NOW, updatedAt: NOW,
};

test('staff cancel an imported ticket as they saw it, and the door refuses it', async () => {
  const db = dbFor({ 'tickets/SHEET-7': sheetTicket });
  const open = () => call(admin(db), { action: 'importedTicket', ticketId: 'SHEET-7' });
  const cancel = (patch, user) => call(admin(db), { action: 'cancelImportedTicket', ticketId: 'SHEET-7', reason: 'Sold on.', confirmed: true, ...patch }, user);
  const seen = (await open()).body;
  assert.deepEqual([seen.ticket.imported, seen.ticket.email, seen.audit], [true, 'ida@example.org', []]);
  const expectedVersion = seen.confirmationVersion;

  assert.equal((await cancel({ expectedVersion }, 'stranger')).statusCode, 403);
  assert.equal((await cancel({ expectedVersion, confirmed: false })).body.error.code, 'confirmation-required');
  assert.equal((await cancel({ expectedVersion, reason: ' ' })).statusCode, 400);
  assert.equal((await cancel({})).body.error.code, 'stale-confirmation');
  await db.collection('tickets').doc('SHEET-7').update({ ticketClass: 'Guest' });
  assert.equal((await cancel({ expectedVersion })).body.error.code, 'stale-confirmation');
  assert.equal(db.read('tickets', 'SHEET-7').status, 'valid');

  const done = await cancel({ expectedVersion: (await open()).body.confirmationVersion });
  assert.equal(done.statusCode, 200, JSON.stringify(done.body));
  assert.equal(done.body.ticket.status, 'cancelled');
  assert.deepEqual(done.body.audit.map((row) => [row.action, row.reason, row.actorEmail]), [['ticketing.tickets-cancelled', 'Sold on.', 'staff@example.org']]);
  const stored = db.read('tickets', 'SHEET-7');
  assert.deepEqual([stored.status, stored.cancelledByUid, stored.cancellationReason], ['cancelled', 'staff', 'Sold on.']);
  assert.equal((await call(checkIn(db), { action: 'checkIn', ticketId: 'SHEET-7' })).body.result, 'invalid');
  assert.equal((await cancel({ expectedVersion: done.body.confirmationVersion })).statusCode, 409, 'a cancelled ticket is not cancelled again');
});

test('only an operator cancels a checked-in imported ticket, and a sold ticket is not one', async () => {
  const db = dbFor({ 'tickets/SHEET-7': { ...sheetTicket, checkedInAt: NOW } });
  const { confirmationVersion: expectedVersion } = (await call(admin(db), { action: 'importedTicket', ticketId: 'SHEET-7' })).body;
  const body = { action: 'cancelImportedTicket', ticketId: 'SHEET-7', reason: 'Wrong person.', confirmed: true, expectedVersion };
  assert.equal((await call(admin(db), body)).statusCode, 403);
  assert.equal((await call(admin(db), body, 'operator')).body.ticket.status, 'cancelled');
  assert.equal((await call(admin(db), { action: 'importedTicket', ticketId: 'ticket-1' })).statusCode, 404);
  assert.equal((await call(admin(db), { ...body, ticketId: 'ticket-1' }, 'operator')).statusCode, 404);
  assert.equal(db.read('tickets', 'ticket-1').status, 'valid');
});

test('staff correct the holder of an imported ticket, and an empty name can stay empty', async () => {
  const db = dbFor({ 'tickets/SHEET-7': sheetTicket });
  const correct = (patch) => call(admin(db), {
    action: 'updateAttendee', ticketId: 'SHEET-7', firstName: 'Ida', lastName: '', email: 'ida@example.org', reason: 'Wrong address.',
    expected: { firstName: 'Ida', lastName: '', email: 'ida@example.org' }, ...patch,
  });
  assert.equal((await correct({ firstName: '' })).statusCode, 400, 'a name that the ticket has is not removed');
  const moved = await correct({ email: 'New@example.org' });
  assert.equal(moved.statusCode, 200, JSON.stringify(moved.body));
  assert.deepEqual([moved.body.ticket.email, moved.body.audit[0].action, moved.body.audit[0].reason], ['new@example.org', 'ticketing.attendee-corrected', 'Wrong address.']);
  const stored = db.read('tickets', 'SHEET-7');
  assert.deepEqual([stored.email, stored.firstName, stored.lastName, stored.orderId], ['new@example.org', 'Ida', null, 'LIST/7']);
  assert.equal((await correct({ email: 'third@example.org' })).body.error.code, 'edit-conflict');
  await db.collection('tickets').doc('SHEET-7').update({ lastName: 'Other' });
  const kept = await correct({ email: 'fourth@example.org', expected: { firstName: 'Ida', lastName: '', email: 'new@example.org' } });
  assert.deepEqual([kept.body.ticket.email, kept.body.ticket.lastName], ['fourth@example.org', 'Other'], 'a name that someone else filled in stays');
  await db.collection('tickets').doc('SHEET-7').update({ email: 'new@example.org', lastName: null });
  const named = await correct({ email: 'new@example.org', lastName: 'Import', expected: { firstName: 'Ida', lastName: '', email: 'new@example.org' } });
  assert.equal(named.body.ticket.lastName, 'Import');
  await db.collection('tickets').doc('SHEET-7').update({ claimedByUid: 'ida' });
  assert.equal((await correct({ email: 'third@example.org', expected: undefined, lastName: 'Import' })).statusCode, 409, 'a claimed ticket keeps its address');
});

test('an imported ticket of a revoked account is refused, and another source stays invalid', async () => {
  const db = dbFor({
    'tickets/ticket-1': { ...ticket, provider: 'manual', claimedByUid: 'revoked' }, 'users/revoked': { registrationStatus: 'revoked' },
    'tickets/ticket-2': { ...ticket, externalId: 'ticket-2', provider: 'eventbrite' },
  });
  for (const ticketId of ['ticket-1', 'ticket-2']) assert.equal((await call(checkIn(db), { action: 'checkIn', ticketId })).body.result, 'invalid');
});

test('a wrong-day scan offers the imported ticket of the same person', async () => {
  // A list can hold the whole name in one column.
  const fullName = `${ticket.firstName} ${ticket.lastName}`;
  for (const [name, offered] of [[{}, true], [{ firstName: fullName, lastName: null }, true], [{ firstName: 'Someone', lastName: null }, false]]) {
    const db = dbFor({
      'config/event': EVENT_DAYS, 'tickets/ticket-1': { ...ticket, dayIds: ['two'] },
      'tickets/SHEET-7': { ...ticket, externalId: 'SHEET-7', orderId: 'SHEET-7', provider: 'manual', ticketClass: 'Member', ...name },
    });
    const scan = await call(checkInAt(db, '2027-05-13T14:00:00Z'), { action: 'checkIn', ticketId: 'ticket-1' });
    assert.equal(scan.body.result, 'wrong_day');
    assert.deepEqual(scan.body.otherTicket ?? null, offered ? { id: 'SHEET-7', ticketClass: 'Member' } : null);
  }
});

test('the organizer sees how many imported tickets the capacity does not count', async () => {
  const db = dbFor({
    'tickets/SHEET-7': sheetTicket, 'tickets/SHEET-8': { ...sheetTicket, externalId: 'SHEET-8', status: 'pending_info' },
    'tickets/SHEET-9': { ...sheetTicket, externalId: 'SHEET-9', status: 'cancelled' },
  });
  assert.equal((await call(admin(db), { action: 'catalog' })).body.importedTickets, 2);
  assert.equal((await call(admin(dbFor()), { action: 'catalog' })).body.importedTickets, 0);
});

test('My tickets preserves manual and Eventbrite claimed-ticket access', async () => {
  for (const name of ['manual', 'eventbrite']) {
    const db = dbFor({ 'tickets/ticket-1': { ...ticket, provider: name, claimedByUid: 'first' } });
    const handler = createTicketingMyTicketsHandler({ db, provider: { name }, auth });
    assert.equal((await call(handler, {}, 'first')).body.tickets.length, 1);
  }
});

test('a concurrent demo switch prevents every transactional organizer mutation', async () => {
  const operations = [
    { action: 'saveCatalog', catalog: catalog(), expectedRevision: 1 },
    { action: 'pauseSales', paused: true, expectedRevision: 1, reason: 'Pausing intake.' },
    { action: 'updateAttendee', ticketId: 'ticket-1', firstName: 'Edited', lastName: 'Guest', email: ticket.email, reason: 'Correction.' },
    { action: 'cancelTickets', orderId: 'order-1', ticketIds: ['ticket-1'], reason: 'Requested.', confirmed: true },
    { action: 'allocateRefund', orderId: 'order-1', refundId: 're_synthetic', ticketIds: ['ticket-1'], reason: 'Requested.', confirmed: true },
    { action: 'reconcile', orderId: 'order-1' },
    { action: 'checkIn', ticketId: 'ticket-1' },
    { action: 'undo', ticketId: 'ticket-1', reason: 'Wrong ticket.', confirmed: true },
  ];
  for (const body of operations) {
    let reconciliations = 0;
    const db = dbFor({
      'ticket_catalog/current': catalog(),
      'ticket_orders/order-1': { ...order, refunds: [{ id: 're_synthetic', amount: 5000, currency: 'usd', status: 'succeeded' }] },
      'tickets/ticket-1': { ...ticket, checkedInAt: body.action === 'undo' ? NOW : null },
    });
    // The confirmed actions carry the version their view read, so only the demo switch refuses them.
    let expectedVersion;
    if (['cancelTickets', 'allocateRefund'].includes(body.action)) expectedVersion = await versionOf(db);
    if (body.action === 'undo') expectedVersion = await ticketVersionOf(db);
    db.beforeCommit = async () => db.collection('config').doc('event').set({ historicalDemo: true });
    const handler = ['checkIn', 'undo'].includes(body.action) ? checkIn(db) : admin(db, {
      provider: { ...provider, async reconcileOrder() { reconciliations += 1; } },
    });
    const result = await call(handler, expectedVersion ? { ...body, expectedVersion } : body, 'operator');
    assert.equal(result.statusCode, 403, body.action);
    assert.equal(result.body.error.code, 'read-only-demo', body.action);
    assert.equal((await db.collection('admin_logs').get()).size, 0, body.action);
    assert.equal((await db.collection('tickets').doc('ticket-1').get()).data().status, 'valid', body.action);
    assert.equal((await db.collection('ticket_catalog').doc('current').get()).data().revision, 1, body.action);
    assert.equal(reconciliations, 0);
  }
});

test('a refused catalog names each field by path and writes nothing', async () => {
  const db = dbFor({ 'ticket_catalog/current': catalog() });
  const refused = await call(admin(db), {
    action: 'saveCatalog', expectedRevision: 1,
    catalog: catalog({ published: true, commercialTermsConfirmed: false, ticketTypes: [{ ...catalog().ticketTypes[0], capacity: 0 }] }),
  }, 'operator');
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.body.error.message, 'Invalid catalog: commercialTermsConfirmed: Tick “Commercial terms are approved for this event” before you publish tickets.; ticketTypes.0.capacity: Use a positive ticket capacity.');
  assert.equal((await db.collection('ticket_catalog').doc('current').get()).data().revision, 1);
});

test('catalog updates preserve sold capacity, original currency, revision, and inventory scope', async () => {
  const db = dbFor({ 'ticket_catalog/current': catalog() });
  assert.equal((await call(admin(db), { action: 'saveCatalog', catalog: catalog({ currency: 'eur' }), expectedRevision: 1 }, 'operator')).statusCode, 409);
  // The capacity refusals name the field the catalog form marks (issue 2616).
  for (const [patch, message] of [
    [{ capacity: 1 }, 'Invalid catalog: capacity: Use at least 2, the seats already held or sold.'],
    [{ ticketTypes: [{ ...catalog().ticketTypes[0], capacity: 1 }] }, 'Invalid catalog: ticketTypes.0.capacity: Use at least 2, the seats of this type already held or sold.'],
    [{ ticketTypes: [{ ...catalog().ticketTypes[0], id: 'other' }] }, 'Invalid catalog: ticketTypes: Keep every ticket type that has held or sold seats.'],
  ]) {
    const refused = await call(admin(db), { action: 'saveCatalog', catalog: catalog(patch), expectedRevision: 1 }, 'operator');
    assert.equal(refused.statusCode, 400);
    assert.equal(refused.body.error.message, message);
  }
  assert.equal((await call(admin(db), { action: 'saveCatalog', catalog: catalog(), expectedRevision: 0 }, 'operator')).statusCode, 409);
  const saved = await call(admin(db), { action: 'saveCatalog', catalog: catalog({ capacity: 30 }), expectedRevision: 1 }, 'operator');
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.catalog.revision, 2);
  await db.collection('ticket_inventory').doc('current').set({ eventId: 'other-event', held: 0, sold: 0, types: {} });
  assert.equal((await call(admin(db), { action: 'saveCatalog', catalog: catalog(), expectedRevision: 2 }, 'operator')).statusCode, 503);
  assert.equal((await db.collection('ticket_catalog').doc('current').get()).data().revision, 2);
});

test('a ticket type is saved only with days of this event', async () => {
  const db = dbFor({ 'ticket_catalog/current': catalog(), 'config/event': { historicalDemo: false, days: [{ id: 'fri', date: '2027-05-14' }] } });
  const save = (dayIds) => call(admin(db), { action: 'saveCatalog', catalog: catalog({ ticketTypes: [{ ...catalog().ticketTypes[0], dayIds }] }), expectedRevision: 1 }, 'operator');
  const refused = await save(['fri', 'gone']);
  assert.equal(refused.statusCode, 400);
  assert.match(refused.body.error.message, /ticketTypes\.0\.dayIds: /);
  assert.deepEqual((await save(['fri'])).body.catalog.ticketTypes[0].dayIds, ['fri']);
});

test('an operator comp uses the shared reservation and one ticket per assigned attendee', async () => {
  const db = dbFor({ 'ticket_catalog/current': catalog() });
  const body = {
    action: 'issueComp', expectedRevision: 1, ticketTypeId: 'general', requestId: 'synthetic-comp-request-1',
    attendees: [{ firstName: 'Guest', lastName: 'One', email: 'guest@example.org' }],
    reason: 'Speaker invitation.', confirmed: true,
  };
  const handler = admin(db, { env: { EVENT_PUBLIC_URL: 'https://event.example.org' } });
  const first = await call(handler, body, 'operator');
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.order.totalAmount, 0);
  assert.equal(first.body.order.source, 'comp');
  assert.equal(first.body.order.inventoryState, 'sold');
  assert.equal(first.body.tickets[0].email, 'guest@example.org');
  const repeat = await call(handler, body, 'operator');
  assert.equal(repeat.body.order.id, first.body.order.id);
  assert.equal((await db.collection('ticket_inventory').doc('current').get()).data().sold, 3);
  assert.equal((await db.collection('admin_logs').get()).size, 1);
});

test('a complimentary CSV batch issues each row once per email and ticket type, across operators and issue paths', async () => {
  const speaker = { id: 'speaker', name: 'Speaker pass', unitAmount: 0, capacity: 1, active: true, visibility: 'hidden' };
  const db = dbFor({ 'ticket_catalog/current': catalog({ ticketTypes: [catalog().ticketTypes[0], speaker] }),
    'config/bootstrap': { adminEmails: ['operator@example.org', 'second-operator@example.org'], staffEmails: ['staff@example.org'] },
  });
  const guest = (name) => ({ firstName: 'Guest', lastName: name, email: `${name.toLowerCase()}@example.org` });
  const rows = [
    { row: 2, ticketTypeId: 'general', attendee: guest('One') },
    { row: 3, ticketTypeId: 'speaker', attendee: guest('Two') },
    { row: 4, ticketTypeId: 'speaker', attendee: guest('Three') },
    { row: 5, ticketTypeId: 'missing', attendee: guest('Four') },
  ];
  const body = { action: 'issueCompCsv', expectedRevision: 1, rows, reason: 'Speaker invitation.', confirmed: true };
  const handler = admin(db);
  const sold = async () => (await db.collection('ticket_inventory').doc('current').get()).data().sold;
  const before = await sold();
  assert.equal((await call(handler, body)).statusCode, 403);
  assert.equal((await call(handler, { ...body, confirmed: false }, 'operator')).statusCode, 400);
  assert.equal((await call(handler, { ...body, rows: Array.from({ length: 51 }, (_, index) => ({ ...rows[0], row: index + 2 })) }, 'operator')).statusCode, 400);
  assert.equal(await sold(), before);

  const first = await call(handler, body, 'operator');
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body.results.map(({ row, status }) => [row, status]), [[2, 'issued'], [3, 'issued'], [4, 'failed'], [5, 'failed']]);
  assert.equal(await sold(), before + 2);

  const repeat = await call(handler, { ...body, reason: 'Same file again.', rows: [...rows, { row: 6, ticketTypeId: 'general', attendee: guest('Five') }].reverse() }, 'second-operator');
  assert.equal(repeat.statusCode, 200);
  const status = Object.fromEntries(repeat.body.results.map((result) => [result.row, result]));
  assert.deepEqual([2, 3, 4, 5, 6].map((row) => status[row].status), ['existing', 'existing', 'failed', 'failed', 'issued']);
  assert.equal(status[2].orderId, first.body.results[0].orderId);
  assert.equal(await sold(), before + 3);

  // A comp issued by hand, and a changed name on a row already issued, count
  // as the email's existing ticket of that type.
  const manual = await call(handler, { action: 'issueComp', expectedRevision: 1, ticketTypeId: 'general', requestId: 'comp_manual_0001', attendees: [guest('Six')], reason: 'Invited by hand.', confirmed: true }, 'operator');
  assert.equal(manual.statusCode, 200);
  const later = await call(handler, { ...body, rows: [
    { row: 2, ticketTypeId: 'general', attendee: { ...guest('One'), firstName: 'Renamed' } },
    { row: 3, ticketTypeId: 'general', attendee: guest('Six') },
  ] }, 'operator');
  assert.deepEqual(later.body.results.map(({ status: result, orderId }) => [result, orderId]), [['existing', first.body.results[0].orderId], ['existing', manual.body.order.id]]);
  assert.equal(await sold(), before + 4);
  assert.equal((await db.collection('admin_logs').get()).size, 4);

  // A cancelled comp is not admission: the row reports it instead of skipping it as issued.
  const [manualTicket] = (await db.collection('tickets').where('email', '==', 'six@example.org').get()).docs;
  await manualTicket.ref.set({ status: 'cancelled' }, { merge: true });
  const cancelled = await call(handler, { ...body, rows: [{ row: 3, ticketTypeId: 'general', attendee: guest('Six') }] }, 'operator');
  assert.deepEqual(cancelled.body.results.map(({ status: result, orderId }) => [result, orderId]), [['failed', manual.body.order.id]]);
  assert.match(cancelled.body.results[0].message, /cancelled or refunded/);
  assert.equal(await sold(), before + 4);

  // After staff move a CSV ticket to another email, the original row with a new
  // name reopens its order instead of conflicting.
  const [moved] = (await db.collection('tickets').where('email', '==', 'two@example.org').get()).docs;
  await moved.ref.set({ email: 'moved@example.org' }, { merge: true });
  const renamed = await call(handler, { ...body, rows: [{ row: 3, ticketTypeId: 'speaker', attendee: { ...guest('Two'), firstName: 'Renamed' } }] }, 'operator');
  assert.deepEqual(renamed.body.results.map(({ status: result, orderId }) => [result, orderId]), [['existing', first.body.results[1].orderId]]);
  assert.equal(await sold(), before + 4);

  // A storage fault may follow a commit that landed: the row's outcome is unknown, not "not issued".
  const runTransaction = db.runTransaction.bind(db);
  db.runTransaction = async () => { throw new Error('deadline exceeded'); };
  const faulted = await call(handler, { ...body, rows: [{ row: 7, ticketTypeId: 'general', attendee: guest('Seven') }] }, 'operator');
  db.runTransaction = runTransaction;
  assert.deepEqual(faulted.body.results.map(({ row, status: result }) => [row, result]), [[7, 'unknown']]);
});

// An order whose checkout outcome is unknown sits in 'exception' with its
// seats held. Nothing released it, so it kept the seats, its promo code use
// and the buyer's lock on new orders for ever.
test('an operator releases the hold of an unpaid exception order, once, with an audit', async () => {
  const stuck = {
    ...order, id: 'order-stuck', status: 'exception', paymentStatus: 'pending', inventoryState: 'held',
    stripePaymentIntentId: null, stripeSessionId: null, ticketIds: [], promo: { code: 'EARLY', discountedSeats: 2 },
    reconciliationException: { code: 'checkout-outcome-unknown', message: 'Stripe did not answer.' },
  };
  const db = dbFor({
    'ticket_orders/order-stuck': stuck,
    'ticket_inventory/current': { eventId: provider.externalEventId, held: 2, sold: 2, types: { general: { held: 2, sold: 2 } } },
    'ticket_promo_codes/EARLY': { used: 5, maxUses: 10 },
  });
  const body = { action: 'releaseHold', orderId: 'order-stuck', reason: 'Stripe has no session for this order.', confirmed: true };
  assert.equal((await call(admin(db), body, 'staff')).statusCode, 403, 'operator only');
  assert.equal((await call(admin(db), { ...body, confirmed: false }, 'operator')).statusCode, 400);

  const unconfirmed = await call(admin(db), body, 'operator');
  assert.equal(unconfirmed.statusCode, 409);
  assert.equal(unconfirmed.body.error.code, 'stale-confirmation');
  assert.equal(db.read('ticket_inventory', 'current').held, 2);

  const done = await call(admin(db), { ...body, expectedVersion: await versionOf(db, 'order-stuck') }, 'operator');
  assert.equal(done.statusCode, 200, JSON.stringify(done.body));
  assert.equal(done.body.order.inventoryState, 'released');
  assert.deepEqual(db.read('ticket_inventory', 'current').types.general, { held: 0, sold: 2 });
  assert.equal(db.read('ticket_inventory', 'current').held, 0);
  assert.equal(db.read('ticket_promo_codes', 'EARLY').used, 3);
  assert.equal(done.body.audit[0].action, 'ticketing.hold-released');

  // A second release, from a view of the released order, changes nothing.
  const second = await call(admin(db), { ...body, expectedVersion: await versionOf(db, 'order-stuck') }, 'operator');
  assert.equal(second.statusCode, 409);
  assert.equal(second.body.error.code, 'conflict');
  assert.equal(db.read('ticket_promo_codes', 'EARLY').used, 3);

  // A paid order, or one that is not under review, is not released by hand.
  const paid = dbFor({ 'ticket_orders/order-stuck': { ...stuck, paymentStatus: 'succeeded' } });
  const paidRes = await call(admin(paid), { ...body, expectedVersion: await versionOf(paid, 'order-stuck') }, 'operator');
  assert.equal(paidRes.statusCode, 409);
  assert.equal(paidRes.body.error.code, 'conflict');
  const pending = dbFor({ 'ticket_orders/order-stuck': { ...stuck, status: 'pending' } });
  const pendingRes = await call(admin(pending), { ...body, expectedVersion: await versionOf(pending, 'order-stuck') }, 'operator');
  assert.equal(pendingRes.statusCode, 409);
  assert.equal(pendingRes.body.error.code, 'conflict');
});

// #1790: the buyer could pay the old checkout page after the release and a
// new order, and that payment was only flagged. The release closes the page
// at Stripe first, and keeps the seats when Stripe does not confirm it.
test('releasing a hold closes its Stripe checkout page first; a double or concurrent release frees the seats once', async () => {
  const sessions = new Map([['cs_test_stuck', { id: 'cs_test_stuck', status: 'open', payment_status: 'unpaid' }]]);
  const calls = { expire: [], retrieve: [] };
  const stripe = {
    ...provider,
    async expireCheckoutSession(id) {
      calls.expire.push(id);
      const session = sessions.get(id);
      if (session.status !== 'open') throw Object.assign(new Error('not open'), { statusCode: 400 });
      session.status = 'expired';
      return { ...session };
    },
    async retrieveCheckoutSession(id) {
      calls.retrieve.push(id);
      return { ...sessions.get(id) };
    },
  };
  const stuck = {
    ...order, id: 'order-stuck', status: 'exception', paymentStatus: 'pending', inventoryState: 'held',
    stripePaymentIntentId: null, stripeSessionId: 'cs_test_stuck', ticketIds: [],
    reconciliationException: { code: 'payment-snapshot-mismatch', message: 'Payment details do not match.' },
  };
  const seeded = () => dbFor({
    'ticket_orders/order-stuck': stuck,
    'ticket_inventory/current': { eventId: provider.externalEventId, held: 2, sold: 2, types: { general: { held: 2, sold: 2 } } },
  });
  const body = { action: 'releaseHold', orderId: 'order-stuck', reason: 'The buyer abandoned this order.', confirmed: true };
  const handler = (db) => admin(db, { provider: stripe });
  const reviewed = async (db) => ({ ...body, expectedVersion: await versionOf(db, 'order-stuck') });

  // A release that is refused anyway (the order went back to pending) leaves the buyer's page open.
  let db = dbFor({ 'ticket_orders/order-stuck': { ...stuck, status: 'pending' } });
  const refused = await call(handler(db), await reviewed(db), 'operator');
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.error.code, 'conflict');
  assert.deepEqual(calls.expire, []);
  assert.equal(sessions.get('cs_test_stuck').status, 'open');

  // The buyer already paid: nothing is released.
  sessions.get('cs_test_stuck').status = 'complete';
  db = seeded();
  const paid = await call(handler(db), await reviewed(db), 'operator');
  assert.equal(paid.statusCode, 409);
  assert.match(paid.body.error.message, /paid through this order/);
  assert.equal(db.read('ticket_inventory', 'current').held, 2);

  // Stripe does not answer: the seats stay held.
  sessions.get('cs_test_stuck').status = 'open';
  const silent = { ...stripe, async retrieveCheckoutSession() { throw new Error('timeout'); }, async expireCheckoutSession() { throw new Error('timeout'); } };
  const unknown = await call(admin(db, { provider: silent }), await reviewed(db), 'operator');
  assert.equal(unknown.statusCode, 503);
  assert.equal(db.read('ticket_inventory', 'current').held, 2);
  assert.equal(sessions.get('cs_test_stuck').status, 'open');

  // An open page: closed at Stripe, then the seats are released once.
  db = seeded();
  const view = await reviewed(db);
  const results = await Promise.all([call(handler(db), view, 'operator'), call(handler(db), view, 'operator')]);
  const again = await call(handler(db), await reviewed(db), 'operator');
  const codes = [...results, again].map((res) => res.statusCode).sort();
  assert.deepEqual(codes, [200, 409, 409], JSON.stringify([...results, again].map((res) => res.body)));
  assert.equal(sessions.get('cs_test_stuck').status, 'expired');
  assert.deepEqual(db.read('ticket_inventory', 'current').types.general, { held: 0, sold: 2 });
  assert.equal(db.read('ticket_inventory', 'current').held, 0);
  assert.equal(db.read('ticket_orders', 'order-stuck').inventoryState, 'released');
});

test('the order list filters by order status, so staff can find orders that need review', async () => {
  const db = dbFor({ 'ticket_orders/order-stuck': { ...order, id: 'order-stuck', status: 'exception', inventoryState: 'held' } });
  const listed = await call(admin(db), { action: 'orders', status: 'exception' });
  assert.deepEqual(listed.body.orders.map((row) => row.id), ['order-stuck']);
});

test('a server fault from the shared commerce code keeps the generic answer, while the organizer checks keep theirs', async () => {
  const logged = [];
  const db = dbFor({ 'ticket_catalog/current': catalog() });
  await db.collection('ticket_inventory').doc('current').set({ eventId: 'other-event', held: 0, sold: 0, types: {} });
  const fault = await call(admin(db, { log: { error: (...args) => logged.push(args) } }), { action: 'saveCatalog', catalog: catalog(), expectedRevision: 1 }, 'operator');
  assert.equal(fault.statusCode, 503);
  assert.deepEqual(fault.body.error, { code: 'unavailable', message: 'Ticketing could not complete this action. Reload its current status before trying again.' });
  assert.deepEqual(logged, [['ticketing organizer operation failed', { action: 'saveCatalog', code: 'inventory-event-mismatch' }]]);

  const conflict = await call(admin(dbFor({ 'ticket_catalog/current': catalog() })), { action: 'saveCatalog', catalog: catalog(), expectedRevision: 0 }, 'operator');
  assert.deepEqual(conflict.body.error, { code: 'conflict', message: 'The catalog changed. Reload it before saving.' });
});

test('the Orders list indexes (provider, createdAt) are declared in both directions', () => {
  const { indexes } = require('../../../firestore.indexes.json');
  for (const order of ['DESCENDING', 'ASCENDING']) {
    assert.ok(indexes.some((ix) => ix.collectionGroup === 'ticket_orders' && JSON.stringify(ix.fields)
      === JSON.stringify([{ fieldPath: 'provider', order: 'ASCENDING' }, { fieldPath: 'createdAt', order }])), order);
  }
});

test('an old tab cannot reopen ticket sales someone paused again, and is told the state now', async () => {
  const db = dbFor({ 'ticket_catalog/current': catalog({ salesPaused: true, revision: 5 }) });
  const press = (paused, expectedRevision) => call(admin(db), { action: 'pauseSales', paused, expectedRevision, reason: 'Synthetic reason.' }, 'operator');
  assert.equal((await press(false, 5)).statusCode, 200);
  assert.equal((await press(true, 6)).statusCode, 200);
  const logged = db.ids('admin_logs').length;

  const old = await press(false, 5);
  assert.equal(old.statusCode, 409);
  assert.equal(old.body.error.code, 'stale-confirmation');
  assert.match(old.body.error.message, /^Someone changed this since you opened it, so nothing was changed\. Ticket sales are paused now\./);
  const unsaid = await press(false, undefined);
  assert.equal(unsaid.statusCode, 409);
  assert.match(unsaid.body.error.message, /This page is out of date/);
  assert.equal(db.read('ticket_catalog', 'current').salesPaused, true);
  assert.equal(db.read('ticket_catalog', 'current').revision, 7);

  // The second press of a button that already did its work changes nothing more.
  assert.equal((await press(true, 6)).statusCode, 200);
  assert.equal(db.read('ticket_catalog', 'current').revision, 7);
  assert.equal(db.ids('admin_logs').length, logged);
});

test('a sales change made while another is being saved is refused', async () => {
  const db = dbFor({ 'ticket_catalog/current': catalog({ salesPaused: true, revision: 5 }) });
  let raced = false;
  db.beforeCommit = async () => {
    if (raced) return;
    raced = true;
    await db.collection('ticket_catalog').doc('current').set({ capacity: 10, revision: 6 }, { merge: true });
  };
  const result = await call(admin(db), { action: 'pauseSales', paused: false, expectedRevision: 5, reason: 'Synthetic reason.' }, 'operator');
  assert.equal(result.statusCode, 409);
  assert.equal(db.read('ticket_catalog', 'current').salesPaused, true);
});

test('complimentary tickets reviewed against an older ticket setup are not issued', async () => {
  const db = dbFor({ 'ticket_catalog/current': catalog({ revision: 2 }) });
  const attendee = { firstName: 'Guest', lastName: 'One', email: 'guest@example.org' };
  const single = await call(admin(db), {
    action: 'issueComp', expectedRevision: 1, ticketTypeId: 'general', requestId: 'synthetic-comp-request-1',
    attendees: [attendee], reason: 'Speaker invitation.', confirmed: true,
  }, 'operator');
  assert.equal(single.statusCode, 409);
  assert.match(single.body.error.message, /Someone changed this since you opened it.*“Full event pass” has 20 places in all now/);
  const csv = await call(admin(db), {
    action: 'issueCompCsv', expectedRevision: 1, rows: [{ row: 2, ticketTypeId: 'general', attendee }], reason: 'Speaker invitation.', confirmed: true,
  }, 'operator');
  assert.equal(csv.body.results[0].status, 'failed');
  assert.match(csv.body.results[0].message, /Someone changed this/);
  assert.equal(db.ids('ticket_orders').length, 1);
});

test('staff find a ticket by the full name, in any order and without accents', async () => {
  const names = { 'ticket-1': ['Łukasz', 'Núñez-García'], 'ticket-2': ['Siobhán', 'O’Brien'] };
  const db = dbFor(Object.fromEntries(Object.entries(names).map(([id, [firstName, lastName]]) => [`tickets/${id}`, { ...ticket, externalId: id, email: `${id}@example.org`, firstName, lastName }])));
  const find = async (search) => (await call(admin(db), { action: 'tickets', search })).body.tickets.map((row) => row.externalId);
  for (const search of ['Łukasz Núñez-García', 'lukasz nunez', 'Garcia, Lukasz', 'NUNEZ GARCIA', 'Nu\u0301n\u0303ez', 'ticket-1']) assert.deepEqual(await find(search), ['ticket-1'], search);
  for (const search of ["O'Brien", 'obrien siobhan', 'Siobhán O’Brien']) assert.deepEqual(await find(search), ['ticket-2'], search);
  for (const search of ['Lukasz OBrien', '-', "'"]) assert.deepEqual(await find(search), search === '-' ? ['ticket-1', 'ticket-2'] : [], search);
});

test('the door finds people by name with what tells them apart, and never a full address', async () => {
  const seat = (id, over) => [`tickets/${id}`, { ...ticket, externalId: id, eventId: provider.externalEventId, firstName: 'Ana', lastName: 'Núñez', email: `${id}@example.org`, ...over }];
  const db = dbFor(Object.fromEntries([
    seat('seat-1'), seat('seat-2', { status: 'cancelled' }), seat('seat-3', { checkedInAt: NOW }),
    seat('SHEET-9', { provider: 'manual', email: 'a@example.org' }), seat('seat-5', { eventId: 'another-event' }), seat('seat-6', { firstName: 'Bo', lastName: 'Lee' }),
    // Same event, but a sale in the other Stripe mode, from another account, and without an order.
    seat('seat-7', { orderId: 'live-order' }), seat('seat-8', { orderId: 'other-account' }), seat('seat-9', { orderId: 'no-order' }),
  ].concat([
    ['ticket_orders/live-order', { ...order, id: 'live-order', livemode: true }],
    ['ticket_orders/other-account', { ...order, id: 'other-account', stripeAccountId: 'acct_other' }],
  ])));
  const find = (search, user) => call(checkIn(db), { action: 'findAtDoor', search }, user);
  const { statusCode, body } = await find('nunez ana');
  assert.equal(statusCode, 200);
  assert.deepEqual(body.people.map((row) => [row.id, row.emailStart, row.status, row.arrivedAt]).sort(), [
    ['SHEET-9', 'a', 'valid', null], ['seat-1', 'sea', 'valid', null], ['seat-2', 'sea', 'cancelled', null], ['seat-3', 'sea', 'valid', NOW.toISOString()],
  ]);
  assert.equal(body.people.at(-1).id, 'seat-2');
  assert.equal(body.more, false);
  assert.doesNotMatch(JSON.stringify(body), /example\.org/);
  assert.equal((await find('nobody')).body.people.length, 0);
  assert.equal((await find(' - ')).statusCode, 400);
  assert.equal((await find('ana', 'stranger')).statusCode, 403);
});

test('the door finds the short form of a code that a ticket shows', async () => {
  // TicketDocuments.jsx shows `3ab1c2_0_1` for this code, and staff type what they see.
  const sold = `ord_${'9f3a'.repeat(9)}b1c2_0_1`;
  const db = dbFor({ [`tickets/${sold}`]: { ...ticket, externalId: sold, eventId: provider.externalEventId, email: 'ana@example.org' } });
  const { body } = await call(checkIn(db), { action: 'findAtDoor', search: '3ab1c2_0_1' });
  assert.deepEqual(body.people.map((row) => row.id), [sold]);
});

test('the door reads every ticket of a large event', async () => {
  const crowd = Array.from({ length: 1100 }, (_, i) => String(i).padStart(4, '0'));
  const db = dbFor(Object.fromEntries(crowd.map((n) => [`tickets/seat-${n}`, { ...ticket, externalId: `seat-${n}`, eventId: provider.externalEventId, firstName: 'Guest', lastName: n === '1099' ? 'Last' : 'Crowd' }])));
  assert.deepEqual((await call(checkIn(db), { action: 'findAtDoor', search: 'last guest' })).body.people.map((row) => row.id), ['seat-1099']);
  // Every page comes from one read-only transaction, so a ticket sold during the search cannot be skipped.
  const scans = [];
  const runTransaction = db.runTransaction.bind(db);
  db.runTransaction = (work, options) => { scans.push(options); return runTransaction(work, options); };
  const all = (await call(checkIn(db), { action: 'findAtDoor', search: 'crowd' })).body;
  assert.deepEqual([all.people.length, all.more], [20, true]);
  assert.deepEqual(scans, [{ readOnly: true }]);
});

const SCAN_ID = 'a1'.repeat(16);
const OTHER_SCAN_ID = 'b2'.repeat(16);

test('a phone sends a saved check-in again and again, and it counts once, at the time of the scan', async () => {
  const db = dbFor({ 'config/event': EVENT_DAYS });
  const send = async (instant, secondsAgo, scanId = SCAN_ID) => (await call(checkInAt(db, instant), { ...SCAN, scanId, secondsAgo })).body;
  // Scanned at 9:00 on day one, sent at 9:05, then again on day two: the answer to the first try was lost.
  assert.equal((await send('2027-05-13T13:05:00Z', 300)).result, 'checked_in');
  assert.equal((await send('2027-05-14T13:00:00Z', 86400)).result, 'checked_in');
  assert.deepEqual(arrivalTimes(db), ['2027-05-13T13:00:00.000Z']);
  assert.equal((await db.collection('admin_logs').get()).size, 1);
  const entry = (await db.collection('admin_logs').get()).docs[0].data();
  assert.deepEqual(entry.details, { arrival: '2027-05-13T13:00:00.000Z', savedOnPhone: true });
  // Another phone with the same ticket learns that the person is in.
  assert.equal((await send('2027-05-13T13:10:00Z', 60, OTHER_SCAN_ID)).result, 'already_checked_in');
});

test('two tries of one check-in at the same moment record one arrival', async () => {
  const db = dbFor();
  const answers = await Promise.all([1, 2, 3].map(() => call(checkIn(db), { ...SCAN, scanId: SCAN_ID })));
  assert.deepEqual(answers.map((res) => res.body.result), ['checked_in', 'checked_in', 'checked_in']);
  assert.equal(arrivalTimes(db).length, 1);
});

test('a repeat after an undo does not check the person in again', async () => {
  const db = dbFor();
  const { ticket: seen } = (await call(checkIn(db), { ...SCAN, scanId: SCAN_ID })).body;
  await call(checkIn(db), { action: 'undo', ticketId: 'ticket-1', confirmed: true, expectedVersion: seen.confirmationVersion });
  assert.equal((await call(checkIn(db), { ...SCAN, scanId: SCAN_ID, secondsAgo: 60 })).body.result, 'corrected');
  assert.deepEqual(arrivalTimes(db), []);
});

test('a check-in from day one that arrives on day two goes before the check-in of day two', async () => {
  const db = dbFor({ 'config/event': EVENT_DAYS });
  assert.equal((await call(checkInAt(db, '2027-05-14T13:00:00Z'), SCAN)).body.result, 'checked_in');
  assert.equal((await call(checkInAt(db, '2027-05-14T13:30:00Z'), { ...SCAN, scanId: SCAN_ID, secondsAgo: 86400 })).body.result, 'checked_in');
  assert.deepEqual(arrivalTimes(db), ['2027-05-13T13:30:00.000Z', '2027-05-14T13:00:00.000Z']);
  assert.equal(new Date(db.read('tickets', 'ticket-1').checkedInAt).toISOString(), '2027-05-14T13:00:00.000Z');
});

test('a late check-in that is refused names the arrival of its own event day, also when another day is nearer', async () => {
  const db = dbFor({ 'config/event': EVENT_DAYS });
  await call(checkInAt(db, '2027-05-13T13:00:00Z'), SCAN);
  await call(checkInAt(db, '2027-05-14T13:00:00Z'), SCAN);
  // Scanned at 11 PM on day one, sent on day two: the arrival of day two is 10 hours away, the one of day one 14 hours.
  const late = (await call(checkInAt(db, '2027-05-14T14:00:00Z'), { ...SCAN, scanId: SCAN_ID, secondsAgo: 11 * 3600 })).body;
  assert.deepEqual([late.result, late.arrivedAt], ['already_checked_in', '2027-05-13T13:00:00.000Z']);
});

test('two late scans of one ticket count once for each event day, whatever the time between them', async () => {
  const send = async (db, instant, scans) => {
    const answers = [];
    for (const [scanId, at] of scans) answers.push((await call(checkInAt(db, instant), { ...SCAN, scanId, secondsAgo: (Date.parse(instant) - Date.parse(at)) / 1000 })).body);
    return answers;
  };
  // 5 PM on day one and 9 AM on day two: 16 hours apart, two days.
  const twoDays = dbFor({ 'config/event': EVENT_DAYS });
  const both = await send(twoDays, '2027-05-14T14:00:00Z', [[SCAN_ID, '2027-05-13T21:00:00Z'], [OTHER_SCAN_ID, '2027-05-14T13:00:00Z']]);
  assert.deepEqual(both.map(({ result }) => result), ['checked_in', 'checked_in']);
  assert.deepEqual(arrivalTimes(twoDays), ['2027-05-13T21:00:00.000Z', '2027-05-14T13:00:00.000Z']);
  // 4:30 AM and 12:30 AM the next night: 20 hours apart, one event day. The answer names the first scan.
  const oneDay = dbFor({ 'config/event': EVENT_DAYS });
  const [first, second] = await send(oneDay, '2027-05-14T05:00:00Z', [[SCAN_ID, '2027-05-13T08:30:00Z'], [OTHER_SCAN_ID, '2027-05-14T04:30:00Z']]);
  assert.deepEqual([first.result, second.result, second.arrivedScanId], ['checked_in', 'already_checked_in', SCAN_ID]);
  assert.equal(arrivalTimes(oneDay).length, 1);
  // 4:40 PM on the main day and 5:10 PM at the evening event of the same date: 30 minutes apart, two event days.
  const evening = dbFor({ 'config/event': { ...EVENT_DAYS, days: [{ id: 'main', date: '2027-05-13', startTime: '09:00', endTime: '17:00' }, { id: 'evening', date: '2027-05-13', startTime: '17:00', endTime: '22:00' }] } });
  const visits = await send(evening, '2027-05-13T21:30:00Z', [[SCAN_ID, '2027-05-13T20:40:00Z'], [OTHER_SCAN_ID, '2027-05-13T21:10:00Z']]);
  assert.deepEqual(visits.map(({ result }) => result), ['checked_in', 'checked_in']);
});

test('an id or an age that no door phone sends is refused, and so is another ticket or person under one id', async () => {
  const db = doorDb(undefined, { 'tickets/ticket-2': { ...ticket, externalId: 'ticket-2' }, 'ticket_orders/order-1': { ...order, ticketIds: ['ticket-1', 'ticket-2'] } });
  for (const extra of [{ scanId: 'x' }, { scanId: 7 }, { secondsAgo: 5 }, { scanId: SCAN_ID, secondsAgo: -1 }, { scanId: SCAN_ID, secondsAgo: 1.5 }, { scanId: SCAN_ID, secondsAgo: 8 * 86400 }]) {
    assert.equal((await call(checkIn(db), { ...SCAN, ...extra })).statusCode, 400, JSON.stringify(extra));
  }
  assert.deepEqual(arrivalTimes(db), []);
  assert.equal((await call(checkIn(db), { ...SCAN, scanId: SCAN_ID })).body.result, 'checked_in');
  assert.equal((await call(checkIn(db), { action: 'checkIn', ticketId: 'ticket-2', scanId: SCAN_ID })).statusCode, 400);
  assert.equal((await call(checkIn(db), { ...SCAN, scanId: SCAN_ID }, VOLUNTEER)).statusCode, 400);
});

const VOLUNTEER = 'volunteer';
const doorDb = (access = { 'volunteer@example.org': null }, extra = {}) => dbFor({
  'config/bootstrap': { adminEmails: ['operator@example.org'], staffEmails: ['staff@example.org'], doorAccess: access }, ...extra,
});

test('a door volunteer finds a person, checks them in and undoes that, and never sees an address or an order', async () => {
  const db = doorDb(undefined, { 'tickets/ticket-1': { ...ticket, eventId: provider.externalEventId, claimedByUid: 'uid-first' } });
  const ask = (body) => call(checkIn(db), body, VOLUNTEER);
  const answers = [await ask({ action: 'today' }), await ask({ action: 'findAtDoor', search: 'guest first' }), await ask(SCAN)];
  assert.deepEqual(answers.map((res) => res.statusCode), [200, 200, 200]);
  const { result, ticket: shown } = answers[2].body;
  assert.equal(result, 'checked_in');
  assert.deepEqual(Object.keys(shown).sort(), ['addOns', 'arrivals', 'checkedInAt', 'confirmationVersion', 'dayIds', 'externalId', 'firstName', 'id', 'lastName', 'status', 'ticketClass', 'undo']);
  assert.equal(shown.undo, 'own');
  answers.push(await ask(SCAN), await ask({ action: 'undo', ticketId: 'ticket-1', confirmed: true, expectedVersion: shown.confirmationVersion }));
  assert.deepEqual(answers.slice(3).map((res) => res.body.result), ['already_checked_in', 'corrected']);
  assert.doesNotMatch(JSON.stringify(answers.map((res) => res.body)), /example\.org|order-1|uid-first/);
  assert.deepEqual(arrivalTimes(db), []);
});

test('a volunteer\'s search tells nothing about an address or an order that the answer hides', async () => {
  const db = doorDb(undefined, { 'tickets/ticket-1': { ...ticket, eventId: provider.externalEventId, email: 'contact@example.org' } });
  const found = async (search, user) => (await call(checkIn(db), { action: 'findAtDoor', search }, user)).body.people.map((row) => row.id);
  for (const part of ['act@', 'tact@exam', 'ontact@example.org', 'contact@example.or', 'order-1', 'rder-1']) {
    assert.deepEqual(await found(part, VOLUNTEER), [], part);
    assert.deepEqual(await found(part, 'staff'), ['ticket-1'], part);
  }
  for (const whole of ['contact@example.org', ' Contact@Example.org ', 'first guest', 'ticket-1']) assert.deepEqual(await found(whole, VOLUNTEER), ['ticket-1'], whole);
});

test('a door volunteer cannot undo another person\'s check-in or admit on the wrong day', async () => {
  const db = doorDb(undefined, {
    'config/event': { historicalDemo: false, timezone: 'UTC', days: [{ id: 'one', date: '2026-10-13' }, { id: 'two', date: '2026-10-14' }] },
    'tickets/ticket-2': { ...ticket, externalId: 'ticket-2', dayIds: ['two'] },
  });
  await call(checkIn(db), SCAN);
  const seen = (await call(checkIn(db), SCAN, VOLUNTEER)).body.ticket;
  assert.equal(seen.undo, null);
  const undo = await call(checkIn(db), { action: 'undo', ticketId: 'ticket-1', confirmed: true, reason: 'Mistake', expectedVersion: seen.confirmationVersion }, VOLUNTEER);
  assert.equal(undo.statusCode, 403);
  const other = (await call(checkIn(db), { ...SCAN, ticketId: 'ticket-2' }, VOLUNTEER)).body;
  assert.equal(other.result, 'wrong_day');
  const admit = await call(checkIn(db), { ...SCAN, ticketId: 'ticket-2', reason: 'Friend', expectedVersion: other.ticket.confirmationVersion }, VOLUNTEER);
  assert.equal(admit.statusCode, 403);
  assert.equal(db.read('tickets', 'ticket-2').checkedInAt, undefined);
});

test('a door volunteer is refused by the ticket office, and at the door once the access ended or was removed', async () => {
  for (const action of ['list', 'order', 'exportOrders', 'issueComp']) {
    assert.equal((await call(admin(doorDb()), { action, kind: 'tickets', orderId: 'order-1' }, VOLUNTEER)).statusCode, 403, action);
  }
  const hour = 60 * 60 * 1000;
  for (const [access, status] of [
    [{ 'volunteer@example.org': new Date(Date.now() + hour) }, 200], [{ 'volunteer@example.org': new Date(Date.now() - hour) }, 403],
    [{ 'volunteer@example.org': 'soon' }, 403], [{}, 403], [['volunteer@example.org'], 403],
  ]) assert.equal((await call(checkIn(doorDb(access)), { action: 'today' }, VOLUNTEER)).statusCode, status, JSON.stringify(access));
});

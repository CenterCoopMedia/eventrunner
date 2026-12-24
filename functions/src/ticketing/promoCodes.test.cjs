'use strict';

// Promo code admin actions on the commerce admin endpoint (ADR 0004
// amendment 2026-11-04): staff and operators list, save and delete codes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { createTicketingCommerceAdminHandler } = require('./commerceAdmin.cjs');

const NOW = new Date('2026-11-04T15:00:00Z');
const provider = { name: 'stripe', externalEventId: 'synthetic-event', stripeAccountId: 'acct_synthetic', livemode: false };
const auth = { async verifyIdToken(token) { return { uid: token, email: `${token}@example.org`, email_verified: true }; } };
const PROMO = { code: 'early', kind: 'percent', value: 20, ticketTypeIds: ['general'], active: true };

function dbFor(extra = {}) {
  return makeFakeDb({
    'config/bootstrap': { adminEmails: ['operator@example.org'], staffEmails: ['staff@example.org'] },
    'config/event': { historicalDemo: false },
    'ticket_catalog/current': {
      schemaVersion: 1, revision: 1, published: true, salesPaused: false, commercialTermsConfirmed: true,
      currency: 'usd', capacity: 20, maxPerOrder: 20, refundPolicy: 'Contact the organizer.', taxTreatment: 'not_collected',
      ticketTypes: [{ id: 'general', name: 'Full event pass', unitAmount: 5000, capacity: 20, active: true, visibility: 'public' }],
    },
    ...extra,
  });
}
async function call(db, body, user = 'staff') {
  const res = { statusCode: 0, body: null, headers: {}, set(key, value) { this.headers[key] = value; return this; }, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
  const handler = createTicketingCommerceAdminHandler({ db, provider, auth, getConfig: async () => ({}), now: () => NOW, log: { error() {} } });
  await handler({ method: 'POST', body, headers: { authorization: `Bearer ${user}` } }, res);
  return res;
}

test('staff create a code, stored under its capitals with no uses, and audited', async () => {
  const db = dbFor();
  const res = await call(db, { action: 'savePromoCode', create: true, promo: PROMO });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.codes.length, 1);
  assert.equal(res.body.codes[0].code, 'EARLY');
  assert.equal(res.body.codes[0].used, 0);
  const stored = db.read('ticket_promo_codes', 'EARLY');
  assert.equal(stored.used, 0);
  assert.equal(stored.updatedBy, 'staff');
  assert.ok(db.ids('admin_logs').some((id) => db.read('admin_logs', id).action === 'ticketing.promo-saved'));
  // A second create with the same code in any case is refused.
  const again = await call(db, { action: 'savePromoCode', create: true, promo: { ...PROMO, code: 'Early' } });
  assert.equal(again.statusCode, 409);
  // It names the code field, which the editor marks (issue 2616).
  assert.equal(again.body.error.message, 'code: A code with this name already exists.');
});

test('a save keeps the use count and needs an existing code', async () => {
  const db = dbFor({ 'ticket_promo_codes/EARLY': { ...PROMO, code: 'EARLY', used: 7, createdAt: NOW } });
  const res = await call(db, { action: 'savePromoCode', create: false, promo: { ...PROMO, value: 30, used: 0 } });
  assert.equal(res.statusCode, 400, 'used is not a field an admin can send');
  const saved = await call(db, { action: 'savePromoCode', create: false, promo: { ...PROMO, value: 30 } });
  assert.equal(saved.statusCode, 200);
  assert.equal(db.read('ticket_promo_codes', 'EARLY').value, 30);
  assert.equal(db.read('ticket_promo_codes', 'EARLY').used, 7);
  const missing = await call(db, { action: 'savePromoCode', create: false, promo: { ...PROMO, code: 'LATER' } });
  assert.equal(missing.statusCode, 404);
});

test('a save names bad fields and ticket types missing from the catalog', async () => {
  const db = dbFor();
  const bad = await call(db, { action: 'savePromoCode', create: true, promo: { ...PROMO, value: 0 } });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.error.message, 'value: Enter a whole percent from 1 to 100.');
  const several = await call(db, { action: 'savePromoCode', create: true, promo: { ...PROMO, code: 'x', value: 0 } });
  assert.match(several.body.error.message, /^code: Use 3 to 32 .+; value: Enter a whole percent from 1 to 100\.$/);
  const unknown = await call(db, { action: 'savePromoCode', create: true, promo: { ...PROMO, ticketTypeIds: ['vip'] } });
  assert.equal(unknown.statusCode, 400);
  assert.equal(unknown.body.error.message, 'ticketTypeIds: Choose each ticket type from the current catalog.');
  const addOn = await call(db, { action: 'savePromoCode', create: true, promo: { ...PROMO, addOnIds: ['dinner'] } });
  assert.equal(addOn.body.error.message, 'addOnIds: Choose each add-on from the current catalog.');
  assert.equal(db.ids('ticket_promo_codes').length, 0);
});

test('a code with uses cannot be deleted; an unused one can', async () => {
  const db = dbFor({
    'ticket_promo_codes/EARLY': { ...PROMO, code: 'EARLY', used: 1 },
    'ticket_promo_codes/SPARE': { ...PROMO, code: 'SPARE', used: 0 },
  });
  const versions = Object.fromEntries((await call(db, { action: 'promoCodes' })).body.codes.map((row) => [row.code, row.confirmationVersion]));
  const refused = await call(db, { action: 'deletePromoCode', code: 'early', expectedVersion: versions.EARLY });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.error.code, 'conflict');
  assert.ok(db.read('ticket_promo_codes', 'EARLY'));
  // A delete with no version from the list is refused and removes nothing.
  const unconfirmed = await call(db, { action: 'deletePromoCode', code: 'spare' });
  assert.equal(unconfirmed.statusCode, 409);
  assert.equal(unconfirmed.body.error.code, 'stale-confirmation');
  assert.ok(db.read('ticket_promo_codes', 'SPARE'));
  const removed = await call(db, { action: 'deletePromoCode', code: 'spare', expectedVersion: versions.SPARE });
  assert.equal(removed.statusCode, 200);
  assert.deepEqual(removed.body.codes.map((code) => code.code), ['EARLY']);
  assert.equal(db.read('ticket_promo_codes', 'SPARE'), undefined);
});

test('only staff and operators reach the codes', async () => {
  const db = dbFor({ 'ticket_promo_codes/EARLY': { ...PROMO, code: 'EARLY', used: 0 } });
  assert.equal((await call(db, { action: 'promoCodes' }, 'stranger')).statusCode, 403);
  assert.equal((await call(db, { action: 'promoCodes' }, 'operator')).statusCode, 200);
  const listed = await call(db, { action: 'promoCodes' });
  assert.deepEqual(listed.body.codes.map((code) => code.code), ['EARLY']);
});

test('the admin order view shows the code and the list price', async () => {
  const promo = { code: 'EARLY', kind: 'percent', value: 20, discountedSeats: 1, discountAmount: 1000 };
  const db = dbFor({
    'ticket_orders/order-1': {
      id: 'order-1', provider: 'stripe', eventId: provider.externalEventId, stripeAccountId: provider.stripeAccountId, livemode: false,
      purchaserEmail: 'buyer@example.org', currency: 'usd', subtotalAmount: 4000, totalAmount: 4000, discountAmount: 0,
      status: 'paid', paymentStatus: 'succeeded', inventoryState: 'sold', ticketIds: [], seats: [], promo,
      lines: [{ ticketTypeId: 'general', quantity: 1, unitAmount: 4000, lineAmount: 4000, listUnitAmount: 5000 }],
      createdAt: NOW, updatedAt: NOW,
    },
  });
  const res = await call(db, { action: 'order', orderId: 'order-1' });
  assert.equal(res.statusCode, 200);
  const order = res.body.order || res.body;
  assert.deepEqual(order.promo, promo);
  assert.equal(order.lines[0].listUnitAmount, 5000);
});

test('two staff who edit one code: different fields both saved, the same field refused, no expected as before', async () => {
  const db = dbFor();
  assert.equal((await call(db, { action: 'savePromoCode', create: true, promo: PROMO })).statusCode, 200);
  const save = (promo, expected = PROMO) => call(db, { action: 'savePromoCode', create: false, promo, ...(expected ? { expected } : {}) });
  assert.equal((await save({ ...PROMO, value: 30 })).statusCode, 200);
  assert.equal((await save({ ...PROMO, active: false })).statusCode, 200);
  assert.equal(db.read('ticket_promo_codes', 'EARLY').value, 30);
  assert.equal(db.read('ticket_promo_codes', 'EARLY').active, false);

  const refused = await save({ ...PROMO, value: 40 });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.error.code, 'edit-conflict');
  assert.deepEqual(refused.body.error.fields, ['value']);
  assert.equal(refused.body.error.updatedBy, null);
  assert.equal(db.read('ticket_promo_codes', 'EARLY').value, 30);

  assert.equal((await save({ ...PROMO, value: 40 }, null)).statusCode, 200);
  assert.equal(db.read('ticket_promo_codes', 'EARLY').value, 40);
});

test('a code stored before add-ons takes an add-on from a save opened on the listed code', async () => {
  const db = dbFor({ 'ticket_promo_codes/EARLY': { ...PROMO, code: 'EARLY', used: 0, createdAt: NOW } });
  await db.collection('ticket_catalog').doc('current').set({ addOns: [{ id: 'reception', name: 'Evening reception' }] }, { merge: true });
  const listed = { ...PROMO, code: 'EARLY', addOnIds: [] };
  const res = await call(db, { action: 'savePromoCode', create: false, promo: { ...listed, addOnIds: ['reception'] }, expected: listed });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.read('ticket_promo_codes', 'EARLY').addOnIds, ['reception']);
});

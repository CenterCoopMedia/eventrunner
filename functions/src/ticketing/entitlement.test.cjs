'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const {
  recomputeEntitlement,
  createOnTicketWritten,
  internals: { affectedUids, becameLinkable },
} = require('./entitlement.cjs');

const QUIET = { warn() {}, error() {}, info() {} };
const T0 = new Date('2026-08-20T10:00:00.000Z');

const config = (features = {}) => async () => ({ bootstrap: { adminEmails: [] }, features });
const autoApproveOn = config({ autoApproveTicketHolders: true });
const autoApproveOff = config({});

function user(overrides = {}) {
  return { uid: 'uid-ada', registrationStatus: 'pending', approvalSource: null, ...overrides };
}

function ticket(overrides = {}) {
  return {
    externalId: 'tkt-1',
    orderId: 'ord-1',
    email: 'attendee@example.com',
    status: 'valid',
    claimedByUid: 'uid-ada',
    ...overrides,
  };
}

const recompute = async (db, getConfig = autoApproveOff, uid = 'uid-ada') => {
  // Policy is persisted, just as the admin settings save persists it.
  await db.collection('config').doc('features').set((await getConfig()).features);
  return recomputeEntitlement({ db, uid, now: () => T0 });
};

// ---------------------------------------------------------------------------
// The §3.4 recomputation matrix.
// ---------------------------------------------------------------------------

test('a claimed valid ticket moves pending → ticketed (§3.4 table)', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user(), 'tickets/tkt-1': ticket() });

  const result = await recompute(db);

  assert.equal(result.action, 'updated');
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'ticketed');
  assert.equal(db.read('users', 'uid-ada').approvalSource, null);
});

test('autoApproveTicketHolders carries the same claim to approved, source "ticket"', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user(), 'tickets/tkt-1': ticket() });

  await recompute(db, autoApproveOn);

  const stored = db.read('users', 'uid-ada');
  assert.equal(stored.registrationStatus, 'approved');
  // NEVER 'admin': only an explicit organizer decision may survive a refund
  // (§3.4).
  assert.equal(stored.approvalSource, 'ticket');
});

test('a free or complimentary Stripe seat does not approve without staff', async () => {
  const mixed = `ord_${'a'.repeat(40)}`;
  const orders = {
    [`ticket_orders/${mixed}`]: {
      totalAmount: 5000,
      lines: [{ unitAmount: 5000 }, { unitAmount: 0 }],
      seats: [{ externalId: 'tkt-paid', lineIndex: 0 }, { externalId: 'tkt-free', lineIndex: 1 }],
    },
  };
  const paidSeat = ticket({ externalId: 'tkt-paid', orderId: mixed });
  const freeSeat = ticket({ externalId: 'tkt-free', orderId: mixed });

  const onlyFree = makeFakeDb({ 'users/uid-ada': user(), 'tickets/tkt-free': freeSeat, ...orders });
  await recompute(onlyFree, autoApproveOn);
  assert.equal(onlyFree.read('users', 'uid-ada').registrationStatus, 'ticketed');

  const unreadable = makeFakeDb({ 'users/uid-ada': user(), 'tickets/tkt-1': ticket({ orderId: `ord_${'c'.repeat(40)}` }) });
  await recompute(unreadable, autoApproveOn);
  assert.equal(unreadable.read('users', 'uid-ada').registrationStatus, 'ticketed');

  const both = makeFakeDb({ 'users/uid-ada': user(), 'tickets/tkt-free': freeSeat, 'tickets/tkt-paid': paidSeat, ...orders });
  await recompute(both, autoApproveOn);
  assert.equal(both.read('users', 'uid-ada').approvalSource, 'ticket');

  // The paid ticket is refunded. The free ticket stays valid but cannot hold the approval.
  await both.collection('tickets').doc('tkt-paid').set({ ...paidSeat, status: 'refunded' });
  await recompute(both, autoApproveOn);
  const stored = both.read('users', 'uid-ada');
  assert.equal(stored.registrationStatus, 'ticketed');
  assert.equal(stored.approvalSource, null);
});

test('autoApproveFreeTickets approves a free seat, and only with automatic approval on', async () => {
  const free = `ord_${'f'.repeat(40)}`;
  const seeded = () => makeFakeDb({
    'users/uid-ada': user(),
    'tickets/tkt-free': ticket({ externalId: 'tkt-free', orderId: free }),
    [`ticket_orders/${free}`]: { totalAmount: 0, lines: [{ unitAmount: 0 }], seats: [{ externalId: 'tkt-free', lineIndex: 0 }] },
  });

  const approved = seeded();
  await recompute(approved, config({ autoApproveTicketHolders: true, autoApproveFreeTickets: true }));
  assert.equal(approved.read('users', 'uid-ada').registrationStatus, 'approved');
  assert.equal(approved.read('users', 'uid-ada').approvalSource, 'ticket');

  const ignored = seeded();
  await recompute(ignored, config({ autoApproveFreeTickets: true }));
  assert.equal(ignored.read('users', 'uid-ada').registrationStatus, 'ticketed');

  // Turning free approval off returns the account to review; the ticket stays.
  await recompute(approved, autoApproveOn);
  assert.equal(approved.read('users', 'uid-ada').registrationStatus, 'ticketed');
  assert.equal(approved.read('users', 'uid-ada').approvalSource, null);
});

test('with the flag off a ticketed account stays ticketed, never approved', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user({ registrationStatus: 'ticketed' }),
    'tickets/tkt-1': ticket(),
  });

  const result = await recompute(db, autoApproveOff);

  assert.equal(result.action, 'unchanged');
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'ticketed');
});

test('an account with no ticket at all stays pending — there is no pending → revoked edge', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user() });

  const result = await recompute(db);

  assert.equal(result.action, 'unchanged');
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'pending');
});

test('a refund with no other valid ticket revokes a ticket-approved account', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user({ registrationStatus: 'approved', approvalSource: 'ticket' }),
    'tickets/tkt-1': ticket({ status: 'refunded' }),
  });

  await recompute(db, autoApproveOn);

  const stored = db.read('users', 'uid-ada');
  assert.equal(stored.registrationStatus, 'revoked');
  // The grant that is gone stops being recorded.
  assert.equal(stored.approvalSource, null);
});

test('an ADMIN grant survives every ticket refund (§3.4)', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user({ registrationStatus: 'approved', approvalSource: 'admin' }),
    'tickets/tkt-1': ticket({ status: 'refunded' }),
    'tickets/tkt-2': ticket({ externalId: 'tkt-2', status: 'cancelled' }),
  });

  const result = await recompute(db, autoApproveOn);

  assert.equal(result.action, 'unchanged');
  const stored = db.read('users', 'uid-ada');
  assert.equal(stored.registrationStatus, 'approved');
  assert.equal(stored.approvalSource, 'admin');
});

test('the multi-ticket refund case: one refund out of several changes nothing', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user({ registrationStatus: 'approved', approvalSource: 'ticket' }),
    'tickets/tkt-1': ticket({ status: 'refunded' }),
    'tickets/tkt-2': ticket({ externalId: 'tkt-2', status: 'valid' }),
    'tickets/tkt-3': ticket({ externalId: 'tkt-3', status: 'cancelled' }),
  });

  const result = await recompute(db, autoApproveOn);

  assert.equal(result.action, 'unchanged');
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'approved');
});

test('revocation waits for the LAST valid ticket in the set to go', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user({ registrationStatus: 'approved', approvalSource: 'ticket' }),
    'tickets/tkt-1': ticket({ status: 'refunded' }),
    'tickets/tkt-2': ticket({ externalId: 'tkt-2', status: 'valid' }),
  });

  await recompute(db, autoApproveOn);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'approved');

  await db.collection('tickets').doc('tkt-2').set({ status: 'refunded' }, { merge: true });
  await recompute(db, autoApproveOn);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'revoked');
});

test('a ticket claimed by somebody else does not entitle this account', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user({ registrationStatus: 'ticketed' }),
    'tickets/tkt-1': ticket({ claimedByUid: 'uid-bob' }),
  });

  await recompute(db, autoApproveOn);

  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'revoked');
});

test('an unclaimed ticket entitles nobody', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user({ registrationStatus: 'ticketed' }),
    'tickets/tkt-1': ticket({ claimedByUid: null }),
  });

  await recompute(db, autoApproveOn);

  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'revoked');
});

test('revoked is terminal for recomputation — a later valid ticket does not undo it', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user({ registrationStatus: 'revoked', approvalSource: null }),
    'tickets/tkt-1': ticket(),
  });

  const result = await recompute(db, autoApproveOn);

  assert.equal(result.action, 'unchanged');
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'revoked');
});

test('refund then rebuy restores ticket access; an explicit revocation still wins', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user({ registrationStatus: 'approved', approvalSource: 'ticket' }),
    'tickets/tkt-1': ticket({ status: 'refunded' }),
  });
  await recompute(db, autoApproveOn);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'revoked');
  assert.equal(db.read('users', 'uid-ada').revocationReason, 'entitlement_lost');
  await db.collection('tickets').doc('tkt-2').set(ticket({ externalId: 'tkt-2' }));
  await recompute(db, autoApproveOn);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'approved');
  assert.equal(db.read('users', 'uid-ada').approvalSource, 'ticket');
  assert.equal(db.read('users', 'uid-ada').revocationReason, null);
  await db.collection('users').doc('uid-ada').set({ registrationStatus: 'revoked', approvalSource: null, revocationReason: 'admin_revocation' }, { merge: true });
  await recompute(db, autoApproveOn);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'revoked');
});

test('a claim awaiting manual approval alerts even if the claim handler updated the account first', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user({ registrationStatus: 'ticketed' }), 'tickets/tkt-1': ticket() });
  const events = [];
  const handler = createOnTicketWritten({ db, notifyOperator: async (event) => events.push(event) });
  await handler({ before: ticket({ claimedByUid: null }), after: ticket() });
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'approval-required');
  events.length = 0;
  await handler({ before: ticket(), after: ticket() });
  assert.equal(events.length, 0);
});

test('a pending_info ticket HOLDS the account rather than revoking on ignorance', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user({ registrationStatus: 'ticketed' }),
    'tickets/tkt-1': ticket({ status: 'pending_info' }),
  });

  const result = await recompute(db, autoApproveOn);

  assert.equal(result.action, 'held');
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'ticketed');
  // …and once the provider says what it is, the normal rules resume.
  await db.collection('tickets').doc('tkt-1').set({ status: 'cancelled' }, { merge: true });
  await recompute(db, autoApproveOn);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'revoked');
});

test('an account document that does not exist is reported, not created', async () => {
  const db = makeFakeDb({ 'tickets/tkt-1': ticket() });

  const result = await recompute(db);

  assert.equal(result.action, 'missing');
  assert.equal(db.ids('users').length, 0);
});

// ---------------------------------------------------------------------------
// Trigger behavior: which uids, and what repeated deliveries do.
// ---------------------------------------------------------------------------

test('affectedUids covers both images so a moved or cleared claim recomputes the old holder', () => {
  assert.deepEqual(affectedUids(null, { claimedByUid: 'uid-ada' }), ['uid-ada']);
  assert.deepEqual(affectedUids({ claimedByUid: 'uid-ada' }, null), ['uid-ada']);
  assert.deepEqual(
    affectedUids({ claimedByUid: 'uid-ada' }, { claimedByUid: 'uid-bob' }),
    ['uid-ada', 'uid-bob'],
  );
  // Unchanged claim: one uid, not two.
  assert.deepEqual(affectedUids({ claimedByUid: 'uid-ada' }, { claimedByUid: 'uid-ada' }), ['uid-ada']);
  assert.deepEqual(affectedUids({ claimedByUid: null }, { claimedByUid: '' }), []);
  assert.deepEqual(affectedUids(undefined, undefined), []);
});

test('a claim that moves recomputes BOTH accounts', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user({ registrationStatus: 'ticketed' }),
    'users/uid-bob': { uid: 'uid-bob', registrationStatus: 'pending', approvalSource: null },
    'tickets/tkt-1': ticket({ claimedByUid: 'uid-bob' }),
  });
  const trigger = createOnTicketWritten({ db, getConfig: autoApproveOff, now: () => T0, log: QUIET });

  await trigger({ before: { claimedByUid: 'uid-ada' }, after: { claimedByUid: 'uid-bob' } });

  // Ada lost her only ticket; Bob gained one.
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'revoked');
  assert.equal(db.read('users', 'uid-bob').registrationStatus, 'ticketed');
});

test('a replayed delivery is a no-op — the second run writes nothing', async () => {
  const db = makeFakeDb({
    'config/features': { autoApproveTicketHolders: true },
    'users/uid-ada': user(), 'tickets/tkt-1': ticket(),
  });
  const trigger = createOnTicketWritten({ db, getConfig: autoApproveOn, now: () => T0, log: QUIET });
  const event = { before: null, after: { claimedByUid: 'uid-ada' } };

  const first = await trigger(event);
  const writesAfterFirst = db.writes.length;
  const second = await trigger(event);

  assert.equal(first.recomputed[0].action, 'updated');
  assert.equal(second.recomputed[0].action, 'unchanged');
  assert.equal(db.writes.length, writesAfterFirst);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'approved');
});

test('out-of-order deliveries converge on the CURRENT ticket set, not the event payload', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user({ registrationStatus: 'approved', approvalSource: 'ticket' }),
    'tickets/tkt-1': ticket({ status: 'refunded' }),
  });
  const trigger = createOnTicketWritten({ db, getConfig: autoApproveOn, now: () => T0, log: QUIET });

  // The STALE delivery (the ticket as it was when still valid) lands last;
  // the handler re-reads, so it cannot republish the entitlement.
  await trigger({ before: null, after: { claimedByUid: 'uid-ada', status: 'refunded' } });
  await trigger({ before: { claimedByUid: 'uid-ada', status: 'valid' }, after: { claimedByUid: 'uid-ada', status: 'valid' } });

  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'revoked');
});

test('a failing recomputation rethrows so the retry can recover it', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user(), 'tickets/tkt-1': ticket() });
  const boom = new Error('firestore unavailable');
  db.runTransaction = async () => { throw boom; };
  const trigger = createOnTicketWritten({ db, getConfig: autoApproveOff, now: () => T0, log: QUIET });

  await assert.rejects(
    () => trigger({ before: null, after: { claimedByUid: 'uid-ada' } }),
    /firestore unavailable/,
  );
});

test('a trigger for a ticket nobody claimed does no work at all', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user() });
  const trigger = createOnTicketWritten({ db, getConfig: autoApproveOff, now: () => T0, log: QUIET });

  const result = await trigger({ before: { claimedByUid: null }, after: { claimedByUid: null } });

  assert.deepEqual(result.recomputed, []);
  assert.equal(db.writes.length, 0);
});

// #1775: a written ticket joins the account with its verified address.
test('a ticket written for an address with a verified account joins that account', async () => {
  const ticket = { externalId: 'tkt-new', orderId: 'ord-9', status: 'valid', email: 'ada@example.com' };
  const db = makeFakeDb({
    'config/event': {},
    'users/uid-ada': { uid: 'uid-ada', registrationStatus: 'pending', approvalSource: null },
    'tickets/tkt-new': ticket,
  });
  const lookups = [];
  const auth = { async getUserByEmail(email) {
    lookups.push(email);
    return { uid: 'uid-ada', email, emailVerified: true };
  } };
  const onTicketWritten = createOnTicketWritten({ db, auth, env: {}, now: () => T0, log: QUIET });
  await onTicketWritten({ before: null, after: ticket });
  assert.equal(db.read('tickets', 'tkt-new').claimedByUid, 'uid-ada');
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'ticketed');
  // A rewrite that changes nothing the link depends on looks nothing up.
  await onTicketWritten({ before: ticket, after: { ...ticket, firstName: 'Ada' } });
  assert.deepEqual(lookups, ['ada@example.com']);
});

test('only a write that makes a ticket valid, unclaimed and addressed is linkable', () => {
  const valid = { status: 'valid', email: 'ada@example.com' };
  assert.equal(becameLinkable(null, valid), true);
  assert.equal(becameLinkable({ ...valid, status: 'pending_info' }, valid), true);
  assert.equal(becameLinkable({ ...valid, email: 'old@example.com' }, valid), true);
  assert.equal(becameLinkable({ ...valid, email: ' ADA@example.com' }, valid), false);
  assert.equal(becameLinkable(null, { ...valid, claimedByUid: 'uid-ada' }), false);
  assert.equal(becameLinkable(null, { ...valid, status: 'refunded' }), false);
  assert.equal(becameLinkable(null, { status: 'valid', email: null }), false);
});

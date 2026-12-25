'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb: makeBareFakeDb } = require('../cms/firestoreFake.cjs');

// requireAdmin reads config/bootstrap LIVE from the db it is handed (issue
// #186 review: it fails closed on an absent document), so every fake this
// file builds carries the document the file's getConfig describes.
const BOOTSTRAP_DOC = { adminEmails: ['admin@example.com'] };
const makeFakeDb = (seed = {}) => makeBareFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC, 'config/event': {}, ...seed });
const {
  createClaimOwnTicketsHandler,
  createTicketingVerifyOrderHandler,
  createCreateUserFromTicketHandler,
  claimTicket,
  claimTicketsForUser,
  linkTicketsForAccount,
  linkTicketsForEmail,
  applyTicketClaimToUser,
} = require('./registration.cjs');
const { createFakeTicketingProvider, fakeTicket } = require('./ticketingFake.cjs');
const { upsertTickets } = require('./sync.cjs');
const { recomputeEntitlement } = require('./entitlement.cjs');

const QUIET = { warn() {}, error() {}, info() {} };
const T0 = new Date('2026-08-20T10:00:00.000Z');
const ADMIN = 'admin@example.com';

function makeRes() {
  const res = {
    statusCode: null, body: null, headers: {},
    set(n, v) { res.headers[n] = v; return res; },
    status(c) { res.statusCode = c; return res; },
    json(p) { res.body = p; return res; },
  };
  return res;
}

/** Token strings map to identities: 'admin', 'ada', 'ada-unverified', 'bob'. */
const auth = {
  async verifyIdToken(token) {
    const table = {
      admin: { uid: 'admin-1', email: ADMIN, email_verified: true },
      ada: { uid: 'uid-ada', email: 'attendee@example.com', email_verified: true },
      'ada-unverified': { uid: 'uid-ada', email: 'attendee@example.com', email_verified: false },
      bob: { uid: 'uid-bob', email: 'bob@example.com', email_verified: true },
    };
    if (!table[token]) throw new Error('invalid token');
    return table[token];
  },
};

const getConfig = async () => ({
  bootstrap: { adminEmails: [ADMIN] },
  features: {},
});

test('the first self-service claim saves the attendee language for later mail', async () => {
  const db = makeFakeDb({
    'config/event': { contentLanguages: { default: 'en', available: ['en', 'es'] } },
    'users/uid-ada': { email: 'attendee@example.com' },
    'tickets/one': { status: 'valid', email: 'attendee@example.com' },
    'tickets/two': { status: 'valid', email: 'attendee@example.com' },
  });
  const input = { db, uid: 'uid-ada', email: 'attendee@example.com', now: () => T0 };
  assert.equal((await claimTicket({ ...input, externalId: 'one', language: 'es' })).claimed, true);
  assert.equal((await claimTicket({ ...input, externalId: 'two', language: 'en' })).claimed, true);
  assert.equal(db.read('users', 'uid-ada').registrationLanguage, 'es');
});

test('a new claim restores only a revocation caused by entitlement loss', async () => {
  for (const [reason, expected] of [['entitlement_lost', 'ticketed'], ['admin_revocation', 'revoked'], [null, 'revoked']]) {
    const db = makeFakeDb({
      'users/uid-ada': { registrationStatus: 'revoked', revocationReason: reason },
      'tickets/one': { status: 'valid', claimedByUid: 'uid-ada' },
    });
    await applyTicketClaimToUser({ db, uid: 'uid-ada' });
    assert.equal(db.read('users', 'uid-ada').registrationStatus, expected);
  }
});

function seededDb(extra = {}) {
  return makeFakeDb({
    'users/uid-ada': { uid: 'uid-ada', registrationStatus: 'pending', approvalSource: null },
    'users/uid-bob': { uid: 'uid-bob', registrationStatus: 'pending', approvalSource: null },
    ...extra,
  });
}

function verifyHandler({ db, provider, config } = {}) {
  return createTicketingVerifyOrderHandler({
    db,
    provider: provider || createFakeTicketingProvider({
      orders: { 'ord-1': { tickets: [fakeTicket()] } },
    }),
    auth,
    getConfig: config || getConfig,
    now: () => T0,
    log: QUIET,
  });
}

const claimReq = (token, body = { orderNumber: 'ord-1' }) => ({
  method: 'POST',
  headers: token ? { authorization: `Bearer ${token}` } : {},
  body,
});

for (const status of ['refunded', 'cancelled']) {
  for (const claimed of [false, true]) {
    test(`a delayed valid lookup cannot undo ${status} on a ${claimed ? 'claimed' : 'unclaimed'} ticket`, async () => {
      const db = seededDb({
        'tickets/tkt-1': { ...fakeTicket(), provider: 'eventbrite',
          claimedByUid: claimed ? 'uid-ada' : null, claimedAt: claimed ? T0 : null },
        'users/uid-ada': { uid: 'uid-ada', registrationStatus: claimed ? 'approved' : 'pending',
          approvalSource: claimed ? 'ticket' : null },
      });
      let entered;
      let release;
      const reading = new Promise((resolve) => { entered = resolve; });
      const snapshot = new Promise((resolve) => { release = resolve; });
      const provider = createFakeTicketingProvider();
      provider.lookupByOrderNumber = async () => { entered(); return snapshot; };
      const config = async () => ({ features: { autoApproveTicketHolders: true } });
      const res = makeRes();
      const request = verifyHandler({ db, provider, config })(claimReq('ada'), res);
      await reading;
      await upsertTickets({ db, tickets: [fakeTicket({ status })], providerName: provider.name, log: QUIET });
      release([fakeTicket()]);
      await request;

      assert.equal(res.statusCode, 404);
      assert.equal(db.read('tickets', 'tkt-1').status, status);
      assert.equal(db.read('tickets', 'tkt-1').claimedByUid, claimed ? 'uid-ada' : null);
      await recomputeEntitlement({ db, uid: 'uid-ada', getConfig: config });
      const user = db.read('users', 'uid-ada');
      assert.equal(user.registrationStatus, claimed ? 'revoked' : 'pending');
      assert.equal(user.approvalSource, null);
    });
  }
}

test('a self-service claim writes the ticket, claims it, and advances the account', async () => {
  const db = seededDb();
  const res = makeRes();

  await verifyHandler({ db })(claimReq('ada'), res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, claimed: 1, registrationStatus: 'ticketed' });
  const ticket = db.read('tickets', 'tkt-1');
  assert.equal(ticket.claimedByUid, 'uid-ada');
  assert.deepEqual(ticket.claimedAt, T0);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'ticketed');
});

test('autoApproveTicketHolders approves with approvalSource ticket, never admin (§3.4)', async () => {
  const db = seededDb({ 'config/features': { autoApproveTicketHolders: true } });
  const res = makeRes();

  await verifyHandler({
    db,
    config: async () => ({ bootstrap: { adminEmails: [ADMIN] }, features: { autoApproveTicketHolders: true } }),
  })(claimReq('ada'), res);

  const user = db.read('users', 'uid-ada');
  assert.equal(user.registrationStatus, 'approved');
  assert.equal(user.approvalSource, 'ticket');
});

test('a refunded order is the same 404 and does not approve the account', async () => {
  const db = seededDb();
  const provider = createFakeTicketingProvider({
    orders: { 'ord-1': { tickets: [fakeTicket({ status: 'refunded' })] } },
  });
  const res = makeRes();

  await verifyHandler({
    db,
    provider,
    config: async () => ({ bootstrap: { adminEmails: [ADMIN] }, features: { autoApproveTicketHolders: true } }),
  })(claimReq('ada'), res);

  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { error: { code: 'not-found', message: 'No ticket matches that order number.' } });
  assert.equal(db.read('tickets', 'tkt-1').status, 'refunded');
  assert.ok(!db.read('tickets', 'tkt-1').claimedByUid);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'pending');
  assert.equal(db.read('users', 'uid-ada').approvalSource, null);
});

test('a mixed order claims the valid ticket and leaves the refunded one', async () => {
  const db = seededDb();
  const provider = createFakeTicketingProvider({
    orders: {
      'ord-1': {
        tickets: [
          fakeTicket({ status: 'refunded' }),
          fakeTicket({ externalId: 'tkt-2', status: 'valid' }),
        ],
      },
    },
  });
  const res = makeRes();

  await verifyHandler({ db, provider })(claimReq('ada'), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.claimed, 1);
  assert.equal(res.body.registrationStatus, 'ticketed');
  assert.ok(!db.read('tickets', 'tkt-1').claimedByUid);
  assert.equal(db.read('tickets', 'tkt-2').claimedByUid, 'uid-ada');
});

test('a manual claim does not write a stale valid status over a newer refund', async () => {
  const db = seededDb({
    'tickets/tkt-1': { ...fakeTicket({ status: 'refunded' }), provider: 'manual', claimedByUid: null },
  });
  const provider = {
    name: 'manual',
    async lookupByOrderNumber() {
      return [fakeTicket({ status: 'valid' })];
    },
  };
  const res = makeRes();

  await verifyHandler({
    db,
    provider,
    config: async () => ({ bootstrap: { adminEmails: [ADMIN] }, features: { autoApproveTicketHolders: true } }),
  })(claimReq('ada'), res);

  assert.equal(res.statusCode, 404);
  assert.equal(db.read('tickets', 'tkt-1').status, 'refunded');
  assert.ok(!db.read('tickets', 'tkt-1').claimedByUid);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'pending');
  assert.equal(db.read('users', 'uid-ada').approvalSource, null);
});

test('a manual claim of a stored valid ticket still claims it', async () => {
  const db = seededDb({
    'tickets/tkt-1': { ...fakeTicket(), provider: 'manual', claimedByUid: null },
  });
  const provider = {
    name: 'manual',
    async lookupByOrderNumber() {
      return [fakeTicket()];
    },
  };
  const res = makeRes();

  await verifyHandler({ db, provider })(claimReq('ada'), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.claimed, 1);
  assert.equal(db.read('tickets', 'tkt-1').claimedByUid, 'uid-ada');
  assert.equal(db.read('tickets', 'tkt-1').status, 'valid');
});

test('every failure answers the SAME 404 — no order or address oracle', async () => {
  const db = seededDb();
  const provider = createFakeTicketingProvider({
    orders: {
      'ord-1': { tickets: [fakeTicket()] },
      'ord-other-event': { externalEventId: 'evt-other', tickets: [fakeTicket({ externalId: 'tkt-x' })] },
    },
  });
  const handler = verifyHandler({ db, provider });
  const bodies = [];

  for (const orderNumber of ['ord-1', 'ord-nope', 'ord-other-event']) {
    const res = makeRes();
    // 'bob' owns none of these tickets; ord-nope does not exist; the third
    // belongs to another event.
    await handler(claimReq('bob', { orderNumber }), res);
    assert.equal(res.statusCode, 404);
    bodies.push(JSON.stringify(res.body));
  }
  assert.equal(new Set(bodies).size, 1);
  assert.equal(db.read('users', 'uid-bob').registrationStatus, 'pending');
});

test('a verified holder can open an already linked order without changing its claim', async () => {
  const db = seededDb({
    'tickets/tkt-1': { ...fakeTicket(), claimedByUid: 'uid-ada', claimedAt: T0 },
  });
  const res = makeRes();

  const handler = verifyHandler({ db });
  await handler(claimReq('ada'), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, claimed: 0, registrationStatus: null });
  assert.equal(db.read('tickets', 'tkt-1').claimedByUid, 'uid-ada');
  assert.deepEqual(db.read('tickets', 'tkt-1').claimedAt, T0);

  await db.collection('tickets').doc('tkt-1').update({ claimedByUid: 'uid-bob' });
  await handler(claimReq('ada'), res);
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { error: { code: 'not-found', message: 'No ticket matches that order number.' } });
  assert.equal(db.read('tickets', 'tkt-1').claimedByUid, 'uid-bob');
});

test('an unverified email cannot claim a ticket', async () => {
  const db = seededDb();
  const res = makeRes();

  await verifyHandler({ db })(claimReq('ada-unverified'), res);

  assert.equal(res.statusCode, 403);
  assert.equal(db.read('tickets', 'tkt-1'), undefined);
});

test('an anonymous claim is 401, a bad request is 400, a GET is 405', async () => {
  const db = seededDb();
  const handler = verifyHandler({ db });

  const anon = makeRes();
  await handler(claimReq(null), anon);
  assert.equal(anon.statusCode, 401);

  const empty = makeRes();
  await handler(claimReq('ada', { orderNumber: '   ' }), empty);
  assert.equal(empty.statusCode, 400);

  const long = makeRes();
  await handler(claimReq('ada', { orderNumber: 'x'.repeat(500) }), long);
  assert.equal(long.statusCode, 400);

  const wrongMethod = makeRes();
  await handler({ method: 'GET', headers: {} }, wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);
});

test('a provider outage during a claim is a 502, not a lost claim', async () => {
  const provider = createFakeTicketingProvider({ withLookup: false });
  provider.fetchOrder = async () => { throw new Error('upstream down'); };
  const res = makeRes();

  await verifyHandler({ db: seededDb(), provider })(claimReq('ada'), res);

  assert.equal(res.statusCode, 502);
});

test('lookupByOrderNumber is preferred when the provider offers it', async () => {
  const provider = createFakeTicketingProvider({ orders: { 'ord-1': { tickets: [fakeTicket()] } } });
  await verifyHandler({ db: seededDb(), provider })(claimReq('ada'), makeRes());
  assert.equal(provider.calls.lookupByOrderNumber.length, 1);
  assert.equal(provider.calls.fetchOrder.length, 0);
});

test('external lookups share a five-attempt user budget across handler instances', async () => {
  const db = seededDb();
  const provider = createFakeTicketingProvider();
  for (let i = 0; i < 5; i += 1) {
    const res = makeRes();
    await verifyHandler({ db, provider })(claimReq('ada'), res);
    assert.equal(res.statusCode, 404);
  }
  const denied = makeRes();
  await verifyHandler({ db, provider })(claimReq('ada'), denied);
  assert.equal(denied.statusCode, 429);
  assert.equal(denied.headers['Retry-After'], '60');
  assert.equal(denied.body.error.code, 'resource-exhausted');
  assert.equal(provider.calls.lookupByOrderNumber.length, 5);
  assert.equal(provider.calls.fetchOrder.length, 0);
  assert.equal(db.read('ticketLookupBudgets', 'global').count, 5);
});

test('the shared hourly ceiling stops a fresh user before spending provider quota', async () => {
  const db = seededDb({ 'ticketLookupBudgets/global': { start: T0.getTime(), count: 100 } });
  const provider = createFakeTicketingProvider();
  const res = makeRes();
  await verifyHandler({ db, provider })(claimReq('ada'), res);
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers['Retry-After'], '3600');
  assert.equal(res.body.error.code, 'resource-exhausted');
  assert.equal(provider.calls.lookupByOrderNumber.length, 0);
  assert.equal(provider.calls.fetchOrder.length, 0);
  assert.equal(db.writes.length, 0);
});

test('a budget transaction failure returns unavailable without spending provider quota', async () => {
  const db = seededDb();
  db.beforeCommit = async () => { throw new Error('offline'); };
  const provider = createFakeTicketingProvider();
  const res = makeRes();
  await verifyHandler({ db, provider })(claimReq('ada'), res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error.code, 'unavailable');
  assert.equal(provider.calls.lookupByOrderNumber.length, 0);
  assert.equal(provider.calls.fetchOrder.length, 0);
  assert.equal(db.writes.length, 0);
});

test('manual order lookups do not consume the external provider budget', async () => {
  const db = seededDb();
  const provider = createFakeTicketingProvider({ name: 'manual' });
  for (let i = 0; i < 6; i += 1) {
    const res = makeRes();
    await verifyHandler({ db, provider })(claimReq('ada'), res);
    assert.equal(res.statusCode, 404);
  }
  assert.equal(provider.calls.lookupByOrderNumber.length, 6);
  assert.equal(db.read('ticketLookupBudgets', 'global'), undefined);
});

test('claimTicket refuses a ticket held by someone else or addressed elsewhere', async () => {
  const db = makeFakeDb({
    'tickets/held': { ...fakeTicket({ externalId: 'held' }), claimedByUid: 'uid-bob' },
    'tickets/theirs': fakeTicket({ externalId: 'theirs', email: 'someone@else.test' }),
  });

  assert.deepEqual(
    await claimTicket({ db, externalId: 'held', uid: 'uid-ada', email: 'attendee@example.com' }),
    { claimed: false, reason: 'claimed_by_other' },
  );
  assert.deepEqual(
    await claimTicket({ db, externalId: 'theirs', uid: 'uid-ada', email: 'attendee@example.com' }),
    { claimed: false, reason: 'email_mismatch' },
  );
  assert.deepEqual(
    await claimTicket({ db, externalId: 'gone', uid: 'uid-ada' }),
    { claimed: false, reason: 'not_found' },
  );
  assert.deepEqual(
    await claimTicket({ db, externalId: '../users/uid-ada', uid: 'uid-ada' }),
    { claimed: false, reason: 'invalid_id' },
  );
});

test('claimTicket refuses a ticket that is not valid, and does not auto-approve', async () => {
  const config = async () => ({
    bootstrap: { adminEmails: [ADMIN] },
    features: { autoApproveTicketHolders: true },
  });
  for (const status of ['refunded', 'cancelled', 'pending_info', undefined]) {
    const db = seededDb({ 'tickets/tkt-1': { ...fakeTicket(), status } });
    const result = await claimTicketsForUser({
      db, uid: 'uid-ada', email: 'attendee@example.com', externalIds: ['tkt-1'], getConfig: config, now: () => T0,
    });

    assert.deepEqual(result.claimed, []);
    assert.equal(result.refused[0].reason, 'not_valid');
    assert.equal(db.read('tickets', 'tkt-1').claimedByUid, undefined);
    assert.equal(db.read('users', 'uid-ada').registrationStatus, 'pending');
    assert.equal(db.read('users', 'uid-ada').approvalSource, null);
  }
});

// ADR 0008 §5: answers given at checkout wait on the order's seat until claim.
const ORDER_ID = `ord_${'a'.repeat(40)}`;
const QUESTIONS = [
  { id: 'organization', name: 'Organization', kind: 'short_text', choices: [] },
  { id: 'dietary', name: 'Dietary needs', kind: 'dietary', choices: ['Vegan'] },
];
function orderDb(extra = {}) {
  return seededDb({
    [`tickets/${ORDER_ID}_0_0`]: fakeTicket({ externalId: `${ORDER_ID}_0_0`, orderId: ORDER_ID }),
    [`tickets/${ORDER_ID}_0_1`]: fakeTicket({ externalId: `${ORDER_ID}_0_1`, orderId: ORDER_ID, email: 'bob@example.com' }),
    [`ticket_orders/${ORDER_ID}`]: {
      id: ORDER_ID, registrationFormRevision: 4, registrationQuestions: QUESTIONS,
      seats: [
        { externalId: `${ORDER_ID}_0_0`, email: 'attendee@example.com', answers: { organization: 'Gazette' } },
        { externalId: `${ORDER_ID}_0_1`, email: 'bob@example.com', answers: { dietary: { choices: ['Vegan'], other: null } } },
      ],
    },
    ...extra,
  });
}

// The NC Summit shape (#1775): six valid tickets of every kind for one
// holder, written with the buyer's mixed-case address, and the holder signs
// in with yet another spelling of it. Every one joins the account.
test('verified sign-in links every valid ticket for the address, whatever its provider or price', async () => {
  const paid = `${ORDER_ID}_0_0`;
  const bought = {
    provider: 'stripe', source: 'checkout', eventId: 'conference', stripeAccountId: 'acct_test', livemode: false,
    inventoryState: 'sold', paymentStatus: 'succeeded', totalAmount: 5000,
    purchaserUid: 'uid-colleague', purchaserEmail: 'colleague@example.com',
  };
  const holder = (externalId, extra) => fakeTicket({ externalId, email: ' Attendee@Example.com ', ...extra });
  const tickets = {
    [paid]: holder(paid, { provider: 'stripe', orderId: ORDER_ID }),
    free: holder('free', { provider: 'stripe', orderId: `ord_${'b'.repeat(40)}` }),
    comp: holder('comp', { provider: 'stripe', orderId: `ord_${'c'.repeat(40)}` }),
    promo: holder('promo', { provider: 'stripe', orderId: `ord_${'d'.repeat(40)}` }),
    eventbrite: holder('eventbrite', { provider: 'eventbrite', orderId: 'eb-1' }),
    csv: holder('csv', { provider: 'manual', orderId: 'csv-1' }),
  };
  const db = seededDb({
    ...Object.fromEntries(Object.entries(tickets).map(([id, ticket]) => [
      `tickets/${id}`, { ...ticket, email: 'attendee@example.com' },
    ])),
    'tickets/refunded': fakeTicket({ externalId: 'refunded', status: 'refunded' }),
    'tickets/other': fakeTicket({ externalId: 'other', email: 'bob@example.com' }),
    'tickets/taken': fakeTicket({ externalId: 'taken', claimedByUid: 'uid-bob' }),
    [`ticket_orders/${ORDER_ID}`]: {
      ...bought, ticketIds: [paid], registrationFormRevision: 4, registrationQuestions: QUESTIONS,
      seats: [{ externalId: paid, answers: { organization: 'Gazette', directoryListing: true, photoConsent: true } }],
    },
    [`ticket_orders/ord_${'b'.repeat(40)}`]: { ...bought, totalAmount: 0, purchaserUid: 'uid-ada', purchaserEmail: 'attendee@example.com' },
    [`ticket_orders/ord_${'c'.repeat(40)}`]: { ...bought, source: 'comp', totalAmount: 0 },
    [`ticket_orders/ord_${'d'.repeat(40)}`]: { ...bought, totalAmount: 0, promoCode: 'FULLOFF' },
  });
  const mixedCase = { async verifyIdToken(token) {
    if (token === 'ada') return { uid: 'uid-ada', email: ' ATTENDEE@example.COM', email_verified: true };
    if (token === 'ada-unverified') return { uid: 'uid-ada', email: 'attendee@example.com', email_verified: false };
    throw new Error('invalid token');
  } };
  const handler = createClaimOwnTicketsHandler({ db, auth: mixedCase, env: {} });
  const denied = makeRes();
  await handler(claimReq('ada-unverified'), denied);
  assert.equal(denied.statusCode, 403);
  assert.ok(!db.read('tickets', paid).claimedByUid);

  for (let run = 0; run < 2; run += 1) {
    const res = makeRes();
    await handler(claimReq('ada'), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true, speakerId: null });
  }
  for (const id of Object.keys(tickets)) assert.equal(db.read('tickets', id).claimedByUid, 'uid-ada', id);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'ticketed');
  assert.deepEqual(db.read('ticket_answers', paid).answers, { organization: 'Gazette' });
  assert.ok(!db.read('tickets', 'refunded').claimedByUid);
  assert.ok(!db.read('tickets', 'other').claimedByUid);
  assert.equal(db.read('tickets', 'taken').claimedByUid, 'uid-bob');
});

test('a first sign-in keeps the language of its page, once', async () => {
  const BOTH = { default: 'en', available: ['en', 'es'] };
  const signIn = async ({ user, contentLanguages = BOTH, lang = 'es', event = {}, extra = {} }) => {
    const db = makeFakeDb({
      'config/event': { contentLanguages, ...event }, ...(user ? { 'users/uid-ada': user } : {}), ...extra,
    });
    const auth = { verifyIdToken: async () => ({ uid: 'uid-ada', email: 'attendee@example.com', email_verified: true }) };
    const res = makeRes();
    await createClaimOwnTicketsHandler({ db, auth, env: {} })(claimReq('ada', lang === null ? {} : { lang }), res);
    assert.equal(res.statusCode, 200);
    return db.read('users', 'uid-ada');
  };
  const pending = { uid: 'uid-ada', registrationStatus: 'pending' };

  assert.equal((await signIn({ user: pending })).signInLanguage, 'es');
  const seeded = await signIn({ user: null });
  assert.equal(seeded.signInLanguage, 'es', 'also before the auth trigger made the account');
  assert.equal(seeded.registrationStatus, 'pending');
  const ticket = { 'tickets/t1': { email: 'attendee@example.com', status: 'valid', provider: 'manual', claimedByUid: null } };
  for (const [autoApproveTicketHolders, status] of [[false, 'ticketed'], [true, 'approved']]) {
    const holder = await signIn({ user: pending, extra: { ...ticket, 'config/features': { autoApproveTicketHolders } } });
    assert.deepEqual([holder.registrationStatus, holder.signInLanguage], [status, 'es'], 'also when the sign-in claims a ticket');
  }
  assert.equal((await signIn({ user: { ...pending, registrationStatus: 'ticketed' } })).signInLanguage, 'es', 'also when the trigger claimed it');
  for (const lang of ['', 'en', 'fr']) {
    assert.equal((await signIn({ user: pending, lang })).signInLanguage, 'en', `the site's own language for "${lang}"`);
  }
  assert.equal((await signIn({ user: { ...pending, signInLanguage: 'en' } })).signInLanguage, 'en', 'the first language stays');
  assert.equal((await signIn({ user: pending })).registrationLanguage, undefined, 'a checkout or form still records its own');

  for (const options of [
    { user: pending, lang: null },
    { user: pending, lang: ['es'] },
    { user: pending, contentLanguages: null },
    { user: pending, event: { historicalDemo: true } },
    { user: { ...pending, registrationStatus: 'approved' } },
  ]) assert.equal((await signIn(options)).signInLanguage, undefined, JSON.stringify(options));
});

test('an email uses the language of a form before the one of the first sign-in', () => {
  const { attendeeLanguage } = require('../email/attendeeLanguage.cjs');
  const event = { contentLanguages: { default: 'en', available: ['en', 'es'] } };
  assert.equal(attendeeLanguage({ signInLanguage: 'es' }, event), 'es');
  assert.equal(attendeeLanguage({ registrationLanguage: 'en', signInLanguage: 'es' }, event), 'en');
  assert.equal(attendeeLanguage({ signInLanguage: 'fr' }, event), 'en');
});

test('linkTicketsForEmail links only to an enabled account with that verified address', async () => {
  const accounts = {
    'attendee@example.com': { uid: 'uid-ada', email: 'Attendee@example.com', emailVerified: true },
    'unverified@example.com': { uid: 'uid-u', email: 'unverified@example.com', emailVerified: false },
    'disabled@example.com': { uid: 'uid-d', email: 'disabled@example.com', emailVerified: true, disabled: true },
  };
  const lookups = [];
  const directory = { async getUserByEmail(email) {
    lookups.push(email);
    if (accounts[email]) return accounts[email];
    throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
  } };
  const db = seededDb({
    'users/uid-u': { uid: 'uid-u', registrationStatus: 'pending' },
    'users/uid-d': { uid: 'uid-d', registrationStatus: 'pending' },
    'tickets/a': fakeTicket({ externalId: 'a' }),
    'tickets/u': fakeTicket({ externalId: 'u', email: 'unverified@example.com' }),
    'tickets/d': fakeTicket({ externalId: 'd', email: 'disabled@example.com' }),
    'tickets/n': fakeTicket({ externalId: 'n', email: 'nobody@example.com' }),
  });
  for (const email of [' ATTENDEE@example.com ', 'unverified@example.com', 'disabled@example.com', 'nobody@example.com']) {
    await linkTicketsForEmail({ db, auth: directory, email, env: {}, now: () => T0 });
  }
  assert.equal(lookups[0], 'attendee@example.com');
  assert.equal(db.read('tickets', 'a').claimedByUid, 'uid-ada');
  for (const id of ['u', 'd', 'n']) assert.ok(!db.read('tickets', id).claimedByUid, id);
  await assert.rejects(linkTicketsForEmail({ db, env: {}, email: 'attendee@example.com',
    auth: { async getUserByEmail() { throw Object.assign(new Error('down'), { code: 'auth/internal-error' }); } } }));
});

test('turning on historical demo mode during a claim stops automatic linking', async () => {
  const db = seededDb({ 'tickets/a': fakeTicket({ externalId: 'a' }) });
  db.beforeCommit = async () => {
    await db.collection('config').doc('event').set({ historicalDemo: true });
  };
  const result = await linkTicketsForAccount({ db, uid: 'uid-ada', email: 'attendee@example.com', env: {} });
  assert.deepEqual(result.claimed, []);
  assert.deepEqual(result.refused, [{ externalId: 'a', reason: 'read-only-demo' }]);
  assert.ok(!db.read('tickets', 'a').claimedByUid);
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'pending');
});

test('claimTicket moves the seat answers from the order to the attendee answer record', async () => {
  const db = orderDb();
  const result = await claimTicket({ db, externalId: `${ORDER_ID}_0_0`, uid: 'uid-ada', email: 'attendee@example.com', now: () => T0 });
  assert.deepEqual(result, { claimed: true });
  const record = db.read('ticket_answers', `${ORDER_ID}_0_0`);
  assert.deepEqual(record, {
    ticketId: `${ORDER_ID}_0_0`, uid: 'uid-ada', answers: { organization: 'Gazette' }, formRevision: 4,
    questions: [QUESTIONS[0]], ticketStatus: 'valid', updatedAt: T0, updatedBy: 'checkout',
  });
  const order = db.read('ticket_orders', ORDER_ID);
  assert.equal(Object.hasOwn(order.seats[0], 'answers'), false);
  assert.equal(order.seats[0].email, 'attendee@example.com');
  // Another attendee's answers wait for their own claim.
  assert.deepEqual(order.seats[1].answers, { dietary: { choices: ['Vegan'], other: null } });
  assert.equal(order.registrationFormRevision, 4);
});

test('claimTicket keeps an existing answer record but still clears the seat answers', async () => {
  const mine = { ticketId: `${ORDER_ID}_0_0`, uid: 'uid-ada', answers: { organization: 'Ledger' }, formRevision: 5, updatedBy: 'attendee@example.com' };
  const db = orderDb({ [`ticket_answers/${ORDER_ID}_0_0`]: mine });
  await claimTicket({ db, externalId: `${ORDER_ID}_0_0`, uid: 'uid-ada', email: 'attendee@example.com', now: () => T0 });
  assert.deepEqual(db.read('ticket_answers', `${ORDER_ID}_0_0`), mine);
  assert.equal(Object.hasOwn(db.read('ticket_orders', ORDER_ID).seats[0], 'answers'), false);
});

test('a refused claim moves no answers, and a seat without answers makes no record', async () => {
  const db = orderDb();
  const refused = await claimTicket({ db, externalId: `${ORDER_ID}_0_1`, uid: 'uid-ada', email: 'attendee@example.com', now: () => T0 });
  assert.equal(refused.reason, 'email_mismatch');
  assert.equal(db.read('ticket_answers', `${ORDER_ID}_0_1`), undefined);
  assert.ok(db.read('ticket_orders', ORDER_ID).seats[1].answers);

  const bare = orderDb({ [`ticket_orders/${ORDER_ID}`]: { id: ORDER_ID, seats: [{ externalId: `${ORDER_ID}_0_0` }] } });
  assert.deepEqual(await claimTicket({ db: bare, externalId: `${ORDER_ID}_0_0`, uid: 'uid-ada', email: 'attendee@example.com' }), { claimed: true });
  assert.equal(bare.read('ticket_answers', `${ORDER_ID}_0_0`), undefined);
  assert.deepEqual(bare.read('ticket_orders', ORDER_ID).seats, [{ externalId: `${ORDER_ID}_0_0` }]);
});

test('two concurrent claims on one ticket cannot both win', async () => {
  const db = seededDb({ 'tickets/tkt-1': fakeTicket() });
  // Bob's claim commits between Ada's read and her commit; the read set
  // makes Ada's transaction re-run and see the ticket taken.
  db.beforeCommit = async () => {
    await claimTicket({ db, externalId: 'tkt-1', uid: 'uid-bob', email: 'attendee@example.com' });
  };
  const ada = await claimTicket({ db, externalId: 'tkt-1', uid: 'uid-ada', email: 'attendee@example.com' });

  assert.deepEqual(ada, { claimed: false, reason: 'claimed_by_other' });
  assert.equal(db.read('tickets', 'tkt-1').claimedByUid, 'uid-bob');
});

test('a refund between the ticket claim and account update cannot grant admission', async () => {
  const db = seededDb({
    'config/features': { autoApproveTicketHolders: true },
    'tickets/tkt-1': fakeTicket(),
  });
  // The claim commits first; refund before the separate account transaction.
  const runTransaction = db.runTransaction.bind(db);
  let calls = 0;
  db.runTransaction = async (fn) => {
    if (++calls === 2) {
      await db.collection('tickets').doc('tkt-1').set({ status: 'refunded' }, { merge: true });
    }
    return runTransaction(fn);
  };
  const result = await claimTicketsForUser({
    db, uid: 'uid-ada', email: 'attendee@example.com', externalIds: ['tkt-1'], now: () => T0,
  });
  assert.deepEqual(result.claimed, ['tkt-1']);
  assert.equal(result.registrationStatus, 'pending');
  assert.equal(result.changed, false);
  assert.equal(db.read('users', 'uid-ada').approvalSource, null);
});

test('a refund concurrent with the account update forces a fresh valid-ticket check', async () => {
  const db = seededDb({
    'config/features': { autoApproveTicketHolders: true },
    'tickets/tkt-1': { ...fakeTicket(), claimedByUid: 'uid-ada' },
  });
  db.beforeCommit = async () => {
    await db.collection('tickets').doc('tkt-1').set({ status: 'refunded' }, { merge: true });
  };
  const result = await applyTicketClaimToUser({
    db, uid: 'uid-ada', now: () => T0,
    getConfig: async () => ({ features: { autoApproveTicketHolders: true } }),
  });
  assert.deepEqual(result, { registrationStatus: 'pending', changed: false });
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'pending');
  assert.equal(db.read('users', 'uid-ada').approvalSource, null);
});

test('the account state is advanced once for a multi-ticket claim', async () => {
  const db = seededDb({
    'tickets/a': fakeTicket({ externalId: 'a' }),
    'tickets/b': fakeTicket({ externalId: 'b' }),
  });
  const result = await claimTicketsForUser({
    db, uid: 'uid-ada', email: 'attendee@example.com', externalIds: ['a', 'b', 'missing'], getConfig, now: () => T0,
  });

  assert.deepEqual(result.claimed, ['a', 'b']);
  assert.deepEqual(result.refused, [{ externalId: 'missing', reason: 'not_found' }]);
  assert.equal(result.registrationStatus, 'ticketed');
});

test('a claim never rewrites an approved account backwards', async () => {
  const db = makeFakeDb({
    'users/uid-ada': { uid: 'uid-ada', registrationStatus: 'approved', approvalSource: 'admin' },
    'tickets/tkt-1': fakeTicket(),
  });
  const result = await claimTicketsForUser({
    db, uid: 'uid-ada', email: 'attendee@example.com', externalIds: ['tkt-1'], getConfig, now: () => T0,
  });

  assert.deepEqual(result.claimed, ['tkt-1']);
  assert.equal(result.registrationStatus, 'approved');
  assert.equal(db.read('users', 'uid-ada').approvalSource, 'admin');
});

// --- createUserFromTicket ---------------------------------------------

function fakeAuth(existing = {}) {
  const users = new Map(Object.entries(existing));
  let next = 1;
  return {
    created: [],
    deleted: [],
    async verifyIdToken(token) { return auth.verifyIdToken(token); },
    async getUserByEmail(email) {
      if (!users.has(email)) throw new Error('auth/user-not-found');
      return users.get(email);
    },
    async createUser({ email, displayName }) {
      const user = { uid: `new-${next++}`, email, displayName: displayName || null };
      users.set(email, user);
      this.created.push(user);
      return user;
    },
    async deleteUser(uid) {
      this.deleted.push(uid);
      for (const [email, user] of users) {
        if (user.uid === uid) users.delete(email);
      }
    },
  };
}

function createUserHandler({ db, authImpl }) {
  return createCreateUserFromTicketHandler({
    db, auth: authImpl, getConfig, now: () => T0, log: QUIET,
  });
}

const adminReq = (body) => ({ method: 'POST', headers: { authorization: 'Bearer admin' }, body });

test('createUserFromTicket seeds an account, claims the ticket, and marks it ticketed', async () => {
  const db = makeFakeDb({ 'tickets/tkt-1': { ...fakeTicket(), claimedByUid: null } });
  const authImpl = fakeAuth();
  const res = makeRes();

  await createUserHandler({ db, authImpl })(adminReq({ externalId: 'tkt-1' }), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.created, true);
  assert.equal(res.body.registrationStatus, 'ticketed');
  const uid = res.body.uid;
  // Seeded with the SAME document the auth trigger writes.
  const user = db.read('users', uid);
  assert.equal(user.email, 'attendee@example.com');
  assert.equal(user.role, 'attendee');
  assert.equal(user.registrationStatus, 'ticketed');
  assert.equal(user.approvalSource, null);
  assert.equal(db.read('tickets', 'tkt-1').claimedByUid, uid);
  assert.equal(authImpl.created[0].displayName, 'Ada Lovelace');
});

test('createUserFromTicket reuses an existing account and its existing profile', async () => {
  const db = makeFakeDb({
    'tickets/tkt-1': fakeTicket(),
    'users/uid-ada': { uid: 'uid-ada', registrationStatus: 'pending', displayName: 'Ada L.' },
  });
  const authImpl = fakeAuth({ 'attendee@example.com': { uid: 'uid-ada', displayName: 'Ada L.' } });
  const res = makeRes();

  await createUserHandler({ db, authImpl })(adminReq({ externalId: 'tkt-1' }), res);

  assert.deepEqual(
    { uid: res.body.uid, created: res.body.created },
    { uid: 'uid-ada', created: false },
  );
  assert.equal(db.read('users', 'uid-ada').displayName, 'Ada L.');
  assert.equal(authImpl.created.length, 0);
});

test('createUserFromTicket is admin-gated and validates its input', async () => {
  const db = makeFakeDb({ 'tickets/tkt-1': fakeTicket() });
  const handler = createUserHandler({ db, authImpl: fakeAuth() });

  const attendee = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer ada' }, body: { externalId: 'tkt-1' } }, attendee);
  assert.equal(attendee.statusCode, 403);

  const anon = makeRes();
  await handler({ method: 'POST', headers: {}, body: { externalId: 'tkt-1' } }, anon);
  assert.equal(anon.statusCode, 401);

  const bad = makeRes();
  await handler(adminReq({ externalId: '../users/uid-ada' }), bad);
  assert.equal(bad.statusCode, 400);

  const missing = makeRes();
  await handler(adminReq({ externalId: 'nope' }), missing);
  assert.equal(missing.statusCode, 404);

  assert.equal(db.read('tickets', 'tkt-1').claimedByUid, undefined);
});

test('an already-claimed ticket reports the holder instead of creating a second account', async () => {
  const db = makeFakeDb({ 'tickets/tkt-1': { ...fakeTicket(), claimedByUid: 'uid-ada' } });
  const authImpl = fakeAuth();
  const res = makeRes();

  await createUserHandler({ db, authImpl })(adminReq({ externalId: 'tkt-1' }), res);

  assert.deepEqual(res.body, { ok: true, uid: 'uid-ada', created: false, alreadyClaimed: true });
  assert.equal(authImpl.created.length, 0);
});

test('createUserFromTicket does not mint an account for a ticket that is not valid', async () => {
  for (const status of ['refunded', 'cancelled', 'pending_info']) {
    const db = makeFakeDb({ 'tickets/tkt-1': { ...fakeTicket(), status, claimedByUid: null } });
    const authImpl = fakeAuth();
    const res = makeRes();

    await createUserHandler({ db, authImpl })(adminReq({ externalId: 'tkt-1' }), res);

    assert.equal(res.statusCode, 409);
    assert.equal(authImpl.created.length, 0);
    assert.ok(!db.read('tickets', 'tkt-1').claimedByUid);
    assert.deepEqual(db.ids('users'), []);
  }
});

test('a refund during account creation removes the account this request created', async () => {
  const db = makeFakeDb({
    'tickets/tkt-1': { ...fakeTicket(), status: 'valid', claimedByUid: null },
  });
  db.beforeCommit = async () => {
    await db.collection('tickets').doc('tkt-1').set({ status: 'refunded' }, { merge: true });
  };
  const authImpl = fakeAuth();
  const res = makeRes();

  await createUserHandler({ db, authImpl })(adminReq({ externalId: 'tkt-1' }), res);

  assert.equal(res.statusCode, 409);
  assert.deepEqual(authImpl.deleted, ['new-1']);
  assert.equal(db.read('tickets', 'tkt-1').status, 'refunded');
  assert.ok(!db.read('tickets', 'tkt-1').claimedByUid);
  assert.equal(db.read('users', 'new-1'), undefined);
  await assert.rejects(() => authImpl.getUserByEmail('attendee@example.com'));
});

test('a ticket with no email address cannot mint an account', async () => {
  const db = makeFakeDb({ 'tickets/tkt-1': { ...fakeTicket(), email: null } });
  const authImpl = fakeAuth();
  const res = makeRes();

  await createUserHandler({ db, authImpl })(adminReq({ externalId: 'tkt-1' }), res);

  assert.equal(res.statusCode, 422);
  assert.equal(authImpl.created.length, 0);
});

test('createUserFromTicket refuses historical demos before account lookup, creation, or ticket writes', async () => {
  const ticket = { ...fakeTicket(), claimedByUid: null };
  const db = makeFakeDb({ 'config/event': { historicalDemo: true }, 'tickets/tkt-1': ticket });
  const authImpl = {
    verifyIdToken: auth.verifyIdToken,
    getUserByEmail() { assert.fail('account lookup must not run'); },
    createUser() { assert.fail('account creation must not run'); },
  };
  const res = makeRes();
  await createUserHandler({ db, authImpl })(adminReq({ externalId: 'tkt-1', historicalDemo: false }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.code, 'read-only-demo');
  assert.deepEqual(db.read('tickets', 'tkt-1'), ticket);
  assert.deepEqual(db.ids('users'), []);
  assert.deepEqual(db.writes, []);
});

test('createUserFromTicket fails closed on unavailable policy and still creates accounts for explicit ordinary events', async () => {
  for (const event of [null, { historicalDemo: 'false' }]) {
    const db = makeFakeDb({ 'config/event': event, 'tickets/tkt-1': fakeTicket() });
    const authImpl = fakeAuth();
    const res = makeRes();
    await createUserHandler({ db, authImpl })(adminReq({ externalId: 'tkt-1' }), res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error.code, 'config-unavailable');
    assert.deepEqual(authImpl.created, []);
    assert.deepEqual(db.writes, []);
  }
  const db = makeFakeDb({ 'config/event': { historicalDemo: false }, 'tickets/tkt-1': fakeTicket() });
  const authImpl = fakeAuth();
  const res = makeRes();
  await createUserHandler({ db, authImpl })(adminReq({ externalId: 'tkt-1' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.created, true);
  assert.equal(authImpl.created.length, 1);
});

test('a directory answer given at checkout cannot change the holder\'s privacy at claim', async () => {
  const withDirectory = (directoryListing, extra = {}) => orderDb({
    [`ticket_orders/${ORDER_ID}`]: {
      id: ORDER_ID, registrationFormRevision: 4, registrationQuestions: QUESTIONS,
      seats: [{ externalId: `${ORDER_ID}_0_0`, email: 'attendee@example.com', answers: { directoryListing } }],
    },
    ...extra,
  });
  const claim = (db) => claimTicket({ db, externalId: `${ORDER_ID}_0_0`, uid: 'uid-ada', email: 'attendee@example.com', now: () => T0 });
  const hidden = withDirectory('private');
  await claim(hidden);
  assert.equal(hidden.read('users', 'uid-ada').profileVisibility, undefined);
  const publicOff = withDirectory('public');
  await claim(publicOff);
  assert.equal(publicOff.read('users', 'uid-ada').profileVisibility, undefined);
  const publicOn = withDirectory('public', { 'config/features': { publicAttendeeProfiles: true } });
  await claim(publicOn);
  assert.equal(publicOn.read('users', 'uid-ada').profileVisibility, undefined);
});

test('a ticket claim cannot attach a ticket to a deleted account', async () => {
  const db = makeFakeDb({ 'tickets/tkt-1': fakeTicket() });
  const result = await claimTicket({ db, externalId: 'tkt-1', uid: 'deleted', email: 'attendee@example.com' });
  assert.deepEqual(result, { claimed: false, reason: 'account_missing' });
  assert.ok(!db.read('tickets', 'tkt-1').claimedByUid);
});

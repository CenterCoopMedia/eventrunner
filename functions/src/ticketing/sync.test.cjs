'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('sync alerts bind the selected notifier send secrets without requiring them on status or claims', () => {
  const keys = ['EVENT_EMAIL_PROVIDER', 'EVENT_TICKETING_PROVIDER', 'EVENT_OPERATOR_NOTIFIER'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const secretsOf = (handler) => Object.getOwnPropertyDescriptor(handler, '__endpoint').value
    .secretEnvironmentVariables.map((entry) => entry.key).sort();
  try {
    process.env.EVENT_EMAIL_PROVIDER = 'postmark';
    process.env.EVENT_TICKETING_PROVIDER = 'stripe';
    const ticketSecrets = ['TICKETING_API_TOKEN', 'TICKETING_WEBHOOK_SECRET'];
    for (const [notifier, extra] of [
      ['email', ['EMAIL_PROVIDER_API_KEY']],
      ['webhook', ['OPERATOR_WEBHOOK_SECRET', 'OPERATOR_WEBHOOK_URL']],
      ['none', []],
    ]) {
      process.env.EVENT_OPERATOR_NOTIFIER = notifier;
      const handlers = require('./sync.cjs').handlers;
      assert.deepEqual(secretsOf(handlers.processTicketSyncQueue), [...ticketSecrets, ...extra].sort());
      assert.deepEqual(secretsOf(handlers.ticketingSync), [...ticketSecrets, ...extra].sort());
      assert.deepEqual(secretsOf(require('./index.cjs').handlers.getTicketingStatus), ticketSecrets);
      assert.deepEqual(secretsOf(require('./registration.cjs').handlers.ticketingVerifyOrder), ticketSecrets);
    }
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

const { makeFakeDb: makeBareFakeDb } = require('../cms/firestoreFake.cjs');

// requireAdmin reads config/bootstrap LIVE from the db it is handed (issue
// #186 review: it fails closed on an absent document), so every fake this
// file builds carries the document the file's getConfig describes.
const BOOTSTRAP_DOC = { adminEmails: ['admin@example.com'] };
const makeFakeDb = (seed = {}) => makeBareFakeDb({ 'config/event': { historicalDemo: false }, 'config/bootstrap': BOOTSTRAP_DOC, ...seed });
const {
  drainTicketSyncQueue,
  runFullSync,
  createTicketingSyncHandler,
  upsertTickets,
  internals,
} = require('./sync.cjs');
const { createFakeTicketingProvider, fakeTicket } = require('./ticketingFake.cjs');
const { claimAndEnqueue } = require('./webhook.cjs');

const QUIET = { warn() {}, error() {}, info() {} };
const T0 = new Date('2026-08-20T10:00:00.000Z');

/** Queue row as the webhook writes it. */
function pendingRow(orderId, overrides = {}) {
  return { orderId, status: 'pending', attempts: 0, readyAt: T0, provider: 'eventbrite', ...overrides };
}

function makeRes() {
  const res = {
    statusCode: null, body: null, headers: {},
    set(n, v) { res.headers[n] = v; return res; },
    status(c) { res.statusCode = c; return res; },
    json(p) { res.body = p; return res; },
  };
  return res;
}

test('a complete order upserts its tickets and removes the queue row', async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1') });
  const provider = createFakeTicketingProvider({
    orders: { 'ord-1': { tickets: [fakeTicket(), fakeTicket({ externalId: 'tkt-2', email: 'B@Example.com' })] } },
  });

  const summary = await drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });

  assert.deepEqual(summary, { scanned: 1, completed: 1, retried: 0, exhausted: 0, skipped: 0 });
  assert.equal(db.read('ticket_sync_queue', 'ord-1'), undefined);

  const ticket = db.read('tickets', 'tkt-1');
  assert.equal(ticket.status, 'valid');
  assert.equal(ticket.provider, 'eventbrite');
  assert.equal(ticket.claimedByUid, null);
  assert.equal(ticket.claimPromptSentAt, null);
  assert.deepEqual(ticket.createdAt, T0);
  // Emails are lowercased on the way in (§3.3 TicketRecord).
  assert.equal(db.read('tickets', 'tkt-2').email, 'b@example.com');
});

test('a row that is not ready yet is left alone', async () => {
  const later = new Date(T0.getTime() + 60_000);
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1', { readyAt: later }) });
  const provider = createFakeTicketingProvider();

  const summary = await drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });

  assert.equal(summary.scanned, 0);
  assert.deepEqual(provider.calls.fetchOrder, []);
});

test('concurrent drains acquire one transactional lease and call the provider once', async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1') });
  let entered;
  let release;
  const reading = new Promise((resolve) => { entered = resolve; });
  const providerResult = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const provider = createFakeTicketingProvider();
  provider.fetchOrder = async () => { calls += 1; entered(); return providerResult; };
  const first = drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });
  await reading;
  const second = await drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });
  assert.equal(second.scanned, 0);
  assert.equal(calls, 1);
  release({ complete: true, tickets: [fakeTicket()] });
  await first;
  assert.equal(db.read('ticket_sync_queue', 'ord-1'), undefined);
});

test('a delivery accepted during a provider read survives completion of the previous generation', async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1', { generation: 1 }) });
  const provider = createFakeTicketingProvider();
  let call = 0;
  provider.fetchOrder = async () => {
    call += 1;
    if (call === 1) await claimAndEnqueue({ db, deliveryId: 'new-refund', orderId: 'ord-1',
      eventType: 'order.updated', providerName: 'eventbrite', now: () => T0 });
    return { complete: true, tickets: [fakeTicket({ status: call === 1 ? 'valid' : 'refunded' })] };
  };
  await drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });
  assert.equal(db.read('ticket_sync_queue', 'ord-1').generation, 2);
  await drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });
  assert.equal(db.read('tickets', 'tkt-1').status, 'refunded');
  assert.equal(db.read('ticket_sync_queue', 'ord-1'), undefined);
});

test('a fresh delivery during the final failed attempt gets its own reconciliation budget', async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1', { generation: 1, attempts: 5 }) });
  const provider = createFakeTicketingProvider();
  let calls = 0;
  provider.fetchOrder = async () => {
    calls += 1;
    if (calls === 1) {
      await claimAndEnqueue({ db, deliveryId: 'fresh-paid', orderId: 'ord-1', eventType: 'order.updated', providerName: provider.name, now: () => T0 });
      return { complete: false };
    }
    return { complete: true, tickets: [fakeTicket()] };
  };
  await drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });
  await drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });
  assert.equal(calls, 2);
  assert.equal(db.read('tickets', 'tkt-1').status, 'valid');
  assert.equal(db.read('ticket_sync_queue', 'ord-1'), undefined);
});

test('historical demos freeze queued work and full sync before any provider or database mutation', async () => {
  const row = pendingRow('ord-1');
  const db = makeFakeDb({ 'config/event': { historicalDemo: true }, 'ticket_sync_queue/ord-1': row });
  const provider = createFakeTicketingProvider({ orders: { 'ord-1': { tickets: [fakeTicket()] } } });
  await drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });
  await runFullSync({ db, provider, now: () => T0, log: QUIET });
  assert.deepEqual(provider.calls.fetchOrder, []);
  assert.deepEqual(provider.calls.listTickets, []);
  assert.deepEqual(db.read('ticket_sync_queue', 'ord-1'), row);
  assert.equal(db.ids('tickets').length, 0);
});

test('a demo freeze while fetching leaves the queue and admission unchanged', async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1') });
  const provider = createFakeTicketingProvider();
  let leased;
  provider.fetchOrder = async () => {
    leased = db.read('ticket_sync_queue', 'ord-1');
    await db.collection('config').doc('event').set({ historicalDemo: true });
    return { complete: true, tickets: [fakeTicket()] };
  };
  await drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });
  assert.deepEqual(db.read('ticket_sync_queue', 'ord-1'), leased);
  assert.equal(db.ids('tickets').length, 0);
});

test('a demo freeze racing a full-sync ticket commit aborts the ticket write', async () => {
  const db = makeFakeDb();
  const provider = createFakeTicketingProvider();
  provider.listTickets = async () => {
    db.beforeCommit = async () => db.collection('config').doc('event').set({ historicalDemo: true });
    return { tickets: [fakeTicket()] };
  };
  await runFullSync({ db, provider, now: () => T0, log: QUIET });
  assert.equal(db.ids('tickets').length, 0);
});

test('payment waiting does not spend the six provider-unreadability attempts and remains bounded', async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1', { provider: 'stripe' }) });
  let clock = T0;
  const provider = createFakeTicketingProvider({ name: 'stripe' });
  provider.fetchOrder = async () => ({ complete: true, paymentPending: true, tickets: [],
    nextReconciliationAt: new Date(clock.getTime() + 15 * 60_000) });
  for (let i = 0; i < internals.PAYMENT_RECHECK_LIMIT; i += 1) {
    await drainTicketSyncQueue({ db, provider, now: () => clock, log: QUIET });
    const row = db.read('ticket_sync_queue', 'ord-1');
    assert.equal(row.attempts, 0);
    assert.equal(row.status, 'pending');
    clock = row.readyAt;
  }
  const result = await drainTicketSyncQueue({ db, provider, now: () => clock, log: QUIET });
  assert.equal(result.exhausted, 1);
  assert.match(db.read('ticket_sync_queue', 'ord-1').lastError, /inventory is still reserved/);
});

test('a provider that owns atomic ticket persistence cannot have a stale snapshot upsert undo cancellation', async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1', { provider: 'stripe' }),
    'tickets/tkt-1': fakeTicket({ status: 'cancelled' }) });
  const provider = createFakeTicketingProvider({ name: 'stripe', orders: { 'ord-1': { tickets: [fakeTicket()] } } });
  provider.ownsTicketPersistence = true;
  await drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });
  assert.equal(db.read('tickets', 'tkt-1').status, 'cancelled');
});

test('an incomplete order backs off exponentially instead of being dropped', async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1') });
  // Placeholder attendees for the first two reads — the reference
  // implementation's silent-drop case.
  const provider = createFakeTicketingProvider({
    orders: { 'ord-1': { completeAfter: 2, tickets: [fakeTicket()] } },
  });

  let clock = T0;
  const drain = () => drainTicketSyncQueue({ db, provider, now: () => clock, log: QUIET });

  let summary = await drain();
  assert.deepEqual(summary, { scanned: 1, completed: 0, retried: 1, exhausted: 0, skipped: 0 });
  let row = db.read('ticket_sync_queue', 'ord-1');
  assert.equal(row.attempts, 1);
  assert.equal(row.readyAt.getTime() - T0.getTime(), internals.BASE_BACKOFF_MS);

  clock = new Date(row.readyAt.getTime());
  await drain();
  row = db.read('ticket_sync_queue', 'ord-1');
  assert.equal(row.attempts, 2);
  assert.equal(row.readyAt.getTime() - clock.getTime(), internals.BASE_BACKOFF_MS * 2);

  clock = new Date(row.readyAt.getTime());
  summary = await drain();
  assert.equal(summary.completed, 1);
  assert.equal(db.read('ticket_sync_queue', 'ord-1'), undefined);
  assert.ok(db.read('tickets', 'tkt-1'));
});

test('the 6th failed attempt exhausts the row and fires one OperatorEvent', async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1') });
  const provider = createFakeTicketingProvider({
    orders: { 'ord-1': { completeAfter: 99, tickets: [fakeTicket()] } },
  });
  const events = [];
  const notifyOperator = async (event) => { events.push(event); return { delivered: true, sink: 'webhook' }; };

  let clock = T0;
  for (let i = 0; i < internals.MAX_ATTEMPTS; i += 1) {
    await drainTicketSyncQueue({ db, provider, notifyOperator, now: () => clock, log: QUIET });
    const row = db.read('ticket_sync_queue', 'ord-1');
    clock = new Date(row.readyAt.getTime());
  }

  const row = db.read('ticket_sync_queue', 'ord-1');
  assert.equal(row.status, 'exhausted');
  assert.equal(row.attempts, internals.MAX_ATTEMPTS);
  assert.equal(row.lastError, 'order never became complete');
  assert.ok(row.exhaustedAt instanceof Date, 'the row survives as the forensic record');

  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'error');
  assert.match(events[0].title, /ord-1/);
  assert.equal(events[0].dedupeKey, 'ticket-sync-exhausted:ord-1');
  assert.equal(events[0].fields.attempts, '6');

  // Exhausted rows are not re-drained.
  const after = await drainTicketSyncQueue({ db, provider, notifyOperator, now: () => clock, log: QUIET });
  assert.equal(after.scanned, 0);
  assert.equal(events.length, 1);
});

test('a throwing fetchOrder is retried, then exhausted with the provider error', async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1') });
  const provider = createFakeTicketingProvider({ orders: { 'ord-1': { throwTimes: 99 } } });
  const events = [];

  let clock = T0;
  for (let i = 0; i < internals.MAX_ATTEMPTS; i += 1) {
    await drainTicketSyncQueue({
      db, provider, notifyOperator: async (e) => events.push(e), now: () => clock, log: QUIET,
    });
    clock = new Date(db.read('ticket_sync_queue', 'ord-1').readyAt.getTime());
  }

  const row = db.read('ticket_sync_queue', 'ord-1');
  assert.equal(row.status, 'exhausted');
  assert.match(row.lastError, /fetchOrder failed: provider unavailable/);
  assert.equal(events.length, 1);
});

test('the attempt is spent BEFORE the provider is called — a crash cannot loop forever', async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1') });
  const provider = createFakeTicketingProvider();
  let attemptsAtFetch = null;
  provider.fetchOrder = async () => {
    attemptsAtFetch = db.read('ticket_sync_queue', 'ord-1').attempts;
    throw new Error('container died');
  };

  await drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });

  assert.equal(attemptsAtFetch, 1);
});

test('the queue row survives until the upsert succeeds', async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-1': pendingRow('ord-1') });
  const provider = createFakeTicketingProvider({ orders: { 'ord-1': { tickets: [fakeTicket()] } } });
  const realRunTransaction = db.runTransaction.bind(db);
  db.runTransaction = async () => { throw new Error('upsert exploded'); };

  await assert.rejects(
    drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET }),
    /upsert exploded/,
  );
  assert.ok(db.read('ticket_sync_queue', 'ord-1'), 'the order would have been lost');

  db.runTransaction = realRunTransaction;
  const clock = new Date(db.read('ticket_sync_queue', 'ord-1').readyAt.getTime());
  await drainTicketSyncQueue({ db, provider, now: () => clock, log: QUIET });
  assert.ok(db.read('tickets', 'tkt-1'));
  assert.equal(db.read('ticket_sync_queue', 'ord-1'), undefined);
});

test("an order for a different event is dropped, not retried", async () => {
  const db = makeFakeDb({ 'ticket_sync_queue/ord-9': pendingRow('ord-9') });
  const provider = createFakeTicketingProvider({
    orders: { 'ord-9': { externalEventId: 'evt-other', tickets: [fakeTicket()] } },
  });

  const summary = await drainTicketSyncQueue({ db, provider, now: () => T0, log: QUIET });

  assert.equal(summary.skipped, 1);
  assert.equal(db.read('ticket_sync_queue', 'ord-9'), undefined);
  assert.equal(db.read('tickets', 'tkt-1'), undefined);
});

test('the upsert is idempotent and never unclaims a ticket that keeps its address', async () => {
  const db = makeFakeDb();
  const record = { ...fakeTicket(), ticketClassId: 'class-7', eventId: 'evt-1' };

  await upsertTickets({ db, tickets: [record], providerName: 'eventbrite', now: () => T0, log: QUIET });
  await db.collection('tickets').doc('tkt-1').set(
    { claimedByUid: 'uid-1', claimedAt: T0, claimPromptSentAt: T0 }, { merge: true },
  );

  const later = new Date(T0.getTime() + 3_600_000);
  const counts = await upsertTickets({
    db,
    tickets: [{ ...record, status: 'refunded', ticketClass: 'VIP' }],
    providerName: 'eventbrite',
    now: () => later,
    log: QUIET,
  });

  assert.deepEqual(counts, { created: 0, updated: 1, skipped: 0, released: [] });
  assert.equal(db.ids('tickets').length, 1);
  const ticket = db.read('tickets', 'tkt-1');
  assert.equal(ticket.status, 'refunded');
  assert.equal(ticket.ticketClass, 'VIP');
  assert.equal(ticket.ticketClassId, 'class-7', 'renaming a label does not change the class identity');
  assert.equal(ticket.eventId, 'evt-1');
  assert.equal(ticket.claimedByUid, 'uid-1', 'a re-sync unclaimed a ticket');
  assert.deepEqual(ticket.claimPromptSentAt, T0);
  assert.deepEqual(ticket.createdAt, T0);
  assert.deepEqual(ticket.updatedAt, later);
});

test('a sync gives a ticket to a new person only when the provider names another address', async () => {
  const claimed = { ...fakeTicket({ email: 'Ada@Example.com' }), claimedByUid: 'uid-ada', claimedAt: T0 };
  const answers = { ticketId: 'tkt-1', uid: 'uid-ada', answers: { phone: '555 0100' } };
  const db = makeFakeDb({ 'tickets/tkt-1': claimed, 'ticket_answers/tkt-1': answers });
  const sync = (email) => upsertTickets({ db, tickets: [fakeTicket({ email })], providerName: 'eventbrite', now: () => T0, log: QUIET });

  // The same address in another form, then an attendee the provider sends without one.
  for (const email of [' ada@example.COM ', null, 'Info Requested', 'ada@example.com']) {
    await sync(email);
    const ticket = db.read('tickets', 'tkt-1');
    assert.equal(ticket.claimedByUid, 'uid-ada', `claim after ${email}`);
    assert.equal(ticket.email.toLowerCase(), 'ada@example.com', `address after ${email}`);
    assert.deepEqual(db.read('ticket_answers', 'tkt-1'), answers);
  }

  await sync('grace@example.com');
  const ticket = db.read('tickets', 'tkt-1');
  assert.equal(ticket.email, 'grace@example.com');
  assert.equal(ticket.claimedByUid, null);
  assert.equal(ticket.claimedAt, null);
  assert.equal(db.read('ticket_answers', 'tkt-1'), undefined);
});

test('a stored address that is not a plain one never makes its holder a new person', async () => {
  const answers = { ticketId: 'tkt-1', uid: 'uid-ada', answers: { phone: '555 0100' } };
  for (const stored of ['info requested', null, 'ada@example.com\u200b', '<ada@example.com>', 'mailto:ada@example.com']) {
    const db = makeFakeDb({
      'tickets/tkt-1': { ...fakeTicket({ email: stored }), claimedByUid: 'uid-ada', claimedAt: T0 },
      'ticket_answers/tkt-1': answers,
    });
    const { released } = await upsertTickets({ db, tickets: [fakeTicket({ email: 'ada@example.com' })], providerName: 'eventbrite', now: () => T0, log: QUIET });
    assert.equal(db.read('tickets', 'tkt-1').claimedByUid, 'uid-ada', `claim after ${stored}`);
    assert.equal(db.read('tickets', 'tkt-1').email, 'ada@example.com');
    assert.deepEqual(db.read('ticket_answers', 'tkt-1'), answers);
    assert.deepEqual(released, []);
  }
});

test('an attendee sent without a usable address keeps the name on the ticket too', async () => {
  const db = makeFakeDb({ 'tickets/tkt-1': fakeTicket({ email: 'ada@example.com' }), 'tickets/tkt-2': fakeTicket({ externalId: 'tkt-2', email: null }) });
  await upsertTickets({ db, providerName: 'eventbrite', now: () => T0, log: QUIET, tickets: [
    fakeTicket({ email: 'Info Requested', firstName: 'Info Requested', lastName: 'Info Requested' }),
    // An event that collects no address can still correct a name.
    fakeTicket({ externalId: 'tkt-2', email: null, firstName: 'Augusta' }),
  ] });
  const { email, firstName, lastName } = db.read('tickets', 'tkt-1');
  assert.deepEqual({ email, firstName, lastName }, { email: 'ada@example.com', firstName: 'Ada', lastName: 'Lovelace' });
  assert.equal(db.read('tickets', 'tkt-2').firstName, 'Augusta');
});

test('a full sync counts each account that lost a ticket and logs ticket ids without an address', async () => {
  const held = (externalId, uid) => ({ ...fakeTicket({ externalId, email: `${uid}@example.com` }), claimedByUid: uid, claimedAt: T0 });
  const db = makeFakeDb({ 'tickets/a': held('a', 'ada'), 'tickets/b': held('b', 'ada'), 'tickets/c': held('c', 'cy'), 'tickets/d': fakeTicket({ externalId: 'd', email: 'dee@example.com' }) });
  const page = (ids) => ({ tickets: ids.map((externalId) => fakeTicket({ externalId, email: 'new@example.com' })) });
  const provider = createFakeTicketingProvider({ pages: [page(['a']), page(['b', 'c', 'd'])] });
  const lines = [];
  const totals = await runFullSync({ db, provider, now: () => T0, log: { ...QUIET, warn: (line) => lines.push(line) } });
  assert.equal(totals.updated, 4);
  assert.equal(totals.accountsLosingTicket, 2);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /: a$/);
  assert.doesNotMatch(lines.join('\n'), /@/);
});

for (const terminal of ['refunded', 'cancelled']) {
  for (const incoming of ['valid', 'pending_info']) {
    test(`an unversioned ${incoming} sync preserves a stored ${terminal} status`, async () => {
      const db = makeFakeDb({ 'tickets/tkt-1': {
        ...fakeTicket({ status: terminal }), claimedByUid: 'uid-1', claimedAt: T0,
      } });
      await upsertTickets({ db, tickets: [fakeTicket({ status: incoming })], providerName: 'eventbrite', log: QUIET });
      assert.equal(db.read('tickets', 'tkt-1').status, terminal);
      assert.equal(db.read('tickets', 'tkt-1').claimedByUid, 'uid-1');
      assert.deepEqual(db.read('tickets', 'tkt-1').claimedAt, T0);
    });
  }
}

test('a refund racing a valid upsert commit is preserved on transaction retry', async () => {
  const db = makeFakeDb({ 'tickets/tkt-1': fakeTicket() });
  db.beforeCommit = async () => {
    await db.collection('tickets').doc('tkt-1').set({ status: 'refunded' }, { merge: true });
  };
  await upsertTickets({ db, tickets: [fakeTicket()], providerName: 'eventbrite', log: QUIET });
  assert.equal(db.read('tickets', 'tkt-1').status, 'refunded');
});

test('normalizeTicket refuses an unkeyable record, retains scoped class identity and buckets unknown statuses', () => {
  assert.equal(internals.normalizeTicket({ email: 'a@b.c' }, 'manual'), null);
  assert.equal(internals.normalizeTicket({ externalId: '../x' }, 'manual'), null);

  const normalized = internals.normalizeTicket(
    { externalId: 'tkt-9', status: 'transferred', quantity: 0, email: '  A@B.C ' },
    'manual',
  );
  assert.equal(normalized.status, 'pending_info');
  assert.equal(normalized.quantity, 1);
  assert.equal(normalized.email, 'a@b.c');
  assert.equal(normalized.provider, 'manual');
  assert.equal(normalized.firstName, null);
  assert.equal(normalized.ticketClassId, null, 'historical labels are not class identifiers');
  const scoped = internals.normalizeTicket({ externalId: 'tkt-10', ticketClass: 'Full event',
    ticketClassId: 'workshop-only', eventId: 'original-event', resourceGrant: { all: true } }, 'manual', 'configured-event');
  assert.equal(scoped.ticketClassId, 'workshop-only');
  assert.equal(scoped.eventId, 'original-event', 'sync preserves an existing source event identity');
  assert.equal(Object.hasOwn(scoped, 'resourceGrant'), false);
  assert.equal(internals.normalizeTicket({ externalId: 'tkt-11' }, 'manual', 'configured-event').eventId, 'configured-event');
});

test('unkeyable tickets are counted as skipped, not written under a made-up id', async () => {
  const db = makeFakeDb();
  const counts = await upsertTickets({
    db, tickets: [fakeTicket(), { email: 'x@y.z' }], providerName: 'manual', now: () => T0, log: QUIET,
  });
  assert.deepEqual(counts, { created: 1, updated: 0, skipped: 1, released: [] });
  assert.deepEqual(db.ids('tickets'), ['tkt-1']);
});

test('backoff doubles and then clamps', () => {
  assert.equal(internals.backoffMsFor(1), internals.BASE_BACKOFF_MS);
  assert.equal(internals.backoffMsFor(2), internals.BASE_BACKOFF_MS * 2);
  assert.equal(internals.backoffMsFor(60), internals.MAX_BACKOFF_MS);
  assert.equal(internals.backoffMsFor(undefined), internals.BASE_BACKOFF_MS);
});

test('a full sync walks every page', async () => {
  const db = makeFakeDb();
  const provider = createFakeTicketingProvider({
    pages: [
      { tickets: [fakeTicket({ externalId: 'a' })] },
      { tickets: [fakeTicket({ externalId: 'b' })] },
      { tickets: [fakeTicket({ externalId: 'c' })], nextPageToken: null },
    ],
  });

  const totals = await runFullSync({ db, provider, since: '2026-08-01', now: () => T0, log: QUIET });

  assert.equal(totals.pages, 3);
  assert.equal(totals.created, 3);
  assert.equal(totals.truncated, false);
  assert.deepEqual(db.ids('tickets').sort(), ['a', 'b', 'c']);
  assert.equal(provider.calls.listTickets[0].since, '2026-08-01');
});

test('a non-terminating page cursor stops at the page cap', async () => {
  const db = makeFakeDb();
  const provider = createFakeTicketingProvider();
  provider.listTickets = async () => ({ tickets: [fakeTicket()], nextPageToken: 'always-more' });

  const totals = await runFullSync({ db, provider, now: () => T0, log: QUIET });

  assert.equal(totals.pages, internals.MAX_SYNC_PAGES);
  assert.equal(totals.truncated, true);
  assert.equal(totals.stoppedReason, 'page-limit');
  assert.equal(totals.nextCursor, 'always-more');
});

test('a full sync stops before a new page once its time budget is spent', async () => {
  const db = makeFakeDb();
  const provider = createFakeTicketingProvider();
  let clock = T0.getTime();
  let page = 0;
  // Each page takes three minutes of the clock.
  provider.listTickets = async () => {
    page += 1;
    clock += 3 * 60 * 1000;
    return { tickets: [fakeTicket({ externalId: `t-${page}` })], nextPageToken: 'more' };
  };

  const totals = await runFullSync({ db, provider, now: () => new Date(clock), log: QUIET });

  // Pages start at 0, 3 and 6 minutes; the 9-minute start is past the 7-minute budget.
  assert.equal(totals.pages, 3);
  assert.equal(totals.created, 3);
  assert.equal(totals.truncated, true);
  assert.equal(totals.stoppedReason, 'time-limit');
  assert.equal(totals.nextCursor, 'more');
  assert.ok(internals.SYNC_TIME_BUDGET_MS < 540 * 1000);
});

test('a complete full sync returns no cursor', async () => {
  const db = makeFakeDb();
  const provider = createFakeTicketingProvider({ pages: [{ tickets: [fakeTicket()], nextPageToken: null }] });
  const totals = await runFullSync({ db, provider, now: () => T0, log: QUIET });
  assert.equal(totals.truncated, false);
  assert.equal(totals.nextCursor, null);
});

const ADMIN_AUTH = { verifyIdToken: async () => ({ uid: 'u1', email: 'admin@example.com', email_verified: true }) };
const ADMIN_CONFIG = async () => ({ bootstrap: { adminEmails: ['admin@example.com'] } });
const syncAs = (handler, body = {}) => {
  const res = makeRes();
  return handler({ method: 'POST', headers: { authorization: 'Bearer admin' }, body }, res).then(() => res);
};

test('a provider failure after some pages stops the run with a cursor for the failed page', async () => {
  const db = makeFakeDb();
  const provider = createFakeTicketingProvider();
  const tokens = [];
  provider.listTickets = async ({ pageToken } = {}) => {
    tokens.push(pageToken);
    if (pageToken === 'page-2') throw new Error('rate limited');
    return { tickets: [fakeTicket({ externalId: 'a' }), fakeTicket({ externalId: 'b' })], nextPageToken: 'page-2' };
  };
  const handler = createTicketingSyncHandler({ db, provider, auth: ADMIN_AUTH, getConfig: ADMIN_CONFIG, log: QUIET });

  const res = await syncAs(handler);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.truncated, true);
  assert.equal(res.body.stoppedReason, 'provider-error');
  assert.equal(res.body.nextCursor, 'page-2');
  assert.equal(res.body.created, 2);
  assert.equal(res.body.pages, 1);
  assert.deepEqual(db.ids('tickets').sort(), ['a', 'b']);
});

test('a resumed run starts at the cursor and reports only its own counts', async () => {
  const db = makeFakeDb({ 'tickets/a': { ...fakeTicket({ externalId: 'a' }), claimedByUid: null } });
  const provider = createFakeTicketingProvider();
  const tokens = [];
  provider.listTickets = async ({ pageToken } = {}) => {
    tokens.push(pageToken);
    return { tickets: [fakeTicket({ externalId: 'c' })], nextPageToken: null };
  };
  const handler = createTicketingSyncHandler({ db, provider, auth: ADMIN_AUTH, getConfig: ADMIN_CONFIG, log: QUIET });

  const res = await syncAs(handler, { cursor: ' page-2 ' });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(tokens, ['page-2']);
  assert.equal(res.body.created, 1);
  assert.equal(res.body.updated, 0);
  assert.equal(res.body.truncated, false);
  assert.equal(res.body.nextCursor, null);
});

test('a resumed run whose first page fails returns the same cursor, so Continue retries that page', async () => {
  const provider = createFakeTicketingProvider();
  provider.listTickets = async () => { throw new Error('An order is still being reconciled; retry the sync.'); };
  const handler = createTicketingSyncHandler({ db: makeFakeDb(), provider, auth: ADMIN_AUTH, getConfig: ADMIN_CONFIG, log: QUIET });

  const res = await syncAs(handler, { cursor: 'ord_0025' });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.stoppedReason, 'provider-error');
  assert.equal(res.body.nextCursor, 'ord_0025');
  assert.equal(res.body.pages, 0);
});

test('a cursor that is not a short plain string is refused before the provider is read', async () => {
  const provider = createFakeTicketingProvider();
  let read = false;
  provider.listTickets = async () => { read = true; return { tickets: [], nextPageToken: null }; };
  const handler = createTicketingSyncHandler({ db: makeFakeDb(), provider, auth: ADMIN_AUTH, getConfig: ADMIN_CONFIG, log: QUIET });

  for (const cursor of [42, { token: 'x' }, '   ', 'x'.repeat(internals.MAX_CURSOR_LENGTH + 1), 'a\u0000b', 'line\nbreak']) {
    const res = await syncAs(handler, { cursor });
    assert.equal(res.statusCode, 400, JSON.stringify(cursor));
    assert.equal(res.body.error.code, 'bad-cursor');
    assert.equal(res.body.error.message, 'The sync cannot continue from this point. Start the sync again from the beginning.');
  }
  assert.equal(read, false);
});

test('a cursor the provider refuses is the same actionable refusal, not a crash', async () => {
  const provider = createFakeTicketingProvider();
  provider.listTickets = async () => { throw Object.assign(new Error('Invalid Stripe ticket page token.'), { code: 'invalid-page-token' }); };
  const handler = createTicketingSyncHandler({ db: makeFakeDb(), provider, auth: ADMIN_AUTH, getConfig: ADMIN_CONFIG, log: QUIET });

  const res = await syncAs(handler, { cursor: 'stale' });

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'bad-cursor');
});

test('a write failure part way through the first page still counts the tickets written before it', async () => {
  const db = makeFakeDb();
  const provider = createFakeTicketingProvider({
    pages: [{ tickets: [fakeTicket({ externalId: 'a' }), fakeTicket({ externalId: 'b' })], nextPageToken: null }],
  });
  const runTransaction = db.runTransaction.bind(db);
  let transactions = 0;
  db.runTransaction = async (fn, opts) => {
    transactions += 1;
    if (transactions === 2) throw new Error('aborted');
    return runTransaction(fn, opts);
  };
  const handler = createTicketingSyncHandler({ db, provider, auth: ADMIN_AUTH, getConfig: ADMIN_CONFIG, log: QUIET });

  const res = await syncAs(handler);

  // The first page has no cursor: the next run starts from the beginning.
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.stoppedReason, 'provider-error');
  assert.equal(res.body.nextCursor, null);
  assert.equal(res.body.created, 1);
  assert.deepEqual(db.ids('tickets'), ['a']);
});

test('ticketingSync has a time limit that fits a full sync', () => {
  const endpoint = Object.getOwnPropertyDescriptor(require('./sync.cjs').handlers.ticketingSync, '__endpoint').value;
  assert.equal(endpoint.timeoutSeconds, 540);
});

test('ticketingSync is admin-gated and POST-only', async () => {
  const db = makeFakeDb();
  const provider = createFakeTicketingProvider({ pages: [{ tickets: [fakeTicket()] }] });
  const getConfig = async () => ({ bootstrap: { adminEmails: ['admin@example.com'] } });
  const auth = {
    verifyIdToken: async (token) => {
      if (token === 'admin') return { uid: 'u1', email: 'admin@example.com', email_verified: true };
      return { uid: 'u2', email: 'attendee@example.com', email_verified: true };
    },
  };
  const handler = createTicketingSyncHandler({ db, provider, auth, getConfig, now: () => T0, log: QUIET });

  const wrongMethod = makeRes();
  await handler({ method: 'GET', headers: {} }, wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);

  const anon = makeRes();
  await handler({ method: 'POST', headers: {}, body: {} }, anon);
  assert.equal(anon.statusCode, 401);

  const nonAdmin = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer attendee' }, body: {} }, nonAdmin);
  assert.equal(nonAdmin.statusCode, 403);
  assert.equal(db.ids('tickets').length, 0);

  const admin = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer admin' }, body: {} }, admin);
  assert.equal(admin.statusCode, 200);
  assert.equal(admin.body.created, 1);
});

test('a provider failure during a full sync is a 502, not a stack trace', async () => {
  const provider = createFakeTicketingProvider();
  provider.listTickets = async () => { throw new Error('rate limited'); };
  const handler = createTicketingSyncHandler({
    db: makeFakeDb(),
    provider,
    auth: { verifyIdToken: async () => ({ uid: 'u1', email: 'admin@example.com', email_verified: true }) },
    getConfig: async () => ({ bootstrap: { adminEmails: ['admin@example.com'] } }),
    log: QUIET,
  });

  const res = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer admin' }, body: {} }, res);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.error.code, 'provider-error');
  assert.equal(res.body.error.message, 'The ticketing provider could not be read. No tickets changed. Try again in a few minutes.');
});

// The Stripe provider commits each order itself while it lists a page.
const { createStripeProvider } = require('./providers/stripe.cjs');
const STRIPE_ENV = { EVENT_TICKETING_PROVIDER: 'stripe', EVENT_TICKETING_EVENT_ID: 'conference-1',
  EVENT_STRIPE_ACCOUNT_ID: 'acct_fixture', EVENT_STRIPE_MODE: 'test' };
const STRIPE_ORDER = { attemptId: 'att_fixture', eventId: 'conference-1', provider: 'stripe',
  stripeAccountId: 'acct_fixture', livemode: false, stripeSessionId: 'cs_test_fixture' };
const UNKNOWN_OUTCOME = 'The sync stopped on an error. Some tickets may be saved. Run the sync again. It does not make duplicate tickets.';

function stripeSyncFixture(reconcile, ids = ['ord_a', 'ord_b', 'ord_c']) {
  const db = makeFakeDb(Object.fromEntries(ids.map((id) => [`ticket_orders/${id}`, { ...STRIPE_ORDER, id }])));
  const provider = createStripeProvider({ env: STRIPE_ENV, db, stripeClient: {} });
  const started = [];
  provider.reconcileOrder = async (orderId) => {
    started.push(orderId);
    return reconcile(orderId);
  };
  return { db, provider, started };
}
const reconciled = (orderId) => ({ complete: true, tickets: [{ externalId: `t_${orderId}` }] });

test('a Stripe page that passes the time budget stops before the next order and resumes at it', async () => {
  let clock = T0.getTime();
  // Each order takes four minutes: ord_a ends at 4, ord_b at 8, past the 7-minute budget.
  const { db, provider, started } = stripeSyncFixture((orderId) => { clock += 4 * 60 * 1000; return reconciled(orderId); });
  const now = () => new Date(clock);

  const first = await runFullSync({ db, provider, now, log: QUIET });
  assert.equal(first.truncated, true);
  assert.equal(first.stoppedReason, 'time-limit');
  assert.equal(first.updated, 2);
  assert.equal(first.nextCursor, 'ord_b');

  const rest = await runFullSync({ db, provider, cursor: first.nextCursor, now, log: QUIET });
  assert.equal(rest.truncated, false);
  assert.equal(rest.updated, 1);
  assert.deepEqual(started, ['ord_a', 'ord_b', 'ord_c']);
});

test('a Stripe order that fails part way through a fresh first page keeps the counts and resumes at the failed order', async () => {
  const { db, provider, started } = stripeSyncFixture((orderId) => {
    if (orderId === 'ord_b' && started.length === 2) return { complete: false, retryWithoutAttempt: true, tickets: [] };
    return reconciled(orderId);
  });
  const handler = createTicketingSyncHandler({ db, provider, auth: ADMIN_AUTH, getConfig: ADMIN_CONFIG, log: QUIET });

  const res = await syncAs(handler);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.truncated, true);
  assert.equal(res.body.stoppedReason, 'provider-error');
  assert.equal(res.body.updated, 1);
  assert.equal(res.body.nextCursor, 'ord_a');

  const resumed = await syncAs(handler, { cursor: res.body.nextCursor });
  assert.equal(resumed.body.truncated, false);
  assert.equal(resumed.body.updated, 2);
  assert.deepEqual(started, ['ord_a', 'ord_b', 'ord_b', 'ord_c']);
});

test('a Stripe order that fails on a later page adds the committed orders to the totals', async () => {
  const ids = Array.from({ length: 27 }, (_, i) => `ord_${String(i).padStart(2, '0')}`);
  const { db, provider } = stripeSyncFixture((orderId) => {
    if (orderId === 'ord_26') throw new Error('Stripe reconciliation is temporarily unavailable.');
    return reconciled(orderId);
  }, ids);

  const totals = await runFullSync({ db, provider, now: () => T0, log: QUIET });
  assert.equal(totals.pages, 1);
  assert.equal(totals.updated, 26);
  assert.equal(totals.stoppedReason, 'provider-error');
  assert.equal(totals.nextCursor, 'ord_25');
});

test('a fresh sync whose first Stripe order fails does not claim that no tickets changed', async () => {
  const { db, provider } = stripeSyncFixture(() => { throw new Error('Stripe reconciliation is temporarily unavailable.'); });
  const handler = createTicketingSyncHandler({ db, provider, auth: ADMIN_AUTH, getConfig: ADMIN_CONFIG, log: QUIET });
  const res = await syncAs(handler);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.error.code, 'provider-error');
  assert.equal(res.body.error.message, UNKNOWN_OUTCOME);
});

test('a fresh sync whose first Stripe order is still reconciling says no tickets changed', async () => {
  const { db, provider } = stripeSyncFixture(() => ({ complete: false, retryWithoutAttempt: true, tickets: [] }));
  const handler = createTicketingSyncHandler({ db, provider, auth: ADMIN_AUTH, getConfig: ADMIN_CONFIG, log: QUIET });
  const res = await syncAs(handler);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.error.message, 'The ticketing provider could not be read. No tickets changed. Try again in a few minutes.');
});

test('a fresh sync whose first ticket write fails does not claim that no tickets changed', async () => {
  const db = makeFakeDb();
  const provider = createFakeTicketingProvider({ pages: [{ tickets: [fakeTicket({ externalId: 'a' })], nextPageToken: null }] });
  db.runTransaction = async () => { throw new Error('deadline exceeded'); };
  const handler = createTicketingSyncHandler({ db, provider, auth: ADMIN_AUTH, getConfig: ADMIN_CONFIG, log: QUIET });
  const res = await syncAs(handler);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.error.message, UNKNOWN_OUTCOME);
});

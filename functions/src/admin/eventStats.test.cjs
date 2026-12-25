'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createGetEventStatsHandler, internals } = require('./eventStats.cjs');
const { readStaffRegistration } = require('../users/staffRegistration.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { seedDemo } = require('../../../scripts/seed-demo-event.cjs');

// requireAdmin reads config/bootstrap live from the db it is handed and
// fails closed on an absent document, so every fixture carries it.
const BOOTSTRAP = {
  'config/bootstrap': { adminEmails: ['admin@example.org'], staffEmails: ['staff@example.org'] },
};

const TOKENS = {
  'operator-token': { uid: 'op1', email: 'admin@example.org', email_verified: true },
  'staff-token': { uid: 'st1', email: 'staff@example.org', email_verified: true },
  'stranger-token': { uid: 'u1', email: 'stranger@example.org', email_verified: true },
  'unverified-token': { uid: 'op2', email: 'admin@example.org', email_verified: false },
};

const auth = {
  async verifyIdToken(token) {
    if (TOKENS[token]) return TOKENS[token];
    throw new Error('auth/argument-error');
  },
};
const getConfig = async () => ({ bootstrap: BOOTSTRAP['config/bootstrap'] });
const NOW = Date.parse('2026-10-01T13:14:00Z');
const silentLog = { error() {}, warn() {} };

function req({ method = 'POST', token = 'operator-token' } = {}) {
  return { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: {} };
}

function fakeRes() {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    set(name, value) { res.headers[name] = value; return res; },
    status(code) { res.statusCode = code; return res; },
    json(payload) { res.body = payload; return res; },
  };
  return res;
}

async function call(db, options) {
  const res = fakeRes();
  await createGetEventStatsHandler({ db, auth, getConfig, now: () => NOW, log: silentLog })(req(options), res);
  return res;
}

/**
 * The db, with every `count()` recorded by the collection and filter it ran
 * on. `reject` names one of those labels; its `count().get()` throws.
 */
function instrument(db, { reject = null } = {}) {
  const counted = [];
  const wrap = (target, label) => new Proxy(target, {
    get(object, prop) {
      if (prop === 'where') {
        return (field, op, value) => wrap(object.where(field, op, value), `${label} ${field}==${value}`);
      }
      if (prop === 'count') {
        return () => {
          counted.push(label);
          if (label === reject) return { _kind: 'aggregate', get: async () => { throw new Error('UNAVAILABLE'); } };
          return object.count();
        };
      }
      const value = object[prop];
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });
  const wrapped = new Proxy(db, {
    get(object, prop) {
      if (prop === 'collection') return (name) => wrap(object.collection(name), name);
      const value = object[prop];
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });
  return { db: wrapped, counted };
}

/** Every leaf key path of a plain object, dotted, sorted. */
function leafPaths(value, prefix = '') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => leafPaths(child, prefix ? `${prefix}.${key}` : key)).sort();
}

/** Run the demo seed with its progress output swallowed. */
async function seeded() {
  const db = makeFakeDb(BOOTSTRAP);
  const log = console.log;
  console.log = () => {};
  try {
    await seedDemo({ db, store: require('../cms/store.cjs'), args: {}, now: () => Date.parse('2026-01-01T00:00:00Z') });
  } finally {
    console.log = log;
  }
  return db;
}

/** `n` documents in a collection, each with `data`. */
async function addDocs(db, collection, prefix, n, data) {
  for (let i = 0; i < n; i += 1) {
    await db.collection(collection).doc(`${prefix}-${i}`).set({ ...data });
  }
}

test('getEventStats answers 405 to anything but POST', async () => {
  const res = await call(makeFakeDb(BOOTSTRAP), { method: 'GET' });
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.Allow, 'POST');
});

test('getEventStats refuses a caller with no token, a non-admin, and an unverified address, before any count', async () => {
  for (const [token, status] of [[null, 401], ['stranger-token', 403], ['unverified-token', 403], ['forged', 401]]) {
    const { db, counted } = instrument(makeFakeDb(BOOTSTRAP));
    const res = await call(db, { token });
    assert.equal(res.statusCode, status, `token ${token}`);
    assert.equal(res.body.readAt, undefined);
    assert.equal(res.body.registrations, undefined);
    assert.deepEqual(counted, [], `no aggregate ran for token ${token}`);
  }
});

test('getEventStats admits staff as well as operators', async () => {
  for (const token of ['staff-token', 'operator-token']) {
    const res = await call(makeFakeDb(BOOTSTRAP), { token });
    assert.equal(res.statusCode, 200, token);
    assert.equal(res.body.readAt, new Date(NOW).toISOString());
  }
});

test('getEventStats measures the existing collection totals with thirty-nine count() aggregates', async () => {
  const { db, counted } = instrument(await seeded());
  const res = await call(db);
  assert.equal(res.statusCode, 200);
  assert.equal(counted.length, 39);
  assert.equal(new Set(counted).size, 39);
  // Whole collections and == filters only: single-field indexes serve them.
  for (const label of counted) assert.ok(label.split(' ').slice(1).every((part) => part.includes('==')), label);
});

// Separate queries could each see a different moment: an account
// moving from ticketed to approved between two counts was counted twice,
// and a funnel stage could exceed its total (connector review of PR 272).
// A read-only transaction reads every aggregate at one time.
test('getEventStats reads every aggregate inside one read-only transaction', async () => {
  const base = await seeded();
  const transactions = [];
  const db = new Proxy(base, {
    get(object, prop) {
      if (prop === 'runTransaction') {
        return async (fn, options) => {
          const reads = [];
          transactions.push({ options, reads });
          return object.runTransaction((tx) => fn(new Proxy(tx, {
            get(txObject, txProp) {
              if (txProp === 'get') return (target) => { reads.push(target); return txObject.get(target); };
              const value = txObject[txProp];
              return typeof value === 'function' ? value.bind(txObject) : value;
            },
          })), options);
        };
      }
      const value = object[prop];
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });
  const res = await call(db);
  assert.equal(res.statusCode, 200);
  assert.equal(transactions.length, 1);
  assert.deepEqual(transactions[0].options, { readOnly: true });
  assert.equal(transactions[0].reads.length, 41);
});

test('getEventStats returns the counts for the seeded demo event', async () => {
  const db = await seeded();
  // Accounts: 3 pending (a speaker and a removed speaker are not requests), 2 ticketed, 3 approved, 4 revoked; 6 profiles complete.
  await addDocs(db, 'users', 'pending', 1, { registrationStatus: 'pending', profileComplete: false, speakerId: null });
  await addDocs(db, 'users', 'speaker', 1, { registrationStatus: 'pending', profileComplete: false, speakerId: 'spk-1' });
  await addDocs(db, 'users', 'removed-speaker', 1, { registrationStatus: 'pending', profileComplete: false, speakerId: null, removedSpeakerId: 'spk-2' });
  await addDocs(db, 'users', 'ticketed', 2, { registrationStatus: 'ticketed', profileComplete: true });
  await addDocs(db, 'users', 'approved', 3, { registrationStatus: 'approved', profileComplete: true });
  await addDocs(db, 'users', 'revoked-done', 1, { registrationStatus: 'revoked', profileComplete: true });
  await addDocs(db, 'users', 'revoked', 3, { registrationStatus: 'revoked', profileComplete: false });
  // Owners and Editors are not counted (issue #1850).
  await addDocs(db, 'users', 'site-team', 2, { registrationStatus: 'pending', profileComplete: true, speakerId: null, role: 'site_team' });
  // Ticket records: 5 valid, 6 refunded, 7 cancelled, 8 waiting for details.
  await addDocs(db, 'tickets', 'valid', 5, { status: 'valid' });
  await addDocs(db, 'tickets', 'refunded', 6, { status: 'refunded' });
  await addDocs(db, 'tickets', 'cancelled', 7, { status: 'cancelled' });
  await addDocs(db, 'tickets', 'pending-info', 8, { status: 'pending_info' });
  // Speakers beyond the historical fixture's 25 public speakers.
  await addDocs(db, 'speakers', 'draft', 1, { status: 'draft' });
  await addDocs(db, 'speakers', 'invited', 2, { status: 'invited' });
  await addDocs(db, 'speakers', 'accepted', 3, { status: 'accepted' });
  await addDocs(db, 'speakers', 'removed', 4, { status: 'removed' });
  // One session with unpublished changes, and one taken off the site.
  const [changed, hidden] = db.ids('cmsSchedule_drafts');
  await db.collection('cmsSchedule_drafts').doc(changed).update({ status: 'dirty' });
  await db.collection('cmsSchedule').doc(hidden).update({ visible: false });

  const res = await call(db);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    readAt: '2026-10-01T13:14:00.000Z',
    registrations: {
      total: 12,
      waiting: 1,
      byStatus: { pending: 3, ticketed: 2, approved: 3, revoked: 4 },
      profileComplete: 6,
      pendingClaim: 0,
      pendingPaidClaim: 0,
    },
    tickets: { total: 26, byStatus: { valid: 5, refunded: 6, cancelled: 7, pending_info: 8 }, unclaimed: 5, unclaimedNoAccount: 5 },
    speakers: { total: 35, byStatus: { draft: 1, invited: 2, accepted: 3, approved: 25, removed: 4 } },
    content: {
      cmsContent: { published: 46, drafts: 0 },
      cmsSchedule: { published: 11, drafts: 1 },
      cmsOrganizations: { published: 4, drafts: 0 },
      // No invented past editions or sponsor offers in this historical demo.
      cmsTimeline: { published: 0, drafts: 0 },
      cmsUpdates: { published: 1, drafts: 0 },
      cmsPages: { published: 14, drafts: 0 },
      cmsEvents: { published: 0, drafts: 0 },
    },
    funnel: [
      { id: 'people', count: 17 },
      { id: 'accounts', count: 12 },
      { id: 'ticketed-or-approved', count: 5 },
      { id: 'approved', count: 3 },
    ],
  });
});

test('the funnel nests: an account approved straight from pending counts in both later stages', async () => {
  const db = makeFakeDb(BOOTSTRAP);
  // Pending, then approved by an admin with no ticket (a press or volunteer
  // grant): its stored status is simply 'approved'.
  await db.collection('users').doc('press').set({ registrationStatus: 'approved' });
  await db.collection('users').doc('buyer').set({ registrationStatus: 'ticketed' });
  await db.collection('users').doc('new').set({ registrationStatus: 'pending' });
  await db.collection('users').doc('gone').set({ registrationStatus: 'revoked' });
  const res = await call(db);
  assert.deepEqual(res.body.funnel, [
    { id: 'people', count: 4 },
    { id: 'accounts', count: 4 },
    { id: 'ticketed-or-approved', count: 2 },
    { id: 'approved', count: 1 },
  ]);
  const [, accounts, later, approved] = res.body.funnel.map((stage) => stage.count);
  assert.ok(accounts >= later && later >= approved);
});

test('getEventStats answers zero for every figure on an empty deployment', async () => {
  const res = await call(makeFakeDb(BOOTSTRAP));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.funnel.map((stage) => stage.count), [0, 0, 0, 0]);
  for (const path of leafPaths(res.body)) {
    if (path === 'readAt' || path === 'funnel') continue;
    const value = path.split('.').reduce((node, key) => node[key], res.body);
    assert.equal(value, 0, path);
  }
});

test('getEventStats answers exactly these key paths, integers and a timestamp only', async () => {
  const res = await call(makeFakeDb(BOOTSTRAP));
  // The funnel is the one list: four stages, each an id and an integer.
  assert.deepEqual(res.body.funnel.map((stage) => Object.keys(stage).sort()), [
    ['count', 'id'], ['count', 'id'], ['count', 'id'], ['count', 'id'],
  ]);
  assert.deepEqual(res.body.funnel.map((stage) => stage.id), ['people', 'accounts', 'ticketed-or-approved', 'approved']);
  assert.deepEqual(leafPaths(res.body), [
    'content.cmsContent.drafts', 'content.cmsContent.published',
    'content.cmsEvents.drafts', 'content.cmsEvents.published',
    'content.cmsOrganizations.drafts', 'content.cmsOrganizations.published',
    'content.cmsPages.drafts', 'content.cmsPages.published',
    'content.cmsSchedule.drafts', 'content.cmsSchedule.published',
    'content.cmsTimeline.drafts', 'content.cmsTimeline.published',
    'content.cmsUpdates.drafts', 'content.cmsUpdates.published',
    'funnel',
    'readAt',
    'registrations.byStatus.approved', 'registrations.byStatus.pending',
    'registrations.byStatus.revoked', 'registrations.byStatus.ticketed',
    'registrations.pendingClaim', 'registrations.pendingPaidClaim', 'registrations.profileComplete', 'registrations.total', 'registrations.waiting',
    'speakers.byStatus.accepted', 'speakers.byStatus.approved', 'speakers.byStatus.draft',
    'speakers.byStatus.invited', 'speakers.byStatus.removed', 'speakers.total',
    'tickets.byStatus.cancelled', 'tickets.byStatus.pending_info',
    'tickets.byStatus.refunded', 'tickets.byStatus.valid', 'tickets.total',
    'tickets.unclaimed', 'tickets.unclaimedNoAccount',
  ]);
});

test('Overview counts no site-team account with an unclaimed paid seat', async () => {
  const orderId = `ord_${'b'.repeat(40)}`;
  const db = makeFakeDb({
    ...BOOTSTRAP,
    'users/owner': { email: 'owner@example.org', registrationStatus: 'pending', role: 'site_team' },
    'tickets/owner-seat': { provider: 'stripe', status: 'valid', orderId, email: 'owner@example.org' },
    [`ticket_orders/${orderId}`]: {
      inventoryState: 'sold', paymentStatus: 'succeeded', lines: [{ unitAmount: 1000 }],
      seats: [{ externalId: 'owner-seat', lineIndex: 0 }],
    },
  });
  const res = await call(db);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.registrations.total, 0);
  assert.equal(res.body.registrations.pendingClaim, 0);
  assert.equal(res.body.tickets.unclaimed, 0);
  assert.deepEqual((await readStaffRegistration({ db })).unclaimed, []);
});

test('Overview and Attendees read the same unclaimed tickets, paid or not, with an account or not', async () => {
  const orderId = `ord_${'a'.repeat(40)}`;
  const paidSeat = { provider: 'stripe', status: 'valid', orderId };
  const db = makeFakeDb({
    ...BOOTSTRAP,
    'users/ada': { email: 'ada@example.org', registrationStatus: 'pending' },
    'users/bo': { email: 'bo@example.org', registrationStatus: 'approved' },
    'users/cy': { email: 'cy@example.org', registrationStatus: 'pending' },
    'users/dee': { email: 'dee@example.org', registrationStatus: 'ticketed' },
    'tickets/ada-one': { ...paidSeat, email: 'ada@example.org' },
    'tickets/ada-two': { ...paidSeat, email: 'ada@example.org', claimedByUid: null },
    'tickets/bo-free': { ...paidSeat, email: 'bo@example.org' },
    'tickets/no-account': { provider: 'manual', status: 'valid', orderId: 'csv-1', email: 'Guest@example.org', firstName: 'Gia', lastName: 'Guest' },
    'tickets/cy-refunded': { ...paidSeat, email: 'cy@example.org', status: 'refunded' },
    'tickets/dee-claimed': { ...paidSeat, email: 'dee@example.org', claimedByUid: 'dee' },
    [`ticket_orders/${orderId}`]: {
      inventoryState: 'sold', paymentStatus: 'succeeded', lines: [{ unitAmount: 1000 }, { unitAmount: 0 }],
      seats: [
        { externalId: 'ada-one', lineIndex: 0 },
        { externalId: 'ada-two', lineIndex: 0 },
        { externalId: 'bo-free', lineIndex: 1 },
        { externalId: 'cy-refunded', lineIndex: 0 },
        { externalId: 'dee-claimed', lineIndex: 0 },
      ],
    },
  });
  const [res, registration] = await Promise.all([call(db), readStaffRegistration({ db })]);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.registrations.pendingPaidClaim, 1);
  assert.equal(res.body.registrations.pendingClaim, 2);
  assert.equal(res.body.tickets.unclaimed, 4);
  assert.equal(res.body.tickets.unclaimedNoAccount, 1);
  assert.deepEqual(registration.unclaimed.map(({ id, uid, paid }) => [id, uid, paid]).sort(), [
    ['ada-one', 'ada', true], ['ada-two', 'ada', true], ['bo-free', 'bo', false], ['no-account', null, false],
  ]);
  assert.deepEqual(registration.unclaimed.find(({ id }) => id === 'no-account'), {
    id: 'no-account', uid: null, name: 'Gia Guest', email: 'guest@example.org', paid: false,
  });
  assert.equal(res.body.funnel[0].count, 5);
  assert.equal(res.body.registrations.byStatus.pending, 2);
  assert.equal(res.body.funnel.find(({ id }) => id === 'ticketed-or-approved').count, 2);
});

test('getEventStats answers 500 with no figures when one aggregate fails', async () => {
  const errors = [];
  const { db } = instrument(makeFakeDb(BOOTSTRAP), { reject: 'tickets status==refunded' });
  const res = fakeRes();
  await createGetEventStatsHandler({
    db, auth, getConfig, now: () => NOW, log: { error: (...args) => errors.push(args), warn() {} },
  })(req(), res);
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, {
    error: { code: 'internal', message: 'The event figures are not available right now. Try again.' },
  });
  assert.equal(errors.length, 1);
});

test('getEventStats answers 500 when config/bootstrap cannot be read, and counts nothing', async () => {
  const { db, counted } = instrument(makeFakeDb(BOOTSTRAP));
  const broken = new Proxy(db, {
    get(object, prop) {
      if (prop === 'collection') {
        return (name) => (name === 'config'
          ? { doc: () => ({ get: async () => { throw new Error('UNAVAILABLE'); } }) }
          : object.collection(name));
      }
      return object[prop];
    },
  });
  const res = await call(broken);
  assert.equal(res.statusCode, 500);
  assert.deepEqual(counted, []);
});

test('countOf refuses an answer that is not a whole number', () => {
  assert.equal(internals.countOf({ data: () => ({ count: 4 }) }), 4);
  for (const bad of [-1, 1.5, '3', null, undefined]) {
    assert.throws(() => internals.countOf({ data: () => ({ count: bad }) }));
  }
});

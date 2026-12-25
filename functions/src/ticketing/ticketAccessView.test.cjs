'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { createGetTicketAccessHandler } = require('./ticketAccessView.cjs');
const table = require('./__fixtures__/ticketAccessAccounts.cjs');

const bootstrap = { adminEmails: ['operator@example.test'], staffEmails: ['staff@example.test'] };
const auth = { verifyIdToken: async (token) => ({ uid: token, email: `${token}@example.test`, email_verified: true }) };
const CURRENT = 'ticket_access_policies/current';
const REVISION = `ticket_access_policies/revision-${table.policy.revision}`;

function site(changes = {}) {
  const documents = { ...table.accessDocuments(), 'config/bootstrap': bootstrap,
    'ticket_catalog/current': { ticketTypes: [
      { id: 'full-pass', name: 'Full pass', unitAmount: 5000 }, { id: 'friday-pass', name: 'Friday pass', unitAmount: 2000 }, { id: 'free-pass', name: 'Free pass', unitAmount: 0 },
      { id: 'late-pass', name: 'Late pass', dayIds: ['saturday'] }, { id: 'closed-pass', name: 'Closed pass', active: false }] }, ...changes };
  return makeFakeDb(Object.fromEntries(Object.entries(documents).filter(([, data]) => data !== null)));
}
async function read(db, { token = 'staff', method = 'POST', env = table.ENV, log = { error() {} } } = {}) {
  const res = { statusCode: null, body: null, headers: {}, set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
  await createGetTicketAccessHandler({ db, auth, getConfig: async () => ({ bootstrap }), env, log })(
    { method, headers: { authorization: `Bearer ${token}` }, body: {} }, res);
  return res;
}

test('staff read each ticket type, the days it was sold for and what its holder opens', async () => {
  const res = await read(site());
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  const { state, types, sessions, staffApproved } = res.body;
  assert.equal(state, 'on');
  assert.equal(staffApproved, 1);
  assert.deepEqual(sessions.map(({ id, dayId }) => [id, dayId]), [['keynote', 'friday'], ['workshop', 'saturday'], ['closing', 'saturday']]);
  const words = types.map(({ name, imported, afterReview, soldForDays, tickets, opens }) => [
    `${imported ? 'imported ' : ''}${name}${afterReview ? ' free' : ''}${soldForDays ? ` for ${soldForDays}` : ''}`, tickets, opens.inLimits,
    [...opens.sessionIds, ...['directory', 'attendeeUpdates', 'interactions'].filter((id) => opens[id])].join(' ')]);
  // Written by hand from ticket-access-accounts.json.
  assert.deepEqual(words, [
    ['comp-pass', 1, true, 'keynote workshop closing directory'],
    ['imported comp-pass', 1, false, ''],
    ['Free pass', 1, true, 'keynote attendeeUpdates'],
    ['Free pass free', 0, true, 'keynote attendeeUpdates'],
    ['Friday pass', 3, true, 'keynote attendeeUpdates'],
    ['Friday pass for saturday', 1, true, 'attendeeUpdates'],
    ['Full pass', 3, true, 'keynote workshop closing directory attendeeUpdates interactions'],
    ['Full pass free', 1, true, 'keynote workshop closing directory attendeeUpdates interactions'],
    ['Full pass for friday', 2, true, 'keynote directory attendeeUpdates interactions'],
    ['Full pass for saturday', 1, true, 'workshop closing directory attendeeUpdates interactions'],
    ['Full pass for thursday', 1, true, 'directory attendeeUpdates interactions'],
    ['imported full-pass', 2, true, 'keynote attendeeUpdates'],
    ['gala-pass', 1, false, ''],
    ['Late pass for saturday', 0, false, ''],
    ['workshop-pass', 1, true, 'workshop interactions'],
    ['workshop-pass for friday', 1, true, 'workshop interactions'],
  ]);
  assert.doesNotMatch(JSON.stringify(res.body), /holder-\d/);
});

test('the price of the sold seat says which holders staff review, not the price in the catalog', async () => {
  const order = `ord_${'1'.repeat(40)}`;
  const seat = (externalId, ticketTypeId) => [`tickets/${externalId}`, { provider: 'stripe', eventId: 'access-event', status: 'valid', claimedByUid: null, ticketTypeId, orderId: order, externalId }];
  const changes = Object.fromEntries([seat('paid-before', 'free-pass'), seat('given-away', 'friday-pass'), seat('unreadable', 'friday-pass'),
    [`ticket_orders/${order}`, { lines: [{ unitAmount: 1500 }, { unitAmount: 0 }], seats: [{ externalId: 'paid-before', lineIndex: 0 }, { externalId: 'given-away', lineIndex: 1 }] }]]);
  const rows = async (features) => (await read(site({ ...changes, 'config/features': features }))).body.types
    .filter(({ name, soldForDays }) => ['Free pass', 'Friday pass'].includes(name) && !soldForDays).map(({ name, afterReview, tickets }) => [name, afterReview, tickets]);
  assert.deepEqual(await rows({ autoApproveTicketHolders: true }), [['Free pass', false, 2], ['Free pass', true, 0], ['Friday pass', false, 3], ['Friday pass', true, 2]]);
  for (const features of [{ autoApproveTicketHolders: true, autoApproveFreeTickets: true }, { autoApproveTicketHolders: false }, null]) {
    assert.deepEqual(await rows(features), [['Free pass', false, 2], ['Friday pass', false, 5]]);
  }
});

test('a site without limits says so and reads no ticket', async () => {
  for (const control of [null, { effectiveRevision: 0, candidateRevision: null, cursor: null, processed: 0, remaining: 0 }]) {
    const db = site({ [CURRENT]: control });
    const collection = db.collection;
    db.collection = (name) => { assert.ok(!['tickets', 'cmsSchedule', 'users'].includes(name), name); return collection.call(db, name); };
    assert.deepEqual((await read(db)).body, { state: 'off', types: [], sessions: [], staffApproved: 0 });
  }
});

test('limits on their way, and limits that do not fit the site, are not shown as limits that work', async () => {
  const running = (effectiveRevision, candidateRevision) => ({ effectiveRevision, candidateRevision, cursor: null, processed: 0, remaining: 3 });
  const next = { policy: { ...table.policy, revision: 2 } };
  assert.equal((await read(site({ [CURRENT]: running(0, 1) }))).body.state, 'starting');
  assert.equal((await read(site({ [CURRENT]: running(1, 2), 'ticket_access_policies/revision-2': next }))).body.state, 'changing');
  for (const db of [site({ [REVISION]: null }), site({ [CURRENT]: { effectiveRevision: 'one' } })]) {
    assert.deepEqual((await read(db)).body, { state: 'unreadable', types: [], sessions: [], staffApproved: 0 });
  }
  assert.equal((await read(site(), { env: { ...table.ENV, EVENT_TICKETING_EVENT_ID: 'another' } })).body.state, 'unreadable');
  // The first limits refuse nobody until they are complete, so a broken first revision changes nothing.
  assert.equal((await read(site({ [CURRENT]: running(0, 1), [REVISION]: null }))).body.state, 'off');
});

test('sessions come in the order of the program, whatever the shape of the stored time', async () => {
  const at = (startTime, order, more) => ({ title: 'Session', dayId: 'friday', visible: true, startTime, order, ...more });
  const { sessions } = (await read(site({ 'cmsSchedule/keynote': at('2:00 PM', 1), 'cmsSchedule/workshop': at('09:30', 3),
    'cmsSchedule/closing': at('9:30 AM', 2, { cancelled: true }), 'cmsSchedule/hidden': at('08:00', 0, { visible: false }) }))).body;
  assert.deepEqual(sessions.map(({ id, cancelled }) => [id, cancelled]), [['closing', true], ['workshop', false], ['keynote', false]]);
});

test('a session that the limits name and staff have not published is a count without a title', async () => {
  const { types, sessions } = (await read(site({ 'cmsSchedule/workshop': { dayId: 'saturday', title: 'Secret guest', visible: false } }))).body;
  assert.deepEqual(sessions.map(({ id }) => id), ['keynote', 'closing']);
  const { opens } = types.find(({ typeId }) => typeId === 'workshop-pass');
  assert.deepEqual([opens.sessionIds, opens.hiddenSessions], [[], 1]);
  assert.doesNotMatch(JSON.stringify(types), /Secret guest/);
});

test('a row keeps its ID when an earlier kind of ticket appears', async () => {
  const rows = async (changes) => new Map((await read(site(changes))).body.types.map(({ id, name, soldForDays }) => [id, `${name} ${soldForDays}`]));
  const before = await rows();
  const after = await rows({ 'tickets/000-first': { provider: 'stripe', eventId: 'access-event', status: 'valid', claimedByUid: null, ticketTypeId: 'early-pass' } });
  assert.equal(after.size, before.size + 1);
  for (const [id, words] of before) assert.equal(after.get(id), words);
});

test('a ticket of another event and a ticket without a type are named and open nothing', async () => {
  const ticket = { provider: 'stripe', eventId: 'access-event', status: 'valid', claimedByUid: null };
  const { types } = (await read(site({ 'tickets/last-year': { ...ticket, eventId: 'last-year', ticketTypeId: 'full-pass', ticketClass: 'Full pass 2025' },
    'tickets/no-type': { ...ticket, ticketClass: 'Paper list' }, 'tickets/no-name': ticket }))).body;
  const found = types.filter(({ typeId, otherEvent }) => typeId === null || otherEvent);
  assert.deepEqual(found.map(({ name, otherEvent, opens }) => [name, otherEvent, opens.inLimits, opens.sessionIds]), [
    [null, false, false, []], ['Full pass', true, false, []], ['Paper list', false, false, []]]);
});

test('only staff can read it, with POST, and a failed read gives no answer', async () => {
  assert.equal((await read(site(), { token: 'visitor' })).statusCode, 403);
  assert.equal((await read(site(), { method: 'GET' })).statusCode, 405);
  const db = site();
  const collection = db.collection;
  db.collection = (name) => { if (name === 'tickets') throw new Error('unavailable'); return collection.call(db, name); };
  const logged = [];
  const res = await read(db, { log: { error: (...line) => logged.push(line) } });
  assert.equal(res.statusCode, 500);
  assert.equal(logged.length, 1);
});

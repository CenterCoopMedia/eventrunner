'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { runRequestNotice } = require('./requestNotice.cjs');

const T0 = Date.parse('2026-08-20T10:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const EVENT = {
  timezone: 'America/New_York', registration: { registerAt: 'site', requestEmails: true },
  days: [{ date: '2026-10-01', startTime: '09:00', endTime: '17:00' }],
};

function site({ event = EVENT, features = {}, env = {} } = {}) {
  const db = makeFakeDb({});
  const alerts = [];
  let people = 0;
  return {
    db,
    alerts,
    ask: (at, overrides = {}) => db.collection('users').doc(`person-${people += 1}`)
      .set({ registrationStatus: 'pending', speakerId: null, role: 'attendee', createdAt: new Date(at), ...overrides }),
    pass: (at, deps = {}) => runRequestNotice({
      db, env, now: () => at, log: { error() {} },
      getConfig: async () => ({ event, features, tierA: { siteUrl: 'https://event.example.org' } }),
      notifyOperator: async (alert) => { alerts.push(alert); return { delivered: true }; },
      ...deps,
    }),
  };
}

test('the Owners hear of new requests at most once a day, and of each request once', async () => {
  const { ask, pass, alerts } = site();
  await ask(T0 - 30 * 24 * HOUR);
  assert.equal((await pass(T0)).outcome, 'nothing', 'an old account on a site that gets this now sends nothing');

  await ask(T0 + 3 * HOUR);
  assert.equal((await pass(T0 + 4 * HOUR)).outcome, 'sent', 'the first request does not wait a day');
  assert.equal(alerts[0].title, '1 person asked to attend');
  assert.equal(alerts[0].kind, 'approval-required');

  await ask(T0 + 5 * HOUR);
  await ask(T0 + 6 * HOUR);
  await ask(T0 + 6 * HOUR, { registrationStatus: 'approved' });
  await ask(T0 + 6 * HOUR, { speakerId: 'spk-1' });
  await ask(T0 + 6 * HOUR, { role: 'site_team' });
  assert.equal((await pass(T0 + 7 * HOUR)).outcome, 'waits');
  assert.equal((await pass(T0 + 28 * HOUR)).outcome, 'sent');
  assert.equal(alerts[1].title, '2 people asked to attend');
  assert.equal((await pass(T0 + 60 * HOUR)).outcome, 'nothing');
  assert.equal(alerts.length, 2);
});

test('two passes together send one email, and a record saved late still counts', async () => {
  const { ask, pass, alerts } = site();
  await ask(T0 - 10 * 60_000);
  await ask(T0 - 60_000);
  const outcomes = await Promise.all([pass(T0), pass(T0)]);
  assert.deepEqual(outcomes.map(({ outcome }) => outcome).sort(), ['sent', 'waits']);
  assert.equal(alerts[0].title, '1 person asked to attend');
  // Created before the first pass, and saved after it.
  await ask(T0 - 2 * 60_000);
  await pass(T0 + 25 * HOUR);
  assert.equal(alerts[1].title, '2 people asked to attend');
});

test('a first pass that finds nobody does not undo the claim of a pass beside it', async () => {
  const { db, ask, pass, alerts } = site();
  const users = db.collection('users');
  // The other pass runs whole while the first one is between its read and its write.
  const slow = { ...users, where: (...args) => {
    const query = users.where(...args);
    return { where: (...more) => ({ get: async () => {
      const found = await query.where(...more).get();
      await ask(T0 - 4 * 60_000);
      await pass(T0 + 2 * 60_000);
      return found;
    } }) };
  } };
  const wrapped = new Proxy(db, { get: (object, key) => {
    if (key === 'collection') return (name) => (name === 'users' ? slow : object.collection(name));
    return typeof object[key] === 'function' ? object[key].bind(object) : object[key];
  } });
  assert.equal((await pass(T0, { db: wrapped })).outcome, 'nothing');
  assert.equal(alerts.length, 1);
  assert.equal((await pass(T0 + HOUR)).outcome, 'waits');
  assert.equal(alerts.length, 1);
});

test('an email that did not go out is logged, and does not repeat each hour', async () => {
  const { ask, pass } = site();
  const errors = [];
  let tries = 0;
  const deps = {
    log: { error: (...args) => errors.push(args) },
    notifyOperator: async () => { tries += 1; return { delivered: false, sink: 'email', error: 'mail service down' }; },
  };
  await ask(T0 - 10 * 60_000);
  assert.equal((await pass(T0, deps)).outcome, 'not-sent');
  assert.equal((await pass(T0 + HOUR, deps)).outcome, 'waits');
  assert.equal(tries, 1);
  assert.deepEqual(errors[0][1], { count: 1, error: 'mail service down' });
});

test('nothing goes out where a new account is not a request, or after the event', async () => {
  for (const options of [
    { event: { ...EVENT, registration: { ...EVENT.registration, registerAt: 'link' } } },
    { event: { ...EVENT, registration: { registerAt: 'site' } } },
    { event: { ...EVENT, registration: { ...EVENT.registration, requestEmails: false } } },
    { event: { ...EVENT, historicalDemo: true } },
    { features: { events: true } },
    { env: { EVENT_TICKETING_PROVIDER: 'stripe' } },
    { event: { ...EVENT, days: [{ ...EVENT.days[0], date: '2026-08-01' }] } },
    { event: null },
  ]) {
    const { db, ask, pass, alerts } = site(options);
    await ask(T0 - 10 * 60_000);
    assert.equal((await pass(T0)).outcome, 'off');
    assert.deepEqual(alerts, []);
    assert.equal(db.read('reminder_schedule_runs', 'requests'), undefined);
  }
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createCalendarAddressHandler, createCalendarFeedHandler,
  internals: { PROGRAM_TTL_MS, REQUEST_WINDOW_MS, REQUESTS_PER_WINDOW },
} = require('./calendarAddress.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const BASE = 'https://events.example.org/summit/';
const T0 = Date.UTC(2026, 9, 1, 12);
const CODES = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(43));
const FEATURES = { icsExport: true, schedule: true, sessionBookmarks: true };
const EVENT = {
  name: 'Fixture Summit', shortName: 'Summit', timezone: 'America/Chicago',
  venue: { name: 'Lakeshore Hall', city: 'Fixtureville' },
  days: [{ id: 'day-1', label: 'Day one', date: '2026-10-15' }],
};

function response() {
  return {
    headers: {},
    set(key, value) { this.headers[key] = value; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
    send(body) { this.body = body; },
  };
}

function site({ features = FEATURES, account = {}, bootstrap = null, authUser = null, event = EVENT } = {}) {
  const db = makeFakeDb({
    'users/u1': { displayName: 'Alex Fixture', email: 'alex@example.test', registrationStatus: 'approved', ...account },
    'schedule_shares/u1': { sessionIds: ['s1', 's2'], displayName: 'Alex Fixture', scheduleVisibility: 'private' },
    'cmsSchedule/s1': {
      title: 'Morning kickoff', description: 'What the day covers.', dayId: 'day-1', startTime: '09:05', endTime: '09:45',
      location: 'Main hall', visible: true,
    },
    'cmsSchedule/s2': { title: 'Records, requests', dayId: 'day-1', startTime: '11:00', endTime: '12:00', visible: true },
    'cmsSchedule/s3': { title: 'Not saved', dayId: 'day-1', startTime: '13:00', endTime: '14:00', visible: true },
  });
  for (const id of ['s1', 's2']) void db.collection('users/u1/bookmarks').doc(id).set({ bookmarkedAt: new Date(T0) });
  const clock = { at: T0 };
  const codes = [...CODES];
  const logged = [];
  const deps = {
    db,
    auth: {
      verifyIdToken: async (token) => ({ uid: token }),
      getUser: async () => {
        if (authUser) return authUser;
        throw Object.assign(new Error('gone'), { code: 'auth/user-not-found' });
      },
    },
    getConfig: async () => ({ features, event, bootstrap }),
    getPublicBase: () => BASE,
    siteId: 'fixture-project',
    now: () => clock.at,
    newCode: () => codes.shift(),
    log: { error: (...args) => logged.push(args) },
  };
  const change = createCalendarAddressHandler(deps);
  const feed = createCalendarFeedHandler(deps);
  return {
    db, clock, logged, deps, features,
    async post(body, { uid = 'u1' } = {}) {
      const res = response();
      await change({ method: 'POST', headers: uid ? { authorization: `Bearer ${uid}` } : {}, body }, res);
      return res;
    },
    async get(address, { method = 'GET' } = {}) {
      const res = response();
      await feed({ method, headers: {}, path: address.replace(BASE.slice(0, -1), '') }, res);
      return res;
    },
    edit: (path, data) => db.collection(path.split('/')[0]).doc(path.split('/')[1]).update(data),
  };
}

const uids = (text) => [...text.matchAll(/^UID:(.*)\r$/gm)].map((match) => match[1]);
const unfold = (text) => text.replaceAll('\r\n ', '');

test('both endpoints answer the OPTIONS request of the deploy smoke test', async () => {
  const { handlers } = require('./calendarAddress.cjs');
  for (const name of ['calendarAddress', 'calendarFeed']) {
    const code = await new Promise((resolve, reject) => {
      const res = { ...response(), on() {}, end() { resolve(this.code); }, send() { resolve(this.code); }, json() { resolve(this.code); } };
      Promise.resolve(handlers[name]({ method: 'OPTIONS', headers: {}, path: '/', query: {} }, res)).catch(reject);
    });
    assert.equal(code, 204, name);
  }
});

test('one press makes an address with nothing about the person in it, and a second returns the same one', async () => {
  const s = site();
  const first = await s.post({ action: 'create' });
  assert.equal(first.code, 200);
  assert.equal(first.headers['Cache-Control'], 'no-store');
  assert.equal(first.body.address, `${BASE}calendar/${CODES[0]}.ics`);
  assert.deepEqual((await s.post({ action: 'create' })).body, first.body);
});

test('the default code has 256 random bits and the feed accepts its shape', async () => {
  const s = site();
  const handler = createCalendarAddressHandler({ ...s.deps, newCode: undefined });
  const res = response();
  await handler({ method: 'POST', headers: { authorization: 'Bearer u1' }, body: { action: 'create' } }, res);
  assert.equal(Buffer.from(res.body.address.match(/calendar\/(.*)\.ics$/)[1], 'base64url').length, 32);
  assert.equal((await s.get(res.body.address)).code, 200);
});

test('a session with only a Room gives the calendar the room name', async () => {
  const s = site();
  const config = await s.deps.getConfig();
  s.deps.getConfig = async () => ({
    ...config, event: { ...EVENT, venue: { ...EVENT.venue, places: [{ id: 'river-room', name: 'River room' }] } },
  });
  await s.edit('cmsSchedule/s1', { location: '', placeId: 'river-room' });
  const { address } = (await s.post({ action: 'create' })).body;
  const feed = createCalendarFeedHandler(s.deps);
  const res = response();
  await feed({ method: 'GET', headers: {}, path: new URL(address).pathname }, res);
  assert.match(unfold(res.body), /LOCATION:River room\\, Lakeshore Hall\\, Fixtureville\r\n/);
});

test('the calendar holds each saved session and nothing about the person', async () => {
  const s = site();
  const { address } = (await s.post({ action: 'create' })).body;
  const res = await s.get(address);
  assert.equal(res.code, 200);
  assert.equal(res.headers['Content-Type'], 'text/calendar; charset=utf-8');
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(res.headers['X-Robots-Tag'], 'noindex');
  const text = unfold(res.body);
  assert.match(text, /X-WR-CALNAME:Fixture Summit\r\n/);
  assert.match(text, /SUMMARY;LANGUAGE=en:Morning kickoff\r\n/);
  assert.match(text, /DTSTART:20261015T140500Z\r\nDTEND:20261015T144500Z\r\n/);
  assert.match(text, /LOCATION:Main hall\\, Lakeshore Hall\\, Fixtureville\r\n/);
  assert.match(text, /DESCRIPTION;LANGUAGE=en:What the day covers\.\\n\\nhttps:\/\/events\.example\.org\/summit\/schedule\/s1\r\n/);
  assert.match(text, /URL:https:\/\/events\.example\.org\/summit\/schedule\/s1\r\n/);
  assert.doesNotMatch(text, /Not saved|Alex|alex@|u1/);
});

test('a changed time, room, title and event name keep the identity of each entry', async () => {
  const s = site();
  const { address } = (await s.post({ action: 'create' })).body;
  const before = uids((await s.get(address)).body);
  assert.deepEqual(before, ['s1@fixture-project.eventrunner', 's2@fixture-project.eventrunner']);
  await s.edit('cmsSchedule/s1', { startTime: '15:00', endTime: '15:30', location: 'Room 4', title: 'Late kickoff' });
  s.clock.at += PROGRAM_TTL_MS;
  const originalConfig = await s.deps.getConfig();
  s.deps.getConfig = async () => ({ ...originalConfig, event: { ...EVENT, name: 'Renamed', shortName: 'New' } });
  const renamed = createCalendarFeedHandler(s.deps);
  const res = response();
  await renamed({ method: 'GET', headers: {}, path: new URL(address).pathname }, res);
  assert.deepEqual(uids(res.body), before);
  assert.match(res.body, /DTSTART:20261015T200000Z/);
  assert.match(res.body, /LOCATION:Room 4/);
});

test('a cancelled session keeps its entry, marked as cancelled, until undo', async () => {
  const s = site();
  const { address } = (await s.post({ action: 'create' })).body;
  const before = (await s.get(address)).body;
  assert.doesNotMatch(before, /STATUS:|TRANSP:/);
  await s.edit('cmsSchedule/s1', { cancelled: true });
  s.clock.at += PROGRAM_TTL_MS;
  const text = unfold((await s.get(address)).body);
  assert.deepEqual(uids(text), uids(before));
  assert.match(text, /SUMMARY;LANGUAGE=en:Cancelled: Morning kickoff\r\nSTATUS:CANCELLED\r\nTRANSP:TRANSPARENT\r\n/);
  assert.equal(text.match(/STATUS:CANCELLED/g).length, 1);
  await s.edit('cmsSchedule/s1', { cancelled: null });
  s.clock.at += PROGRAM_TTL_MS;
  assert.doesNotMatch((await s.get(address)).body, /Cancelled|STATUS:|TRANSP:/);
});

test('an un-saved session leaves at once; a hidden or deleted one leaves when the program is read again', async () => {
  const s = site();
  const { address } = (await s.post({ action: 'create' })).body;
  await s.get(address);
  await s.edit('schedule_shares/u1', { sessionIds: ['s1'] });
  assert.deepEqual(uids((await s.get(address)).body), ['s1@fixture-project.eventrunner']);
  await s.edit('cmsSchedule/s1', { visible: false });
  s.clock.at += PROGRAM_TTL_MS;
  const res = await s.get(address);
  assert.equal(res.code, 200);
  assert.deepEqual(uids(res.body), []);
});

test('a new address stops the old one at once, and a repeat of the press does not replace the new one', async () => {
  const s = site();
  const old = (await s.post({ action: 'create' })).body.address;
  const [first, repeat] = [
    await s.post({ action: 'replace', replaces: old }), await s.post({ action: 'replace', replaces: old }),
  ];
  assert.equal(first.body.address, `${BASE}calendar/${CODES[1]}.ics`);
  assert.deepEqual(repeat.body, first.body);
  assert.equal((await s.get(old)).code, 404);
  assert.equal((await s.get(first.body.address)).code, 200);
});

test('a page opened before the site changed its web address still replaces the code', async () => {
  const s = site();
  const { address } = (await s.post({ action: 'create' })).body;
  const replaced = await s.post({ action: 'replace', replaces: address.replace(BASE, 'https://old.example.org/') });
  assert.equal(replaced.body.address, `${BASE}calendar/${CODES[1]}.ics`);
  assert.equal((await s.get(address)).code, 404);
});

test('turn off ends the address, twice is safe, and a late replace from another tab does not bring it back', async () => {
  const s = site();
  const { address } = (await s.post({ action: 'create' })).body;
  assert.deepEqual((await s.post({ action: 'stop' })).body, { address: null });
  assert.deepEqual((await s.post({ action: 'stop' })).body, { address: null });
  assert.deepEqual((await s.post({ action: 'replace', replaces: address })).body, { address: null });
  assert.equal((await s.get(address)).code, 404);
});

test('an unknown, malformed, stopped or ineligible address gets the same 404', async () => {
  const s = site();
  const { address } = (await s.post({ action: 'create' })).body;
  const unknown = await s.get(`${BASE}calendar/${'z'.repeat(43)}.ics`);
  const malformed = await s.get(`${BASE}calendar/u1.ics`);
  await s.edit('users/u1', { registrationStatus: 'revoked' });
  const revoked = await s.get(address);
  await s.db.collection('users').doc('u1').delete();
  const deleted = await s.get(address);
  for (const res of [unknown, malformed, revoked, deleted]) {
    assert.equal(res.code, 404);
    assert.deepEqual(res.body, unknown.body);
    assert.deepEqual(res.headers, unknown.headers);
  }
});

test('turning off Calendar export, the schedule or saved sessions stops the address', async () => {
  for (const key of Object.keys(FEATURES)) {
    const s = site();
    const { address } = (await s.post({ action: 'create' })).body;
    s.features[key] = false;
    try {
      assert.equal((await s.get(address)).code, 404, key);
      assert.equal((await s.post({ action: 'create' })).code, 404, key);
      assert.equal((await s.post({ action: 'stop' })).code, 200, key);
    } finally {
      s.features[key] = true;
    }
  }
});

test('site staff have an address while their access lasts', async () => {
  const authUser = { email: 'staff@example.test', emailVerified: true };
  const account = { registrationStatus: 'pending', role: 'site_team' };
  const s = site({ account, authUser, bootstrap: { staffEmails: ['staff@example.test'] } });
  const bootstrap = s.db.collection('config').doc('bootstrap');
  await bootstrap.set({ staffEmails: ['staff@example.test'] });
  await s.db.collection('calendar_addresses').doc('u1').set({ code: CODES[0] });
  const address = `${BASE}calendar/${CODES[0]}.ics`;
  assert.equal((await s.get(address)).code, 200);
  authUser.emailVerified = false;
  assert.equal((await s.get(address)).code, 404);
  authUser.emailVerified = true;
  // The cached config still lists the address.
  await bootstrap.set({ staffEmails: [] });
  assert.equal((await s.get(address)).code, 404);
});

test('a broken app is refused without a database read, and may ask again later', async () => {
  const s = site();
  const { address } = (await s.post({ action: 'create' })).body;
  for (let i = 0; i < REQUESTS_PER_WINDOW; i += 1) assert.equal((await s.get(address)).code, 200);
  const collection = s.db.collection;
  s.db.collection = () => { throw new Error('read'); };
  const refused = await s.get(address);
  s.db.collection = collection;
  assert.equal(refused.code, 429);
  assert.equal(refused.headers['Retry-After'], String(REQUEST_WINDOW_MS / 1000));
  assert.deepEqual(s.logged, []);
  s.clock.at += REQUEST_WINDOW_MS;
  assert.equal((await s.get(address)).code, 200);
});

test('a failed read is a 503 and never an empty calendar, and the log does not hold the code', async () => {
  const s = site();
  const { address } = (await s.post({ action: 'create' })).body;
  const collection = s.db.collection.bind(s.db);
  s.db.collection = (name) => {
    if (name === 'cmsSchedule') throw new Error('unavailable');
    return collection(name);
  };
  const res = await s.get(address);
  assert.equal(res.code, 503);
  assert.equal(res.headers['Retry-After'], '600');
  assert.doesNotMatch(JSON.stringify(s.logged), new RegExp(CODES[0]));
  s.db.collection = collection;
  assert.equal((await s.get(address)).code, 200);
});

test('only a signed-in attendee makes an address; one who lost access can still turn it off', async () => {
  const s = site();
  await s.post({ action: 'create' });
  assert.equal((await s.post({ action: 'create' }, { uid: null })).code, 401);
  await s.edit('users/u1', { registrationStatus: 'revoked' });
  assert.equal((await s.post({ action: 'create' })).code, 403);
  assert.equal((await s.post({ action: 'stop' })).code, 200);
  assert.equal((await s.post({ action: 'read' })).code, 400);
  assert.equal((await s.post({ action: 'replace' })).code, 400);
});

test('an account deleted during the request gets no address', async () => {
  const s = site();
  const run = s.db.runTransaction.bind(s.db);
  let calls = 0;
  s.db.runTransaction = async (fn) => {
    calls += 1;
    if (calls === 2) await s.db.collection('users').doc('u1').delete();
    return run(fn);
  };
  assert.equal((await s.post({ action: 'create' })).code, 403);
  assert.equal((await s.db.collection('calendar_addresses').doc('u1').get()).exists, false);
});

test('the calendar uses the language the attendee registered in', async () => {
  const s = site({ account: { registrationLanguage: 'es' } });
  const config = await s.deps.getConfig();
  s.deps.getConfig = async () => ({ ...config, event: { ...EVENT, contentLanguages: { available: ['en', 'es'], default: 'en' } } });
  await s.edit('cmsSchedule/s2', { translations: { es: { title: 'Registros' } } });
  await s.db.collection('calendar_addresses').doc('u1').set({ code: CODES[0] });
  const res = response();
  await createCalendarFeedHandler(s.deps)({ method: 'GET', headers: {}, path: `/calendar/${CODES[0]}.ics` }, res);
  assert.match(res.body, /SUMMARY;LANGUAGE=es:Registros/);
});

test('a saved session that the ticket does not include stays and says so; without published limits nothing is read about tickets', async () => {
  const event = { ...EVENT, days: [...EVENT.days, { id: 'day-2', label: 'Day two', date: '2026-10-16' }],
    contentLanguages: { available: ['en', 'es'], default: 'en' } };
  const entries = async (s, address) => unfold((await s.get(address)).body).split('BEGIN:VEVENT').slice(1);
  const start = async (options) => {
    const s = site({ event, ...options });
    await s.edit('cmsSchedule/s2', { dayId: 'day-2', startTime: '11:00' });
    return { s, address: (await s.post({ action: 'create' })).body.address };
  };
  const publish = async (db, control = { effectiveRevision: 1, candidateRevision: null }) => {
    await db.collection('ticket_access_policies').doc('current').set(control);
    await db.collection('ticket_access_grants').doc('u1').set({ policyRevision: 1, resources: { sessions: { dayIds: ['day-1'] } } });
  };

  const { s, address } = await start({ account: { approvalSource: 'ticket' } });
  const before = (await s.get(address)).body;
  assert.doesNotMatch(before, /ticket/i);
  await publish(s.db);
  const [covered, uncovered] = await entries(s, address);
  assert.match(covered, /SUMMARY.*:Morning kickoff/);
  assert.match(covered, /DESCRIPTION.*:What the day covers/);
  assert.match(uncovered, /SUMMARY.*:Records\\, requests/);
  assert.match(uncovered, /DESCRIPTION.*:Not included with your ticket\./);
  await s.edit('users/u1', { registrationLanguage: 'es' });
  await s.edit('cmsSchedule/s2', { translations: { es: { title: 'Registros' } } });
  s.clock.at += PROGRAM_TTL_MS;
  assert.match((await entries(s, address))[1], /DESCRIPTION;LANGUAGE=es:No incluida con tu entrada\./);
  await publish(s.db, { effectiveRevision: 1, candidateRevision: 2 });
  assert.doesNotMatch((await s.get(address)).body, /entrada|ticket/i, 'while access updates, nobody is told that a session is not included');

  const staff = await start({
    account: { approvalSource: 'ticket' }, bootstrap: { adminEmails: [], staffEmails: ['alex@example.test'] },
    authUser: { email: 'alex@example.test', emailVerified: true },
  });
  await staff.s.db.collection('config').doc('bootstrap').set({ adminEmails: [], staffEmails: ['alex@example.test'] });
  await publish(staff.s.db);
  assert.doesNotMatch((await staff.s.get(staff.address)).body, /ticket/i);
});

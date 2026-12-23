'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { imageSizePaths } = require('shared/imageSizes');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { createListEventsHandler, internals: { PAGE_SIZE } } = require('./list.cjs');

const NOW = Date.parse('2027-03-01T17:00:00.000Z');

function event(endsAt, overrides = {}) {
  const startsAt = new Date(Date.parse(endsAt) - 3_600_000).toISOString();
  return { title: endsAt, startsAt, endsAt, timezone: 'America/New_York', format: 'online', cancelled: false, visible: true, ...overrides };
}

async function list(docs, { query = {}, now = NOW, features = { events: true }, method = 'GET', headers = {}, files = {} } = {}) {
  const res = {
    headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  const db = makeFakeDb({ 'config/features': features, ...docs });
  const errors = [];
  await createListEventsHandler({
    db, now: () => now, getConfig: async () => ({}),
    getBucket: () => ({ file: (path) => ({ download: async () => [Buffer.from(files[path] ?? '')] }) }),
    auth: { verifyIdToken: async (token) => ({ uid: token, email: `${token}@example.org`, email_verified: true }) },
    log: { error: (...args) => errors.push(args) },
  })({ method, query, headers }, res);
  assert.deepEqual(errors, []);
  return res;
}

const ids = (items) => items.map(({ id }) => id);

test('an event moves from upcoming to past at its end time, with no write', async () => {
  const docs = { 'cmsEvents/webinar': event('2027-03-01T18:00:00.000Z') };
  const before = await list(docs, { now: Date.parse('2027-03-01T17:59:59.999Z') });
  assert.deepEqual([ids(before.body.upcoming), ids(before.body.past)], [['webinar'], []]);
  assert.equal(before.headers['Cache-Control'], 'public, max-age=0', 'a copy never outlives the next end');
  const after = await list(docs, { now: Date.parse('2027-03-01T18:00:00.000Z') });
  assert.deepEqual([ids(after.body.upcoming), ids(after.body.past)], [[], ['webinar']]);
  assert.equal(after.headers['Cache-Control'], 'public, max-age=60');
});

test('a small event has a page here, and a conference on its own site has a link', async () => {
  const { body } = await list({
    'config/event': { name: 'Site name', days: [{ date: '2027-05-13', startTime: '09:00', endTime: '17:00' }], timezone: 'America/New_York' },
    'cmsEvents/webinar': event('2027-06-01T18:00:00.000Z'),
    'cmsEvents/summit': event('2027-04-01T18:00:00.000Z', { linkUrl: 'https://summit.example.com/', eventType: 'Conference', flagship: true }),
  });
  assert.deepEqual(body.upcoming.map(({ id, path, linkUrl, flagship }) => [id, path, linkUrl, flagship]), [
    ['summit', null, 'https://summit.example.com/', true],
    ['webinar', '/events/webinar', null, false],
  ]);
  assert.equal(body.upcoming[0].eventType, 'Conference');
});

test('the flagship is the marked event that ends soonest, found beyond the first page', async () => {
  const docs = {
    'cmsEvents/last-year': event('2026-05-14T18:00:00.000Z', { flagship: true }),
    'cmsEvents/called-off': event('2027-03-02T18:00:00.000Z', { flagship: true, cancelled: true }),
    'cmsEvents/next-year': event('2028-05-14T18:00:00.000Z', { flagship: true }),
    'cmsEvents/summit': event('2027-09-14T18:00:00.000Z', { flagship: true }),
  };
  for (let index = 0; index < 30; index += 1) docs[`cmsEvents/webinar-${index}`] = event('2027-04-01T18:00:00.000Z');
  const { body } = await list(docs);
  assert.equal(body.flagship.id, 'summit');
  assert.ok(!ids(body.upcoming).includes('summit'));
  const ended = await list(docs, { now: Date.parse('2028-05-14T18:00:00.000Z') });
  assert.equal(ended.body.flagship, null);
  assert.deepEqual(ids(ended.body.past).slice(0, 2), ['next-year', 'summit']);
});

test('the first answer carries the organizer profile, and a later page does not', async () => {
  const organizer = { name: 'Example Press Club', summary: 'We train local reporters.' };
  const docs = { 'cmsEvents/webinar': event('2027-04-01T18:00:00.000Z', { color: 'a-color' }) };
  const first = await list({ ...docs, 'config/organizer': organizer });
  assert.deepEqual(first.body.organizer, organizer);
  assert.equal(first.body.upcoming[0].color, 'a-color');
  assert.equal((await list(docs)).body.organizer, null);
  const next = await list({ ...docs, 'config/organizer': organizer }, { query: { past: '2027-02-01T18:00:00.000Z~webinar' } });
  assert.equal(next.statusCode, 200);
  assert.equal(next.body.organizer, null);
});

test('the first answer states the size of the logo, and none while its size is not known', async () => {
  const logo = 'cms-images/a1/logo.png';
  const docs = { 'config/organizer': { name: 'Example Press Club', logo } };
  const { manifest } = imageSizePaths(logo);
  const stored = { status: 'ready', source: logo, sourceGeneration: '1', width: 800, height: 200, sizes: [] };
  const sizeOf = async (files, query) => (await list(docs, { files, query })).body.logoSize;
  assert.deepEqual(await sizeOf({ [manifest]: JSON.stringify(stored) }), { width: 800, height: 200 });
  assert.equal(await sizeOf({ [manifest]: JSON.stringify(stored) }, { past: '2027-02-01T18:00:00.000Z~webinar' }), null);
  assert.equal(await sizeOf({}), null, 'an upload that is still being read');
  assert.equal(await sizeOf({ [manifest]: JSON.stringify({ ...stored, height: undefined }) }), null);
  assert.equal((await list({})).body.logoSize, null);
});

test('hidden and cancelled events are left out, and a card carries only its own fields', async () => {
  const { body } = await list({
    'cmsEvents/hidden': event('2027-04-01T18:00:00.000Z', { visible: false }),
    'cmsEvents/cancelled': event('2027-02-01T18:00:00.000Z', { cancelled: true }),
    'cmsEvents/shown': event('2027-04-02T18:00:00.000Z', { description: '<p>Long</p>', people: [{ name: 'Ada' }] }),
    'cmsEvents_drafts/draft': event('2027-04-03T18:00:00.000Z'),
  });
  assert.deepEqual([ids(body.upcoming), ids(body.past)], [['shown'], []]);
  assert.equal('description' in body.upcoming[0] || 'people' in body.upcoming[0], false);
});

test('an event says "full" while every place is taken and it has not ended, and never how many signed up', async () => {
  const ends = '2027-04-01T18:00:00.000Z';
  const limited = (overrides) => event(ends, { signup: true, capacity: 2, ...overrides });
  const docs = {
    'cmsEvents/full': limited({ flagship: true }), 'event_signup_totals/full': { registered: 2 },
    'cmsEvents/one-left': limited(), 'event_signup_totals/one-left': { registered: 1 },
    'cmsEvents/nobody-yet': limited(),
    'cmsEvents/no-limit': limited({ capacity: null }), 'event_signup_totals/no-limit': { registered: 900 },
    'cmsEvents/sign-up-off': limited({ signup: false }), 'event_signup_totals/sign-up-off': { registered: 2 },
  };
  const { body } = await list(docs);
  assert.deepEqual(Object.fromEntries(body.upcoming.map(({ id, full }) => [id, full])), {
    full: true, 'one-left': false, 'nobody-yet': false, 'no-limit': false, 'sign-up-off': false,
  });
  assert.equal(body.flagship.full, true);
  assert.doesNotMatch(JSON.stringify(body), /capacity|registered/);
  const ended = await list(docs, { now: Date.parse(ends) });
  assert.deepEqual([...new Set(ended.body.past.map(({ full }) => full))], [false]);
});

test('an upcoming event after hundreds of hidden ones is still listed', async () => {
  const docs = { 'cmsEvents/shown': event('2027-06-01T18:00:00.000Z') };
  for (let index = 0; index < 250; index += 1) docs[`cmsEvents/hidden-${index}`] = event('2027-04-01T18:00:00.000Z', { visible: false });
  assert.deepEqual(ids((await list(docs)).body.upcoming), ['shown']);
});

for (const [key, next, other] of [['upcoming', 'nextUpcoming', 'past'], ['past', 'nextPast', 'upcoming']]) {
  test(`${key} pages follow each other with no gap or repeat, through ties and hidden events`, async () => {
    const year = key === 'past' ? 2026 : 2028;
    const docs = {};
    const expected = [];
    for (let index = 0; index < 90; index += 1) {
      // Three events share each end time.
      const endsAt = new Date(Date.UTC(year, 0, 1 + Math.floor(index / 3), 18)).toISOString();
      const id = `event-${String(index).padStart(2, '0')}`;
      const visible = index < 30 || index > 58;
      docs[`cmsEvents/${id}`] = event(endsAt, { visible });
      if (visible) expected.push(id);
    }
    if (key === 'past') expected.reverse();
    const seen = [];
    let query = {};
    let pages = 0;
    do {
      const { body } = await list(docs, { query });
      assert.ok(body[key].length <= PAGE_SIZE);
      assert.equal(body[other] === null, pages > 0);
      seen.push(...ids(body[key]));
      query = { [key]: body[next] };
      pages += 1;
    } while (query[key]);
    assert.equal(pages, 3);
    assert.deepEqual(seen, expected);
  });
}

test('an upcoming page still loads when the events before it have ended', async () => {
  const docs = { 'cmsEvents/a': event('2027-03-01T18:00:00.000Z'), 'cmsEvents/b': event('2027-04-01T18:00:00.000Z') };
  const { body } = await list(docs, { now: Date.parse('2027-03-02T00:00:00.000Z'), query: { upcoming: '2027-03-01T18:00:00.000Z~a' } });
  assert.deepEqual([ids(body.upcoming), body.nextUpcoming, body.past, body.flagship], [['b'], null, null, null]);
});

test('while the site is coming soon the team sees the list, uncached, and nobody else does', async () => {
  const docs = {
    'cmsEvents/webinar': event('2027-04-01T18:00:00.000Z'), 'config/launch': { comingSoon: true },
    'config/bootstrap': { adminEmails: [], staffEmails: ['staff@example.org'] },
  };
  const team = await list(docs, { headers: { authorization: 'Bearer staff' } });
  assert.deepEqual([team.statusCode, ids(team.body.upcoming), team.headers['Cache-Control']], [200, ['webinar'], 'private, no-store']);
  assert.equal((await list(docs, { headers: { authorization: 'Bearer guest' } })).statusCode, 404);
  assert.equal((await list(docs, { headers: { authorization: 'Bearer staff' }, features: {} })).statusCode, 404);
});

test('with the feature off or the coming-soon page up there is no list', async () => {
  const docs = { 'cmsEvents/webinar': event('2027-04-01T18:00:00.000Z') };
  assert.equal((await list(docs, { features: {} })).statusCode, 404);
  assert.equal((await list({ ...docs, 'config/launch': { comingSoon: true } })).statusCode, 404);
  assert.equal((await list(docs, { method: 'POST' })).statusCode, 405);
  const cursor = '2027-04-01T18:00:00.000Z~webinar';
  for (const value of ['', 'x', '2027-01-01~a', '2027-01-01T00:00:00.000Z~../a', ['a', 'b']]) {
    assert.equal((await list(docs, { query: { past: value } })).statusCode, 400, String(value));
    assert.equal((await list(docs, { query: { upcoming: value } })).statusCode, 400, String(value));
  }
  assert.equal((await list(docs, { query: { upcoming: cursor, past: cursor } })).statusCode, 400);
});

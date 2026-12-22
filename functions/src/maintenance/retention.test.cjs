'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { planRetention, formatPlan, internals: { COLLECTIONS, retentionWindow } } = require('./retention.cjs');
const { PER_ACCOUNT_STORES } = require('../users/records.cjs');

const ROOT = path.join(__dirname, '../../..');

// Every collection firestore.rules matches, a nested one as `parent/*/name`.
function rulesCollections(text) {
  const found = [];
  const open = []; // one entry per open brace: the collection path, or null
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\/\/.*$/, '');
    const match = /^\s*match\s+(\/\S+)\s*\{/.exec(line);
    let body = line;
    if (match) {
      const names = match[1].split('/').filter((part) => part && !part.startsWith('{'));
      const parent = open.filter(Boolean).at(-1);
      const own = names[0] === 'databases' ? null : names.join('/*/');
      const name = own && (parent ? `${parent}/*/${own}` : own);
      if (name) found.push(name);
      open.push(name || null);
      body = line.slice(match[0].length);
    }
    for (const char of body.replace(/\{\w+(?:=\*\*)?\}/g, '')) {
      if (char === '{') open.push(null);
      if (char === '}') open.pop();
    }
  }
  return found;
}

/**
 * Every collection the server code names in a `collection(…)` call, as a
 * string or as an upper-case constant. A name built at run time is not seen
 * here; the dry run's own check of the live site covers it.
 */
function codeCollections(sources) {
  const constants = new Map();
  for (const text of sources) {
    for (const [, name, value] of text.matchAll(/\bconst ([A-Z][A-Z0-9_]*) = '(\w+)'/g)) {
      constants.set(name, (constants.get(name) ?? new Set()).add(value));
    }
  }
  const found = new Set();
  for (const text of sources) {
    const own = new Map([...text.matchAll(/\bconst ([A-Z][A-Z0-9_]*) = '(\w+)'/g)].map(([, name, value]) => [name, value]));
    for (const [, literal, name] of text.matchAll(/\bcollection(?:Group)?\(\s*(?:'(\w+)'|([A-Z][A-Z0-9_]*))\s*\)/g)) {
      if (literal) found.add(literal);
      else if (own.has(name)) found.add(own.get(name));
      else for (const value of constants.get(name) ?? []) found.add(value);
    }
  }
  return [...found];
}

function serverSources() {
  return [path.join(ROOT, 'functions/src'), path.join(ROOT, 'packages/shared/src')].flatMap((dir) => (
    fs.readdirSync(dir, { recursive: true })
      .filter((file) => file.endsWith('.cjs') && !file.endsWith('.test.cjs'))
      .map((file) => fs.readFileSync(path.join(dir, file), 'utf8'))
  ));
}

const listedNames = new Set(Object.keys(COLLECTIONS).flatMap((name) => [name, name.split('/').at(-1)]));

test('the list names every collection in firestore.rules', () => {
  const rules = rulesCollections(fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8'));
  // The reader found root and nested matches, so an empty result cannot pass.
  assert.ok(rules.length > 80);
  for (const name of ['tickets', 'users/*/bookmarks', 'sessionReactions/*/users']) assert.ok(rules.includes(name), name);
  assert.deepEqual(rules.filter((name) => !Object.hasOwn(COLLECTIONS, name)), [], 'add each one to COLLECTIONS in retention.cjs');
});

test('the list names every collection the server code uses', () => {
  const used = codeCollections(serverSources());
  for (const name of ['ticketLookupBudgets', 'admin_mail_limits', 'notifications']) assert.ok(used.includes(name), name);
  assert.deepEqual(used.filter((name) => !listedNames.has(name)), [], 'add each one to COLLECTIONS in retention.cjs');
});

test('a new collection in the rules or the code is found', () => {
  assert.deepEqual(rulesCollections([
    'match /databases/{database}/documents {',
    '  match /event_signups/{id} {',
    '    allow read: if true;',
    '    match /guests/{guest} { allow read: if false; }',
    '  }',
    '  match /after/{id} { allow read: if false; }',
    '}',
  ].join('\n')), ['event_signups', 'event_signups/*/guests', 'after']);
  assert.deepEqual(codeCollections([
    "const SIGNUPS = 'event_signups';\ndb.collection(SIGNUPS).doc(id); db.collection('guest_lists')",
    'db.collection(SIGNUPS)',
  ]), ['event_signups', 'guest_lists']);
});

test('what an attendee delete clears is covered by the window', () => {
  const stores = PER_ACCOUNT_STORES.filter((store) => store.kind !== 'files')
    .map((store) => store.collection ?? `users/*/${store.subcollection}`);
  assert.ok(stores.length > 15);
  assert.deepEqual(stores.filter((name) => COLLECTIONS[name]?.use !== 'covered'), []);
});

test('the order records keep the payment amounts and Stripe ids', () => {
  for (const name of ['ticket_orders', 'ticket_payment_attempts']) {
    assert.equal(COLLECTIONS[name].use, 'partly');
    assert.match(COLLECTIONS[name].keeps, /amounts/);
    assert.match(COLLECTIONS[name].keeps, /Stripe .*ids/);
  }
});

const EVENT = {
  timezone: 'America/New_York',
  days: [{ date: '2026-10-21' }, { date: '2026-10-20' }],
};

test('the window counts whole days after the last event day, on the event calendar', () => {
  const at = (iso) => retentionWindow(EVENT, 180, new Date(iso));
  assert.deepEqual(at('2027-04-20T03:59:00Z'), {
    lastDay: '2026-10-21', reachedOn: '2027-04-19', reached: true, timeZone: 'America/New_York',
  });
  assert.equal(at('2027-04-19T03:59:00Z').reached, false);
  assert.equal(at('2027-04-19T04:00:00Z').reached, true);
});

test('a site without a usable last event day is refused', () => {
  const now = new Date('2027-01-01T00:00:00Z');
  for (const event of [
    null, { days: EVENT.days }, { ...EVENT, days: undefined },
    { ...EVENT, days: [...EVENT.days, { date: '2026-02-30' }] }, { ...EVENT, days: [...EVENT.days, {}] },
  ]) assert.throws(() => retentionWindow(event, 180, now), /config\/event/);
  assert.throws(() => retentionWindow(EVENT, 0, now), /days/);
  assert.equal(retentionWindow({ ...EVENT, days: [] }, 180, now), null, 'an organization site has no event days');
});

/** A database that can only count, list names, and read config/event and when small events ended. */
function countingDb(counts, { event = EVENT, ended = {}, signups = {} } = {}) {
  const query = (count) => ({ count: () => ({ get: async () => ({ data: () => ({ count }) }) }) });
  return {
    listCollections: async () => Object.keys(counts).filter((name) => !name.includes('/')).map((id) => ({ id })),
    collection: (name) => ({
      ...query(counts[name] ?? 0),
      where: (field, op, value) => {
        if (name === 'event_signups' && field === 'eventId') return query(signups[value] ?? 0);
        assert.deepEqual([name, field, op], ['cmsEvents', 'endsAt', '<=']);
        const docs = Object.entries(ended).filter(([, endsAt]) => endsAt <= value).map(([id, endsAt]) => ({ id, data: () => ({ endsAt, timezone: 'America/New_York' }) }));
        return { orderBy: () => ({ select: () => ({ get: async () => ({ docs }) }) }) };
      },
      doc: (id) => {
        assert.equal(`${name}/${id}`, 'config/event', 'the dry run reads no other document');
        return { get: async () => ({ data: () => event }) };
      },
    }),
    collectionGroup: (name) => query(Object.entries(counts)
      .filter(([key]) => key.split('/').at(-1) === name).reduce((sum, [, count]) => sum + count, 0)),
  };
}

test('the plan counts each collection, and a subcollection without its root namesake', async () => {
  const plan = await planRetention({
    db: countingDb({ config: 5, users: 40, 'users/*/bookmarks': 90, 'sessionReactions/*/users': 7, ticket_orders: 12 }),
    days: 180,
    now: new Date('2026-12-21T12:00:00Z'),
  });
  const counts = Object.fromEntries(plan.rows.map((row) => [row.path, row.count]));
  assert.equal(counts.users, 40);
  assert.equal(counts['users/*/bookmarks'], 90);
  assert.equal(counts['sessionReactions/*/users'], 7);
  assert.equal(counts.ticket_orders, 12);
  assert.equal(plan.rows.length, Object.keys(COLLECTIONS).length);
  assert.deepEqual(plan.unlisted, []);

  const lines = formatPlan(plan);
  assert.ok(lines.some((line) => line.includes('would be reached on 2027-04-19')));
  assert.ok(lines.some((line) => line.startsWith('  ticket_orders: 12.') && line.includes('Must stay: amounts')));
  for (const name of Object.keys(COLLECTIONS)) assert.ok(lines.join('\n').includes(name), name);
});

test('the plan names a collection the site holds and the list does not', async () => {
  const plan = await planRetention({
    db: countingDb({ config: 5, not_a_collection: 3 }), days: 30, now: new Date('2026-12-21T12:00:00Z'),
  });
  assert.deepEqual(plan.unlisted, ['not_a_collection']);
});

test('each small event with sign-ups has its own date, on a site with no event days too', async () => {
  const plan = await planRetention({
    db: countingDb({ config: 5, cmsEvents: 3, event_signups: 24 }, {
      event: { ...EVENT, days: [] },
      ended: { clinic: '2026-12-02T01:00:00.000Z', empty: '2026-12-02T20:00:00.000Z', ahead: '2027-02-01T20:00:00.000Z' },
      signups: { clinic: 24, ahead: 3 },
    }),
    days: 180, now: new Date('2026-12-21T12:00:00Z'),
  });
  assert.deepEqual([plan.window, plan.events], [null, [{ id: 'clinic', reachedOn: '2027-05-30', count: 24 }]], 'an evening event keeps its own date');
  assert.ok(formatPlan(plan).includes('The small event clinic has 24 sign-up records. 180 days after its end is 2027-05-30.'));
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { announcementTimeMs } = require('shared/announcement');
const {
  prepareAnnouncement,
  createSaveAnnouncementHandler,
  createDeleteAnnouncementHandler,
  syncPublicAnnouncements,
} = require('./announcements.cjs');

function fakeDb(seed = {}) {
  const docs = new Map(Object.entries(seed));
  let autoId = 0;
  const db = {
    docs,
    failPublicWrite: false,
    transactionReads: [],
    transactionWrites: [],
    collection(name) {
      const filters = [];
      const query = {
        where(field, op, value) {
          filters.push({ field, op, value });
          return query;
        },
        async get() {
          const prefix = `${name}/`;
          const found = [];
          for (const [key, data] of docs) {
            if (!key.startsWith(prefix)) continue;
            const id = key.slice(prefix.length);
            if (id.includes('/')) continue;
            const matches = filters.every((filter) => {
              const left = announcementTimeMs(data?.[filter.field]);
              const right = announcementTimeMs(filter.value);
              return filter.op === '>' && left !== null && right !== null && left > right;
            });
            if (!matches) continue;
            found.push({ id, data: () => data });
          }
          return { docs: found };
        },
        doc(id) {
          const key = `${name}/${id ?? `auto${(autoId += 1)}`}`;
          return {
            _key: key,
            async get() {
              if (key === 'config/bootstrap') {
                return { exists: true, data: () => ({ adminEmails: ['admin@example.org'] }) };
              }
              const data = docs.get(key);
              return { exists: data !== undefined, data: () => data };
            },
            async set(data) { docs.set(key, data); },
            async delete() { docs.delete(key); },
          };
        },
      };
      return query;
    },
    // Writes land only after the body returns. A throw leaves the map unchanged.
    async runTransaction(fn) {
      const staged = [];
      const tx = {
        async get(target) {
          db.transactionReads.push(target._key || 'query');
          return target.get();
        },
        set(target, data) {
          if (db.failPublicWrite && target._key === 'announcements_public/current') {
            throw new Error('projection failed');
          }
          db.transactionWrites.push(target._key);
          staged.push(() => target.set(data));
        },
        delete(target) { staged.push(() => target.delete()); },
      };
      const result = await fn(tx);
      for (const apply of staged) await apply();
      return result;
    },
  };
  return db;
}

const auth = {
  async verifyIdToken(token) {
    if (token === 'admin-token') {
      return { uid: 'admin1', email: 'admin@example.org', email_verified: true };
    }
    throw new Error('bad token');
  },
};
const req = (body) => ({ method: 'POST', headers: { authorization: 'Bearer admin-token' }, body });
const res = () => ({
  statusCode: null,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
  set() { return this; },
});
const input = (overrides = {}) => ({
  message: 'The entrance has moved.',
  level: 'info',
  startsAt: '2026-10-02T13:00:00.000Z',
  endsAt: '2026-10-02T15:00:00.000Z',
  link: null,
  ...overrides,
});
const deps = (db = fakeDb()) => ({
  db,
  auth,
  getConfig: async () => ({}),
  now: () => Date.parse('2026-10-02T12:00:00.000Z'),
  log: { warn() {}, error() {} },
});

test('prepareAnnouncement sanitizes text, canonicalizes links, and accepts an active window', () => {
  const verdict = prepareAnnouncement(input({
    message: '<b>The entrance has moved.</b>',
    level: 'urgent',
    link: { url: ' HTTPS://example.org/details ', label: '<i>Read details</i>' },
  }));
  assert.equal(verdict.ok, true);
  assert.equal(verdict.value.message, 'The entrance has moved.');
  assert.deepEqual(verdict.value.link, {
    url: 'https://example.org/details',
    label: 'Read details',
  });
  assert.ok(verdict.value.startsAt instanceof Date);
});

test('prepareAnnouncement rejects unsafe links, unknown levels, and reversed windows', () => {
  const verdict = prepareAnnouncement(input({
    level: 'warning',
    startsAt: '2026-10-02T15:00:00.000Z',
    endsAt: '2026-10-02T13:00:00.000Z',
    link: { url: 'javascript:alert(1)', label: 'Open' },
  }));
  assert.equal(verdict.ok, false);
  assert.ok(verdict.errors.some((error) => error.startsWith('level:')));
  assert.ok(verdict.errors.some((error) => error.startsWith('endsAt:')));
  assert.ok(verdict.errors.some((error) => error.startsWith('link.url:')));
});

test('saveAnnouncement writes only sanitized public content and records the actor in admin_logs', async () => {
  const db = fakeDb();
  const response = res();
  await createSaveAnnouncementHandler(deps(db))(req({
    id: 'entry-change',
    announcement: input({ message: '<script>Move to the east entrance.</script>' }),
  }), response);
  assert.equal(response.statusCode, 200);
  const stored = db.docs.get('announcements/entry-change');
  assert.equal(stored.message, 'Move to the east entrance.');
  assert.equal('updatedBy' in stored, false);
  const logKey = [...db.docs.keys()].find((key) => key.startsWith('admin_logs/'));
  assert.equal(db.docs.get(logKey).email, 'admin@example.org');
  assert.deepEqual(db.docs.get('announcements_public/current').announcements, []);
});

test('saveAnnouncement publishes a row only while its window contains now', async () => {
  const db = fakeDb();
  const response = res();
  const live = deps(db);
  live.now = () => Date.parse('2026-10-02T14:00:00.000Z');
  await createSaveAnnouncementHandler(live)(req({
    id: 'entry-change',
    announcement: input(),
  }), response);
  assert.equal(response.statusCode, 200);
  const published = db.docs.get('announcements_public/current').announcements;
  assert.deepEqual(published.map((row) => row.id), ['entry-change']);
  assert.equal(published[0].message, 'The entrance has moved.');
  assert.equal(JSON.stringify(published).includes('admin@example.org'), false);
});

test('deleteAnnouncement removes an existing row and logs the action', async () => {
  const db = fakeDb({ 'announcements/a1': input() });
  const response = res();
  await createDeleteAnnouncementHandler(deps(db))(req({ id: 'a1' }), response);
  assert.equal(response.statusCode, 200);
  assert.equal(db.docs.has('announcements/a1'), false);
  assert.deepEqual(db.docs.get('announcements_public/current').announcements, []);
  assert.ok([...db.docs.keys()].some((key) => key.startsWith('admin_logs/')));
});

// #1790: the admin list reads live, so a press can repeat one that already
// finished, or land at the same moment as another.
test('deleteAnnouncement: a repeated press and two presses at once each delete once', async () => {
  const logRows = (db) => [...db.docs.keys()].filter((key) => key.startsWith('admin_logs/'));
  const press = async (db) => {
    const response = res();
    await createDeleteAnnouncementHandler(deps(db))(req({ id: 'a1' }), response);
    return response;
  };
  const db = fakeDb({ 'announcements/a1': input() });
  const first = await press(db);
  const again = await press(db);
  assert.deepEqual([first.statusCode, again.statusCode], [200, 200]);
  assert.deepEqual(again.body, first.body);
  assert.equal(logRows(db).length, 1);

  // This file's fake runs transactions without conflict checks, so the
  // concurrent case uses the shared fake, which retries like Firestore.
  const { makeFakeDb } = require('../cms/firestoreFake.cjs');
  const both = makeFakeDb({ 'config/bootstrap': { adminEmails: ['admin@example.org'] }, 'announcements/a1': input() });
  const [a, b] = await Promise.all([press(both), press(both)]);
  assert.deepEqual([a.statusCode, b.statusCode], [200, 200]);
  assert.equal(both.read('announcements', 'a1'), undefined);
  assert.deepEqual(both.read('announcements_public', 'current').announcements, []);
  assert.equal(both.ids('admin_logs').length, 1);
});

test('syncPublicAnnouncements adds a row when its window opens and drops it when the window ends', async () => {
  const db = fakeDb({
    'announcements/later': input(),
    'announcements/ended': input({
      startsAt: '2026-10-01T13:00:00.000Z',
      endsAt: '2026-10-01T15:00:00.000Z',
    }),
  });
  const before = await syncPublicAnnouncements({
    db,
    now: new Date('2026-10-02T12:00:00.000Z'),
  });
  assert.deepEqual(before, []);
  const during = await syncPublicAnnouncements({
    db,
    now: new Date('2026-10-02T14:00:00.000Z'),
  });
  assert.deepEqual(during.map((row) => row.id), ['later']);
  const after = await syncPublicAnnouncements({
    db,
    now: new Date('2026-10-02T16:00:00.000Z'),
  });
  assert.deepEqual(after, []);
  // The first run, the start and the end each write once. A minute without a change writes nothing.
  assert.equal(db.transactionWrites.length, 3);
  for (let minute = 1; minute <= 60; minute += 1) {
    await syncPublicAnnouncements({ db, now: new Date(Date.parse('2026-10-02T16:00:00.000Z') + minute * 60_000) });
  }
  assert.equal(db.transactionWrites.length, 3);
  assert.ok(db.transactionReads.includes('announcements_public/current'));
});

test('saveAnnouncement leaves no canonical row when the public document does not commit', async () => {
  const db = fakeDb();
  db.failPublicWrite = true;
  const failed = res();
  await createSaveAnnouncementHandler(deps(db))(req({ announcement: input() }), failed);
  assert.equal(failed.statusCode, 500);
  assert.equal([...db.docs.keys()].some((key) => key.startsWith('announcements/')), false);
  assert.equal([...db.docs.keys()].some((key) => key.startsWith('admin_logs/')), false);

  db.failPublicWrite = false;
  const saved = res();
  await createSaveAnnouncementHandler(deps(db))(req({ announcement: input() }), saved);
  assert.equal(saved.statusCode, 200);
  const stored = [...db.docs.keys()].filter((key) => key.startsWith('announcements/'));
  assert.deepEqual(stored, [`announcements/${saved.body.id}`]);
});

test('announcement delete of a missing row succeeds; save requires a valid record', async () => {
  const d = deps();
  const missing = res();
  await createDeleteAnnouncementHandler(d)(req({ id: 'missing' }), missing);
  assert.equal(missing.statusCode, 200);

  const invalid = res();
  await createSaveAnnouncementHandler(d)(req({ announcement: input({ message: '<>' }) }), invalid);
  assert.equal(invalid.statusCode, 400);
});

test('two editors of one announcement: different fields both saved, the same field refused, no expected as before', async () => {
  const db = fakeDb();
  const save = async (announcement, expected) => {
    const response = res();
    await createSaveAnnouncementHandler(deps(db))(req({ id: 'a1', announcement, ...(expected ? { expected } : {}) }), response);
    return response;
  };
  assert.equal((await save(input())).statusCode, 200);
  const first = await save(input({ message: 'From A.' }), input()); assert.equal(first.statusCode, 200, JSON.stringify(first.body));
  const second = await save(input({ level: 'urgent' }), input()); assert.equal(second.statusCode, 200, JSON.stringify(second.body));
  assert.equal(db.docs.get('announcements/a1').message, 'From A.');
  assert.equal(db.docs.get('announcements/a1').level, 'urgent');

  const refused = await save(input({ message: 'From B.' }), input());
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.error.code, 'edit-conflict');
  assert.deepEqual(refused.body.error.fields, ['message']);
  assert.equal(refused.body.error.updatedBy, null);
  assert.equal(db.docs.get('announcements/a1').message, 'From A.');

  // A's earlier end and B's later start leave no window: refused by name.
  assert.equal((await save(input({ endsAt: '2026-10-02T14:00:00.000Z', level: 'urgent', message: 'From A.' }))).statusCode, 200);
  const crossed = await save(input({ startsAt: '2026-10-02T14:30:00.000Z', level: 'urgent', message: 'From A.' }),
    input({ level: 'urgent', message: 'From A.' }));
  assert.equal(crossed.statusCode, 400);

  assert.equal((await save(input({ message: 'Last.' }))).statusCode, 200);
  assert.equal(db.docs.get('announcements/a1').message, 'Last.');
});

test('a stale announcement save after another editor deleted it is refused and writes nothing', async () => {
  const db = fakeDb({ 'announcements_public/current': { announcements: [] } });
  const before = new Map(db.docs);
  const response = res();
  await createSaveAnnouncementHandler(deps(db))(req({ id: 'gone', announcement: input({ message: 'Edited.' }), expected: input() }), response);
  assert.equal(response.statusCode, 409);
  assert.equal(response.body.error.code, 'edit-conflict');
  assert.equal(response.body.error.deleted, true);
  assert.match(response.body.error.message, /deleted/);
  assert.deepEqual(db.docs, before);
});

test('deleteAnnouncement with the values as saved removes only an unchanged banner', async () => {
  const db = fakeDb();
  const post = async (create, body) => {
    const response = res();
    await create(deps(db))(req(body), response);
    return response;
  };
  const link = { url: 'https://example.org/map', label: ' Map ' };
  const { id } = (await post(createSaveAnnouncementHandler, { announcement: input({ link }) })).body;
  await post(createSaveAnnouncementHandler, { id, announcement: input({ link, message: 'Use the side door.' }) });
  const refused = await post(createDeleteAnnouncementHandler, { id, expected: input({ link }) });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.error.code, 'edit-conflict');
  assert.equal(db.docs.get(`announcements/${id}`).message, 'Use the side door.');

  const removed = await post(createDeleteAnnouncementHandler, { id, expected: input({ link, message: 'Use the side door.' }) });
  assert.equal(removed.statusCode, 200);
  assert.equal(db.docs.has(`announcements/${id}`), false);
  assert.deepEqual(db.docs.get('announcements_public/current'), { announcements: [] });
});

test('an Undo of a banner edit is refused whole when another field changed later', async () => {
  const db = fakeDb();
  const save = async (announcement, more = {}) => {
    const response = res();
    await createSaveAnnouncementHandler(deps(db))(req({ id: 'a1', announcement, ...more }), response);
    return response.statusCode;
  };
  const saved = input({ message: 'Use the side door.' });
  const undo = () => save(input(), { expected: saved, undo: true });
  await save({ ...saved, level: 'urgent' });
  assert.equal(await undo(), 409);
  assert.equal(db.docs.get('announcements/a1').message, 'Use the side door.');
  await save(saved);
  assert.deepEqual([await undo(), await undo()], [200, 200]);
  assert.equal(db.docs.get('announcements/a1').message, 'The entrance has moved.');
});

test('a banner save answers with the values stored before and after it, for its Undo', async () => {
  const db = fakeDb();
  const save = async (body) => {
    const response = res();
    await createSaveAnnouncementHandler(deps(db))(req({ id: 'a1', ...body }), response);
    return response;
  };
  assert.deepEqual((await save({ announcement: input() })).body, { id: 'a1', saved: input() });
  await save({ announcement: input({ level: 'urgent' }) });
  const { body } = await save({ announcement: input({ message: 'Moved.' }), expected: input() });
  assert.deepEqual(body.saved, input({ message: 'Moved.', level: 'urgent' }));
  assert.deepEqual(body.replaced, input({ level: 'urgent' }));
  assert.equal((await save({ announcement: body.replaced, expected: body.saved, undo: true })).statusCode, 200);
  assert.equal(db.docs.get('announcements/a1').message, input().message);
});

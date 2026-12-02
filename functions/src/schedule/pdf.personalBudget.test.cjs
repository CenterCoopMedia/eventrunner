'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createBuildMySchedulePdfHandler,
  internals: {
    MAX_PERSONAL_SESSIONS,
    PERSONAL_PDF_RATE_LIMIT_MAX,
    PERSONAL_PDF_RATE_LIMIT_WINDOW_MS,
    PERSONAL_PDF_RATE_LIMIT_COLLECTION,
    takePersonalPdfRateLimitSlot,
    readPersonalSchedule,
  },
} = require('./pdf.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const NOW = Date.parse('2026-12-02T12:00:00.000Z');

function fakeAuth(uid) {
  return {
    async verifyIdToken(token) {
      if (token === 'valid-token') {
        return { uid, email: `${uid}@example.test`, email_verified: true };
      }
      throw new Error('bad token');
    },
  };
}

function response() {
  return {
    headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
  };
}

test('personal PDF reads only a bounded set of bookmarked, visible schedule documents', async () => {
  const underlying = makeFakeDb({
    'cmsSchedule/visible': { visible: true, id: 'stale-body-id', title: 'Visible' },
    'cmsSchedule/hidden': { visible: false, title: 'Hidden' },
    'cmsSchedule/unbookmarked': { visible: true, title: 'Not selected' },
  });
  for (const id of ['visible', 'hidden', 'missing']) {
    await underlying.collection('users/u1/bookmarks').doc(id).set({ bookmarkedAt: new Date(NOW) });
  }

  let bookmarkLimit = null;
  const scheduleReads = [];
  const db = {
    collection(name) {
      const collection = underlying.collection(name);
      if (name === 'users/u1/bookmarks') {
        return {
          limit(count) {
            bookmarkLimit = count;
            return collection.limit(count);
          },
        };
      }
      if (name === 'cmsSchedule') {
        // Exposing only doc() makes a full collection query fail this test.
        return { doc: (id) => collection.doc(id) };
      }
      return collection;
    },
    async getAll(...refs) {
      scheduleReads.push(...refs.map((ref) => ref.path));
      return underlying.getAll(...refs);
    },
  };

  const result = await readPersonalSchedule(db, 'u1');

  assert.equal(bookmarkLimit, MAX_PERSONAL_SESSIONS + 1);
  assert.deepEqual(result.onlySessionIds, ['visible', 'hidden', 'missing']);
  assert.deepEqual(result.sessions, [{ visible: true, id: 'visible', title: 'Visible' }]);
  assert.deepEqual(scheduleReads.sort(), [
    'cmsSchedule/hidden', 'cmsSchedule/missing', 'cmsSchedule/visible',
  ]);
});

test('personal PDF refuses an oversized bookmark set before reading schedule documents', async () => {
  let scheduleReads = 0;
  const docs = Array.from({ length: MAX_PERSONAL_SESSIONS + 1 }, (_, index) => ({ id: `s${index}` }));
  const db = {
    collection(name) {
      assert.equal(name, 'users/u1/bookmarks');
      return {
        limit(count) {
          assert.equal(count, MAX_PERSONAL_SESSIONS + 1);
          return { async get() { return { docs }; } };
        },
      };
    },
    async getAll() { scheduleReads += 1; return []; },
  };

  await assert.rejects(() => readPersonalSchedule(db, 'u1'), /session budget exceeded/u);
  assert.equal(scheduleReads, 0);
});

test('personal PDF rate slots are transactional per account and reset after the window', async () => {
  const db = makeFakeDb({
    'users/u1': { registrationStatus: 'approved' },
    'users/u2': { registrationStatus: 'approved' },
  });
  let nowMs = NOW;
  const take = (uid) => takePersonalPdfRateLimitSlot({
    db, uid, viaAccount: true, now: () => nowMs,
  });

  for (let index = 0; index < PERSONAL_PDF_RATE_LIMIT_MAX - 1; index += 1) {
    assert.deepEqual(await take('u1'), { limited: false });
  }
  const finalPair = await Promise.all([take('u1'), take('u1')]);
  assert.equal(finalPair.filter((slot) => slot.limited === false).length, 1);
  assert.equal(finalPair.filter((slot) => slot.limited === true).length, 1);
  assert.equal(db.read(PERSONAL_PDF_RATE_LIMIT_COLLECTION, 'u1').requests.length, PERSONAL_PDF_RATE_LIMIT_MAX);

  assert.deepEqual(await take('u2'), { limited: false });
  nowMs += PERSONAL_PDF_RATE_LIMIT_WINDOW_MS;
  assert.deepEqual(await take('u1'), { limited: false });
  assert.deepEqual(db.read(PERSONAL_PDF_RATE_LIMIT_COLLECTION, 'u1').requests, [nowMs]);

  const missing = await takePersonalPdfRateLimitSlot({
    db, uid: 'deleted', viaAccount: true, now: () => nowMs,
  });
  assert.deepEqual(missing, { denied: true });
  assert.equal(db.read(PERSONAL_PDF_RATE_LIMIT_COLLECTION, 'deleted'), undefined);
});

test('personal PDF rate rejection happens before bookmark, schedule, or renderer work', async () => {
  const underlying = makeFakeDb({
    'users/u1': { registrationStatus: 'approved', role: 'attendee' },
    [`${PERSONAL_PDF_RATE_LIMIT_COLLECTION}/u1`]: {
      requests: Array(PERSONAL_PDF_RATE_LIMIT_MAX).fill(NOW),
      updatedAt: new Date(NOW),
    },
  });
  let expensiveReads = 0;
  const db = {
    collection(name) {
      if (name === 'users/u1/bookmarks' || name === 'cmsSchedule' || name === 'speakers') {
        expensiveReads += 1;
        throw new Error(`unexpected expensive read: ${name}`);
      }
      return underlying.collection(name);
    },
    getAll: (...refs) => underlying.getAll(...refs),
    runTransaction: (...args) => underlying.runTransaction(...args),
  };
  const handler = createBuildMySchedulePdfHandler({
    db,
    auth: fakeAuth('u1'),
    getConfig: async () => ({
      features: { schedulePdf: true },
      event: { name: 'Fixture', days: [] },
    }),
    now: () => NOW,
  });
  const res = response();

  await handler({
    method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {},
  }, res);

  assert.equal(res.statusCode, 429);
  assert.deepEqual(res.body.error, {
    code: 'resource-exhausted', message: 'Too many schedule PDFs. Try again later.',
  });
  assert.equal(res.headers['Retry-After'], String(PERSONAL_PDF_RATE_LIMIT_WINDOW_MS / 1000));
  assert.equal(expensiveReads, 0);
});

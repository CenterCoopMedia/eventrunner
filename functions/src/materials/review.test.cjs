'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  setMaterialReviewStatus,
  internals: { MaterialNotFoundError, InvalidReviewStatusError },
} = require('./review.cjs');

function fakeDb(seed = {}) {
  const docs = new Map(Object.entries(seed));
  function docRef(col, id) {
    const key = `${col}/${id}`;
    return {
      _key: key,
      async get() {
        const data = docs.get(key);
        return { exists: data !== undefined, data: () => data };
      },
      async update(patch) {
        docs.set(key, { ...docs.get(key), ...patch });
      },
      async set(data) {
        docs.set(key, data);
      },
    };
  }
  let counter = 0;
  return {
    docs,
    collection: (name) => ({ doc: (id) => docRef(name, id ?? `auto-${++counter}`) }),
    async runTransaction(fn) {
      return fn({
        get: (ref) => ref.get(),
        update: (ref, patch) => docs.set(ref._key, { ...docs.get(ref._key), ...patch }),
      });
    },
  };
}

/** The material as an up-to-date list shows it. */
function seenOf(db) {
  const { filename = '', type, url, reviewStatus = null } = db.docs.get('session_materials/m1');
  return { filename, url: type === 'link' ? url : null, reviewStatus };
}

const now = () => Date.UTC(2026, 9, 15, 12, 0, 0);

test('setMaterialReviewStatus: admin approves a pending material', async () => {
  const db = fakeDb({ 'session_materials/m1': { reviewStatus: 'pending', filename: 'Deck' } });
  const { material } = await setMaterialReviewStatus({ db, materialId: 'm1', reviewStatus: 'approved', seen: seenOf(db), now });
  assert.equal(material.reviewStatus, 'approved');
});

test('setMaterialReviewStatus: rejects an invalid status value', async () => {
  const db = fakeDb({ 'session_materials/m1': { reviewStatus: 'pending' } });
  await assert.rejects(
    setMaterialReviewStatus({ db, materialId: 'm1', reviewStatus: 'maybe', now }),
    InvalidReviewStatusError,
  );
});

test('setMaterialReviewStatus: an unknown material rejects', async () => {
  const db = fakeDb();
  await assert.rejects(
    setMaterialReviewStatus({ db, materialId: 'nope', reviewStatus: 'approved', now }),
    MaterialNotFoundError,
  );
});

test('setMaterialReviewStatus: an approval and a rejection each write one audit row', async () => {
  const db = fakeDb({ 'session_materials/m1': { sessionId: 's1', filename: 'deck.pdf', reviewStatus: 'pending' } });
  const actor = { uid: 'staff-1', email: 'staff@example.org' };
  await setMaterialReviewStatus({ db, materialId: 'm1', reviewStatus: 'approved', seen: seenOf(db), actor, now });
  await setMaterialReviewStatus({ db, materialId: 'm1', reviewStatus: 'rejected', seen: seenOf(db), actor, now });
  const rows = [...db.docs.entries()].filter(([k]) => k.startsWith('admin_logs/')).map(([, v]) => v);
  const row = (reviewStatus) => ({
    action: 'setMaterialReviewStatus',
    docPath: 'session_materials/m1',
    uid: 'staff-1',
    email: 'staff@example.org',
    at: new Date(now()),
    details: { sessionId: 's1', reviewStatus },
  });
  assert.deepEqual(rows, [row('approved'), row('rejected')]);
});

test('setMaterialReviewStatus: an unknown material writes no audit row', async () => {
  const db = fakeDb();
  const actor = { uid: 'staff-1', email: 'staff@example.org' };
  await assert.rejects(
    setMaterialReviewStatus({ db, materialId: 'nope', reviewStatus: 'approved', actor, now }),
    MaterialNotFoundError,
  );
  assert.equal([...db.docs.keys()].some((k) => k.startsWith('admin_logs/')), false);
});

test('setMaterialReviewStatus: a link replaced after the reviewer opened it is not approved', async () => {
  const db = fakeDb({ 'session_materials/m1': { type: 'link', reviewStatus: 'pending', filename: 'Deck', url: 'https://example.org/new' } });
  const seen = { filename: 'Deck', url: 'https://example.org/old', reviewStatus: 'pending' };
  await assert.rejects(setMaterialReviewStatus({ db, materialId: 'm1', reviewStatus: 'approved', seen, now }), (err) => (
    err.status === 409 && err.message.includes('Someone changed this since you opened it') && err.message.includes('“Deck” now links to https://example.org/new')
  ));
  await assert.rejects(setMaterialReviewStatus({ db, materialId: 'm1', reviewStatus: 'approved', now }), { status: 409 });
  assert.equal(db.docs.get('session_materials/m1').reviewStatus, 'pending');
  // A second press of the same button finds its own result.
  await setMaterialReviewStatus({ db, materialId: 'm1', reviewStatus: 'approved', seen: seenOf(db), now });
  await setMaterialReviewStatus({ db, materialId: 'm1', reviewStatus: 'approved', seen, now });
});

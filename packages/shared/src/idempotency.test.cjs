'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { COLLECTION, withIdempotency } = require('./idempotency.cjs');

// A Firestore stand-in whose transactions run one at a time, as Firestore's
// own contention retry makes them appear.
function fakeDb() {
  const docs = new Map();
  let queue = Promise.resolve();
  const ref = (path) => ({
    path,
    get: async () => snap(path),
    update: async (data) => {
      if (!docs.has(path)) throw new Error('no document');
      docs.set(path, { ...docs.get(path), ...data });
    },
    delete: async () => { docs.delete(path); },
  });
  const snap = (path) => ({ exists: docs.has(path), data: () => (docs.has(path) ? { ...docs.get(path) } : undefined) });
  return {
    docs,
    collection: (name) => ({ doc: (id) => ref(`${name}/${id}`) }),
    runTransaction(fn) {
      const run = queue.then(() => fn({
        get: async (r) => snap(r.path),
        create: (r, data) => {
          if (docs.has(r.path)) throw new Error('already exists');
          docs.set(r.path, data);
        },
      }));
      queue = run.catch(() => {});
      return run;
    },
  };
}

function request({ key, body = { text: 'Doors open' } } = {}) {
  const headers = key ? { 'idempotency-key': key } : {};
  return { method: 'POST', headers, body, get: (name) => headers[name.toLowerCase()] };
}

function response() {
  const res = {
    statusCode: 200,
    headers: {},
    sent: null,
    status(code) { res.statusCode = code; return res; },
    set(name, value) { res.headers[name] = value; return res; },
    json(body) { res.sent = { status: res.statusCode, body }; return res; },
  };
  return res;
}

function setup(action) {
  const db = fakeDb();
  const runs = [];
  const handler = withIdempotency({
    getDb: () => db,
    scopeOf: (req) => ('scope' in req ? req.scope : 'uid:staff-1'),
    endpoint: () => 'saveLiveUpdate',
    log: { error: () => {} },
  }, async (req, res) => {
    runs.push(req.body);
    await action(req, res, runs.length);
  });
  const call = async (req) => {
    const res = response();
    await handler(req, res);
    return res;
  };
  return { db, runs, call };
}

const KEY = 'k-0123456789abcdef';

test('a repeat with the same key is told it already ran, the action runs once, and no answer is stored', async () => {
  const { runs, call, db } = setup((req, res, n) => { res.status(201).json({ id: `item-${n}`, email: 'private@example.org' }); });
  const first = await call(request({ key: KEY }));
  const second = await call(request({ key: KEY }));
  assert.deepEqual(first.sent, { status: 201, body: { id: 'item-1', email: 'private@example.org' } });
  assert.equal(second.statusCode, 409);
  assert.equal(second.sent.body.error.code, 'already-done');
  assert.equal(runs.length, 1);
  assert.equal([...db.docs.keys()].every((path) => path.startsWith(`${COLLECTION}/`)), true);
  // The record holds the state and status, never the answer.
  for (const record of db.docs.values()) {
    assert.deepEqual(Object.keys(record).sort(), ['createdAt', 'endpoint', 'scope', 'state', 'status']);
    assert.equal(JSON.stringify(record).includes('private@example.org'), false);
  }
});

test('concurrent submits run the action once; the other is told it is still running, then that it ran', async () => {
  let finish;
  const gate = new Promise((resolve) => { finish = resolve; });
  const { runs, call } = setup(async (req, res, n) => { await gate; res.json({ id: `item-${n}` }); });
  const firstCall = call(request({ key: KEY }));
  const second = await call(request({ key: KEY }));
  assert.equal(second.statusCode, 409);
  assert.equal(second.sent.body.error.code, 'request-in-progress');
  finish();
  const first = await firstCall;
  const retry = await call(request({ key: KEY }));
  assert.deepEqual(first.sent.body, { id: 'item-1' });
  assert.equal(retry.sent.body.error.code, 'already-done');
  assert.equal(runs.length, 1);
});

test('many concurrent submits leave one result', async () => {
  const { runs, call } = setup(async (req, res, n) => {
    await new Promise((resolve) => { setImmediate(resolve); });
    res.json({ id: `item-${n}` });
  });
  const answers = await Promise.all(Array.from({ length: 5 }, () => call(request({ key: KEY }))));
  assert.equal(runs.length, 1);
  assert.deepEqual(answers.filter((res) => res.statusCode === 200).map((res) => res.sent.body), [{ id: 'item-1' }]);
  assert.equal(answers.filter((res) => res.statusCode === 409).length, 4);
});

test('a refusal or a thrown error releases the key, so a retry runs the action again', async () => {
  const { runs, call } = setup((req, res, n) => {
    if (n === 1) { res.status(429).json({ error: { code: 'rate-limited' } }); return; }
    if (n === 2) throw new Error('boom');
    res.json({ id: `item-${n}` });
  });
  assert.equal((await call(request({ key: KEY }))).statusCode, 429);
  await assert.rejects(call(request({ key: KEY })), /boom/);
  assert.deepEqual((await call(request({ key: KEY }))).sent.body, { id: 'item-3' });
  assert.equal((await call(request({ key: KEY }))).sent.body.error.code, 'already-done');
  assert.equal(runs.length, 3);
});

test('a key never stands for another caller or another body, and a request without a key runs as before', async () => {
  const { runs, call } = setup((req, res, n) => { res.json({ id: `item-${n}` }); });
  await call(request({ key: KEY }));
  const other = request({ key: KEY });
  other.scope = 'uid:staff-2';
  assert.deepEqual((await call(other)).sent.body, { id: 'item-2' });
  assert.deepEqual((await call(request({ key: KEY, body: { text: 'Lunch' } }))).sent.body, { id: 'item-3' });
  await call(request());
  await call(request());
  assert.equal(runs.length, 5);
});

test('a keyed write whose caller cannot be told now is refused, runs nothing and stores nothing', async () => {
  const { db, runs, call } = setup((req, res) => { res.json({ ok: true }); });
  const res = await call({ ...request({ key: KEY }), scope: null });
  assert.equal(res.statusCode, 503);
  assert.equal(res.sent.body.error.code, 'auth-unavailable');
  assert.equal(runs.length, 0);
  assert.equal(db.docs.size, 0);
});

test('a malformed key is refused before the action runs', async () => {
  const { runs, call } = setup((req, res) => { res.json({}); });
  const res = await call(request({ key: 'short' }));
  assert.equal(res.statusCode, 400);
  assert.equal(runs.length, 0);
});

test('a 2xx whose record cannot be stored keeps the claim, so a repeat cannot run the committed action again', async () => {
  const { runs, call, db } = setup((req, res, n) => { res.json({ id: `item-${n}` }); });
  const collection = db.collection.bind(db);
  db.collection = (name) => {
    const col = collection(name);
    return { doc: (id) => ({ ...col.doc(id), update: async () => { throw new Error('quota'); } }) };
  };
  const first = await call(request({ key: KEY }));
  assert.deepEqual(first.sent.body, { id: 'item-1' });
  const repeat = await call(request({ key: KEY }));
  assert.equal(repeat.statusCode, 409);
  assert.equal(repeat.sent.body.error.code, 'request-in-progress');
  assert.equal(runs.length, 1);
});

test('a read is never replayed: each one runs and passes its own checks', async () => {
  const db = fakeDb();
  let runs = 0;
  const handler = withIdempotency({
    getDb: () => db, scopeOf: () => 'uid:staff-1', isRead: () => true, log: { error: () => {} },
  }, async (req, res) => { runs += 1; res.json({ row: runs }); });
  for (let i = 0; i < 2; i += 1) await handler(request({ key: KEY }), response());
  assert.equal(runs, 2);
  assert.equal(db.docs.size, 0);
});

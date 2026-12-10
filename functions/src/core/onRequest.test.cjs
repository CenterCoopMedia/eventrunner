'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { idempotentHandler } = require('./onRequest.cjs');

const SRC = path.join(__dirname, '..');

function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (entry.name.endsWith('.cjs') && !entry.name.endsWith('.test.cjs')) out.push(full);
  }
  return out;
}

test('every HTTP function is created through core/onRequest, so every write gets the key handling', () => {
  const direct = sourceFiles(SRC)
    .filter((file) => file !== path.join(__dirname, 'onRequest.cjs'))
    .filter((file) => /require\(['"]firebase-functions\/v2\/https['"]\)/.test(fs.readFileSync(file, 'utf8')))
    .map((file) => path.relative(SRC, file));
  assert.deepEqual(direct, []);
});

function fakeDb() {
  const docs = new Map();
  const ref = (p) => ({
    path: p,
    update: async (data) => { docs.set(p, { ...docs.get(p), ...data }); },
    delete: async () => { docs.delete(p); },
  });
  let queue = Promise.resolve();
  return {
    collection: (name) => ({ doc: (id) => ref(`${name}/${id}`) }),
    runTransaction(fn) {
      const run = queue.then(() => fn({
        get: async (r) => ({ exists: docs.has(r.path), data: () => ({ ...docs.get(r.path) }) }),
        create: (r, data) => { docs.set(r.path, data); },
      }));
      queue = run.catch(() => {});
      return run;
    },
  };
}

function call(handler, { token, key }) {
  const headers = { authorization: `Bearer ${token}`, 'idempotency-key': key };
  const req = { method: 'POST', headers, body: { text: 'Doors open' }, get: (name) => headers[name.toLowerCase()] };
  const res = {
    statusCode: 200,
    sent: null,
    status(code) { res.statusCode = code; return res; },
    set() { return res; },
    json(body) { res.sent = body; return res; },
  };
  return handler(req, res).then(() => res);
}

test('a site write repeated with its key runs once per signed-in user', async () => {
  let runs = 0;
  const db = fakeDb();
  const auth = { verifyIdToken: async (token) => ({ uid: token }) };
  const handler = idempotentHandler(async (req, res) => {
    runs += 1;
    res.json({ id: `item-${runs}` });
  }, { getDb: () => db, getAuth: () => auth });
  const key = 'k-0123456789abcdef';
  const [a, b] = await Promise.all([call(handler, { token: 'u1', key }), call(handler, { token: 'u1', key })]);
  // The second is either told the first is still running or gets its answer.
  for (const res of [a, b]) {
    if (res.statusCode === 409) assert.equal(res.sent.error.code, 'request-in-progress');
    else assert.deepEqual(res.sent, { id: 'item-1' });
  }
  assert.deepEqual((await call(handler, { token: 'u1', key })).sent, { id: 'item-1' });
  assert.deepEqual((await call(handler, { token: 'u2', key })).sent, { id: 'item-2' });
  assert.equal(runs, 2);
});

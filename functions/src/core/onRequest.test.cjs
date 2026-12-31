'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { PRIVATE_ADDRESS_FUNCTIONS } = require('shared/privateAddresses');
const functionModules = require('./functionModules.json');
const { idempotentHandler, onRequestGroup } = require('./onRequest.cjs');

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
    stored: () => [...docs.values()],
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

function call(handler, { token, key, origin, path, body = { text: 'Doors open' } }) {
  const headers = { authorization: `Bearer ${token}`, 'idempotency-key': key, ...(origin ? { origin } : {}) };
  const req = { method: 'POST', headers, body, path, get: (name) => headers[name.toLowerCase()] };
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200,
    sent: null,
    headers: {},
    status(code) { res.statusCode = code; return res; },
    set(name, value) { res.headers[name] = value; return res; },
    json(body) { res.sent = body; res.writableFinished = true; res.emit('close'); return res; },
  });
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
  // One runs; the other is told the first is still running or already ran.
  const answers = [a, b].filter((res) => res.statusCode !== 409);
  assert.deepEqual(answers.map((res) => res.sent), [{ id: 'item-1' }]);
  for (const res of [a, b].filter((r) => r.statusCode === 409)) {
    assert.ok(['request-in-progress', 'already-done'].includes(res.sent.error.code));
  }
  assert.equal((await call(handler, { token: 'u1', key })).sent.error.code, 'already-done');
  assert.deepEqual((await call(handler, { token: 'u2', key })).sent, { id: 'item-2' });
  assert.equal(runs, 2);
});

test('grouped writes keep independent replay keys and share them with the same direct endpoint', async () => {
  const db = fakeDb();
  const auth = { verifyIdToken: async () => ({ uid: 'u1' }) };
  const options = { getDb: () => db, getAuth: () => auth, target: () => 'siteHttpGroup' };
  const handler = (name) => async (req, res) => res.json({ name });
  const names = ['mediaUpload', 'speakerPhotoUpload', 'exportEventData'];
  const routes = new Map(names.map((name) => [`/_api/${name}`, {
    name,
    load: () => idempotentHandler(handler(name), options),
  }]));
  const lines = [];
  const grouped = onRequestGroup((path) => routes.get(path), { log: { info: (line) => lines.push(JSON.parse(line)) } });
  const request = { token: 'u1', key: 'k-0123456789abcdef' };
  const answers = await Promise.all(names.map((name) => call(grouped, { ...request, path: `/_api/${name}` })));
  assert.deepEqual(answers.map((res) => res.sent.name), names);
  assert.equal(db.stored().length, 2, 'export remains a read');
  assert.deepEqual(lines.map((line) => line.function).sort(), [...names].sort());
  const direct = idempotentHandler(handler('mediaUpload'), { ...options, target: () => 'mediaUpload' });
  assert.equal((await call(direct, request)).sent.error.code, 'already-done');
});

test('a route whose module fails returns 500 and records the endpoint while the others serve', async () => {
  const errors = [];
  const recorded = [];
  const routes = new Map([
    ['/_api/broken', { name: 'broken', load() { throw new Error('synthetic-private-data'); } }],
    ['/_api/ready', { name: 'ready', load: () => (req, res) => res.json({ ok: true }) }],
  ]);
  const grouped = onRequestGroup((path) => routes.get(path), {
    log: { info() {}, error: (line) => errors.push(line) },
    recordFailure: async (name) => { recorded.push(name); },
  });
  const [first, second, good] = await Promise.all(['/broken', '/broken', '/ready']
    .map((suffix) => call(grouped, { path: `/_api${suffix}` })));
  assert.equal(first.statusCode, 500);
  assert.equal(second.statusCode, 500);
  assert.deepEqual(good.sent, { ok: true });
  assert.deepEqual(recorded, ['broken']);
  assert.equal(errors.length, 1);
  assert.equal(JSON.parse(errors[0]).function, 'broken');
  assert.ok(!errors[0].includes('synthetic-private-data'));
});

test('the replay scope never stands in for an endpoint\'s own, stricter token check', async () => {
  const { verifyAuthToken } = require('./auth.cjs');
  const db = fakeDb();
  const scopeAuth = { verifyIdToken: async (token) => ({ uid: token }) };
  const strict = { calls: 0, verifyIdToken: async () => { strict.calls += 1; throw new Error('token too old'); } };
  let decoded = 'unset';
  const handler = idempotentHandler(async (req, res) => {
    decoded = await verifyAuthToken({ auth: strict }, req);
    res.status(decoded ? 200 : 401).json({});
  }, { getDb: () => db, getAuth: () => scopeAuth });
  const res = await call(handler, { token: 'u1', key: 'k-0123456789abcdef' });
  assert.equal(strict.calls, 1);
  assert.equal(decoded, null);
  assert.equal(res.statusCode, 401);
});

test('a read endpoint is never claimed, and an already-done answer carries the CORS headers', async () => {
  const db = fakeDb();
  const auth = { verifyIdToken: async (token) => ({ uid: token }) };
  let reads = 0;
  const read = idempotentHandler(async (req, res) => { reads += 1; res.json({ n: reads }); }, {
    getDb: () => db, getAuth: () => auth, target: () => 'getSentEmail',
  });
  await call(read, { token: 'u1', key: 'k-0123456789abcdef' });
  await call(read, { token: 'u1', key: 'k-0123456789abcdef' });
  assert.equal(reads, 2);

  const previous = process.env.EVENT_ALLOWED_ORIGINS;
  process.env.EVENT_ALLOWED_ORIGINS = 'https://event.example';
  try {
    const write = idempotentHandler(async (req, res) => { res.json({ ok: true }); }, {
      getDb: () => db, getAuth: () => auth, target: () => 'saveLiveUpdate',
    });
    await call(write, { token: 'u1', key: 'k-fedcba9876543210', origin: 'https://event.example' });
    const replay = await call(write, { token: 'u1', key: 'k-fedcba9876543210', origin: 'https://event.example' });
    assert.equal(replay.statusCode, 409);
    assert.equal(replay.sent.error.code, 'already-done');
    assert.equal(replay.headers['Access-Control-Allow-Origin'], 'https://event.example');
  } finally {
    if (previous === undefined) delete process.env.EVENT_ALLOWED_ORIGINS;
    else process.env.EVENT_ALLOWED_ORIGINS = previous;
  }
});

test('a revoked token never reaches the claims made for its user', async () => {
  const db = fakeDb();
  const revoked = new Set();
  const checks = [];
  const auth = {
    verifyIdToken: async (token, checkRevoked) => {
      checks.push(checkRevoked);
      if (checkRevoked && revoked.has(token)) throw Object.assign(new Error('revoked'), { code: 'auth/id-token-revoked' });
      return { uid: 'u1' };
    },
  };
  let runs = 0;
  const handler = idempotentHandler(async (req, res) => { runs += 1; res.json({ run: runs }); }, {
    getDb: () => db, getAuth: () => auth, target: () => 'saveLiveUpdate',
  });
  assert.deepEqual((await call(handler, { token: 'old', key: 'k-0123456789abcdef' })).sent, { run: 1 });
  revoked.add('old');
  // Unscoped, so the claim is out of reach and the handler runs its own check.
  assert.deepEqual((await call(handler, { token: 'old', key: 'k-0123456789abcdef' })).sent, { run: 2 });
  assert.ok(checks.every((value) => value === true));
});

test('a call with no action is a read where the endpoint defaults to a read', async () => {
  const db = fakeDb();
  const auth = { verifyIdToken: async (token) => ({ uid: token }) };
  let runs = 0;
  for (const endpoint of ['invoiceAdmin', 'ticketingCommerceAdmin']) {
    const handler = idempotentHandler(async (req, res) => { runs += 1; res.json({ run: runs }); }, {
      getDb: () => db, getAuth: () => auth, target: () => endpoint,
    });
    const first = await call(handler, { token: 'u1', key: 'k-0123456789abcdef', body: {} });
    const again = await call(handler, { token: 'u1', key: 'k-0123456789abcdef', body: {} });
    assert.notDeepEqual(first.sent, again.sent, `${endpoint} replayed a read`);
  }
});

test('a token that cannot be checked now is refused before the write runs, so a retry cannot run it twice', async () => {
  const db = fakeDb();
  let down = true;
  const auth = {
    verifyIdToken: async () => {
      if (down) throw Object.assign(new Error('unavailable'), { code: 'auth/internal-error' });
      return { uid: 'u1' };
    },
  };
  let runs = 0;
  const handler = idempotentHandler(async (req, res) => { runs += 1; res.json({ run: runs }); }, {
    getDb: () => db, getAuth: () => auth, target: () => 'saveLiveUpdate',
  });
  const refused = await call(handler, { token: 'u1', key: 'k-0123456789abcdef' });
  assert.equal(refused.statusCode, 503);
  assert.equal(refused.sent.error.code, 'auth-unavailable');
  assert.equal(runs, 0);
  assert.deepEqual(db.stored(), []);
  // The client's retry with the same key runs it once, under a claim.
  down = false;
  assert.deepEqual((await call(handler, { token: 'u1', key: 'k-0123456789abcdef' })).sent, { run: 1 });
  assert.equal((await call(handler, { token: 'u1', key: 'k-0123456789abcdef' })).sent.error.code, 'already-done');
  assert.equal(runs, 1);
});

test('a token Firebase Auth calls invalid reaches the endpoint, which refuses it', async () => {
  const db = fakeDb();
  const auth = { verifyIdToken: async () => { throw Object.assign(new Error('expired'), { code: 'auth/id-token-expired' }); } };
  let runs = 0;
  const handler = idempotentHandler(async (req, res) => { runs += 1; res.status(401).json({ error: { code: 'unauthenticated' } }); }, {
    getDb: () => db, getAuth: () => auth, target: () => 'saveLiveUpdate',
  });
  const res = await call(handler, { token: 'old', key: 'k-0123456789abcdef' });
  assert.equal(res.statusCode, 401);
  assert.equal(runs, 1);
  // A refusal releases the claim.
  assert.deepEqual(db.stored(), []);
});

test('a repeat of a write runs once and no answer body is stored', async () => {
  const db = fakeDb();
  const auth = { verifyIdToken: async (token) => ({ uid: token }) };
  let runs = 0;
  const handler = idempotentHandler(async (req, res) => {
    runs += 1;
    res.json({ invoice: { id: 'inv-2', billingEmail: 'payer@example.org' } });
  }, { getDb: () => db, getAuth: () => auth, target: () => 'invoiceAdmin' });
  const body = { action: 'duplicate', id: 'inv-1' };
  const first = await call(handler, { token: 'u1', key: 'k-0123456789abcdef', body });
  assert.equal(first.sent.invoice.id, 'inv-2');
  const repeat = await call(handler, { token: 'u1', key: 'k-0123456789abcdef', body });
  assert.equal(repeat.statusCode, 409);
  assert.deepEqual(repeat.sent, { error: { code: 'already-done', message: 'This request already ran.' } });
  assert.equal(JSON.stringify(repeat.sent).includes('payer@example.org'), false);
  // No answer body is stored for any endpoint.
  assert.equal(JSON.stringify(db.stored()).includes('payer@example.org'), false);
  for (const record of db.stored()) assert.equal('response' in record || 'body' in record, false);
  assert.equal(runs, 1);
});

test('a request the admission gate refuses writes no claim and never runs the endpoint', async () => {
  const db = fakeDb();
  const auth = { verifyIdToken: async (token) => ({ uid: token }) };
  let runs = 0;
  const refuse = () => async (req, res) => { res.status(401).json({ error: { code: 'unauthorized' } }); };
  const handler = idempotentHandler(async (req, res) => { runs += 1; res.json({ ok: true }); }, {
    getDb: () => db, getAuth: () => auth, target: () => 'sendOtpCode', admit: refuse,
  });
  const first = await call(handler, { token: 'u1', key: 'k-0123456789abcdef' });
  const again = await Promise.all([1, 2].map(() => call(handler, { token: 'u1', key: 'k-0123456789abcdef' })));
  for (const res of [first, ...again]) assert.equal(res.statusCode, 401);
  assert.deepEqual(db.stored(), []);
  assert.equal(runs, 0);
});

test('an admitted request is claimed once, so a double and a concurrent submit run once', async () => {
  const db = fakeDb();
  const auth = { verifyIdToken: async (token) => ({ uid: token }) };
  let runs = 0;
  const admit = (next) => (req, res) => next(req, res);
  const handler = idempotentHandler(async (req, res) => { runs += 1; res.json({ ok: true }); }, {
    getDb: () => db, getAuth: () => auth, target: () => 'sendOtpCode', admit,
  });
  const answers = await Promise.all([1, 2, 3].map(() => call(handler, { token: 'u1', key: 'k-0123456789abcdef' })));
  answers.push(await call(handler, { token: 'u1', key: 'k-0123456789abcdef' }));
  assert.equal(runs, 1);
  assert.equal(answers.filter((res) => res.statusCode === 200).length, 1);
});

test('an endpoint gate is passed as admit, never wrapped inside the claimed handler', () => {
  const inside = sourceFiles(SRC)
    .filter((file) => /onRequest\([^\n]*\b(gated|withAppCheckGate)\(/.test(fs.readFileSync(file, 'utf8')))
    .map((file) => path.relative(SRC, file));
  assert.deepEqual(inside, []);
});

test('a warm-up opens Firestore and Auth once, runs no endpoint and writes nothing', async () => {
  let runs = 0;
  const reads = [];
  const lookups = [];
  const db = {
    collection: (name) => ({ doc: (id) => ({ get: async () => { reads.push(`${name}/${id}`); return { exists: false }; } }) }),
    runTransaction: () => assert.fail('a warm-up writes nothing'),
  };
  const auth = { getUser: async (uid) => { lookups.push(uid); throw Object.assign(new Error('none'), { code: 'auth/user-not-found' }); } };
  const handler = idempotentHandler(async () => { runs += 1; }, { getDb: () => db, getAuth: () => auth });
  const warm = () => {
    const res = { statusCode: 200, ended: false, status(code) { res.statusCode = code; return res; }, end() { res.ended = true; return res; } };
    return handler({ method: 'POST', query: { warmup: '1' }, headers: {}, body: {} }, res).then(() => res);
  };
  const [a, b] = await Promise.all([warm(), warm()]);
  const c = await warm();
  for (const res of [a, b, c]) assert.deepEqual([res.statusCode, res.ended], [204, true]);
  assert.deepEqual(reads, ['config/bootstrap']);
  assert.equal(lookups.length, 1);
  assert.equal(runs, 0);
});

test('the replay scope and the endpoint gate share one token lookup', async () => {
  const { verifyAuthToken } = require('./auth.cjs');
  const auth = { calls: 0, verifyIdToken: async (token) => { auth.calls += 1; return { uid: token }; } };
  let decoded = null;
  const handler = idempotentHandler(async (req, res) => {
    decoded = await verifyAuthToken({ auth }, req);
    res.json({});
  }, { getDb: () => fakeDb(), getAuth: () => auth });
  await call(handler, { token: 'u1', key: 'k-0123456789abcdef' });
  assert.equal(decoded.uid, 'u1');
  assert.equal(auth.calls, 1);
});

test('a function with a private address logs its status and duration, and nothing from the request', async (t) => {
  for (const name of PRIVATE_ADDRESS_FUNCTIONS) assert.ok(Object.hasOwn(functionModules, name), name);

  const lines = [];
  const log = { ...console, info: (line) => lines.push(line) };
  const serve = async (name) => {
    const wrapped = idempotentHandler(async (req, res) => { res.statusCode = 503; res.end('no'); }, { target: () => name, log });
    const server = http.createServer(wrapped);
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    t.after(() => server.close());
    const answer = await fetch(`http://127.0.0.1:${server.address().port}/calendar/private-code.ics?t=private-code`, { headers: { referer: 'http://127.0.0.1/?t=private-code' } });
    assert.equal(answer.status, 503);
    await answer.text();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  };
  await serve('calendarFeed');
  assert.equal(lines.length, 1);
  const { durationMs, ...line } = JSON.parse(lines[0]);
  assert.ok(Number.isInteger(durationMs) && durationMs >= 0);
  assert.deepEqual(line, { severity: 'INFO', message: 'request', function: 'calendarFeed', status: 503 });

  await serve('siteConfig');
  assert.equal(lines.length, 1, 'other functions keep their request log and write no line');
});

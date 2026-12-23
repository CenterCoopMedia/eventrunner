'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validateLiveUpdateDoc,
  createSaveLiveUpdateHandler,
  createDeleteLiveUpdateHandler,
  internals,
} = require('./liveUpdates.cjs');

// ---------------------------------------------------------------- fixtures

function fakeDb(seed = {}) {
  const docs = new Map(Object.entries(seed));
  const logs = [];
  let autoId = 0;
  // Each write bumps a document's version, so runTransaction can retry the
  // way Firestore does when a document it read changed before the commit.
  const versions = new Map();
  const bump = (key) => versions.set(key, (versions.get(key) ?? 0) + 1);
  return {
    docs,
    logs,
    transactions: 0,
    // Runs once, after a transaction's reads and before its commit: a
    // concurrent writer landing in the gap.
    beforeCommit: null,
    async runTransaction(fn) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        this.transactions += 1;
        const read = new Map();
        const writes = [];
        const tx = {
          async get(ref) {
            read.set(ref.key, versions.get(ref.key) ?? 0);
            return ref.get();
          },
          set(ref, data) { writes.push(() => ref.set(data)); },
          delete(ref) { writes.push(() => ref.delete()); },
          create(ref, data) {
            writes.push(() => {
              if (docs.has(ref.key)) throw new Error(`already exists: ${ref.key}`);
              return ref.set(data);
            });
          },
        };
        const result = await fn(tx);
        if (this.beforeCommit) {
          const hook = this.beforeCommit;
          this.beforeCommit = null;
          await hook();
        }
        if ([...read].some(([key, v]) => (versions.get(key) ?? 0) !== v)) continue;
        for (const write of writes) await write();
        return result;
      }
      throw new Error('transaction contention');
    },
    collection(name) {
      return {
        // The one query here reads the past hour's posts, for the same text.
        where(field, op, value) {
          return {
            key: `${name}?${field}${op}`,
            get: async () => ({
              docs: [...docs].filter(([key, data]) => key.startsWith(`${name}/`) && data[field] > value)
                .map(([, data]) => ({ data: () => data })),
            }),
          };
        },
        doc(id) {
          const key = `${name}/${id === undefined ? `auto${(autoId += 1)}` : id}`;
          return {
            key,
            async get() {
              // requireAdmin reads config/bootstrap live from this db (fails
              // closed on an absent document); served outside `docs` so the
              // "writes nothing" assertions keep counting only handler writes.
              if (key === 'config/bootstrap') {
                return { exists: true, data: () => ({ adminEmails: ['admin@example.org'] }) };
              }
              const data = docs.get(key);
              return { exists: data !== undefined, data: () => data };
            },
            async set(data) { docs.set(key, data); bump(key); },
            async delete() { docs.delete(key); bump(key); },
            // admin_logs writes go through this same fake collection().
            ...(name === 'admin_logs' ? {} : {}),
          };
        },
      };
    },
  };
}

const ADMIN_TOKEN = 'admin-token';
const NON_ADMIN_TOKEN = 'user-token';

const fakeAuth = {
  async verifyIdToken(token) {
    if (token === ADMIN_TOKEN) {
      return { uid: 'admin1', email: 'admin@example.org', email_verified: true };
    }
    if (token === NON_ADMIN_TOKEN) {
      return { uid: 'user1', email: 'user@example.org', email_verified: true };
    }
    throw new Error('bad token');
  },
};

const getConfig = async () => ({ bootstrap: { adminEmails: ['admin@example.org'] } });

function adminReq(body) {
  return { method: 'POST', headers: { authorization: `Bearer ${ADMIN_TOKEN}` }, body };
}

function fakeRes() {
  return {
    headers: {},
    statusCode: null,
    body: null,
    set(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function deps(overrides = {}) {
  return {
    db: fakeDb(),
    auth: fakeAuth,
    getConfig,
    now: () => 1700000000000,
    log: { warn() {}, error() {} },
    ...overrides,
  };
}

// ---------------------------------------------------------- validateLiveUpdateDoc

test('validateLiveUpdateDoc accepts a plain message, defaults pinned optional', () => {
  assert.deepEqual(validateLiveUpdateDoc({ message: 'Doors open at 9am.' }), { ok: true, errors: [] });
  assert.deepEqual(validateLiveUpdateDoc({ message: 'Doors open.', pinned: true }), { ok: true, errors: [] });
});

test('validateLiveUpdateDoc names every offending field', () => {
  const { ok, errors } = validateLiveUpdateDoc({ message: '', pinned: 'yes', extra: 1 });
  assert.equal(ok, false);
  for (const field of ['message:', 'pinned:', 'extra:']) {
    assert.ok(errors.some((e) => e.startsWith(field)), `missing ${field} error`);
  }
});

test('validateLiveUpdateDoc rejects a message over the length cap', () => {
  const { ok, errors } = validateLiveUpdateDoc({ message: 'x'.repeat(internals.MAX_MESSAGE_LEN + 1) });
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('message:')));
});

test('validateLiveUpdateDoc accepts a category and each audience (issue 200)', () => {
  for (const audience of ['everyone', 'attendees', 'speakers']) {
    assert.deepEqual(validateLiveUpdateDoc({ message: 'Hi', audience }), { ok: true, errors: [] });
  }
  for (const category of ['Travel', null, '  Rooms  ']) {
    assert.deepEqual(validateLiveUpdateDoc({ message: 'Hi', category }), { ok: true, errors: [] });
  }
});

test('validateLiveUpdateDoc refuses an unknown audience and a bad category, by name', () => {
  for (const audience of ['staff', '', null, 'Speakers', 7]) {
    const { ok, errors } = validateLiveUpdateDoc({ message: 'Hi', audience });
    assert.equal(ok, false, `audience ${JSON.stringify(audience)}`);
    assert.ok(errors.some((e) => e.startsWith('audience:')));
  }
  for (const category of ['', '   ', 'x'.repeat(25), 'Two\nlines', 7]) {
    const { ok, errors } = validateLiveUpdateDoc({ message: 'Hi', category });
    assert.equal(ok, false, `category ${JSON.stringify(category)}`);
    assert.ok(errors.some((e) => e.startsWith('category:')));
  }
});

// -------------------------------------------------------------- saveLiveUpdate

test('saveLiveUpdate creates a new entry, stamping postedAt', async () => {
  const d = deps();
  const res = fakeRes();
  await createSaveLiveUpdateHandler(d)(adminReq({ id: 'u1', update: { message: 'Hello', pinned: true } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { id: 'u1', saved: { message: 'Hello', pinned: true, category: null, audience: 'everyone' } });
  const stored = d.db.docs.get('live_updates/u1');
  assert.equal(stored.message, 'Hello');
  assert.equal(stored.pinned, true);
  assert.deepEqual(stored.postedAt, new Date(1700000000000));
});

test('saveLiveUpdate never stamps actor identity onto the public doc (Codex P1)', async () => {
  // live_updates is anonymously readable and admin identity is a
  // server-only allowlist (config/bootstrap.adminEmails) — an `updatedBy`
  // field here would let any visitor enumerate admin addresses just by
  // reading the public feed. Actor identity belongs only in admin_logs.
  const d = deps();
  await createSaveLiveUpdateHandler(d)(adminReq({ id: 'u1', update: { message: 'Hello' } }), fakeRes());
  const stored = d.db.docs.get('live_updates/u1');
  assert.equal('updatedBy' in stored, false);
  assert.equal('email' in stored, false);
  assert.equal('uid' in stored, false);
  // ...but the admin_logs row still records who made the change.
  const logEntry = d.db.docs.get([...d.db.docs.keys()].find((k) => k.startsWith('admin_logs/')));
  assert.equal(logEntry.email, 'admin@example.org');
});

test('saveLiveUpdate mints an id when none is given', async () => {
  const d = deps();
  const res = fakeRes();
  await createSaveLiveUpdateHandler(d)(adminReq({ update: { message: 'Hi' } }), res);
  assert.equal(res.statusCode, 200);
  assert.ok(typeof res.body.id === 'string' && res.body.id.length > 0);
});

test('saveLiveUpdate defaults pinned to false when omitted', async () => {
  const d = deps();
  await createSaveLiveUpdateHandler(d)(adminReq({ id: 'u1', update: { message: 'Hi' } }), fakeRes());
  assert.equal(d.db.docs.get('live_updates/u1').pinned, false);
});

test('saveLiveUpdate preserves postedAt on an edit instead of bumping it', async () => {
  const originalPostedAt = new Date(1690000000000);
  const db = fakeDb({ 'live_updates/u1': { message: 'old', pinned: false, postedAt: originalPostedAt } });
  const d = deps({ db, now: () => 1700000000000 });
  await createSaveLiveUpdateHandler(d)(adminReq({ id: 'u1', update: { message: 'fixed typo' } }), fakeRes());
  const stored = d.db.docs.get('live_updates/u1');
  assert.equal(stored.message, 'fixed typo');
  assert.deepEqual(stored.postedAt, originalPostedAt);
  assert.deepEqual(stored.updatedAt, new Date(1700000000000));
});

test('saveLiveUpdate rejects an invalid doc with 400, writes nothing', async () => {
  const d = deps();
  const res = fakeRes();
  await createSaveLiveUpdateHandler(d)(adminReq({ update: { message: '' } }), res);
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.error.message.includes('message:'));
  assert.equal(d.db.docs.size, 0);
});

test('saveLiveUpdate gates on admin (401 no token, 403 non-admin)', async () => {
  const d = deps();
  let res = fakeRes();
  await createSaveLiveUpdateHandler(d)({ method: 'POST', headers: {}, body: { update: { message: 'x' } } }, res);
  assert.equal(res.statusCode, 401);
  res = fakeRes();
  await createSaveLiveUpdateHandler(d)(
    { method: 'POST', headers: { authorization: `Bearer ${NON_ADMIN_TOKEN}` }, body: { update: { message: 'x' } } },
    res,
  );
  assert.equal(res.statusCode, 403);
  assert.equal(d.db.docs.size, 0);
});

test('saveLiveUpdate rejects non-POST and an invalid id', async () => {
  let res = fakeRes();
  await createSaveLiveUpdateHandler(deps())({ method: 'GET', headers: {} }, res);
  assert.equal(res.statusCode, 405);
  res = fakeRes();
  await createSaveLiveUpdateHandler(deps())(adminReq({ id: 'not/a valid id', update: { message: 'x' } }), res);
  assert.equal(res.statusCode, 400);
});

test('saveLiveUpdate records an admin_logs entry', async () => {
  const db = fakeDb();
  const d = deps({ db });
  await createSaveLiveUpdateHandler(d)(adminReq({ id: 'u1', update: { message: 'Hi' } }), fakeRes());
  const entry = db.docs.get([...db.docs.keys()].find((k) => k.startsWith('admin_logs/')));
  assert.equal(entry.action, 'saveLiveUpdate');
  assert.equal(entry.docPath, 'live_updates/u1');
});

test('saveLiveUpdate stores the audience and the trimmed category', async () => {
  const d = deps();
  await createSaveLiveUpdateHandler(d)(
    adminReq({ id: 'u1', update: { message: 'Green room moved.', audience: 'speakers', category: ' Rooms ' } }),
    fakeRes(),
  );
  const stored = d.db.docs.get('live_updates/u1');
  assert.equal(stored.audience, 'speakers');
  assert.equal(stored.category, 'Rooms');
});

test('saveLiveUpdate stores everyone and a null category when both are omitted', async () => {
  // Everyone is what every row meant before the field existed. The rules
  // fail closed on a row with no audience, so the field is always written.
  const d = deps();
  await createSaveLiveUpdateHandler(d)(adminReq({ id: 'u1', update: { message: 'Hi' } }), fakeRes());
  const stored = d.db.docs.get('live_updates/u1');
  assert.equal(stored.audience, 'everyone');
  assert.equal(stored.category, null);
});

test('saveLiveUpdate gives an old row with no audience one, and logs both audiences', async () => {
  const db = fakeDb({ 'live_updates/u1': { message: 'old', pinned: false, postedAt: new Date(1690000000000) } });
  await createSaveLiveUpdateHandler(deps({ db }))(
    adminReq({ id: 'u1', update: { message: 'old', audience: 'attendees' } }),
    fakeRes(),
  );
  assert.equal(db.docs.get('live_updates/u1').audience, 'attendees');
  let entry = db.docs.get([...db.docs.keys()].find((k) => k.startsWith('admin_logs/')));
  assert.deepEqual(entry.details, { audience: 'attendees', previousAudience: null });

  // A widened row names the audience it had, so the change can be traced.
  db.docs.set('live_updates/u2', { message: 'x', audience: 'speakers', postedAt: new Date(1690000000000) });
  for (const key of [...db.docs.keys()].filter((k) => k.startsWith('admin_logs/'))) db.docs.delete(key);
  await createSaveLiveUpdateHandler(deps({ db }))(
    adminReq({ id: 'u2', update: { message: 'x', audience: 'everyone' } }),
    fakeRes(),
  );
  entry = db.docs.get([...db.docs.keys()].find((k) => k.startsWith('admin_logs/')));
  assert.equal(entry.action, 'saveLiveUpdate');
  assert.deepEqual(entry.details, { audience: 'everyone', previousAudience: 'speakers' });
});

test('saveLiveUpdate keeps the audience and category of a row when an edit omits them', async () => {
  // An admin tab still open on a bundle from before #200 sends neither
  // field. It must not widen a speaker-only row to everyone.
  const db = fakeDb({
    'live_updates/u1': { message: 'old', audience: 'speakers', category: 'Rooms', postedAt: new Date(1690000000000) },
  });
  await createSaveLiveUpdateHandler(deps({ db }))(adminReq({ id: 'u1', update: { message: 'fixed' } }), fakeRes());
  const stored = db.docs.get('live_updates/u1');
  assert.equal(stored.audience, 'speakers');
  assert.equal(stored.category, 'Rooms');
  // A null category clears it; it is not the same as an omitted one.
  await createSaveLiveUpdateHandler(deps({ db }))(adminReq({ id: 'u1', update: { message: 'fixed', category: null } }), fakeRes());
  assert.equal(db.docs.get('live_updates/u1').category, null);
  assert.equal(db.docs.get('live_updates/u1').audience, 'speakers');
});

test('saveLiveUpdate keeps an audience changed between its read and its write (Codex P1)', async () => {
  // Another admin narrows the row to speakers while this save, which omits
  // the audience, is in flight. The read and the write are one transaction,
  // so the save retries on the newer row: it keeps speakers, and the audit
  // row names speakers as the audience it replaced.
  const db = fakeDb({ 'live_updates/u1': { message: 'old', audience: 'everyone', postedAt: new Date(1690000000000) } });
  db.beforeCommit = async () => {
    await db.collection('live_updates').doc('u1').set({
      message: 'old', audience: 'speakers', category: null, postedAt: new Date(1690000000000),
    });
  };
  const res = fakeRes();
  await createSaveLiveUpdateHandler(deps({ db }))(adminReq({ id: 'u1', update: { message: 'typo fixed' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.transactions, 2, 'the save retried on the changed row');
  const stored = db.docs.get('live_updates/u1');
  assert.equal(stored.message, 'typo fixed');
  assert.equal(stored.audience, 'speakers');
  const entries = [...db.docs.keys()].filter((k) => k.startsWith('admin_logs/')).map((k) => db.docs.get(k));
  assert.equal(entries.length, 1, 'one audit row, from the attempt that committed');
  assert.deepEqual(entries[0].details, { audience: 'speakers', previousAudience: 'speakers' });
});

test('saveLiveUpdate writes its audit row in the same transaction as the row', async () => {
  // A save that cannot commit leaves neither the row nor an audit row.
  const db = fakeDb();
  db.runTransaction = async () => { throw new Error('aborted'); };
  const res = fakeRes();
  await createSaveLiveUpdateHandler(deps({ db }))(adminReq({ id: 'u1', update: { message: 'Hi' } }), res);
  assert.equal(res.statusCode, 500);
  assert.equal(db.docs.size, 0);
});

test('saveLiveUpdate refuses an unknown audience with 400 and writes nothing', async () => {
  const d = deps();
  const res = fakeRes();
  await createSaveLiveUpdateHandler(d)(adminReq({ id: 'u1', update: { message: 'Hi', audience: 'staff' } }), res);
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.error.message.includes('audience:'));
  assert.equal(d.db.docs.size, 0);
});

// ------------------------------------------------------------ deleteLiveUpdate

test('deleteLiveUpdate removes the entry and logs', async () => {
  const db = fakeDb({ 'live_updates/u1': { message: 'x' } });
  const d = deps({ db });
  const res = fakeRes();
  await createDeleteLiveUpdateHandler(d)(adminReq({ id: 'u1' }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { id: 'u1', deleted: true });
  assert.equal(db.docs.has('live_updates/u1'), false);
  const entry = db.docs.get([...db.docs.keys()].find((k) => k.startsWith('admin_logs/')));
  assert.equal(entry.action, 'deleteLiveUpdate');
});

// #1790: the admin list reads live, so a press can repeat one that already
// finished, or land at the same moment as another.
test('deleteLiveUpdate: a repeated press and two presses at once each delete once', async () => {
  const logRows = (db) => [...db.docs.keys()].filter((key) => key.startsWith('admin_logs/'));
  const db = fakeDb({ 'live_updates/u1': { message: 'x' } });
  const press = async () => {
    const res = fakeRes();
    await createDeleteLiveUpdateHandler(deps({ db }))(adminReq({ id: 'u1' }), res);
    return res;
  };
  const first = await press();
  const again = await press();
  assert.deepEqual([first.statusCode, again.statusCode], [200, 200]);
  assert.deepEqual(again.body, first.body);
  assert.equal(logRows(db).length, 1);

  const both = fakeDb({ 'live_updates/u1': { message: 'x' } });
  const pressBoth = async () => {
    const res = fakeRes();
    await createDeleteLiveUpdateHandler(deps({ db: both }))(adminReq({ id: 'u1' }), res);
    return res;
  };
  const [a, b] = await Promise.all([pressBoth(), pressBoth()]);
  assert.deepEqual([a.statusCode, b.statusCode], [200, 200]);
  assert.equal(both.docs.has('live_updates/u1'), false);
  assert.equal(logRows(both).length, 1);
});

test('deleteLiveUpdate succeeds when nothing exists, gates on admin', async () => {
  let res = fakeRes();
  await createDeleteLiveUpdateHandler(deps())(adminReq({ id: 'ghost' }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { id: 'ghost', deleted: true });
  res = fakeRes();
  const db = fakeDb({ 'live_updates/u1': {} });
  await createDeleteLiveUpdateHandler(deps({ db }))({ method: 'POST', headers: {}, body: { id: 'u1' } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(db.docs.has('live_updates/u1'), true);
});

test('two staff who edit one live update: different fields both saved, the same field refused, no expected as before', async () => {
  const db = fakeDb({ 'live_updates/u1': { message: 'old', pinned: false, category: null, audience: 'everyone', postedAt: new Date(1690000000000) } });
  const d = deps({ db });
  const opened = { message: 'old', pinned: false, category: null, audience: 'everyone' };
  const save = async (update, expected = opened) => {
    const res = fakeRes();
    await createSaveLiveUpdateHandler(d)(adminReq({ id: 'u1', update, ...(expected ? { expected } : {}) }), res);
    return res;
  };
  assert.equal((await save({ ...opened, message: 'from A' })).statusCode, 200);
  assert.equal((await save({ ...opened, audience: 'speakers' })).statusCode, 200);
  assert.equal(db.docs.get('live_updates/u1').message, 'from A');
  assert.equal(db.docs.get('live_updates/u1').audience, 'speakers');

  const refused = await save({ ...opened, message: 'from B' });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.error.code, 'edit-conflict');
  assert.deepEqual(refused.body.error.fields, ['message']);
  assert.equal(db.docs.get('live_updates/u1').message, 'from A');

  assert.equal((await save({ message: 'last' }, null)).statusCode, 200);
  assert.equal(db.docs.get('live_updates/u1').message, 'last');
  assert.equal(db.docs.get('live_updates/u1').audience, 'speakers');
});

test('a save opened on a legacy row with no audience keeps the speakers audience another editor set', async () => {
  const legacy = { message: 'old', pinned: false };
  const db = fakeDb({ 'live_updates/u1': { ...legacy, audience: 'speakers', category: null, postedAt: new Date(1690000000000) } });
  const res = fakeRes();
  await createSaveLiveUpdateHandler(deps({ db }))(
    adminReq({ id: 'u1', update: { ...legacy, message: 'new', audience: 'everyone' }, expected: legacy }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(db.docs.get('live_updates/u1').message, 'new');
  assert.equal(db.docs.get('live_updates/u1').audience, 'speakers');
});

test('deleteLiveUpdate with the values as posted removes only an unchanged entry', async () => {
  const posted = { message: 'Doors open.', pinned: false, category: null, audience: 'everyone' };
  const press = async (db, expected) => {
    const res = fakeRes();
    await createDeleteLiveUpdateHandler(deps({ db }))(adminReq({ id: 'u1', expected }), res);
    return res;
  };
  const changed = fakeDb({ 'live_updates/u1': { ...posted, message: 'Doors open at noon.' } });
  const refused = await press(changed, posted);
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.error.code, 'edit-conflict');
  assert.match(refused.body.error.message, /nothing was changed/);
  assert.equal(changed.docs.get('live_updates/u1').message, 'Doors open at noon.');

  // An edit that lands between the read and the commit is not deleted either.
  const racing = fakeDb({ 'live_updates/u1': posted });
  racing.beforeCommit = () => racing.collection('live_updates').doc('u1').set({ ...posted, pinned: true });
  assert.equal((await press(racing, posted)).statusCode, 409);
  assert.equal(racing.docs.get('live_updates/u1').pinned, true);

  const same = fakeDb({ 'live_updates/u1': posted });
  const [a, b] = await Promise.all([press(same, posted), press(same, posted)]);
  assert.deepEqual([a.statusCode, b.statusCode], [200, 200]);
  assert.equal(same.docs.has('live_updates/u1'), false);
  assert.equal((await press(same, 'x')).statusCode, 400);
});

test('an Undo is refused whole after a later change, so it never widens the audience of newer text', async () => {
  const opened = { message: 'Lunch is ready.', pinned: false, category: null, audience: 'everyone' };
  const saved = { ...opened, audience: 'speakers' };
  const db = fakeDb({ 'live_updates/u1': { ...saved, message: 'Speakers: the green room moved.' } });
  const undo = async () => {
    const res = fakeRes();
    await createSaveLiveUpdateHandler(deps({ db }))(adminReq({ id: 'u1', update: opened, expected: saved, undo: true }), res);
    return res.statusCode;
  };
  assert.equal(await undo(), 409);
  assert.equal(db.docs.get('live_updates/u1').audience, 'speakers');

  db.docs.set('live_updates/u1', saved);
  assert.deepEqual([await undo(), await undo()], [200, 200]);
  assert.equal(db.docs.get('live_updates/u1').audience, 'everyone');
});

test('a save answers with the values stored before and after it, another editor\'s included, for its Undo', async () => {
  const opened = { message: 'Before', pinned: false, category: null, audience: 'everyone' };
  const db = fakeDb({ 'live_updates/u1': { ...opened, pinned: true } });
  const save = async (body) => {
    const res = fakeRes();
    await createSaveLiveUpdateHandler(deps({ db }))(adminReq({ id: 'u1', ...body }), res);
    return res;
  };
  const { body } = await save({ update: { ...opened, message: 'After' }, expected: opened });
  assert.deepEqual(body, { id: 'u1', saved: { ...opened, message: 'After', pinned: true }, replaced: { ...opened, pinned: true } });
  assert.equal((await save({ update: body.replaced, expected: body.saved, undo: true })).statusCode, 200);
  assert.deepEqual([db.docs.get('live_updates/u1').message, db.docs.get('live_updates/u1').pinned], ['Before', true]);

  // No save can make a row admins-only again, so its first audience has no Undo.
  db.docs.set('live_updates/u1', { message: 'Old row' });
  assert.equal((await save({ update: opened })).body.replaced, undefined);
});

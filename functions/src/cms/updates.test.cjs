'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validateUpdateDoc,
  createSaveUpdateHandler,
  createDeleteUpdateHandler: createDeleteUpdate,
  internals,
} = require('./updates.cjs');
const { withShownRecord } = require('./shownRecordFake.cjs');

const createDeleteUpdateHandler = withShownRecord(createDeleteUpdate, (body) => ['cmsUpdates', body.id]);
const { makeFakeDb } = require('./firestoreFake.cjs');
const realStore = require('./store.cjs');

// ---------------------------------------------------------------- fixtures

function validUpdate(overrides = {}) {
  return {
    title: 'Venue change',
    body: 'The Thursday sessions move to the annex.',
    publishAt: null,
    pinned: false,
    ...overrides,
  };
}

// The update endpoints are staff work (issue #186), and the editor that
// calls them is a staff page (issue #190), so the bootstrap names both
// tiers.
const BOOTSTRAP_DOC = { adminEmails: ['admin@example.org'], staffEmails: ['staff@example.org'] };

function fakeDb(seed = {}) {
  // requireAdmin reads config/bootstrap live from this db (fails closed on
  // an absent document), so every fake carries the admin the tests use.
  const docs = new Map(Object.entries({ 'config/bootstrap': BOOTSTRAP_DOC, ...seed }));
  const added = [];
  return {
    docs,
    added,
    collection(name) {
      return {
        where: (field, _op, value) => ({
          get: async () => ({
            docs: [...docs].filter(([key, data]) => key.startsWith(`${name}/`) && data?.[field] === value)
              .map(([, data]) => ({ data: () => data })),
          }),
        }),
        doc(id) {
          const key = `${name}/${id}`;
          return {
            async get() {
              const data = docs.get(key);
              return { exists: data !== undefined, data: () => data };
            },
            async set(data) {
              docs.set(key, data);
            },
            async delete() {
              docs.delete(key);
            },
          };
        },
        async add(data) {
          added.push({ collection: name, data });
          return { id: `auto${added.length}` };
        },
      };
    },
    // Writes stay buffered until the body returns, so a thrown body leaves
    // the map unchanged. This is the property the tombstone transaction uses.
    async runTransaction(fn) {
      const ops = [];
      const tx = {
        async get(ref) { return ref.get(); },
        set(ref, data) { ops.push({ ref, data }); },
        delete(ref) { ops.push({ ref, drop: true }); },
      };
      const result = await fn(tx);
      for (const op of ops) {
        if (op.drop) await op.ref.delete();
        else await op.ref.set(op.data);
      }
      return result;
    },
  };
}

function fakeStore() {
  const writes = [];
  const deletes = [];
  const logs = [];
  return {
    writes,
    deletes,
    logs,
    async writeDraft(args) { writes.push(args); return { savedAt: args.now() }; },
    async deleteBoth(args) {
      deletes.push(args);
      const has = (path) => Boolean(args.db?.docs?.has(path));
      const existed = has(`${args.collection}/${args.docId}`) || has(`${args.collection}_drafts/${args.docId}`);
      return { publishedRevision: null, existed };
    },
    async logAdminAction(args) { logs.push(args); },
  };
}

function fakeRes() {
  return {
    headers: {},
    statusCode: null,
    body: null,
    set(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    send(body) { this.body = body; return this; },
  };
}

const ADMIN_TOKEN = 'admin-token';
const STAFF_TOKEN = 'staff-token';
const NON_ADMIN_TOKEN = 'user-token';

const fakeAuth = {
  async verifyIdToken(token) {
    if (token === ADMIN_TOKEN) {
      return { uid: 'admin1', email: 'admin@example.org', email_verified: true };
    }
    if (token === STAFF_TOKEN) {
      return { uid: 'staff1', email: 'staff@example.org', email_verified: true };
    }
    if (token === NON_ADMIN_TOKEN) {
      return { uid: 'user1', email: 'user@example.org', email_verified: true };
    }
    throw new Error('bad token');
  },
};

const getConfig = async () => ({ bootstrap: { adminEmails: ['admin@example.org'] } });

function adminReq(body, token = ADMIN_TOKEN) {
  return { method: 'POST', headers: { authorization: `Bearer ${token}` }, body };
}

function deps(overrides = {}) {
  return {
    db: fakeDb(),
    auth: fakeAuth,
    getConfig,
    store: fakeStore(),
    now: () => 1700000000000,
    log: { warn() {}, error() {} },
    ...overrides,
  };
}

// -------------------------------------------------------- validateUpdateDoc

test('validateUpdateDoc accepts the spec shape with publishAt null', () => {
  assert.deepEqual(validateUpdateDoc(validUpdate()), { ok: true, errors: [] });
});

test('validateUpdateDoc accepts ISO and millis publishAt, rejects garbage', () => {
  assert.equal(validateUpdateDoc(validUpdate({ publishAt: '2026-05-14T09:00:00Z' })).ok, true);
  assert.equal(validateUpdateDoc(validUpdate({ publishAt: 1770000000000 })).ok, true);
  const { ok, errors } = validateUpdateDoc(validUpdate({ publishAt: 'soonish' }));
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('publishAt:')));
});

test('validateUpdateDoc requires publishAt to be present (explicit null)', () => {
  const doc = validUpdate();
  delete doc.publishAt;
  const { ok, errors } = validateUpdateDoc(doc);
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('publishAt:')));
});

test('validateUpdateDoc names every offending field', () => {
  const { ok, errors } = validateUpdateDoc({ title: '', body: 7, publishAt: null, pinned: 'yes', extra: 1 });
  assert.equal(ok, false);
  for (const field of ['title:', 'body:', 'pinned:', 'extra:']) {
    assert.ok(errors.some((e) => e.startsWith(field)), `missing ${field} error`);
  }
});

test('normalizePublishAt: null passes through, invalid Date rejected', () => {
  assert.equal(internals.normalizePublishAt(null), null);
  assert.equal(internals.normalizePublishAt(new Date('nope')), undefined);
  assert.ok(internals.normalizePublishAt('2026-01-01') instanceof Date);
});

// ----------------------------------------------------------- cmsSaveUpdate

test('cmsSaveUpdate does not recreate an update that was deleted', async () => {
  const d = deps({ db: fakeDb({ 'cmsUpdates_drafts/gone': { title: 'Gone' } }) });
  let res = fakeRes();
  await createDeleteUpdateHandler(d)(adminReq({ id: 'gone' }), res);
  assert.equal(res.statusCode, 200);
  d.db.docs.delete('cmsUpdates_drafts/gone');
  res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'gone', update: validUpdate() }), res);
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.error.message, 'Update not found.');
  assert.equal(d.store.writes.length, 0);

  res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'gone', update: validUpdate(), restore: false }), res);
  assert.equal(res.statusCode, 404);
  assert.equal(d.store.writes.length, 0);
});

test('cmsSaveUpdate restores a deleted update when version history asks, and clears the tombstone', async () => {
  const d = deps({ db: fakeDb({ 'cmsUpdates_drafts/gone': { title: 'Gone' } }) });
  let res = fakeRes();
  await createDeleteUpdateHandler(d)(adminReq({ id: 'gone' }), res);
  assert.equal(res.statusCode, 200);
  d.db.docs.delete('cmsUpdates_drafts/gone');
  assert.equal(d.db.docs.has('cmsUpdates_deleted/gone'), true);
  res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'gone', update: validUpdate(), restore: true }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.id, 'gone');
  assert.equal(d.store.writes.length, 1);
  assert.equal(d.store.writes[0].docId, 'gone');
  assert.equal(d.db.docs.has('cmsUpdates_deleted/gone'), false);
});

test('cmsSaveUpdate refuses a restore that does not name an update, and a restore that is not a boolean', async () => {
  const d = deps();
  let res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ update: validUpdate(), restore: true }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /restore: requires an update id/);
  res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'u1', update: validUpdate(), restore: 'yes' }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /restore: must be a boolean/);
  assert.equal(d.store.writes.length, 0);
});

test('a save that already read the update does not write it back after a delete commits', async () => {
  const db = makeFakeDb({
    'config/bootstrap': BOOTSTRAP_DOC,
    'cmsUpdates_drafts/gone': {
      title: 'Gone',
      body: 'Gone.',
      publishAt: null,
      pinned: false,
      visible: true,
      status: 'dirty',
      basedOnRevision: null,
    },
  });
  const d = deps({ db, store: realStore, now: () => 1700000000000 });
  db.beforeCommit = async () => {
    const deleted = fakeRes();
    await createDeleteUpdateHandler(d)(adminReq({ id: 'gone' }), deleted);
    assert.equal(deleted.statusCode, 200);
  };
  const res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'gone', update: validUpdate() }), res);
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.error.message, 'Update not found.');
  assert.equal(db.read('cmsUpdates_drafts', 'gone'), undefined);
  assert.equal(db.read('cmsUpdates', 'gone'), undefined);
  assert.equal(typeof db.read('cmsUpdates_deleted', 'gone')?.deletedBy, 'string');
});

test('cmsSaveUpdate writes the DRAFT collection only', async () => {
  const d = deps();
  const res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'venue-change', update: validUpdate() }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { id: 'venue-change', status: 'dirty', savedAt: 1700000000000 });
  const write = d.store.writes[0];
  assert.equal(write.collection, 'cmsUpdates');
  assert.equal(write.docId, 'venue-change');
  // Omitted visible must reach the store as undefined so it preserves the
  // prior draft/live visibility instead of resetting a hidden update.
  assert.equal(write.visible, undefined);
  assert.deepEqual(write.actor, { uid: 'admin1', email: 'admin@example.org' });
  assert.deepEqual(Object.keys(write.fields).sort(), ['body', 'category', 'featured', 'pinned', 'publishAt', 'title']);
});

test('cmsSaveUpdate stores publishAt as a Date, not the raw string', async () => {
  const d = deps();
  await createSaveUpdateHandler(d)(
    adminReq({ id: 'u1', update: validUpdate({ publishAt: '2026-05-14T09:00:00Z' }) }),
    fakeRes(),
  );
  const stored = d.store.writes[0].fields.publishAt;
  assert.ok(stored instanceof Date);
  assert.equal(stored.toISOString(), '2026-05-14T09:00:00.000Z');
});

test('cmsSaveUpdate mints an id when none is given', async () => {
  const d = deps();
  const res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ update: validUpdate() }), res);
  assert.equal(res.statusCode, 200);
  assert.ok(typeof res.body.id === 'string' && res.body.id.length > 0);
  assert.equal(d.store.writes[0].docId, res.body.id);
});

test('cmsSaveUpdate rejects an invalid doc with 400 naming fields', async () => {
  const d = deps();
  const res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ update: { title: '', body: '', publishAt: null, pinned: false } }), res);
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.error.message.includes('title:'));
  assert.equal(d.store.writes.length, 0);
});

test('cmsSaveUpdate gates on admin (401 no token, 403 non-admin)', async () => {
  const d = deps();
  let res = fakeRes();
  await createSaveUpdateHandler(d)({ method: 'POST', headers: {}, body: { update: validUpdate() } }, res);
  assert.equal(res.statusCode, 401);
  res = fakeRes();
  await createSaveUpdateHandler(d)(
    { method: 'POST', headers: { authorization: `Bearer ${NON_ADMIN_TOKEN}` }, body: { update: validUpdate() } },
    res,
  );
  assert.equal(res.statusCode, 403);
  assert.equal(d.store.writes.length, 0);
});

test('cmsSaveUpdate rejects non-POST and non-boolean visible', async () => {
  let res = fakeRes();
  await createSaveUpdateHandler(deps())({ method: 'DELETE', headers: {} }, res);
  assert.equal(res.statusCode, 405);
  res = fakeRes();
  await createSaveUpdateHandler(deps())(adminReq({ update: validUpdate(), visible: 'yes' }), res);
  assert.equal(res.statusCode, 400);
});

test('cmsSaveUpdate passes an explicit visible boolean through unchanged', async () => {
  const d = deps();
  await createSaveUpdateHandler(d)(adminReq({ id: 'u-hidden', update: validUpdate(), visible: false }), fakeRes());
  assert.equal(d.store.writes[0].visible, false);
  const d2 = deps();
  await createSaveUpdateHandler(d2)(adminReq({ id: 'u-shown', update: validUpdate(), visible: true }), fakeRes());
  assert.equal(d2.store.writes[0].visible, true);
});

test('cmsSaveUpdate records an admin_logs entry via the store', async () => {
  const d = deps();
  await createSaveUpdateHandler(d)(adminReq({ id: 'u1', update: validUpdate() }), fakeRes());
  const entry = d.store.logs[0];
  assert.equal(entry.action, 'cmsSaveUpdate');
  assert.equal(entry.docPath, 'cmsUpdates_drafts/u1');
  assert.deepEqual(entry.actor, { uid: 'admin1', email: 'admin@example.org' });
});

// --------------------------------------------------------- cmsDeleteUpdate

for (const collection of ['cmsUpdates', 'cmsUpdates_drafts']) {
  test(`cmsSaveUpdate restore refuses a replacement in ${collection}`, async () => {
    const replacement = { ...validUpdate({ title: 'Replacement record' }), visible: true, revision: 2, status: 'dirty' };
    const db = makeFakeDb({
      'config/bootstrap': BOOTSTRAP_DOC,
      [`${collection}/u1`]: replacement,
      'cmsUpdates_deleted/u1': { deletedBy: 'admin1' },
    });
    const res = fakeRes();
    await createSaveUpdateHandler({ ...deps(), db, store: realStore })(adminReq({ id: 'u1', update: validUpdate({ title: 'Old published record' }), restore: true }), res);
    assert.equal(res.statusCode, 409);
    assert.deepEqual(db.read(collection, 'u1'), replacement);
    assert.deepEqual(db.read('cmsUpdates_deleted', 'u1'), { deletedBy: 'admin1' });
    assert.equal(db.writes.length, 0);
  });
}

test('a deleted published update restores as a draft, clears its tombstone, and saves again', async () => {
  const db = makeFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC });
  const d = { ...deps(), db, store: realStore };
  const saved = validUpdate({ title: 'Last published title' });
  let res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'undo-update', update: saved, visible: true }), res);
  assert.equal(res.statusCode, 200);
  await realStore.publishDocs({ db, collection: 'cmsUpdates', docIds: ['undo-update'], actor: { uid: 'admin1', email: 'admin@example.org' } });
  const published = db.read('cmsUpdates', 'undo-update');
  res = fakeRes();
  await createDeleteUpdateHandler(d)(adminReq({ id: 'undo-update' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.publishedRevision, published.revision);
  assert.ok(db.read('cmsUpdates_deleted', 'undo-update'));
  res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'undo-update', update: saved, visible: true, restore: true }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('cmsUpdates_deleted', 'undo-update'), undefined);
  assert.equal(db.read('cmsUpdates', 'undo-update'), undefined);
  assert.equal(db.read('cmsUpdates_drafts', 'undo-update').title, 'Last published title');
  assert.equal(db.read('cmsUpdates_drafts', 'undo-update').status, 'dirty');
  res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'undo-update', update: validUpdate({ title: 'Edited restored draft' }) }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('cmsUpdates_drafts', 'undo-update').title, 'Edited restored draft');
  assert.equal(db.read('cmsUpdates', 'undo-update'), undefined);
});

test('cmsDeleteUpdate deletes both revisions and logs', async () => {
  const db = fakeDb({ 'cmsUpdates/u1': { title: 't' }, 'cmsUpdates_drafts/u1': { title: 't' } });
  const d = deps({ db });
  const res = fakeRes();
  await createDeleteUpdateHandler(d)(adminReq({ id: 'u1' }), res);
  assert.equal(res.statusCode, 200);
  // deleteBoth now runs inside the caller's transaction, so the call carries
  // tx. The three fields the old assertion named are unchanged.
  const call = d.store.deletes[0];
  assert.equal(call.db, db);
  assert.equal(call.collection, 'cmsUpdates');
  assert.equal(call.docId, 'u1');
  assert.equal(typeof call.tx.set, 'function');
  assert.equal(db.docs.get('cmsUpdates_deleted/u1').deletedBy, 'admin1');
  assert.equal(d.store.logs[0].action, 'cmsDeleteUpdate');
  assert.equal(d.store.logs[0].docPath, 'cmsUpdates/u1');
});

test('cmsDeleteUpdate leaves no tombstone when the delete does not commit', async () => {
  const db = fakeDb({ 'cmsUpdates_drafts/u1': { title: 't' } });
  const d = deps({ db });
  d.store.deleteBoth = async () => { throw new Error('delete failed'); };
  const res = fakeRes();
  await createDeleteUpdateHandler(d)(adminReq({ id: 'u1' }), res);
  assert.equal(res.statusCode, 500);
  assert.equal(db.docs.has('cmsUpdates_deleted/u1'), false);
  assert.equal(db.docs.has('cmsUpdates_drafts/u1'), true);
});

test('cmsDeleteUpdate works when only a never-published draft exists', async () => {
  const db = fakeDb({ 'cmsUpdates_drafts/u2': { title: 't' } });
  const d = deps({ db });
  const res = fakeRes();
  await createDeleteUpdateHandler(d)(adminReq({ id: 'u2' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(d.store.deletes.length, 1);
});

test('cmsDeleteUpdate answers an update that is already gone with the same success, gates on admin', async () => {
  let res = fakeRes();
  const gone = deps();
  await createDeleteUpdateHandler(gone)(adminReq({ id: 'ghost' }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { id: 'ghost', deleted: true, publishedRevision: null });
  assert.equal(gone.db.docs.has('cmsUpdates_deleted/ghost'), false);
  assert.equal(gone.store.logs.length, 0);
  res = fakeRes();
  const d = deps({ db: fakeDb({ 'cmsUpdates/u1': {} }) });
  await createDeleteUpdateHandler(d)({ method: 'POST', headers: {}, body: { id: 'u1' } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(d.store.deletes.length, 0);
});

// Issue #1790: a repeat or a concurrent second delete gets the same success
// with no revision. Only the delete that removed the update writes the
// tombstone and the audit row.
test('cmsDeleteUpdate repeated or sent twice at once deletes once with one tombstone and audit row', async () => {
  const seed = {
    'config/bootstrap': BOOTSTRAP_DOC,
    'cmsUpdates/u1': { title: 't', revision: 3 },
    'cmsUpdates_drafts/u1': { title: 't' },
  };
  const db = makeFakeDb(seed);
  const handler = createDeleteUpdateHandler({ ...deps(), db, store: realStore });
  const first = fakeRes();
  await handler(adminReq({ id: 'u1' }), first);
  const tombstone = db.read('cmsUpdates_deleted', 'u1');
  const again = fakeRes();
  await handler(adminReq({ id: 'u1' }), again);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.publishedRevision, 3);
  assert.deepEqual(again.body, { id: 'u1', deleted: true, publishedRevision: null });
  assert.deepEqual(db.read('cmsUpdates_deleted', 'u1'), tombstone);
  assert.equal(db.ids('admin_logs').length, 1);

  const raced = makeFakeDb(seed);
  const racing = createDeleteUpdateHandler({ ...deps(), db: raced, store: realStore });
  const a = fakeRes();
  const b = fakeRes();
  await Promise.all([racing(adminReq({ id: 'u1' }), a), racing(adminReq({ id: 'u1' }), b)]);
  assert.deepEqual([a.statusCode, b.statusCode], [200, 200]);
  assert.deepEqual([a.body.publishedRevision, b.body.publishedRevision].sort(), [3, null]);
  assert.equal(raced.read('cmsUpdates', 'u1'), undefined);
  assert.equal(raced.ids('cmsUpdates_deleted').length, 1);
  assert.equal(raced.ids('admin_logs').length, 1);
});

test('cmsSaveUpdate preserves validated rich media and rejects unsafe blocks', async () => {
  const d = deps();
  const featuredImage = { url: 'https://example.com/scene.webp', alt: 'Workshop scene' };
  const content = [{ type: 'button', label: 'View schedule', href: '/schedule' }];
  const res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ update: validUpdate({ featuredImage, content }) }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(d.store.writes[0].fields.featuredImage, featuredImage);
  assert.deepEqual(d.store.writes[0].fields.content, content);
  const invalid = validateUpdateDoc(validUpdate({ content: [{ type: 'button', label: 'Open', href: 'javascript:alert(1)' }] }));
  assert.equal(invalid.ok, false);
  assert.equal(validateUpdateDoc(validUpdate({ content: [{ type: 'poll', question: 'Live votes', options: ['A', 'B'] }] })).ok, false);
});

test('rich updates survive draft, publish, and version history', async () => {
  const { makeFakeDb } = require('./firestoreFake.cjs');
  const store = require('./store.cjs');
  // The real fake, so publishDocs runs; requireAdmin reads config/bootstrap
  // live from it, so the admin the handler expects is seeded.
  const db = makeFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC });
  const actor = { uid: 'admin1', email: 'admin@example.org' };
  const featuredImage = { url: 'demo/summit-gathering.webp', alt: 'Summit scene' };
  const content = [{ type: 'columns', columns: [
    { heading: 'Before', body: '<p>Bring notes.</p>' },
    { heading: 'After', body: '<p>Share notes.</p>' },
  ] }];
  const d = { ...deps(), db, store };
  const res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'rich-post', update: validUpdate({ featuredImage, content }) }), res);
  assert.equal(res.statusCode, 200);
  await store.publishDocs({ db, collection: 'cmsUpdates', docIds: ['rich-post'], actor });
  assert.deepEqual(db.read('cmsUpdates', 'rich-post').featuredImage, featuredImage);
  assert.deepEqual(db.read('cmsUpdates', 'rich-post').content, content);
  const history = db.writes.find((write) => write.path.startsWith('cmsVersionHistory/'));
  assert.deepEqual(db.read('cmsVersionHistory', history.path.split('/')[1]).fields.content, content);
});

// ------------------------------------------------ the editor's path (#190)

test('a staff account saves and deletes an update; a signed-in non-admin is refused', async () => {
  const d = deps({ db: fakeDb({ 'cmsUpdates_drafts/staff-post': { title: 't' } }) });
  let res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'staff-post', update: validUpdate() }, STAFF_TOKEN), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(d.store.writes[0].actor, { uid: 'staff1', email: 'staff@example.org' });
  res = fakeRes();
  await createDeleteUpdateHandler(d)(adminReq({ id: 'staff-post' }, STAFF_TOKEN), res);
  assert.equal(res.statusCode, 200);
  assert.equal(d.store.deletes.length, 1);

  for (const create of [createSaveUpdateHandler, createDeleteUpdateHandler]) {
    res = fakeRes();
    await create(d)(adminReq({ id: 'staff-post', update: validUpdate() }, NON_ADMIN_TOKEN), res);
    assert.equal(res.statusCode, 403);
  }
  assert.equal(d.store.writes.length, 1);
  assert.equal(d.store.deletes.length, 1);
});

test('a future publishAt never gates publish: the saved draft goes live at once', async () => {
  // The editor's two calls, in order, on one database: cmsSaveUpdate, then
  // cmsPublish for that id. The date is a year ahead; publishAt is display
  // scheduling, and nothing in the publish path reads it.
  const { makeFakeDb } = require('./firestoreFake.cjs');
  const store = require('./store.cjs');
  const { createStampedPublishHandler } = require('./publishStampsFake.cjs');
  const db = makeFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC });
  const d = { ...deps(), db, store };
  const nextYear = new Date(1700000000000 + 365 * 24 * 60 * 60 * 1000).toISOString();

  let res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'next-year', update: validUpdate({ publishAt: nextYear }), visible: true }, STAFF_TOKEN), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('cmsUpdates', 'next-year'), undefined, 'a save writes the draft only');
  assert.equal(db.read('cmsUpdates_drafts', 'next-year').status, 'dirty');

  res = fakeRes();
  await createStampedPublishHandler(d)(adminReq({ collection: 'cmsUpdates', docIds: ['next-year'] }, STAFF_TOKEN), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.results.cmsUpdates.published, ['next-year']);
  const live = db.read('cmsUpdates', 'next-year');
  assert.equal(live.visible, true);
  assert.equal(live.title, 'Venue change');
  assert.equal(new Date(live.publishAt).toISOString(), nextYear);
});

// ------------------------------------------- category and featured (#191)

test('validateUpdateDoc accepts a category and a featured flag, each optional', () => {
  for (const extra of [
    { category: 'Travel' },
    { category: ' Travel and arrival notes ' },
    { category: null },
    {},
    { featured: true },
    { featured: false },
    { category: 'Travel', featured: true },
  ]) {
    assert.deepEqual(validateUpdateDoc(validUpdate(extra)), { ok: true, errors: [] }, JSON.stringify(extra));
  }
});

test('validateUpdateDoc refuses a malformed category or featured flag, naming the field', () => {
  for (const category of [7, '', '   ', 'x'.repeat(25), 'Two\nlines', 'Tab\there', true, ['Travel']]) {
    const { ok, errors } = validateUpdateDoc(validUpdate({ category }));
    assert.equal(ok, false, JSON.stringify(category));
    assert.deepEqual(errors, ['category: use 24 characters or fewer on one line, or clear it.'], JSON.stringify(category));
  }
  for (const featured of ['yes', 1, null]) {
    const { ok, errors } = validateUpdateDoc(validUpdate({ featured }));
    assert.equal(ok, false, JSON.stringify(featured));
    assert.deepEqual(errors, ['featured: must be a boolean']);
  }
});

test('cmsSaveUpdate stores the category trimmed and the featured flag, and states both when absent', async () => {
  const d = deps();
  await createSaveUpdateHandler(d)(adminReq({ id: 'u1', update: validUpdate({ category: '  Travel  ', featured: true }) }), fakeRes());
  assert.equal(d.store.writes[0].fields.category, 'Travel');
  assert.equal(d.store.writes[0].fields.featured, true);
  await createSaveUpdateHandler(d)(adminReq({ id: 'u2', update: validUpdate() }), fakeRes());
  assert.equal(d.store.writes[1].fields.category, null);
  assert.equal(d.store.writes[1].fields.featured, false);
  await createSaveUpdateHandler(d)(adminReq({ id: 'u3', update: validUpdate({ category: null, featured: false }) }), fakeRes());
  assert.equal(d.store.writes[2].fields.category, null);
  assert.equal(d.store.writes[2].fields.featured, false);
});

test('cmsSaveUpdate refuses a bad category with 400 naming the field and writes nothing', async () => {
  const d = deps();
  const res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'u1', update: validUpdate({ category: 'x'.repeat(25) }) }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'Invalid update: category: use 24 characters or fewer on one line, or clear it.');
  assert.equal(d.store.writes.length, 0);
});

test('a category and the featured flag survive a save and a publish, into the live doc and its history', async () => {
  const { makeFakeDb } = require('./firestoreFake.cjs');
  const store = require('./store.cjs');
  const { createStampedPublishHandler } = require('./publishStampsFake.cjs');
  const db = makeFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC });
  const d = { ...deps(), db, store };

  let res = fakeRes();
  await createSaveUpdateHandler(d)(
    adminReq({ id: 'tagged', update: validUpdate({ category: ' Travel ', featured: true }), visible: true }, STAFF_TOKEN),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('cmsUpdates_drafts', 'tagged').category, 'Travel');

  res = fakeRes();
  await createStampedPublishHandler(d)(adminReq({ collection: 'cmsUpdates', docIds: ['tagged'] }, STAFF_TOKEN), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.results.cmsUpdates.published, ['tagged']);
  const live = db.read('cmsUpdates', 'tagged');
  assert.equal(live.category, 'Travel');
  assert.equal(live.featured, true);
  const history = db.writes.find((write) => write.path.startsWith('cmsVersionHistory/'));
  const fields = db.read('cmsVersionHistory', history.path.split('/')[1]).fields;
  assert.equal(fields.category, 'Travel');
  assert.equal(fields.featured, true);
});

// --- stale saves: the editor sends the update as it opened it ---------------

function savedByOther(fields) {
  return deps({
    db: fakeDb({
      'cmsUpdates_drafts/u1': {
        ...validUpdate(), category: null, featured: false, ...fields,
        status: 'dirty', updatedBy: 'staff@example.org', updatedAt: new Date(1700000000000),
      },
    }),
  });
}

test('cmsSaveUpdate keeps another editor\'s change to a field this editor did not touch', async () => {
  const d = savedByOther({ title: 'Title from A' });
  const res = fakeRes();
  await createSaveUpdateHandler(d)(
    adminReq({ id: 'u1', update: validUpdate({ body: 'Body from B' }), expected: validUpdate() }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(d.store.writes[0].fields.title, 'Title from A');
  assert.equal(d.store.writes[0].fields.body, 'Body from B');
});

test('cmsSaveUpdate refuses a change to a field another editor changed, and writes nothing', async () => {
  const d = savedByOther({ title: 'Title from A' });
  const res = fakeRes();
  await createSaveUpdateHandler(d)(
    adminReq({ id: 'u1', update: validUpdate({ title: 'Title from B' }), expected: validUpdate() }),
    res,
  );
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'edit-conflict');
  assert.deepEqual(res.body.error.fields, ['title']);
  assert.equal(res.body.error.updatedBy, 'staff@example.org');
  assert.equal(d.store.writes.length, 0);
});

test('cmsSaveUpdate without the opened update writes as before', async () => {
  const d = savedByOther({ title: 'Title from A' });
  const res = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ id: 'u1', update: validUpdate({ title: 'Title from B' }) }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(d.store.writes[0].fields.title, 'Title from B');
  const noId = fakeRes();
  await createSaveUpdateHandler(d)(adminReq({ update: validUpdate(), expected: validUpdate() }), noId);
  assert.equal(noId.statusCode, 400);
});

test('cmsSaveUpdate keeps an image another editor added, and reads an absent featured as false', async () => {
  const image = { mediaId: 'm1', alt: 'Stage' };
  const d = savedByOther({ featuredImage: image, featured: undefined });
  const res = fakeRes();
  await createSaveUpdateHandler(d)(
    adminReq({ id: 'u1', update: validUpdate({ featured: true }), expected: validUpdate() }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(d.store.writes[0].fields.featuredImage, image);
  assert.equal(d.store.writes[0].fields.featured, true);
});

test('cmsSaveUpdate compares a stored ISO publishAt as a date', async () => {
  const d = savedByOther({ publishAt: '2026-05-14T09:00:00Z' });
  const res = fakeRes();
  await createSaveUpdateHandler(d)(
    adminReq({
      id: 'u1',
      update: validUpdate({ publishAt: '2026-05-15T09:00:00Z' }),
      expected: validUpdate({ publishAt: '2026-05-14T09:00:00.000Z' }),
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(d.store.writes[0].fields.publishAt.toISOString(), '2026-05-15T09:00:00.000Z');
});

test('cmsSaveUpdate restoring a deleted update from its snapshot writes the whole update, not only its empty fields', async () => {
  const d = deps({ db: fakeDb({ 'cmsUpdates_deleted/gone': { deletedAt: new Date(1690000000000) } }) });
  const res = fakeRes();
  await createSaveUpdateHandler(d)(
    adminReq({ id: 'gone', update: validUpdate(), expected: validUpdate(), restore: true }),
    res,
  );
  assert.equal(res.statusCode, 200);
  const { fields } = d.store.writes[0];
  assert.equal(fields.title, 'Venue change');
  assert.equal(fields.body, 'The Thursday sessions move to the annex.');
  assert.equal(fields.pinned, false);
});

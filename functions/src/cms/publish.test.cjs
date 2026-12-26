'use strict';

const { eventNews } = require('../events/eventEmail.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createCmsPublishHandler,
  createGetPublishQueueHandler,
} = require('./publish.cjs');
const { createStampedPublishHandler } = require('./publishStampsFake.cjs');
const { makeFakeDb: makeBareFakeDb } = require('./firestoreFake.cjs');
const { writeDraft } = require('./store.cjs');

// requireAdmin reads config/bootstrap LIVE from the db it is handed (issue
// #186 review: it fails closed on an absent document), so every fake this
// file builds carries the document the file's getConfig describes.
const BOOTSTRAP_DOC = { adminEmails: ['admin@example.org'] };
const makeFakeDb = (seed = {}) => makeBareFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC, ...seed });

const NOW = 1_750_000_000_000;
const now = () => NOW;
const REQUEST_ID = '12d4b840-52b0-4af5-8f88-d40836151a48';
const ADMIN = { uid: 'admin1', email: 'admin@example.org', email_verified: true };
const USER = { uid: 'user1', email: 'user@example.org', email_verified: true };

function fakeAuth() {
  return {
    async verifyIdToken(t) {
      if (t === 'admin-token') return ADMIN;
      if (t === 'user-token') return USER;
      throw new Error('auth/argument-error');
    },
  };
}

const getConfig = async () => ({ bootstrap: { adminEmails: ['admin@example.org'] } });

function req({ method = 'POST', token = 'admin-token', body = {} } = {}) {
  return { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body };
}

function fakeRes() {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    set(n, v) { res.headers[n] = v; return res; },
    status(c) { res.statusCode = c; return res; },
    json(p) { res.body = p; return res; },
  };
  return res;
}

function deps(db) {
  return { db, auth: fakeAuth(), getConfig, now, log: { warn() {}, error() {} } };
}

// --- gates --------------------------------------------------------------------

test('publish endpoints: 401 no token, 403 non-admin, 405 non-POST', async () => {
  const db = makeFakeDb();
  for (const create of [
    createCmsPublishHandler,
    createGetPublishQueueHandler,
  ]) {
    const handler = create(deps(db));
    let res = fakeRes();
    await handler(req({ token: null }), res);
    assert.equal(res.statusCode, 401);

    res = fakeRes();
    await handler(req({ token: 'user-token' }), res);
    assert.equal(res.statusCode, 403);

    res = fakeRes();
    await handler(req({ method: 'PUT' }), res);
    assert.equal(res.statusCode, 405);
  }
  assert.equal(db.writes.length, 0);
});

// --- cmsPublish -----------------------------------------------------------------

// Issue #1790: the browser sends each draft's `updatedAt` as the stamp of
// what the admin reviewed, a plain value with no hash.
test('publishing a draft requires the reviewed stamp when one is supplied', async () => {
  const reviewedAt = new Date('2026-12-01T10:00:00Z');
  const savedAt = new Date('2026-12-01T10:05:00Z');
  const changed = { text: 'Replacement heading', blockType: 'text', visible: true, status: 'dirty', updatedAt: savedAt };
  const db = makeFakeDb({ 'cmsContent_drafts/home__title': changed });
  const handler = createStampedPublishHandler({ ...deps(db), env: {} });
  async function publish(stamp) {
    const res = fakeRes();
    await handler(req({ body: {
      collection: 'cmsContent', docIds: ['home__title'],
      reviewedAt: { cmsContent: { home__title: stamp } },
    } }), res);
    return res;
  }
  const stale = await publish(reviewedAt.getTime());
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.body.error.code, 'stale-confirmation');
  assert.equal(db.writes.length, 0);
  const missing = await publish(undefined);
  assert.equal(missing.statusCode, 409);
  assert.equal((await publish(savedAt.getTime())).statusCode, 200);
  assert.equal(db.read('cmsContent', 'home__title').text, 'Replacement heading');
});

// Issue #1790: a second press, a second tab, or two presses at once publish
// the draft once. The repeat finds it live and writes nothing.
test('publishing the same draft again, or twice at once, publishes it once', async () => {
  const savedAt = new Date('2026-12-01T10:05:00Z');
  const draft = { text: 'Heading', blockType: 'text', visible: true, status: 'dirty', updatedAt: savedAt };
  const body = { collection: 'cmsContent', docIds: ['home__title'], reviewedAt: { cmsContent: { home__title: savedAt.getTime() } } };
  const history = (db) => db.ids('cmsVersionHistory').length;

  const db = makeFakeDb({ 'cmsContent_drafts/home__title': draft });
  const handler = createStampedPublishHandler({ ...deps(db), env: {} });
  const first = fakeRes();
  await handler(req({ body }), first);
  const again = fakeRes();
  await handler(req({ body }), again);
  assert.deepEqual([first.statusCode, again.statusCode], [200, 200]);
  assert.deepEqual(again.body.results.cmsContent.published, ['home__title']);
  assert.equal(db.read('cmsContent', 'home__title').revision, 1);
  assert.equal(history(db), 1);

  const raced = makeFakeDb({ 'cmsContent_drafts/home__title': draft });
  const racing = createStampedPublishHandler({ ...deps(raced), env: {} });
  const a = fakeRes();
  const b = fakeRes();
  await Promise.all([racing(req({ body }), a), racing(req({ body }), b)]);
  assert.deepEqual([a.statusCode, b.statusCode], [200, 200]);
  assert.deepEqual(a.body.results.cmsContent.published, ['home__title']);
  assert.deepEqual(b.body.results.cmsContent.published, ['home__title']);
  assert.equal(raced.read('cmsContent', 'home__title').revision, 1);
  assert.equal(history(raced), 1);
});

test('menu order changes only positions, even if a page editor saves with an older order', async () => {
  const livePage = { label: 'Public page', order: 0, visible: true, revision: 4 };
  const liveLink = { label: 'Link', order: 1, visible: true, url: 'https://example.org' };
  const draftPage = { label: 'Unpublished label', order: 0, visible: false, status: 'dirty', basedOnRevision: 4 };
  const draftOnly = { label: 'Future page', order: 2, visible: true, status: 'dirty' };
  const db = makeFakeDb({
    'cmsPages/page': livePage, 'cmsPages/link': liveLink,
    'cmsPages_drafts/page': draftPage, 'cmsPages_drafts/future': draftOnly,
    'config/event': { comingSoon: true },
  });
  const handler = createStampedPublishHandler({ ...deps(db), env: {} });
  const res = fakeRes();
  const body = { menuOrder: ['link', 'future', 'page'], requestId: REQUEST_ID };
  await handler(req({ body }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.read('cmsPages', 'page'), { ...livePage, order: 2 });
  assert.deepEqual(db.read('cmsPages', 'link'), { ...liveLink, order: 0 });
  // A moved draft carries a new stamp, so a publish bound to the old one stops (#1790).
  const moved = { updatedAt: new Date(NOW), updatedBy: ADMIN.email };
  assert.deepEqual(db.read('cmsPages_drafts', 'page'), { ...draftPage, order: 2, ...moved });
  assert.deepEqual(db.read('cmsPages_drafts', 'future'), { ...draftOnly, order: 1, ...moved });
  assert.equal(db.read('cmsPages', 'future'), undefined);
  assert.equal(db.read('cmsPages_drafts', 'link'), undefined);
  assert.equal(db.read('config', 'event').comingSoon, true);
  assert.equal(db.read('cmsPublishQueue', REQUEST_ID).menuOrder, true);
  assert.equal(db.ids('cmsVersionHistory').length, 0);

  const writes = db.writes.length;
  const duplicate = fakeRes();
  await handler(req({ body }), duplicate);
  assert.equal(duplicate.statusCode, 409);
  assert.equal(db.writes.length, writes);

  await writeDraft({ db, collection: 'cmsPages', docId: 'page', fields: { label: 'Newer edit', order: 0 }, actor: ADMIN, now });
  assert.equal(db.read('cmsPages_drafts', 'page').order, 2);
  assert.equal(db.read('cmsPages_drafts', 'page').label, 'Newer edit');
});

// Issue #1790: a menu order that is already in place is the same success
// with nothing written, and a reorder made in another tab is not
// overwritten unseen. The browser sends the positions it showed.
test('menu order already in place writes nothing; a changed order is refused when the shown one is sent', async () => {
  const seed = {
    'cmsPages/a': { order: 0, revision: 1 }, 'cmsPages/b': { order: 1, revision: 1 },
    'cmsPages_drafts/a': { order: 0, status: 'clean', basedOnRevision: 1 },
  };
  const shown = { live: { a: 0, b: 1 }, drafts: { a: 0 } };
  const db = makeFakeDb(seed);
  const handler = createStampedPublishHandler({ ...deps(db), env: {} });
  const same = fakeRes();
  await handler(req({ body: { menuOrder: ['a', 'b'], requestId: REQUEST_ID, reviewedOrder: shown } }), same);
  assert.equal(same.statusCode, 200);
  assert.deepEqual(same.body, { queueId: null, status: 'done', results: {} });
  assert.equal(db.writes.length, 0);

  const stale = fakeRes();
  await handler(req({ body: { menuOrder: ['b', 'a'], requestId: REQUEST_ID, reviewedOrder: { ...shown, live: { a: 1, b: 0 } } } }), stale);
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.body.error.code, 'stale-confirmation');
  assert.equal(db.writes.length, 0);

  const moved = fakeRes();
  await handler(req({ body: { menuOrder: ['b', 'a'], requestId: REQUEST_ID, reviewedOrder: shown } }), moved);
  assert.equal(moved.statusCode, 200);
  assert.equal(db.read('cmsPages', 'a').order, 1);
});

test('menu order refuses an incomplete list before changing any page', async () => {
  const db = makeFakeDb({ 'cmsPages/first': { order: 0 }, 'cmsPages_drafts/new-page': { order: 1 } });
  const res = fakeRes();
  await createStampedPublishHandler({ ...deps(db), env: {} })(
    req({ body: { menuOrder: ['first'], requestId: REQUEST_ID } }), res,
  );
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'menu-list-changed');
  assert.equal(db.writes.length, 0);
});

test('menu order logs changes to draft-only pages without starting a public publish', async () => {
  const db = makeFakeDb({ 'cmsPages_drafts/first': { order: 0 }, 'cmsPages_drafts/second': { order: 1 } });
  const res = fakeRes();
  await createStampedPublishHandler({ ...deps(db), env: {} })(
    req({ body: { menuOrder: ['second', 'first'], requestId: REQUEST_ID } }), res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('cmsPages_drafts', 'second').order, 0);
  assert.equal(db.ids('cmsPages').length, 0);
  assert.equal(db.ids('cmsPublishQueue').length, 0);
  assert.equal(db.read('admin_logs', db.ids('admin_logs')[0]).docPath, 'cmsPages_drafts');
});

test('cmsPublish { collection, docIds } publishes, marks the queue row done, and logs', async () => {
  const db = makeFakeDb({
    'cmsContent_drafts/hero__title': { value: 'v1', visible: true, status: 'dirty', basedOnRevision: null },
  });
  const res = fakeRes();
  await createStampedPublishHandler(deps(db))(
    req({ body: { collection: 'cmsContent', docIds: ['hero__title'] } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, 'done');
  assert.deepEqual(res.body.results.cmsContent.published, ['hero__title']);

  const row = db.read('cmsPublishQueue', res.body.queueId);
  assert.equal(row.status, 'done');
  assert.equal(row.requestedBy, ADMIN.email);
  assert.deepEqual(row.request, { cmsContent: ['hero__title'] });
  assert.equal(row.plannedChunks, 1);
  assert.deepEqual(row.progress.cmsContent.published, ['hero__title']);
  assert.equal(row.finishedAt instanceof Date, true);

  assert.equal(db.read('cmsContent', 'hero__title').revision, 1);
  assert.equal(db.read('cmsContent_drafts', 'hero__title').status, 'clean');
  assert.equal(db.ids('admin_logs').length, 1);
});

test('cmsPublish accepts a new request ID and refuses to overwrite its row', async () => {
  const db = makeFakeDb({
    'cmsContent_drafts/first': { value: 'one', status: 'dirty' },
    'cmsContent_drafts/second': { value: 'two', status: 'dirty' },
  });
  const handler = createStampedPublishHandler({ ...deps(db), env: {} });
  const body = { collection: 'cmsContent', requestId: REQUEST_ID };
  const first = fakeRes();
  await handler(req({ body: { ...body, docIds: ['first'], requestedBy: USER.email } }), first);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.queueId, REQUEST_ID);
  const row = db.read('cmsPublishQueue', REQUEST_ID);
  assert.equal(row.requestedBy, ADMIN.email);
  assert.deepEqual(row.request, { cmsContent: ['first'] });

  const writes = db.writes.length;
  const duplicate = fakeRes();
  await handler(req({ body: { ...body, docIds: ['second'] } }), duplicate);
  assert.equal(duplicate.statusCode, 409);
  assert.equal(duplicate.body.error.code, 'request-id-in-use');
  assert.equal(duplicate.body.queueId, undefined);
  assert.equal(db.writes.length, writes);
  assert.deepEqual(db.read('cmsPublishQueue', REQUEST_ID), row);
  assert.equal(db.read('cmsContent', 'second'), undefined);
});

test('cmsPublish validates new request IDs and keeps them separate from resume', async () => {
  const db = makeFakeDb();
  const handler = createStampedPublishHandler(deps(db));
  for (const body of [
    { requestId: null },
    { requestId: 'queue/other' },
    { requestId: REQUEST_ID.toUpperCase() },
    { requestId: `${REQUEST_ID}\n` },
    { requestId: REQUEST_ID, queueId: 'existing' },
  ]) {
    const res = fakeRes();
    await handler(req({ body: { collection: 'cmsContent', docIds: ['first'], ...body } }), res);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
  assert.equal(db.writes.length, 0);
});

test('cmsPublish { all: true } publishes every dirty draft across collections, skipping clean ones', async () => {
  const db = makeFakeDb({
    'cmsContent_drafts/a': { value: '1', visible: true, status: 'dirty' },
    'cmsContent_drafts/b': { value: '2', visible: true, status: 'clean', basedOnRevision: 1 },
    'cmsPages_drafts/home': { label: 'Home', visible: true, status: 'dirty' },
  });
  const res = fakeRes();
  await createStampedPublishHandler(deps(db))(req({ body: { all: true } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.results.cmsContent.published, ['a']);
  assert.deepEqual(res.body.results.cmsPages.published, ['home']);
  assert.equal(db.read('cmsPublishQueue', res.body.queueId).plannedChunks, 2);
  assert.equal(db.read('cmsContent', 'a').revision, 1);
  assert.equal(db.read('cmsContent', 'b'), undefined); // clean draft not published
  assert.equal(db.read('cmsPages', 'home').revision, 1);
});

test('cmsPublish { all: true } with nothing dirty is a no-op: no queue row', async () => {
  const db = makeFakeDb({ 'cmsContent_drafts/a': { value: '1', visible: true, status: 'clean' } });
  const res = fakeRes();
  await createStampedPublishHandler(deps(db))(req({ body: { all: true } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { queueId: null, status: 'done', results: {} });
  assert.equal(db.ids('cmsPublishQueue').length, 0);
});

test('cmsPublish → 400 on unknown collection or bad docIds', async () => {
  const db = makeFakeDb();
  const handler = createStampedPublishHandler(deps(db));
  for (const body of [
    {},
    { collection: 'admin_logs', docIds: ['x'] },
    { collection: 'cmsContent', docIds: [] },
    { collection: 'cmsContent', docIds: ['ok', 42] },
    { collection: 'cmsContent', docIds: ['a/b'] },
  ]) {
    const res = fakeRes();
    await handler(req({ body }), res);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
  assert.equal(db.writes.length, 0);
});

test('cmsPublish failure mid-way → 500 with queueId, row failed; resume with { queueId } completes', async () => {
  // 134 dirty drafts → two chunks; the second batch commit fails.
  const seed = {};
  const ids = [];
  for (let i = 0; i < 134; i += 1) {
    const id = `s-${String(i).padStart(3, '0')}`;
    ids.push(id);
    seed[`cmsSchedule_drafts/${id}`] = { title: `S${i}`, visible: true, status: 'dirty' };
  }
  const db = makeFakeDb(seed);
  db.failAtCommit = 2;

  let res = fakeRes();
  await createStampedPublishHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docIds: ids } }),
    res,
  );
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.error.code, 'publish-failed');
  const queueId = res.body.queueId;
  assert.equal(typeof queueId, 'string');

  let row = db.read('cmsPublishQueue', queueId);
  assert.equal(row.status, 'failed');
  assert.equal(row.progress.cmsSchedule.published.length, 132);
  assert.equal(db.ids('cmsSchedule').length, 132);

  // Resume: only the remainder publishes, revisions never double-bump.
  res = fakeRes();
  await createStampedPublishHandler(deps(db))(req({ body: { queueId } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.queueId, queueId);
  assert.equal(res.body.results.cmsSchedule.published.length, 134);

  row = db.read('cmsPublishQueue', queueId);
  assert.equal(row.status, 'done');
  assert.equal(db.ids('cmsSchedule').length, 134);
  assert.equal(db.ids('cmsVersionHistory').length, 134);
  for (const id of ids) assert.equal(db.read('cmsSchedule', id).revision, 1);

  // Resuming an already-done row is a cheap no-op answer.
  res = fakeRes();
  await createStampedPublishHandler(deps(db))(req({ body: { queueId } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, 'done');
  assert.equal(db.ids('cmsVersionHistory').length, 134); // nothing re-published
});

test('the correlated row advances with committed chunks and keeps skips distinct through resume', async () => {
  const ids = Array.from({ length: 134 }, (_, index) => `block-${index}`);
  const [missingId, editedId] = ids;
  const db = makeFakeDb(Object.fromEntries(ids.slice(1).map((id) => [
    `cmsContent_drafts/${id}`, { value: id, status: 'dirty' },
  ])));
  db.failAtCommit = 3;
  const saveDraft = (docId, value) => writeDraft({
    db, collection: 'cmsContent', docId, fields: { value }, visible: true,
    actor: { uid: 'editor', email: 'editor@example.org' }, now,
  });
  const skipped = [{ docId: missingId, reason: 'no-draft' }, { docId: editedId, reason: 'conflict' }];
  const snapshots = [];
  const originalBatch = db.batch.bind(db);
  let edited = false;
  db.batch = () => {
    const batch = originalBatch();
    const commit = batch.commit.bind(batch);
    batch.commit = async () => {
      if (!edited) {
        edited = true;
        await saveDraft(editedId, 'newer draft');
      }
      const before = db.read('cmsPublishQueue', REQUEST_ID);
      await commit();
      const after = db.read('cmsPublishQueue', REQUEST_ID);
      snapshots.push({ before, after, live: db.ids('cmsContent') });
    };
    return batch;
  };
  const handler = createStampedPublishHandler({ ...deps(db), env: {} });
  const failed = fakeRes();
  await handler(req({ body: { collection: 'cmsContent', docIds: ids, requestId: REQUEST_ID } }), failed);

  assert.equal(failed.statusCode, 500);
  assert.equal(failed.body.queueId, REQUEST_ID);
  assert.equal(snapshots.length, 1);
  const [first] = snapshots;
  assert.deepEqual(first.before.request, { cmsContent: ids });
  assert.equal(first.before.plannedChunks, 2);
  assert.deepEqual(first.before.progress, {});
  assert.equal(first.after.status, 'running');
  assert.deepEqual(first.after.progress.cmsContent, {
    published: ids.slice(2, 132), skipped, chunksCommitted: 1,
  });
  assert.deepEqual(first.live, ids.slice(2, 132));
  assert.equal(db.read('cmsPublishQueue', REQUEST_ID).status, 'failed');
  assert.deepEqual(db.read('cmsPublishQueue', REQUEST_ID).progress, first.after.progress);

  await saveDraft(missingId, 'new draft');
  const resumed = fakeRes();
  await handler(req({ body: { queueId: REQUEST_ID } }), resumed);
  assert.equal(resumed.statusCode, 200);
  assert.equal(resumed.body.queueId, REQUEST_ID);
  assert.equal(snapshots.length, 2);
  assert.deepEqual(snapshots[1].before.progress, first.after.progress);
  const final = db.read('cmsPublishQueue', REQUEST_ID);
  assert.equal(final.status, 'done');
  assert.deepEqual(final.request, { cmsContent: ids });
  assert.deepEqual(final.progress.cmsContent, { published: ids.slice(2), skipped, chunksCommitted: 2 });
  assert.deepEqual(resumed.body.results, final.progress);
  assert.deepEqual(db.ids('cmsContent'), ids.slice(2));
  assert.equal(db.ids('cmsVersionHistory').length, 132);
  assert.equal(db.read('cmsContent_drafts', editedId).value, 'newer draft');
  assert.equal(db.read('cmsContent_drafts', editedId).status, 'dirty');
  assert.equal(db.read('cmsContent_drafts', missingId).value, 'new draft');
  assert.equal(db.read('cmsContent_drafts', missingId).status, 'dirty');
});

test('cmsPublish resume of an unknown queueId → 404', async () => {
  const res = fakeRes();
  await createStampedPublishHandler(deps(makeFakeDb()))(req({ body: { queueId: 'nope' } }), res);
  assert.equal(res.statusCode, 404);
});

// --- cmsGetPublishQueue -----------------------------------------------------------

test('cmsGetPublishQueue returns one row by id, 404 when missing', async () => {
  const db = makeFakeDb({
    'cmsPublishQueue/q1': { status: 'done', requestedAt: new Date(1000), requestedBy: 'a@example.org' },
  });
  let res = fakeRes();
  await createGetPublishQueueHandler(deps(db))(req({ body: { queueId: 'q1' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.rows[0].id, 'q1');
  assert.equal(res.body.rows[0].status, 'done');

  res = fakeRes();
  await createGetPublishQueueHandler(deps(db))(req({ body: { queueId: 'missing' } }), res);
  assert.equal(res.statusCode, 404);
});

test('cmsGetPublishQueue lists rows newest-first with a limit', async () => {
  const db = makeFakeDb({
    'cmsPublishQueue/q1': { status: 'done', requestedAt: new Date(1000) },
    'cmsPublishQueue/q2': { status: 'failed', requestedAt: new Date(3000) },
    'cmsPublishQueue/q3': { status: 'running', requestedAt: new Date(2000) },
  });
  const res = fakeRes();
  await createGetPublishQueueHandler(deps(db))(req({ body: { limit: 2 } }), res);
  assert.deepEqual(res.body.rows.map((r) => r.id), ['q2', 'q3']);
});

test('cmsPublish resume of a still-running row → 409, no writes', async () => {
  const db = makeFakeDb({
    'cmsPublishQueue/q1': { status: 'running', request: { cmsContent: ['a'] }, progress: {} },
    'cmsContent_drafts/a': { value: '1', visible: true, status: 'dirty' },
  });
  const res = fakeRes();
  await createStampedPublishHandler(deps(db))(req({ body: { queueId: 'q1' } }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'already-running');
  assert.equal(db.writes.length, 0); // no revision bump, no history row
});

test('cmsPublish: two resumes of one failed row at once publish it only once', async () => {
  const db = makeFakeDb({
    'cmsPublishQueue/q1': {
      status: 'failed', request: { cmsContent: ['a'] }, progress: {}, reviewedAt: { cmsContent: { a: null } },
    },
    'cmsContent_drafts/a': { value: '1', visible: true, status: 'dirty' },
  });
  const first = fakeRes();
  const second = fakeRes();
  await Promise.all([
    createStampedPublishHandler(deps(db))(req({ body: { queueId: 'q1' } }), first),
    createStampedPublishHandler(deps(db))(req({ body: { queueId: 'q1' } }), second),
  ]);
  assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 409]);
  const refused = first.statusCode === 409 ? first : second;
  assert.equal(refused.body.error.code, 'already-running');
  assert.equal(db.ids('cmsVersionHistory').length, 1, 'one history row, not two');
  assert.equal(db.read('cmsContent', 'a').revision, 1, 'no double bump');
  assert.equal(db.read('cmsPublishQueue', 'q1').status, 'done');
  assert.equal(db.read('cmsPublishQueue', 'q1').plannedChunks, 1);
});

// --- site-publisher hook (ADR 0001, decision 4; issue #36) -------------------------

const PUBLISHER_ENV = {
  EVENT_SITE_PUBLISHER_JOB: 'site-publisher',
  EVENT_FIREBASE_PROJECT_ID: 'demo-project',
  EVENT_FIREBASE_REGION: 'us-central1',
};

function dirtyDb() {
  return makeFakeDb({
    'cmsContent_drafts/hero__title': { value: 'v1', visible: true, status: 'dirty' },
  });
}

const publishOne = { collection: 'cmsContent', docIds: ['hero__title'] };

test('cmsPublish skips the publisher when none is configured, and publishes anyway', async () => {
  const db = dirtyDb();
  const res = fakeRes();
  await createStampedPublishHandler({ ...deps(db), env: {} })(req({ body: publishOne }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.publisher, { status: 'skipped', reason: 'no-job-configured' });
  assert.equal(db.read('cmsPublishQueue', res.body.queueId).publisher, undefined);
  assert.equal(db.read('cmsContent', 'hero__title').revision, 1);
});

test('cmsPublish invokes the publisher after the revision copy commits', async () => {
  const db = dirtyDb();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('http://metadata')) {
      return { ok: true, status: 200, async json() { return { access_token: 't' }; } };
    }
    return { ok: true, status: 200, async json() { return { metadata: { name: 'exec-1' } }; } };
  };
  const res = fakeRes();
  await createStampedPublishHandler({ ...deps(db), env: PUBLISHER_ENV, fetchImpl })(
    req({ body: publishOne }), res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.publisher.status, 'invoked');
  assert.ok(calls.some((u) => u.endsWith('/jobs/site-publisher:run')));

  const row = db.read('cmsPublishQueue', res.body.queueId);
  assert.equal(row.status, 'done');
  assert.equal(row.publisher.invoke.status, 'invoked');
});

test('a publisher invoke failure never fails the publish response', async () => {
  const db = dirtyDb();
  const events = [];
  const fetchImpl = async (url) => (
    url.startsWith('http://metadata')
      ? { ok: true, status: 200, async json() { return { access_token: 't' }; } }
      : { ok: false, status: 403, async text() { return 'missing run.invoker'; } }
  );
  const res = fakeRes();
  await createStampedPublishHandler({
    ...deps(db),
    env: PUBLISHER_ENV,
    fetchImpl,
    notifyOperator: async (event) => { events.push(event); },
  })(req({ body: publishOne }), res);

  assert.equal(res.statusCode, 200, 'the publish committed; the snapshot refresh is best-effort');
  assert.equal(res.body.status, 'done');
  assert.equal(res.body.publisher.status, 'failed');
  assert.equal(db.read('cmsContent', 'hero__title').revision, 1);
  assert.equal(db.read('cmsPublishQueue', res.body.queueId).status, 'done');
  assert.equal(events.length, 1);
  assert.match(events[0].title, /Site publisher/);
});

test('a publish with nothing dirty creates no row and never invokes the publisher', async () => {
  const db = makeFakeDb();
  let invoked = false;
  const handler = createStampedPublishHandler({
    ...deps(db),
    env: PUBLISHER_ENV,
    fetchImpl: async () => { invoked = true; throw new Error('must not be called'); },
  });
  for (const body of [{ all: true }, { all: true, requestId: REQUEST_ID }]) {
    const res = fakeRes();
    await handler(req({ body }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.queueId, null);
  }
  assert.deepEqual(db.ids('cmsPublishQueue'), []);
  assert.equal(invoked, false);
});

test('publishing never opens a coming-soon site', async () => {
  const db = dirtyDb();
  await db.collection('config').doc('launch').set({ comingSoon: true });
  for (const body of [publishOne, { all: true }]) {
    const res = fakeRes();
    await createStampedPublishHandler(deps(db))(req({ body }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(db.read('config', 'launch').comingSoon, true);
  }
});

test('a failed publish never invokes the publisher — there is no new snapshot to build', async () => {
  const db = dirtyDb();
  db.failAtCommit = 1;
  let invoked = false;
  const res = fakeRes();
  await createStampedPublishHandler({
    ...deps(db),
    env: PUBLISHER_ENV,
    fetchImpl: async () => { invoked = true; throw new Error('must not be called'); },
  })(req({ body: publishOne }), res);
  assert.equal(res.statusCode, 500);
  assert.equal(invoked, false);
});

test('publish endpoints: 400 on a queueId the real SDK would throw on', async () => {
  const db = makeFakeDb();
  for (const [create, extra] of [
    [createCmsPublishHandler, {}],
    [createGetPublishQueueHandler, {}],
  ]) {
    for (const queueId of ['', 'a/b', 'a/b/c', '.', 42]) {
      const res = fakeRes();
      await create(deps(db))(req({ body: { queueId, ...extra } }), res);
      assert.equal(res.statusCode, 400, `${create.name} queueId=${JSON.stringify(queueId)}`);
    }
  }
  assert.equal(db.writes.length, 0);
});

// --- a child session never goes live ahead of its parent (brief §4.6) --------

/** A parent draft and a child draft of it, neither published yet. */
function parentAndChildDb(extra = {}) {
  return makeFakeDb({
    'cmsSchedule_drafts/session-parent': {
      title: 'Workshop', dayId: 'day-2', visible: true, status: 'dirty',
    },
    'cmsSchedule_drafts/session-clinic': {
      title: 'Clinic', dayId: 'day-2', parentId: 'session-parent', visible: true, status: 'dirty',
    },
    ...extra,
  });
}

// Issue #1790: a session saved after the stamps were checked, but before
// its chunk is read, stops the chunk. Skipping it would publish its child
// with no live parent.
test('a session saved during the publish stops its chunk, so no child goes live without it', async () => {
  const db = parentAndChildDb();
  const handler = createCmsPublishHandler({ ...deps(db), env: {} });
  const body = {
    collection: 'cmsSchedule', docIds: ['session-parent', 'session-clinic'], requestId: REQUEST_ID,
    reviewedAt: { cmsSchedule: { 'session-parent': null, 'session-clinic': null } },
  };
  // The queue row is created after the checks and before the chunk is read.
  let saved = false;
  const collection = db.collection;
  db.collection = (name) => {
    const col = collection.call(db, name);
    if (name !== 'cmsPublishQueue') return col;
    return { ...col, doc: (id) => {
      const ref = col.doc(id);
      return { ...ref, create: async (data) => {
        const result = await ref.create(data);
        if (!saved) {
          saved = true;
          await writeDraft({
            db, collection: 'cmsSchedule', docId: 'session-parent', fields: { title: 'Workshop, renamed', dayId: 'day-2' },
            visible: true, actor: { uid: 'editor', email: 'editor@example.org' }, now,
          });
        }
        return result;
      } };
    } };
  };
  try {
    const res = fakeRes();
    await handler(req({ body }), res);
    assert.equal(saved, true);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.error.code, 'stale-confirmation');
    assert.equal(res.body.queueId, REQUEST_ID);
    assert.deepEqual(db.ids('cmsSchedule'), []);
    assert.equal(db.read('cmsPublishQueue', REQUEST_ID).status, 'failed');
  } finally {
    db.collection = collection;
  }
});

test('publishing a child whose parent is unpublished is refused, naming the field (issue 2622)', async () => {
  const db = parentAndChildDb();
  const res = fakeRes();
  await createStampedPublishHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docIds: ['session-clinic'] } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message,
    'parentId: this session is part of “Workshop”, which is not published. Publish “Workshop” first, or publish both together.');
  // Refused before any work: nothing live, and no queue row to resume.
  assert.deepEqual(db.ids('cmsSchedule'), []);
  assert.deepEqual(db.ids('cmsPublishQueue'), []);
});

test('a session titled like a field does not mark that field in a publish of several (issue 2665)', async () => {
  const db = makeFakeDb({
    'cmsSchedule_drafts/a': { title: 'track', dayId: 'day-2', parentId: 'gone', status: 'dirty' },
    'cmsSchedule_drafts/b': { title: 'Clinic', dayId: 'day-2', parentId: 'gone', status: 'dirty' },
  });
  const res = fakeRes();
  await createStampedPublishHandler(deps(db))(req({ body: { collection: 'cmsSchedule', docIds: ['a', 'b'] } }), res);
  assert.equal(res.statusCode, 400);
  // adminApi.js reads a bare word and a colon as a field key.
  for (const reason of res.body.error.message.split('; ')) assert.match(reason, /^“(track|Clinic)”: the session that/);
});

test('publishing the pair together is accepted — that is the other way to satisfy it', async () => {
  const db = parentAndChildDb();
  const res = fakeRes();
  await createStampedPublishHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docIds: ['session-clinic', 'session-parent'] } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.ids('cmsSchedule').sort(), ['session-clinic', 'session-parent']);
});

test('a parent already live satisfies it, and { all: true } does by construction', async () => {
  const live = parentAndChildDb({
    'cmsSchedule/session-parent': { title: 'Workshop', dayId: 'day-2', visible: true, revision: 1 },
  });
  const res = fakeRes();
  await createStampedPublishHandler(deps(live))(
    req({ body: { collection: 'cmsSchedule', docIds: ['session-clinic'] } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(live.read('cmsSchedule', 'session-clinic').revision, 1);

  const all = parentAndChildDb();
  const allRes = fakeRes();
  await createStampedPublishHandler(deps(all))(req({ body: { all: true } }), allRes);
  assert.equal(allRes.statusCode, 200);
  assert.deepEqual(all.ids('cmsSchedule').sort(), ['session-clinic', 'session-parent']);
});

test('a docId with no draft publishes nothing, so it needs no parent', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-clinic': { title: 'Clinic', parentId: 'ghost', visible: true, revision: 1 },
  });
  const res = fakeRes();
  await createStampedPublishHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docIds: ['session-clinic'] } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.results.cmsSchedule.skipped, [{ docId: 'session-clinic', reason: 'no-draft' }]);
});

// Issue #1790: a resume publishes only the drafts the admin reviewed when
// the publish started; the row keeps their stamps. A draft saved since is
// skipped as a conflict and stays dirty, as an edit during a publish does.
test('a resume skips a draft edited since the stamps on the row, and publishes the reviewed ones', async () => {
  const savedAt = new Date('2026-12-01T10:05:00Z');
  const db = makeFakeDb({
    'cmsContent_drafts/a': { text: 'Edited later', blockType: 'text', visible: true, status: 'dirty', updatedAt: new Date('2026-12-01T11:00:00Z') },
    'cmsContent_drafts/b': { text: 'Reviewed', blockType: 'text', visible: true, status: 'dirty', updatedAt: savedAt },
    'cmsPublishQueue/q1': {
      status: 'failed', request: { cmsContent: ['a', 'b'] }, progress: {},
      reviewedAt: { cmsContent: { a: savedAt.getTime(), b: savedAt.getTime() } },
    },
  });
  const res = fakeRes();
  await createCmsPublishHandler({ ...deps(db), env: {} })(req({ body: { queueId: 'q1' } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.results.cmsContent.published, ['b']);
  assert.deepEqual(res.body.results.cmsContent.skipped, [{ docId: 'a', reason: 'conflict' }]);
  assert.equal(db.read('cmsContent', 'a'), undefined);
  assert.equal(db.read('cmsContent_drafts', 'a').status, 'dirty');
  assert.equal(db.read('cmsContent', 'b').text, 'Reviewed');
});

test('a resume refuses a row from before the stamps, with or without content hashes', async () => {
  const db = makeFakeDb({
    'cmsContent_drafts/a': { text: 'Edited', blockType: 'text', visible: true, status: 'dirty' },
    'cmsPublishQueue/q1': {
      status: 'failed', request: { cmsContent: ['a'] }, progress: {},
      expectedVersions: { cmsContent: { a: 'a'.repeat(64) } },
    },
  });
  const res = fakeRes();
  await createStampedPublishHandler({ ...deps(db), env: {} })(req({ body: { queueId: 'q1' } }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'resume-unavailable');
  assert.equal(db.read('cmsPublishQueue', 'q1').status, 'failed');
  assert.equal(db.read('cmsContent', 'a'), undefined);

  await db.collection('cmsPublishQueue').doc('q2').set({ status: 'failed', request: { cmsContent: ['a'] }, progress: {} });
  const bare = fakeRes();
  await createStampedPublishHandler({ ...deps(db), env: {} })(req({ body: { queueId: 'q2' } }), bare);
  assert.equal(bare.statusCode, 409);
  assert.equal(db.read('cmsPublishQueue', 'q2').status, 'failed');
  assert.equal(db.read('cmsContent', 'a'), undefined);
});

// Issue #1790: every publish names the drafts as the admin saw them. A page
// loaded before the stamps existed sends none and is asked to refresh.
test('a publish or menu order without the shown stamps is refused before anything is written', async () => {
  const db = makeFakeDb({
    'cmsContent_drafts/a': { text: 'Draft', blockType: 'text', visible: true, status: 'dirty' },
    'cmsPages/home': { order: 0, revision: 1 }, 'cmsPages/faq': { order: 1, revision: 1 },
  });
  const handler = createCmsPublishHandler({ ...deps(db), env: {} });
  for (const body of [
    { collection: 'cmsContent', docIds: ['a'] },
    { all: true },
    { menuOrder: ['faq', 'home'], requestId: REQUEST_ID },
  ]) {
    const res = fakeRes();
    await handler(req({ body }), res);
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error.message, /Refresh it/);
  }
  assert.equal(db.writes.length, 0);
});

// Issue #1790: skipping an edited session could publish its child without
// it, so a resume with an edited session stops instead.
test('a resume stops when a session in it changed since the stamps', async () => {
  const db = parentAndChildDb();
  await db.collection('cmsPublishQueue').doc('q1').set({
    status: 'failed',
    request: { cmsSchedule: ['session-parent', 'session-clinic'] },
    reviewedAt: { cmsSchedule: { 'session-parent': 1, 'session-clinic': null } },
    progress: {},
  });
  const res = fakeRes();
  await createCmsPublishHandler({ ...deps(db), env: {} })(req({ body: { queueId: 'q1' } }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'stale-confirmation');
  assert.equal(db.read('cmsPublishQueue', 'q1').status, 'failed');
  assert.deepEqual(db.ids('cmsSchedule'), []);
});

test('a resume re-checks the parent rule against the world as it is now', async () => {
  const db = parentAndChildDb();
  const failed = db.collection('cmsPublishQueue').doc('q1');
  await failed.set({
    status: 'failed',
    request: { cmsSchedule: ['session-clinic'] },
    reviewedAt: { cmsSchedule: { 'session-clinic': null } },
    progress: {},
  });
  const res = fakeRes();
  await createStampedPublishHandler(deps(db))(req({ body: { queueId: 'q1' } }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^parentId: .* is not published/);
  // The row is left failed, not flipped to running.
  assert.equal(db.read('cmsPublishQueue', 'q1').status, 'failed');
});

test('a skipped schedule parent must be live before its pending child can resume', async () => {
  const db = parentAndChildDb();
  const skipped = [{ docId: 'session-parent', reason: 'conflict' }];
  await db.collection('cmsPublishQueue').doc('q1').set({
    status: 'failed',
    request: { cmsSchedule: ['session-parent', 'session-clinic'] },
    reviewedAt: { cmsSchedule: { 'session-parent': null, 'session-clinic': null } },
    progress: { cmsSchedule: { published: [], skipped, chunksCommitted: 1 } },
  });
  const handler = createStampedPublishHandler({ ...deps(db), env: {} });
  const refused = fakeRes();
  await handler(req({ body: { queueId: 'q1' } }), refused);
  assert.equal(refused.statusCode, 400);
  assert.match(refused.body.error.message, /^parentId: .* is not published/);
  assert.equal(db.read('cmsPublishQueue', 'q1').status, 'failed');
  assert.deepEqual(db.ids('cmsSchedule'), []);

  const parentPublished = fakeRes();
  await handler(req({ body: { collection: 'cmsSchedule', docIds: ['session-parent'] } }), parentPublished);
  assert.equal(parentPublished.statusCode, 200);

  const resumed = fakeRes();
  await handler(req({ body: { queueId: 'q1' } }), resumed);
  assert.equal(resumed.statusCode, 200);
  assert.deepEqual(resumed.body.results.cmsSchedule, { published: ['session-clinic'], skipped, chunksCommitted: 2 });
  assert.equal(db.read('cmsSchedule', 'session-parent').revision, 1);
  assert.equal(db.read('cmsSchedule', 'session-clinic').revision, 1);
});

test('the publish-set rule binds cmsSchedule only', async () => {
  const db = makeFakeDb({
    'cmsContent_drafts/hero__title': {
      value: 'x', parentId: 'not-a-session', visible: true, status: 'dirty',
    },
  });
  const res = fakeRes();
  await createStampedPublishHandler(deps(db))(
    req({ body: { collection: 'cmsContent', docIds: ['hero__title'] } }),
    res,
  );
  assert.equal(res.statusCode, 200);
});

// --- the failure record (issue #196) -------------------------------------------

test('a failed publish row stays failed, with its error, through later publishes, and the failed read finds it', async () => {
  // The Unpublished changes page lists the 20 newest rows still marked
  // failed (where status == 'failed', newest first), so a run that stopped
  // part-way cannot scroll out of view behind newer finished runs before it
  // is resumed.
  const seed = {};
  const ids = [];
  for (let i = 0; i < 134; i += 1) {
    const id = `s-${String(i).padStart(3, '0')}`;
    ids.push(id);
    seed[`cmsSchedule_drafts/${id}`] = { title: `S${i}`, visible: true, status: 'dirty' };
  }
  seed['cmsContent_drafts/hero__title'] = { value: 'v1', visible: true, status: 'dirty', basedOnRevision: null };
  const db = makeFakeDb(seed);
  db.failAtCommit = 2;

  let res = fakeRes();
  await createStampedPublishHandler(deps(db))(req({ body: { collection: 'cmsSchedule', docIds: ids } }), res);
  assert.equal(res.statusCode, 500);
  const failedId = res.body.queueId;

  for (let later = 1; later <= 3; later += 1) {
    res = fakeRes();
    await createStampedPublishHandler({ ...deps(db), now: () => NOW + later * 60_000 })(
      req({ body: later === 1 ? { collection: 'cmsContent', docIds: ['hero__title'] } : { all: true } }),
      res,
    );
    assert.equal(res.statusCode, 200);
  }

  const row = db.read('cmsPublishQueue', failedId);
  assert.equal(row.status, 'failed');
  assert.equal(typeof row.error, 'string');
  assert.ok(row.error.length > 0);
  assert.equal(row.progress.cmsSchedule.published.length, 132);

  const failed = await db.collection('cmsPublishQueue')
    .where('status', '==', 'failed').orderBy('requestedAt', 'desc').limit(20).get();
  assert.deepEqual(failed.docs.map((doc) => doc.id), [failedId]);
  const newest = await db.collection('cmsPublishQueue').orderBy('requestedAt', 'desc').limit(1).get();
  assert.notEqual(newest.docs[0].id, failedId);
  assert.equal(newest.docs[0].data().status, 'done');
});

test('a small event publishes only when a visitor could use its page', async () => {
  const draft = { title: 'Records requests', timezone: 'America/New_York', format: 'in_person', status: 'dirty', visible: true };
  const db = makeFakeDb({ 'cmsEvents_drafts/records-requests': draft });
  const publish = async () => {
    const res = fakeRes();
    await createStampedPublishHandler(deps(db))(req({ body: { collection: 'cmsEvents', docIds: ['records-requests'] } }), res);
    return res;
  };
  const refused = await publish();
  assert.equal(refused.statusCode, 400);
  // One event keeps the field keys, so its editor marks each field (#2622).
  assert.equal(refused.body.error.message, [
    'startsAt: enter when the event starts',
    'endsAt: enter when the event ends',
    'venueName: enter where the event takes place',
  ].join('; '));
  // A publish of several names the event in place of the key.
  await db.collection('cmsEvents_drafts').doc('clinic').set({ ...draft, title: 'Clinic; part 2', startsAt: '2027-01-12T18:00:00.000Z', endsAt: '2027-01-12T19:00:00.000Z' });
  const both = fakeRes();
  await createStampedPublishHandler(deps(db))(req({ body: { collection: 'cmsEvents', docIds: ['records-requests', 'clinic'] } }), both);
  assert.equal(both.body.error.message, [
    '“Records requests”: enter when the event starts',
    '“Records requests”: enter when the event ends',
    '“Records requests”: enter where the event takes place',
    '“Clinic, part 2”: enter where the event takes place',
  ].join('; '));
  assert.equal(db.read('cmsEvents', 'records-requests'), undefined);
  await db.collection('cmsEvents_drafts').doc('records-requests').update({
    startsAt: '2027-01-12T18:00:00.000Z', endsAt: '2027-01-12T19:00:00.000Z', venueName: 'Library',
  });
  assert.equal((await publish()).statusCode, 200);
  assert.equal(db.read('cmsEvents', 'records-requests').venueName, 'Library');
});

test('a publish asks about the email when it changes an event that people signed up for, and stores the answer', async () => {
  const live = {
    title: 'Clinic', timezone: 'America/New_York', format: 'in_person', venueName: 'Library', cancelled: false, visible: true, revision: 1,
    startsAt: '2099-01-12T18:00:00.000Z', endsAt: '2099-01-12T19:00:00.000Z',
  };
  const publish = async (change, body = {}, docs = { 'event_signup_totals/clinic': { registered: 24 } }) => {
    const { revision, ...fields } = live;
    const db = makeFakeDb({
      'cmsEvents/clinic': live, 'cmsEvents_drafts/clinic': { ...fields, ...change, status: 'dirty', basedOnRevision: revision },
      'event_private/clinic': { joinUrl: 'https://meet.example.org/a', quietEvents: ['older'] }, ...docs,
    });
    const res = fakeRes();
    await createStampedPublishHandler(deps(db))(req({ body: { collection: 'cmsEvents', docIds: ['clinic'], ...body } }), res);
    return { res, db, stored: db.read('event_private', 'clinic') };
  };
  for (const change of [{ venueName: 'Town hall' }, { startsAt: '2099-01-12T17:00:00.000Z' }, { cancelled: true }]) {
    const asked = await publish(change);
    assert.deepEqual([asked.res.statusCode, asked.res.body.error.code, asked.res.body.error.signups], [409, 'signup-email-choice', [{ eventId: 'clinic', count: 24 }]]);
    assert.match(asked.res.body.error.message, /^24 people signed up for Clinic\./);
    assert.equal(asked.db.read('cmsEvents', 'clinic').revision, 1);
    assert.equal(asked.db.ids('cmsPublishQueue').length, 0);

    const loud = await publish(change, { emailSignups: true });
    assert.deepEqual([loud.res.statusCode, loud.stored.quietEvents, loud.stored.joinUrl], [200, null, 'https://meet.example.org/a']);
    const quiet = await publish(change, { emailSignups: false });
    assert.equal(quiet.res.statusCode, 200);
    assert.deepEqual(quiet.stored.quietEvents, ['older', eventNews(live)], 'the news of the people who get no email');
    const [row] = quiet.db.ids('cmsPublishQueue');
    assert.equal(quiet.db.read('cmsPublishQueue', row).emailSignups, false, 'a resumed publish keeps the answer');
  }
  const text = await publish({ title: 'Records clinic', description: '<p>New</p>' });
  assert.deepEqual([text.res.statusCode, text.stored.quietEvents], [200, ['older']], 'a text edit asks nothing and changes no choice');
  assert.equal((await publish({ venueName: 'Town hall' }, {}, {})).res.statusCode, 200, 'nobody signed up');
  assert.equal((await publish({ venueName: 'Town hall' }, { emailSignups: 'yes' })).res.statusCode, 400);
});

test('a publish commits the reviewed date and private meeting together, including on resume', async () => {
  const live = {
    title: 'Clinic', timezone: 'America/New_York', format: 'online', cancelled: false, visible: true, revision: 1,
    startsAt: '2099-01-12T18:00:00.000Z', endsAt: '2099-01-12T19:00:00.000Z',
  };
  const joinUrl = 'https://meet.example.org/clinic';
  const newDate = '2099-01-13T18:00:00.000Z';
  const meetingRevision = '0123456789abcdef';
  const reviewedMeeting = { joinUrl, joinNotes: null, revision: meetingRevision, expectedRevision: null };
  const { revision, ...fields } = live;
  const db = makeFakeDb({
    'cmsEvents/clinic': live,
    'cmsEvents_drafts/clinic': { ...fields, startsAt: newDate, endsAt: '2099-01-13T19:00:00.000Z', status: 'dirty', basedOnRevision: revision },
    'event_private/clinic': { draftMeeting: reviewedMeeting },
    'event_signup_totals/clinic': { registered: 2 },
  });
  const handler = createStampedPublishHandler(deps(db));
  const call = async (body) => {
    const res = fakeRes();
    await handler(req({ body }), res);
    return res;
  };
  const publish = { collection: 'cmsEvents', docIds: ['clinic'], meetingRevision };
  const choice = await call(publish);
  assert.equal(choice.body.error.code, 'signup-email-choice');
  assert.deepEqual(choice.body.error.signups, [{ eventId: 'clinic', count: 2 }]);
  db.failAtCommit = 1;
  const failed = await call({ ...publish, emailSignups: true });
  assert.equal(failed.statusCode, 500);
  assert.equal(db.read('cmsEvents', 'clinic').startsAt, live.startsAt);
  assert.deepEqual(db.read('event_private', 'clinic'), { draftMeeting: reviewedMeeting });
  const queue = db.read('cmsPublishQueue', failed.body.queueId);
  assert.equal(queue.meetingRevision, meetingRevision);
  assert.doesNotMatch(JSON.stringify(queue), /meet\.example\.org/);
  const resumed = await call({ queueId: failed.body.queueId });
  assert.equal(resumed.statusCode, 200);
  assert.equal(db.read('cmsEvents', 'clinic').startsAt, newDate);
  assert.equal(db.read('event_private', 'clinic').joinUrl, joinUrl);
  assert.equal(db.read('event_private', 'clinic').draftMeeting, null);
  assert.equal(db.read('cmsEvents', 'clinic').joinUrl, undefined);
  const notesRevision = 'fedcba9876543210';
  await db.collection('event_private').doc('clinic').update({
    draftMeeting: { joinUrl, joinNotes: 'Join from the lobby.', revision: notesRevision, expectedRevision: meetingRevision },
  });
  const notesPublish = { ...publish, meetingRevision: notesRevision };
  const notesChoice = await call(notesPublish);
  assert.deepEqual(notesChoice.body.error.signups, [{ eventId: 'clinic', count: 2, notesOnly: true }]);
  const liveAfterDateChange = db.read('cmsEvents', 'clinic');
  const together = await Promise.all([
    call({ ...notesPublish, emailSignups: true }),
    call({ ...notesPublish, emailSignups: true }),
  ]);
  assert.deepEqual(together.map((res) => res.body.results.cmsEvents.published), [['clinic'], ['clinic']]);
  assert.equal(db.read('event_private', 'clinic').revision, notesRevision);
  assert.equal(db.read('event_private', 'clinic').emailedNotes, notesRevision);
  assert.deepEqual(db.read('cmsEvents', 'clinic'), liveAfterDateChange);
  assert.equal(db.ids('cmsVersionHistory').length, 1);
});

test('hiding a page of starter text skips one a colleague wrote on, and leaves no draft that would hide it later', async () => {
  const page = (id) => ({ id, label: id, path: `/${id}`, systemPage: false, sections: [{ id: `${id}_main`, label: 'Main' }] });
  const block = (id, value) => ({ section: `${id}_main`, field: 'wifi', blockType: 'text', value, visible: true });
  const hide = async (extra, during, loseOnce) => {
    const db = makeFakeDb({
      ...Object.fromEntries(['conduct', 'faq'].flatMap((id) => [
        [`cmsPages/${id}`, { ...page(id), visible: true, revision: 1 }],
        [`cmsPages_drafts/${id}`, { ...page(id), visible: false, status: 'dirty', basedOnRevision: 1, updatedAt: new Date(NOW - 5) }],
        [`cmsContent/${id}_main__wifi`, { ...block(id, '[Replace] Is there wifi?'), revision: 2 }],
      ])),
      ...extra,
    });
    if (loseOnce) {
      const run = db.runTransaction.bind(db);
      let lost = false;
      db.runTransaction = async (...args) => {
        if (!lost && db.read('cmsPages', 'conduct').visible === false) {
          lost = true;
          throw Object.assign(new Error('FAILED_PRECONDITION: the pending count changed'), { code: 9 });
        }
        return run(...args);
      };
    }
    if (during) {
      const run = db.runTransaction.bind(db);
      let saved = false;
      db.runTransaction = async (...args) => {
        // After the publish read the blocks and before it commits the FAQ page.
        if (!saved && db.read('cmsPages', 'conduct').visible === false) {
          saved = true;
          await db.collection('cmsContent_drafts').doc('faq_main__wifi').set(during);
        }
        return run(...args);
      };
    }
    const res = fakeRes();
    await createCmsPublishHandler(deps(db))(req({ body: {
      collection: 'cmsPages', docIds: ['conduct', 'faq'], starterOnly: true, reviewedAt: { cmsPages: { conduct: NOW - 5, faq: NOW - 5 } },
    } }), res);
    assert.equal(res.statusCode, 200);
    return { ...res.body.results.cmsPages, live: db.read('cmsPages', 'faq').visible, draft: db.read('cmsPages_drafts', 'faq') };
  };
  const empty = await hide({});
  assert.deepEqual([empty.published, empty.live], [['conduct', 'faq'], false]);

  const words = block('faq', 'Ask at the desk.');
  for (const result of [
    await hide({ 'cmsContent/faq_main__wifi': { ...words, revision: 3 } }),
    await hide({ 'cmsContent_drafts/faq_main__wifi': { ...words, status: 'dirty' } }),
    // A half-finished edit is work too.
    await hide({ 'cmsContent_drafts/faq_main__wifi': { ...words, value: 'Ask at the desk. [Replace] Password', status: 'dirty' } }),
    await hide({}, { ...words, status: 'dirty' }),
    await hide({ 'cmsContent/faq_main__wifi': { ...words, revision: 3 } }, null, true),
  ]) {
    assert.deepEqual(result.published, ['conduct']);
    assert.deepEqual(result.skipped, [{ docId: 'faq', reason: 'has-content' }]);
    assert.equal(result.live, true);
    assert.deepEqual([result.draft.visible, result.draft.status], [true, 'clean']);
  }
});

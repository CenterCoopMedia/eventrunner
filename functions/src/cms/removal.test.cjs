'use strict';

// A record that leaves the site is still in the copy the site was built with
// (#2320). Each way to remove one marks that copy as old and asks for one
// rebuild.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createCmsDeleteContentHandler } = require('./content.cjs');
const { createDeletePageHandler } = require('./pages.cjs');
const { createDeleteUpdateHandler } = require('./updates.cjs');
const { makeFakeDb } = require('./firestoreFake.cjs');
const { withShownRecord } = require('./shownRecordFake.cjs');
const { readOldCopy } = require('../public/oldCopy.cjs');
const store = require('./store.cjs');

const BUILT = Date.parse('2026-12-20T12:00:00Z');
const NOW = BUILT + 60_000;
const PUBLISHER_ENV = { EVENT_SITE_PUBLISHER_JOB: 'publisher-fixture', EVENT_FIREBASE_PROJECT_ID: 'project-fixture' };
const TEMPLATE = `<meta name="eventrunner-copy" content="${new Date(BUILT).toISOString()}">`;

const contentTarget = ({ collection, docId, section, field }) => [collection ?? 'cmsContent', docId ?? `${section}__${field}`];
const deleteContent = withShownRecord(createCmsDeleteContentHandler, contentTarget);
const deletePage = withShownRecord(createDeletePageHandler, ({ id }) => ['cmsPages', id]);
const deleteUpdate = withShownRecord(createDeleteUpdateHandler, ({ id }) => ['cmsUpdates', id]);

const CASES = [
  ['a session', deleteContent, 'cmsSchedule/one', { collection: 'cmsSchedule', docId: 'one' }],
  ['an organization', deleteContent, 'cmsOrganizations/one', { collection: 'cmsOrganizations', docId: 'one' }],
  ['a small event', deleteContent, 'cmsEvents/one', { collection: 'cmsEvents', docId: 'one' }],
  ['a timeline entry', deleteContent, 'cmsTimeline/one', { collection: 'cmsTimeline', docId: 'one' }],
  ['a content block', deleteContent, 'cmsContent/faq__one', { section: 'faq', field: 'one' }],
  ['a page', deletePage, 'cmsPages/one', { id: 'one' }],
  ['an update', deleteUpdate, 'cmsUpdates/one', { id: 'one' }],
];

function world(seed, env = PUBLISHER_ENV) {
  const db = makeFakeDb({ 'config/bootstrap': { adminEmails: ['admin@example.org'] }, ...seed });
  const getAll = db.getAll.bind(db);
  // The settings are older than the copy, so only a removal can mark it.
  const reading = { collection: db.collection, getAll: async (...refs) => (await getAll(...refs)).map(() => ({ exists: false })) };
  const invoked = [];
  const clock = { at: NOW };
  const deps = {
    db, store, env, now: () => clock.at, log: console,
    auth: { verifyIdToken: async () => ({ uid: 'admin1', email: 'admin@example.org', email_verified: true }) },
    getConfig: async () => ({ bootstrap: { adminEmails: ['admin@example.org'] } }),
    fetchImpl: async (url, request) => {
      if (url.includes('metadata.google.internal')) return { ok: true, json: async () => ({ access_token: 'fixture-token' }) };
      invoked.push(JSON.parse(request.body).overrides.containerOverrides[0].env[0].value);
      return { ok: true, json: async () => ({}) };
    },
  };
  return {
    db, invoked, clock,
    mark: () => readOldCopy({ db: reading, template: TEMPLATE }),
    rows: () => db.ids('cmsPublishQueue').map((id) => db.read('cmsPublishQueue', id)),
    async remove(create, body) {
      const res = { set() { return res; }, status(code) { res.statusCode = code; return res; }, json(value) { res.body = value; return res; } };
      await create(deps)({ method: 'POST', headers: { authorization: 'Bearer admin-token' }, body }, res);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      return res;
    },
  };
}

const record = (path, more) => {
  const [collection, id] = path.split('/');
  const fields = { id, title: 'One', section: 'faq', field: 'one', path: '/one', systemPage: false, visible: true, ...more };
  return { [path]: { ...fields, revision: 1 }, [`${collection}_drafts/${id}`]: { ...fields, status: 'clean', basedOnRevision: 1 } };
};

for (const [name, create, path, body] of CASES) {
  test(`deleting ${name} that visitors could see marks the copy and starts one rebuild`, async () => {
    const { db, invoked, mark, remove, rows } = world(record(path));
    assert.equal(await mark(), null);
    await remove(create, body);
    assert.equal(await mark(), 'content');
    assert.equal(invoked.length, 1);
    assert.equal(rows().length, 1);
    const row = db.read('cmsPublishQueue', invoked[0]);
    assert.equal(row.removed, path);
    assert.equal(row.status, 'done');
    assert.equal(row.requestedBy, 'admin@example.org');
    assert.equal(row.publisher.invoke.status, 'invoked');

    // A second press finds it gone: no second row, no second rebuild.
    await remove(create, body);
    assert.equal(rows().length, 1);
    assert.equal(invoked.length, 1);
  });

  test(`deleting ${name} marks the copy on a site without a publisher`, async () => {
    const { mark, invoked, remove, rows } = world(record(path), {});
    await remove(create, body);
    assert.equal(await mark(), 'content');
    assert.equal(invoked.length, 0);
    assert.equal(rows()[0].publisher, undefined);
  });

  test(`deleting ${name} that visitors could not see changes nothing for them`, async () => {
    for (const seed of [record(path, { visible: false }), Object.fromEntries(Object.entries(record(path)).filter(([key]) => key !== path))]) {
      const { mark, invoked, remove, rows } = world(seed);
      await remove(create, body);
      assert.equal(await mark(), null);
      assert.equal(invoked.length + rows().length, 0);
    }
  });
}

test('several deletes share a rebuild that has not started, and never one that has', async () => {
  const seed = Object.assign({}, ...['a', 'b', 'c', 'd', 'e'].map((id) => record(`cmsUpdates/${id}`)));
  const { db, clock, invoked, remove, rows } = world(seed);
  await remove(deleteUpdate, { id: 'a' });
  clock.at += 1000;
  await remove(deleteUpdate, { id: 'b' });
  assert.equal(invoked.length, 1);
  assert.equal(rows().length, 2, 'the second delete still marks the copy');

  // The job has begun to read, so it may have missed what comes now.
  await db.collection('cmsPublishQueue').doc(invoked[0]).set({ publisher: { status: 'running' } }, { merge: true });
  clock.at += 1000;
  await remove(deleteUpdate, { id: 'c' });
  assert.equal(invoked.length, 2);

  // A start that failed, and one too old to come, are not waited for.
  await db.collection('cmsPublishQueue').doc(invoked[1]).set({ publisher: { invoke: { status: 'failed' } } }, { merge: true });
  clock.at += 1000;
  await remove(deleteUpdate, { id: 'd' });
  assert.equal(invoked.length, 3);
  clock.at += 11 * 60 * 1000;
  await remove(deleteUpdate, { id: 'e' });
  assert.equal(invoked.length, 4);
});

test('a rebuild that cannot start leaves the delete done and the copy marked', async () => {
  const { db, mark, remove } = world(record('cmsUpdates/one'), { EVENT_SITE_PUBLISHER_JOB: 'publisher-fixture' });
  await remove(deleteUpdate, { id: 'one' });
  assert.equal(db.read('cmsUpdates', 'one'), undefined);
  assert.equal(await mark(), 'content');
});

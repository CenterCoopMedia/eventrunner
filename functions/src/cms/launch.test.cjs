'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createSetSiteLaunchHandler } = require('./launch.cjs');
const { makeFakeDb } = require('./firestoreFake.cjs');

const OPERATOR = { uid: 'op1', email: 'operator@example.org', email_verified: true };
const STAFF = { uid: 'staff1', email: 'staff@example.org', email_verified: true };
const USER = { uid: 'user1', email: 'user@example.org', email_verified: true };
const BOOTSTRAP = { adminEmails: [OPERATOR.email], staffEmails: [STAFF.email] };
const PUBLISHER_ENV = { EVENT_SITE_PUBLISHER_JOB: 'publisher-fixture', EVENT_FIREBASE_PROJECT_ID: 'project-fixture' };
const NOW = 1_750_000_000_000;

const TOKENS = { 'operator-token': OPERATOR, 'staff-token': STAFF, 'user-token': USER };
const auth = {
  async verifyIdToken(token) {
    if (TOKENS[token]) return TOKENS[token];
    throw new Error('auth/argument-error');
  },
};

function req({ method = 'POST', token = 'operator-token', body = {} } = {}) {
  return { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body };
}

function fakeRes() {
  const res = {
    statusCode: null,
    body: null,
    set() { return res; },
    status(code) { res.statusCode = code; return res; },
    json(payload) { res.body = payload; return res; },
  };
  return res;
}

function setup(launch) {
  const db = makeFakeDb({ 'config/bootstrap': BOOTSTRAP, ...(launch ? { 'config/launch': launch } : {}) });
  const publisherCalls = [];
  const handler = createSetSiteLaunchHandler({
    db,
    auth,
    getConfig: async () => ({ bootstrap: BOOTSTRAP }),
    env: PUBLISHER_ENV,
    fetchImpl: async (url) => {
      if (url.includes('metadata.google.internal')) {
        return { ok: true, json: async () => ({ access_token: 'fixture-token' }) };
      }
      publisherCalls.push(url);
      return { ok: true, json: async () => ({}) };
    },
    now: () => NOW,
    log: { warn() {}, error() {} },
  });
  async function call(options) {
    const res = fakeRes();
    // An up-to-date page, unless the body says what the page showed.
    const request = req(options);
    const shown = db.read('config', 'launch')?.updatedAt;
    await handler({ ...request, body: { expectedUpdatedAt: shown ? shown.getTime() : null, ...request.body } }, res);
    return res;
  }
  return { db, call, publisherCalls };
}

test('cmsSetSiteLaunch refuses a missing token, a non-admin, a non-POST and a body without a boolean', async () => {
  const { db, call } = setup({ comingSoon: true });
  assert.equal((await call({ token: null, body: { comingSoon: false } })).statusCode, 401);
  assert.equal((await call({ token: 'user-token', body: { comingSoon: false } })).statusCode, 403);
  assert.equal((await call({ method: 'GET', body: { comingSoon: false } })).statusCode, 405);
  for (const body of [{}, { comingSoon: 'false' }, { comingSoon: 0 }]) {
    assert.equal((await call({ body })).statusCode, 400);
  }
  assert.equal(db.read('config', 'launch').comingSoon, true);
  assert.deepEqual(db.ids('cmsPublishQueue'), []);
});

test('staff can open the site and put the coming-soon page back', async () => {
  const { db, call } = setup({ comingSoon: true });
  const opened = await call({ token: 'staff-token', body: { comingSoon: false } });
  assert.equal(opened.statusCode, 200);
  assert.equal(db.read('config', 'launch').comingSoon, false);

  const closed = await call({ token: 'staff-token', body: { comingSoon: true } });
  assert.equal(closed.statusCode, 200);
  assert.equal(db.read('config', 'launch').comingSoon, true);
});

test('a change writes the flag, a done publish row and the admin log, and refreshes the snapshot', async () => {
  const { db, call, publisherCalls } = setup({ comingSoon: false, openedAt: new Date(NOW - 1000) });
  const res = await call({ body: { comingSoon: true } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.changed, true);
  const launch = db.read('config', 'launch');
  assert.equal(launch.comingSoon, true);
  assert.equal(launch.closedBy, undefined, 'config/* is public: no admin email');
  const row = db.read('cmsPublishQueue', res.body.queueId);
  assert.equal(row.status, 'done');
  assert.equal(row.launch, 'coming-soon');
  assert.equal(row.requestedBy, OPERATOR.email);
  assert.equal(publisherCalls.length, 1);
  const [logId] = db.ids('admin_logs');
  assert.equal(db.read('admin_logs', logId).action, 'site-coming-soon');
});

test('a repeated press is a no-op: no second row and no second snapshot', async () => {
  const { db, call, publisherCalls } = setup({ comingSoon: true });
  const first = await call({ body: { comingSoon: false } });
  const second = await call({ body: { comingSoon: false } });
  assert.equal(first.body.changed, true);
  assert.deepEqual(second.body, { comingSoon: false, changed: false, queueId: null });
  assert.equal(db.ids('cmsPublishQueue').length, 1);
  assert.equal(publisherCalls.length, 1);
});

test('concurrent presses change the state once', async () => {
  const { db, call, publisherCalls } = setup({ comingSoon: false });
  const results = await Promise.all([call({ body: { comingSoon: true } }), call({ body: { comingSoon: true } })]);
  assert.deepEqual(results.map((res) => res.statusCode), [200, 200]);
  assert.equal(results.filter((res) => res.body.changed).length, 1);
  assert.equal(db.read('config', 'launch').comingSoon, true);
  assert.equal(db.ids('cmsPublishQueue').length, 1);
  assert.equal(publisherCalls.length, 1);
});

test('an older site with no launch document is open, and can still be closed', async () => {
  const { db, call } = setup(null);
  assert.equal((await call({ token: 'staff-token', body: { comingSoon: false } })).body.changed, false);
  assert.equal(db.read('config', 'launch'), undefined);
  const closed = await call({ body: { comingSoon: true } });
  assert.equal(closed.body.changed, true);
  assert.equal(db.read('config', 'launch').comingSoon, true);
});

test('an old tab cannot open a site that was opened and closed again since', async () => {
  const { db, call, publisherCalls } = setup({ comingSoon: true, updatedAt: new Date(NOW - 1000) });
  const old = await call({ body: { comingSoon: false, expectedUpdatedAt: NOW - 5000 } });
  assert.equal(old.statusCode, 409);
  assert.equal(old.body.error.message, 'Someone changed this since you opened it, so nothing was changed. Visitors see the coming-soon page now. Go back, then try again.');
  assert.equal((await call({ body: { comingSoon: false, expectedUpdatedAt: undefined } })).statusCode, 409);
  assert.equal(db.read('config', 'launch').comingSoon, true);
  assert.deepEqual(db.ids('cmsPublishQueue'), []);
  assert.deepEqual(publisherCalls, []);
  assert.equal((await call({ body: { comingSoon: false, expectedUpdatedAt: NOW - 1000 } })).statusCode, 200);
});

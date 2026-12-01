'use strict';

// Badge reports (ADR 0011 section 6, issue #1081). All accounts and labels
// here are synthetic.
const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb: makeBareFakeDb } = require('../cms/firestoreFake.cjs');
const {
  createKeepCustomBadgeReportHandler,
  createReportCustomBadgeHandler,
  reportIdFor,
  internals,
} = require('./customBadgeReports.cjs');
const {
  createRemoveUserCustomBadgeHandler,
  createReverseUserCustomBadgeRemovalHandler,
} = require('./customBadges.cjs');

const QUIET = { warn() {}, error() {}, info() {} };
const T0 = new Date('2026-12-01T10:00:00.000Z');
const ADMIN = 'admin@example.com';

const auth = {
  async verifyIdToken(token) {
    const table = {
      admin: { uid: 'admin-1', email: ADMIN, email_verified: true },
      staff: { uid: 'staff-1', email: 'staff@example.com', email_verified: true },
      bo: { uid: 'uid-bo', email: 'bo@example.com', email_verified: true },
      ada: { uid: 'uid-ada', email: 'ada@example.com', email_verified: true },
      ghost: { uid: 'uid-ghost', email: 'ghost@example.com', email_verified: true },
    };
    if (!table[token]) throw new Error('invalid token');
    return table[token];
  },
};
const getConfig = async () => ({ bootstrap: { adminEmails: [ADMIN], staffEmails: ['staff@example.com'] } });

function makeRes() {
  const res = {
    statusCode: null, body: null, headers: {},
    set(n, v) { res.headers[n] = v; return res; },
    status(c) { res.statusCode = c; return res; },
    json(p) { res.body = p; return res; },
  };
  return res;
}

const req = (token, body, method = 'POST') => ({
  method,
  headers: token ? { authorization: `Bearer ${token}` } : {},
  body,
});

function seeded({ features = { customBadges: true }, ada = {}, adaPublic = {} } = {}) {
  return makeBareFakeDb({
    'config/bootstrap': { adminEmails: [ADMIN], staffEmails: ['staff@example.com'] },
    'config/event': { historicalDemo: false },
    'config/features': features,
    'config/badges': { customBadgePolicyVersion: '1' },
    'users/uid-ada': { registrationStatus: 'approved', customBadges: ['News Nerd', 'Reader'], ...ada },
    'users/uid-bo': { registrationStatus: 'pending' },
    'users_public/uid-ada': {
      displayName: 'Ada', profileVisibility: 'attendees_only', customBadges: ['News Nerd', 'Reader'], ...adaPublic,
    },
    'users_public/uid-cy': { displayName: 'Cy', profileVisibility: 'private', customBadges: ['Night Owl'] },
  });
}

let clock = T0.getTime();
const report = (db) => createReportCustomBadgeHandler({ db, auth, now: () => clock, log: QUIET });
const keep = (db) => createKeepCustomBadgeReportHandler({ db, auth, getConfig, now: () => T0, log: QUIET });
const remove = (db) => createRemoveUserCustomBadgeHandler({ db, auth, getConfig, now: () => T0, log: QUIET });
const reverse = (db) => createReverseUserCustomBadgeRemovalHandler({ db, auth, getConfig, now: () => T0, log: QUIET });

async function send(handler, token, body) {
  const res = makeRes();
  await handler(req(token, body), res);
  return res;
}

function reports(db) {
  return db.ids(internals.REPORTS).map((id) => ({ id, ...db.read(internals.REPORTS, id) }));
}

test.beforeEach(() => {
  clock = T0.getTime();
});

test('a signed-in account reports a shown badge; the private row holds only the target, label and reporter', async () => {
  const db = seeded();
  const res = await send(report(db), 'bo', { uid: 'uid-ada', badge: 'news  NERD' });
  assert.equal(res.statusCode, 202);
  assert.deepEqual(res.body, { reported: true });
  const rows = reports(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, reportIdFor('uid-ada', 'news nerd', 'uid-bo'));
  assert.deepEqual(rows[0], {
    id: rows[0].id,
    targetUid: 'uid-ada',
    label: 'News Nerd',
    labelKey: 'news nerd',
    reporterUid: 'uid-bo',
    createdAt: T0,
    status: 'open',
  });
  // Nothing about the report reaches the public projection.
  assert.deepEqual(db.read('users_public', 'uid-ada').customBadges, ['News Nerd', 'Reader']);
  assert.equal(JSON.stringify(db.read('users_public', 'uid-ada')).includes('uid-bo'), false);
});

test('missing, private, stale and own targets answer exactly like a stored report and store nothing', async () => {
  const db = seeded();
  const bodies = [
    { uid: 'uid-nobody', badge: 'News Nerd' },
    { uid: 'uid-cy', badge: 'Night Owl' },
    { uid: 'uid-ada', badge: 'Never Shown' },
  ];
  for (const body of bodies) {
    const res = await send(report(db), 'bo', body);
    assert.equal(res.statusCode, 202, JSON.stringify(body));
    assert.deepEqual(res.body, { reported: true });
    assert.deepEqual(res.headers, {});
  }
  const own = await send(report(db), 'ada', { uid: 'uid-ada', badge: 'Reader' });
  assert.equal(own.statusCode, 202);
  assert.deepEqual(own.body, { reported: true });
  assert.deepEqual(reports(db), []);
  // Each accepted request still spent a slot.
  assert.equal(db.read(internals.RATE_LIMITS, 'uid-bo').requests.length, 3);
});

test('a badge removed after the page loaded is a stale target: same answer, nothing stored', async () => {
  const db = seeded({ adaPublic: { customBadges: ['Reader'] } });
  const res = await send(report(db), 'bo', { uid: 'uid-ada', badge: 'News Nerd' });
  assert.equal(res.statusCode, 202);
  assert.deepEqual(reports(db), []);
});

test('a repeated report is one document and the same answer', async () => {
  const db = seeded();
  const first = await send(report(db), 'bo', { uid: 'uid-ada', badge: 'Reader' });
  clock += 1000;
  const second = await send(report(db), 'bo', { uid: 'uid-ada', badge: 'READER' });
  assert.deepEqual([first.statusCode, second.statusCode], [202, 202]);
  assert.deepEqual(first.body, second.body);
  const rows = reports(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].createdAt.getTime(), T0.getTime());
});

test('the path follows customBadges only: feedbackInbox, directory and feed flags off do not stop it', async () => {
  const db = seeded({ features: { customBadges: true, feedbackInbox: false, attendeeDirectory: false, socialFeed: false } });
  const res = await send(report(db), 'bo', { uid: 'uid-ada', badge: 'Reader' });
  assert.equal(res.statusCode, 202);
  assert.equal(reports(db).length, 1);
});

test('with customBadges off or missing a report is refused and nothing is written', async () => {
  for (const features of [{ customBadges: false }, {}, { customBadges: 'true' }]) {
    const db = seeded({ features });
    const res = await send(report(db), 'bo', { uid: 'uid-ada', badge: 'Reader' });
    assert.equal(res.statusCode, 404);
    assert.deepEqual(reports(db), []);
    assert.equal(db.read(internals.RATE_LIMITS, 'uid-bo'), undefined);
  }
});

test('reporters need a verified sign-in and an account on this site; no ticket grant is read', async () => {
  const db = seeded();
  assert.equal((await send(report(db), null, { uid: 'uid-ada', badge: 'Reader' })).statusCode, 401);
  assert.equal((await send(report(db), 'forged', { uid: 'uid-ada', badge: 'Reader' })).statusCode, 401);
  const ghost = await send(report(db), 'ghost', { uid: 'uid-ada', badge: 'Reader' });
  assert.equal(ghost.statusCode, 403);
  assert.deepEqual(reports(db), []);
  // A pending account (no ticket grant at all) may report.
  assert.equal((await send(report(db), 'bo', { uid: 'uid-ada', badge: 'Reader' })).statusCode, 202);
});

test('malformed bodies are refused before any read', async () => {
  const db = seeded();
  const bad = [
    null,
    [],
    { uid: 'uid-ada' },
    { badge: 'Reader' },
    { uid: 'uid-ada', badge: '' },
    { uid: 'uid-ada', badge: '   ' },
    { uid: 'uid-ada', badge: 7 },
    { uid: 'a/b', badge: 'Reader' },
    { uid: 'uid-ada', badge: 'x'.repeat(internals.MAX_BADGE_LENGTH + 1) },
    { uid: 'uid-ada', badge: 'Reader', reason: 'spam' },
    { uid: 'uid-ada', badge: 'Reader', index: 0 },
  ];
  for (const body of bad) {
    const res = await send(report(db), 'bo', body);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
  const huge = await send(report(db), 'bo', { uid: 'uid-ada', badge: 'Reader', pad: 'x'.repeat(2000) });
  assert.equal(huge.statusCode, 413);
  assert.equal((await send(report(db), 'bo', undefined)).statusCode, 400);
  const get = makeRes();
  await report(db)(req('bo', {}, 'GET'), get);
  assert.equal(get.statusCode, 405);
  assert.deepEqual(reports(db), []);
});

test('the per-reporter rate limit answers 429 with Retry-After and frees up after the window', async () => {
  const db = seeded();
  for (let i = 0; i < internals.RATE_LIMIT_MAX; i += 1) {
    clock = T0.getTime() + i;
    assert.equal((await send(report(db), 'bo', { uid: 'uid-nobody', badge: `Label ${i}` })).statusCode, 202);
  }
  const limited = await send(report(db), 'bo', { uid: 'uid-ada', badge: 'Reader' });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.body.error.code, 'rate-limited');
  assert.ok(Number(limited.headers['Retry-After']) > 0);
  assert.deepEqual(reports(db), []);
  clock = T0.getTime() + internals.RATE_LIMIT_WINDOW_MS + 10;
  assert.equal((await send(report(db), 'bo', { uid: 'uid-ada', badge: 'Reader' })).statusCode, 202);
  assert.equal(reports(db).length, 1);
});

test('a retry of a report accepted in this window spends no slot, stored or not', async () => {
  const db = seeded();
  // the tenth request stores a report and its answer is lost; the client's retry must still get 202
  for (let i = 0; i < internals.RATE_LIMIT_MAX - 1; i += 1) {
    clock = T0.getTime() + i;
    assert.equal((await send(report(db), 'bo', { uid: 'uid-nobody', badge: `Label ${i}` })).statusCode, 202);
  }
  clock = T0.getTime() + 100;
  assert.equal((await send(report(db), 'bo', { uid: 'uid-ada', badge: 'Reader' })).statusCode, 202);
  assert.equal(reports(db).length, 1);
  clock = T0.getTime() + 200;
  assert.equal((await send(report(db), 'bo', { uid: 'uid-ada', badge: 'Reader' })).statusCode, 202);
  // a no-op target's retry is answered the same way
  assert.equal((await send(report(db), 'bo', { uid: 'uid-nobody', badge: 'Label 0' })).statusCode, 202);
  assert.equal(db.read(internals.RATE_LIMITS, 'uid-bo').requests.length, internals.RATE_LIMIT_MAX);
  assert.equal(reports(db).length, 1);
  // a new report is still limited
  assert.equal((await send(report(db), 'bo', { uid: 'uid-ada', badge: 'News Nerd' })).statusCode, 429);
});

test('a demo site refuses the write', async () => {
  const db = seeded();
  await db.collection('config').doc('event').set({ historicalDemo: true });
  const res = await send(report(db), 'bo', { uid: 'uid-ada', badge: 'Reader' });
  assert.notEqual(res.statusCode, 202);
  assert.deepEqual(reports(db), []);
});

async function storedReport(db) {
  await send(report(db), 'bo', { uid: 'uid-ada', badge: 'News Nerd' });
  return reportIdFor('uid-ada', 'news nerd', 'uid-bo');
}

test('staff remove the reported badge through removeUserCustomBadge; the report records "removed" in the same commit', async () => {
  const db = seeded();
  const reportId = await storedReport(db);
  const res = await send(remove(db), 'staff', { uid: 'uid-ada', badge: 'News Nerd', reason: 'listed-term', reportId });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['Reader']);
  const row = db.read(internals.REPORTS, reportId);
  assert.equal(row.status, 'removed');
  assert.equal(row.disposedBy, 'staff-1');
  assert.equal(row.disposedAt.getTime(), T0.getTime());
  const decisions = db.ids('custom_badge_decisions').map((id) => db.read('custom_badge_decisions', id));
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].reportId, reportId);
});

test('only an operator reverses; the reversal records "reversed" on the report', async () => {
  const db = seeded();
  const reportId = await storedReport(db);
  await send(remove(db), 'staff', { uid: 'uid-ada', badge: 'News Nerd', reportId });
  const refused = await send(reverse(db), 'staff', { uid: 'uid-ada', badge: 'News Nerd', reportId });
  assert.equal(refused.statusCode, 403);
  assert.equal(db.read(internals.REPORTS, reportId).status, 'removed');
  const res = await send(reverse(db), 'admin', { uid: 'uid-ada', badge: 'News Nerd', reportId });
  assert.equal(res.statusCode, 200);
  const row = db.read(internals.REPORTS, reportId);
  assert.equal(row.status, 'reversed');
  assert.equal(row.disposedBy, 'admin-1');
  assert.deepEqual(db.read('custom_badge_blocks', 'uid-ada').labels, []);
});

test('a removal naming a report about another badge is refused and changes nothing', async () => {
  const db = seeded();
  const reportId = await storedReport(db);
  const res = await send(remove(db), 'staff', { uid: 'uid-ada', badge: 'Reader', reportId });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'report-mismatch');
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['News Nerd', 'Reader']);
  assert.equal(db.read(internals.REPORTS, reportId).status, 'open');
  assert.deepEqual(db.ids('custom_badge_decisions'), []);
});

test('staff record "kept"; attendees cannot, and an unknown report answers 404', async () => {
  const db = seeded();
  const reportId = await storedReport(db);
  assert.equal((await send(keep(db), 'bo', { reportId })).statusCode, 403);
  assert.equal((await send(keep(db), null, { reportId })).statusCode, 401);
  assert.equal((await send(keep(db), 'staff', { reportId: 'not-an-id' })).statusCode, 400);
  assert.equal((await send(keep(db), 'staff', { reportId: 'a'.repeat(64) })).statusCode, 404);
  assert.equal(db.read(internals.REPORTS, reportId).status, 'open');
  const res = await send(keep(db), 'staff', { reportId });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { reportId, status: 'kept' });
  const row = db.read(internals.REPORTS, reportId);
  assert.equal(row.status, 'kept');
  assert.equal(row.disposedBy, 'staff-1');
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['News Nerd', 'Reader']);
  const logs = db.ids('admin_logs').map((id) => db.read('admin_logs', id));
  assert.equal(logs.length, 1);
  assert.equal(logs[0].action, 'keepCustomBadgeReport');
});

test('a stale keep does not overwrite a report another staff member removed', async () => {
  const db = seeded();
  const reportId = await storedReport(db);
  await db.collection(internals.REPORTS).doc(reportId).update({ status: 'removed' });
  const res = await send(keep(db), 'staff', { reportId });
  assert.equal(res.statusCode, 409);
  assert.equal(db.read(internals.REPORTS, reportId).status, 'removed');
});

test('staff disposition works with every related feature flag off', async () => {
  const db = seeded();
  const reportId = await storedReport(db);
  await db.collection('config').doc('features').set({
    customBadges: false, attendeeDirectory: false, socialFeed: false, feedbackInbox: false,
  });
  assert.equal((await send(remove(db), 'staff', { uid: 'uid-ada', badge: 'News Nerd', reportId })).statusCode, 200);
  assert.equal(db.read(internals.REPORTS, reportId).status, 'removed');
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb: makeBareFakeDb } = require('../cms/firestoreFake.cjs');

// requireAdmin reads config/bootstrap LIVE from the db it is handed (issue
// #186 review: it fails closed on an absent document), so every fake this
// file builds carries the document the file's getConfig describes.
const BOOTSTRAP_DOC = { adminEmails: ['admin@example.com'] };
const makeFakeDb = (seed = {}) => makeBareFakeDb({
  'config/bootstrap': { ...BOOTSTRAP_DOC, staffEmails: ['staff@example.com'] },
  ...seed,
});
const {
  createRemoveUserCustomBadgeHandler,
  createReverseUserCustomBadgeRemovalHandler,
  createSaveOwnCustomBadgesHandler,
  applyRemoveCustomBadge,
  applySaveOwnCustomBadges,
} = require('./customBadges.cjs');

const QUIET = { warn() {}, error() {}, info() {} };
const T0 = new Date('2026-08-20T10:00:00.000Z');
const ADMIN = 'admin@example.com';

function makeRes() {
  const res = {
    statusCode: null, body: null, headers: {},
    set(n, v) { res.headers[n] = v; return res; },
    status(c) { res.statusCode = c; return res; },
    json(p) { res.body = p; return res; },
  };
  return res;
}

const auth = {
  async verifyIdToken(token) {
    const table = {
      admin: { uid: 'admin-1', email: ADMIN, email_verified: true },
      ada: { uid: 'uid-ada', email: 'attendee@example.com', email_verified: true },
      staff: { uid: 'staff-1', email: 'staff@example.com', email_verified: true },
    };
    if (!table[token]) throw new Error('invalid token');
    return table[token];
  },
};

const getConfig = async () => ({ bootstrap: { adminEmails: [ADMIN], staffEmails: ['staff@example.com'] } });

const req = (token, body, method = 'POST') => ({
  method,
  headers: token ? { authorization: `Bearer ${token}` } : {},
  body,
});

function seeded(customBadges) {
  return makeFakeDb({
    'users/uid-ada': {
      uid: 'uid-ada',
      registrationStatus: 'approved',
      customBadges,
    },
  });
}

const remove = (db) =>
  createRemoveUserCustomBadgeHandler({ db, auth, getConfig, now: () => T0, log: QUIET });

function adminLogs(db) {
  return db.ids('admin_logs').map((id) => db.read('admin_logs', id));
}

test('removes one custom badge, matching case-insensitively, and reports what went', async () => {
  const db = seeded(['First Timers', 'Scholarship']);
  const res = makeRes();
  await remove(db)(req('admin', { uid: 'uid-ada', badge: 'first timers' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.removed, 'First Timers');
  assert.deepEqual(res.body.customBadges, ['Scholarship']);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['Scholarship']);
});

test('records the removal in admin_logs with the actor on it', async () => {
  const db = seeded(['First Timers']);
  const res = makeRes();
  await remove(db)(req('admin', { uid: 'uid-ada', badge: 'First Timers' }), res);
  assert.equal(res.statusCode, 200);
  const logs = adminLogs(db);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].action, 'removeUserCustomBadge');
  assert.equal(logs[0].docPath, 'users/uid-ada');
  assert.equal(logs[0].uid, 'admin-1');
  assert.equal(logs[0].email, ADMIN);
});

test('normalizes stored and requested labels, removes every match, and records the action', async () => {
  const db = seeded([' News nerd ', 'NEWS   NERD', 'News nerds', 'Scholarship']);
  const res = makeRes();
  await remove(db)(req('admin', { uid: 'uid-ada', badge: '  news nerd  ' }), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.removed, ' News nerd ');
  assert.deepEqual(res.body.customBadges, ['News nerds', 'Scholarship']);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['News nerds', 'Scholarship']);
  const logs = adminLogs(db);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].action, 'removeUserCustomBadge');
  assert.equal(logs[0].docPath, 'users/uid-ada');
});

// #1790: the attendee list reads live, so a press can repeat one that
// already finished, or land at the same moment as another.
test('a repeated removal and two removals at once each remove and record once', async () => {
  const press = async (db) => {
    const res = makeRes();
    await remove(db)(req('admin', { uid: 'uid-ada', badge: 'First Timers' }), res);
    return res;
  };
  const db = seeded(['First Timers', 'Scholarship']);
  const first = await press(db);
  const again = await press(db);
  assert.deepEqual([first.statusCode, again.statusCode], [200, 200]);
  assert.deepEqual(again.body.customBadges, ['Scholarship']);
  assert.equal(adminLogs(db).length, 1);
  assert.equal(db.ids('custom_badge_decisions').length, 1);

  const both = seeded(['First Timers', 'Scholarship']);
  const [a, b] = await Promise.all([press(both), press(both)]);
  assert.deepEqual([a.statusCode, b.statusCode], [200, 200]);
  assert.deepEqual(both.read('users', 'uid-ada').customBadges, ['Scholarship']);
  assert.equal(adminLogs(both).length, 1);
  assert.equal(both.ids('custom_badge_decisions').length, 1);
});

test('a removal for a second open report of an already removed label marks that report removed', async () => {
  const db = seeded(['First Timers']);
  const open = { targetUid: 'uid-ada', labelKey: 'first timers', status: 'open' };
  await db.collection('custom_badge_reports').doc('rep-1').set(open);
  await db.collection('custom_badge_reports').doc('rep-2').set(open);
  const press = async (reportId) => {
    const res = makeRes();
    await remove(db)(req('admin', { uid: 'uid-ada', badge: 'First Timers', reportId }), res);
    return res;
  };
  assert.equal((await press('rep-1')).statusCode, 200);
  assert.equal((await press('rep-2')).statusCode, 200);
  assert.equal(db.read('custom_badge_reports', 'rep-2').status, 'removed');
  assert.equal(adminLogs(db).length, 2);
  // A repeat for a report already marked removed writes nothing.
  assert.equal((await press('rep-2')).statusCode, 200);
  assert.equal(adminLogs(db).length, 2);
  assert.equal(db.ids('custom_badge_decisions').length, 1);
});

test('a removal pressed after an operator reversed it is a 404, not a second block', async () => {
  const db = seeded(['First Timers']);
  await remove(db)(req('admin', { uid: 'uid-ada', badge: 'First Timers' }), makeRes());
  await reverse(db)(req('admin', { uid: 'uid-ada', badge: 'First Timers' }), makeRes());
  const stale = makeRes();
  await remove(db)(req('admin', { uid: 'uid-ada', badge: 'First Timers' }), stale);
  assert.equal(stale.statusCode, 404);
  assert.equal(db.ids('custom_badge_decisions').length, 2);
});

test('an account with no such badge answers 404 and writes no log', async () => {
  const db = seeded(['First Timers']);
  const res = makeRes();
  await remove(db)(req('admin', { uid: 'uid-ada', badge: 'missing' }), res);
  assert.equal(res.statusCode, 404);
  assert.deepEqual(adminLogs(db), []);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['First Timers']);
});

test('refuses anyone who is not an admin, and never touches the account', async () => {
  const db = seeded(['First Timers']);
  const res = makeRes();
  await remove(db)(req('ada', { uid: 'uid-ada', badge: 'First Timers' }), res);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['First Timers']);
  assert.deepEqual(adminLogs(db), []);
});

test('is POST-only and requires both a uid and a badge', async () => {
  const db = seeded(['First Timers']);
  const wrongMethod = makeRes();
  await remove(db)(req('admin', { uid: 'uid-ada', badge: 'First Timers' }, 'GET'), wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);

  const noUid = makeRes();
  await remove(db)(req('admin', { badge: 'First Timers' }), noUid);
  assert.equal(noUid.statusCode, 400);

  const noBadge = makeRes();
  await remove(db)(req('admin', { uid: 'uid-ada' }), noBadge);
  assert.equal(noBadge.statusCode, 400);
});

test('an account with no customBadges field at all answers 404, not a crash', async () => {
  const db = makeFakeDb({
    'users/uid-ada': { uid: 'uid-ada', registrationStatus: 'approved' },
  });
  const res = makeRes();
  await remove(db)(req('admin', { uid: 'uid-ada', badge: 'First Timers' }), res);
  assert.equal(res.statusCode, 404);
});

// --- ADR 0011: durable removal decisions, attendee saves, reversal ---------

const ENABLED = { customBadges: true };

function account(customBadges, extra = {}) {
  return makeFakeDb({
    'config/features': ENABLED,
    'config/badges': { categories: [], customBadgeBlockList: ['zzterm'], customBadgePolicyVersion: '1' },
    'users/uid-ada': { uid: 'uid-ada', registrationStatus: 'approved', displayName: 'Ada', customBadges },
    'users/uid-bo': { uid: 'uid-bo', registrationStatus: 'approved', customBadges: ['Bo'] },
    ...extra,
  });
}

const save = (db) => createSaveOwnCustomBadgesHandler({ db, auth, now: () => T0, log: QUIET });
const reverse = (db) =>
  createReverseUserCustomBadgeRemovalHandler({ db, auth, getConfig, now: () => T0, log: QUIET });

function decisionRows(db) {
  return db.ids('custom_badge_decisions').map((id) => db.read('custom_badge_decisions', id));
}

test('a removal records a private decision row and blocks the folded label', async () => {
  const db = account(['News Nerd', 'Reader']);
  const res = makeRes();
  await remove(db)(req('staff', { uid: 'uid-ada', badge: 'news nerd', reason: 'listed-term', reportId: 'rep-1' }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['Reader']);
  assert.deepEqual(db.read('custom_badge_blocks', 'uid-ada').labels, ['news nerd']);
  const rows = decisionRows(db);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    uid: 'uid-ada',
    label: 'news nerd',
    action: 'removed',
    reason: 'listed-term',
    actorUid: 'staff-1',
    at: T0,
    policyVersion: '1',
    reportId: 'rep-1',
  });
  assert.equal(db.read('users_public', 'uid-ada'), undefined);
});

test('a removal reason outside the fixed list is refused', async () => {
  const db = account(['News Nerd']);
  const res = makeRes();
  await remove(db)(req('admin', { uid: 'uid-ada', badge: 'News Nerd', reason: 'rude words' }), res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['News Nerd']);
  assert.deepEqual(decisionRows(db), []);
});

test('a save refuses unauthenticated calls and another account as the target', async () => {
  const db = account(['Reader']);
  const anonymous = makeRes();
  await save(db)(req(null, { customBadges: ['Writer'] }), anonymous);
  assert.equal(anonymous.statusCode, 401);

  const foreign = makeRes();
  await save(db)(req('ada', { uid: 'uid-bo', customBadges: ['Writer'] }), foreign);
  assert.equal(foreign.statusCode, 403);
  assert.deepEqual(db.read('users', 'uid-bo').customBadges, ['Bo']);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['Reader']);
});

test('a save stores accepted labels in NFC and refuses a blocked one by index', async () => {
  const db = account([]);
  const ok = makeRes();
  await save(db)(req('ada', { uid: 'uid-ada', customBadges: ['Badminton', 'Café', 'Impressionist'] }), ok);
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['Badminton', 'Café', 'Impressionist']);
  assert.equal(db.read('users', 'uid-ada').displayName, 'Ada');

  for (const label of ['admin123', '\u{1D400}dmin', 'Ａdmin', 'ad min', 'zzterm']) {
    const res = makeRes();
    await save(db)(req('ada', { customBadges: ['Badminton', label] }), res);
    assert.equal(res.statusCode, 400, label);
    assert.equal(res.body.error.code, 'custom-badge-blocked');
    assert.equal(res.body.error.index, 1);
    assert.match(res.body.error.message, /^Custom badge 2 .*then save again\.$/);
  }
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['Badminton', 'Café', 'Impressionist']);
});

test('a removed label cannot be saved again until an operator reverses the removal', async () => {
  const db = account(['News Nerd']);
  await remove(db)(req('staff', { uid: 'uid-ada', badge: 'News Nerd' }), makeRes());

  const blocked = makeRes();
  await save(db)(req('ada', { customBadges: ['NEWS nerd'] }), blocked);
  assert.equal(blocked.statusCode, 400);
  assert.equal(blocked.body.error.code, 'custom-badge-removed');
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, []);

  const staffReversal = makeRes();
  await reverse(db)(req('staff', { uid: 'uid-ada', badge: 'News Nerd' }), staffReversal);
  assert.equal(staffReversal.statusCode, 403);

  const reversal = makeRes();
  await reverse(db)(req('admin', { uid: 'uid-ada', badge: 'news nerd' }), reversal);
  assert.equal(reversal.statusCode, 200);
  assert.deepEqual(db.read('custom_badge_blocks', 'uid-ada').labels, []);
  assert.deepEqual(decisionRows(db).map((row) => row.action).sort(), ['removed', 'reversed']);
  assert.ok(adminLogs(db).some((row) => row.action === 'reverseUserCustomBadgeRemoval'));

  const again = makeRes();
  await save(db)(req('ada', { customBadges: ['News Nerd'] }), again);
  assert.equal(again.statusCode, 200);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['News Nerd']);
});

test('reversing a label with no current removal answers 404', async () => {
  const db = account(['Reader']);
  const res = makeRes();
  await reverse(db)(req('admin', { uid: 'uid-ada', badge: 'Reader' }), res);
  assert.equal(res.statusCode, 404);
  assert.deepEqual(decisionRows(db), []);
});

test('repeated and concurrent reversals each answer 200 and record once', async () => {
  const db = account(['News Nerd']);
  await remove(db)(req('staff', { uid: 'uid-ada', badge: 'News Nerd' }), makeRes());

  const answers = [makeRes(), makeRes(), makeRes()];
  const body = { uid: 'uid-ada', badge: 'News Nerd' };
  await Promise.all(answers.slice(0, 2).map((res) => reverse(db)(req('admin', body), res)));
  await reverse(db)(req('admin', body), answers[2]);
  for (const res of answers) {
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true, uid: 'uid-ada', reversed: 'news nerd' });
  }
  assert.equal(decisionRows(db).filter((row) => row.action === 'reversed').length, 1);
  assert.equal(adminLogs(db).filter((row) => row.action === 'reverseUserCustomBadgeRemoval').length, 1);

  // A later removal is a new decision: it blocks again and can be reversed again.
  await save(db)(req('ada', { customBadges: ['News Nerd'] }), makeRes());
  await remove(db)(req('staff', { uid: 'uid-ada', badge: 'News Nerd' }), makeRes());
  assert.deepEqual(db.read('custom_badge_blocks', 'uid-ada').labels, ['news nerd']);
  await reverse(db)(req('admin', body), makeRes());
  assert.deepEqual(db.read('custom_badge_blocks', 'uid-ada').labels, []);
  assert.equal(decisionRows(db).filter((row) => row.action === 'reversed').length, 2);
});

test('a report of a removal already reversed from the record is marked reversed', async () => {
  const db = account(['News Nerd'], {
    'custom_badge_reports/rep-1': { targetUid: 'uid-ada', label: 'News Nerd', labelKey: 'news nerd', reporterUid: 'uid-bo', status: 'open' },
  });
  await remove(db)(req('staff', { uid: 'uid-ada', badge: 'News Nerd', reportId: 'rep-1' }), makeRes());
  await reverse(db)(req('admin', { uid: 'uid-ada', badge: 'News Nerd' }), makeRes());
  assert.equal(db.read('custom_badge_reports', 'rep-1').status, 'removed');

  const res = makeRes();
  await reverse(db)(req('admin', { uid: 'uid-ada', badge: 'News Nerd', reportId: 'rep-1' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('custom_badge_reports', 'rep-1').status, 'reversed');
  assert.equal(decisionRows(db).filter((row) => row.action === 'reversed').length, 1);
});

test('a stale save racing a staff removal retries and cannot revive the label', async () => {
  const db = account(['News Nerd']);
  // The attendee's form still shows the label and adds another. Their save
  // reads the account first; the removal commits before the save does.
  db.beforeCommit = () => applyRemoveCustomBadge({
    db, uid: 'uid-ada', badge: 'News Nerd', actor: { uid: 'staff-1' }, now: () => T0,
  });
  const result = await applySaveOwnCustomBadges({
    db, uid: 'uid-ada', requested: ['News Nerd', 'Reader'], now: () => T0,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'custom-badge-removed');
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, []);
  assert.deepEqual(db.read('custom_badge_blocks', 'uid-ada').labels, ['news nerd']);
});

test('a removal racing a save removes the label the save just wrote', async () => {
  const db = account([]);
  db.beforeCommit = () => applySaveOwnCustomBadges({
    db, uid: 'uid-ada', requested: ['News Nerd'], now: () => T0,
  });
  const result = await applyRemoveCustomBadge({
    db, uid: 'uid-ada', badge: 'News Nerd', actor: { uid: 'staff-1' }, now: () => T0,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, []);
  assert.deepEqual(db.read('custom_badge_blocks', 'uid-ada').labels, ['news nerd']);
});

test('with the feature off a save may remove labels but not add them', async () => {
  const db = account(['Reader', 'Writer'], { 'config/features': { customBadges: false } });
  const added = makeRes();
  await save(db)(req('ada', { customBadges: ['Reader', 'Writer', 'Editor'] }), added);
  assert.equal(added.statusCode, 409);
  assert.equal(added.body.error.code, 'custom-badges-off');

  const removed = makeRes();
  await save(db)(req('ada', { customBadges: ['Writer'] }), removed);
  assert.equal(removed.statusCode, 200);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['Writer']);

  const cleared = makeRes();
  await save(db)(req('ada', { customBadges: [] }), cleared);
  assert.equal(cleared.statusCode, 200);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, []);
});

test('an unreadable policy refuses additions with a try-later answer and never a removal', async () => {
  const db = account(['Reader', 'Writer']);
  const readPolicy = async () => { throw new Error('firestore down'); };
  const added = await applySaveOwnCustomBadges({ db, uid: 'uid-ada', requested: ['Reader', 'New'], readPolicy });
  assert.equal(added.status, 503);
  assert.equal(added.code, 'policy-unavailable');
  assert.match(added.message, /Try saving again later\./);
  const removed = await applySaveOwnCustomBadges({ db, uid: 'uid-ada', requested: ['Reader'], readPolicy });
  assert.equal(removed.ok, true);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['Reader']);
});

test('a retained label a list change now blocks stays while the attendee adds another', async () => {
  const db = account(['Old term'], {
    'config/badges': { categories: [], customBadgeBlockList: ['old term'] },
  });
  const res = makeRes();
  await save(db)(req('ada', { customBadges: ['Old term', 'Reader'] }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['Old term', 'Reader']);
});

test('a save with no change writes nothing', async () => {
  const db = account(['Reader']);
  const before = db.writes.length;
  const res = makeRes();
  await save(db)(req('ada', { customBadges: ['Reader'] }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.writes.length, before);
});

test('a save body that is not a short list is refused', async () => {
  const db = account([]);
  for (const customBadges of [undefined, 'Reader', [1], Array(13).fill('x'), ['x'.repeat(201)]]) {
    const res = makeRes();
    await save(db)(req('ada', { customBadges }), res);
    assert.equal(res.statusCode, 400, JSON.stringify(customBadges)?.slice(0, 40));
  }
});

test('a save writes the selected visibility in the same transaction as the badges', async () => {
  const db = account(['Reader']);
  await db.collection('users').doc('uid-ada').set({ profileVisibility: 'public' }, { merge: true });
  let seen = null;
  db.beforeCommit = () => { seen = db.read('users', 'uid-ada'); };
  const res = makeRes();
  await save(db)(req('ada', { customBadges: ['Reader', 'News nerd'], profileVisibility: 'private' }), res);
  assert.equal(res.statusCode, 200);
  // Nothing applied before the commit, then both fields together.
  assert.deepEqual([seen.profileVisibility, seen.customBadges], ['public', ['Reader']]);
  const after = db.read('users', 'uid-ada');
  assert.deepEqual([after.profileVisibility, after.customBadges], ['private', ['Reader', 'News nerd']]);
});

test('a refused badge leaves the visibility unchanged too', async () => {
  const db = account(['Reader']);
  await db.collection('users').doc('uid-ada').set({ profileVisibility: 'public' }, { merge: true });
  const res = makeRes();
  await save(db)(req('ada', { customBadges: ['Reader', 'admin1'], profileVisibility: 'private' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(db.read('users', 'uid-ada').profileVisibility, 'public');
});

test('a save checks the selected visibility like the rules do', async () => {
  const db = account(['Reader']);
  const invalid = makeRes();
  await save(db)(req('ada', { customBadges: ['Reader'], profileVisibility: 'everyone' }), invalid);
  assert.equal(invalid.statusCode, 400);

  const toPublic = makeRes();
  await save(db)(req('ada', { customBadges: ['Reader', 'Writer'], profileVisibility: 'public' }), toPublic);
  assert.equal(toPublic.statusCode, 403);
  assert.equal(toPublic.body.error.code, 'public-profiles-off');
  assert.deepEqual(db.read('users', 'uid-ada').customBadges, ['Reader']);

  const allowed = account(['Reader'], { 'config/features': { ...ENABLED, publicAttendeeProfiles: true } });
  const ok = makeRes();
  await save(allowed)(req('ada', { customBadges: ['Reader', 'Writer'], profileVisibility: 'public' }), ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(allowed.read('users', 'uid-ada').profileVisibility, 'public');
});

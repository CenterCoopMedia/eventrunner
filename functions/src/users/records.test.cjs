'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { waitingIdOf } = require('../cms/representativeGrants.cjs');
const { makeFakeDb: makeBareFakeDb } = require('../cms/firestoreFake.cjs');
const {
  ORGANIZER_OWNED_FIELDS,
  PER_ACCOUNT_STORES,
  createUpdateAttendeeHandler,
  createDeleteAttendeeHandler,
  internals: { MAX_RELEASED_CLAIMS, DELETE_INCOMPLETE_MESSAGE },
} = require('./records.cjs');
const { internals: { rateLimitIdFor } } = require('../sessions/pitches.cjs');

// requireAdmin reads config/bootstrap LIVE and fails closed on an absent
// document, so every fake carries it. The delete's admin guard reads the
// same document inside its transaction.
const ADMIN = 'admin@example.com';
const STAFF = 'staff@example.com';
const OTHER_OPERATOR = 'owner@example.com';
const BOOTSTRAP_DOC = { adminEmails: [ADMIN, OTHER_OPERATOR], staffEmails: [STAFF] };
const makeFakeDb = (seed = {}) => makeBareFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC, ...seed });

const QUIET = { warn() {}, error() {}, info() {} };
const T0 = new Date('2026-09-23T10:00:00.000Z');
const getConfig = async () => ({ bootstrap: BOOTSTRAP_DOC, features: {} });

function makeRes() {
  const res = {
    statusCode: null, body: null, headers: {},
    set(n, v) { res.headers[n] = v; return res; },
    status(c) { res.statusCode = c; return res; },
    json(p) { res.body = p; return res; },
  };
  return res;
}

const TOKENS = {
  admin: { uid: 'admin-1', email: ADMIN, email_verified: true },
  staff: { uid: 'staff-1', email: STAFF, email_verified: true },
  ada: { uid: 'uid-ada', email: 'ada@example.com', email_verified: true },
  'admin-unverified': { uid: 'admin-1', email: ADMIN, email_verified: false },
};

function notFoundError() {
  const err = new Error('There is no user record corresponding to the provided identifier.');
  err.code = 'auth/user-not-found';
  return err;
}

/**
 * Firebase Auth, as far as these handlers use it: token checks, and the
 * sign-in records a delete reads and removes. `failDeleteOnce` makes the
 * next deleteUser throw.
 */
function makeAuth(signIns = { 'uid-ada': 'ada@example.com' }) {
  const users = new Map(Object.entries(signIns));
  const auth = {
    users,
    failDeleteOnce: false,
    deleted: [],
    async verifyIdToken(token, checkRevoked = false) {
      if (!TOKENS[token]) throw new Error('invalid token');
      // A token outlives deleteUser until the caller asks Auth to check the
      // account. Only a uid this fake has removed is revoked. The admin
      // account is not in the attendee sign-in map, and that absence is not
      // a deleted account.
      const uid = TOKENS[token].uid;
      if (checkRevoked && auth.deleted.includes(uid)) throw notFoundError();
      return TOKENS[token];
    },
    async getUser(uid) {
      if (!users.has(uid)) throw notFoundError();
      return { uid, email: users.get(uid) };
    },
    async deleteUser(uid) {
      if (auth.failDeleteOnce) {
        auth.failDeleteOnce = false;
        throw new Error('auth unavailable');
      }
      if (!users.has(uid)) throw notFoundError();
      users.delete(uid);
      auth.deleted.push(uid);
    },
  };
  return auth;
}

/** Cloud Storage, as far as the photo sweep uses it. */
function makeBucket(paths = []) {
  const files = new Set(paths);
  const bucket = {
    files,
    failDeleteOnce: false,
    listings: [],
    async getFiles({ prefix, maxResults, autoPaginate }) {
      bucket.listings.push({ prefix, maxResults, autoPaginate });
      const names = [...files].filter((path) => path.startsWith(prefix));
      const page = autoPaginate === false && maxResults ? names.slice(0, maxResults) : names;
      return [page.map((name) => ({
        name,
        async delete() {
          if (bucket.failDeleteOnce) {
            bucket.failDeleteOnce = false;
            throw new Error('storage unavailable');
          }
          files.delete(name);
        },
      }))];
    },
  };
  return bucket;
}

const req = (token, body, method = 'POST') => ({
  method,
  headers: token ? { authorization: `Bearer ${token}` } : {},
  body,
});

function account(overrides = {}) {
  return {
    uid: 'uid-ada',
    email: 'ada@example.com',
    displayName: 'Ada Quill',
    organization: 'The Weekly Ledger',
    registrationStatus: 'approved',
    approvalSource: 'admin',
    speakerId: null,
    profileVisibility: 'public',
    ...overrides,
  };
}

function adminLogs(db) {
  return db.ids('admin_logs').map((id) => db.read('admin_logs', id));
}

// ---------------------------------------------------------------------------
// updateAttendee
// ---------------------------------------------------------------------------

async function update(db, body, token = 'admin') {
  const res = makeRes();
  await createUpdateAttendeeHandler({ db, auth: makeAuth(), getConfig, now: () => T0, log: QUIET })(
    req(token, body),
    res,
  );
  return res;
}

test('pastAttendance is the one organizer-owned field', () => {
  assert.deepEqual(ORGANIZER_OWNED_FIELDS, ['pastAttendance']);
});

test('updateAttendee writes only pastAttendance and updatedAt, trimmed', async () => {
  const db = makeFakeDb({ 'users/uid-ada': account() });
  const before = db.read('users', 'uid-ada');

  const res = await update(db, { uid: 'uid-ada', pastAttendance: [' 2024 ', '2025 edition'] });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, uid: 'uid-ada', pastAttendance: ['2024', '2025 edition'] });
  assert.deepEqual(db.read('users', 'uid-ada'), {
    ...before,
    pastAttendance: ['2024', '2025 edition'],
    updatedAt: T0,
  });
  assert.deepEqual(
    db.writes.filter((write) => write.path.startsWith('users/')),
    [{ type: 'set', path: 'users/uid-ada' }],
  );
});

test('an empty list is stored as an empty list', async () => {
  const db = makeFakeDb({ 'users/uid-ada': account({ pastAttendance: ['2024'] }) });
  const res = await update(db, { uid: 'uid-ada', pastAttendance: [] });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.read('users', 'uid-ada').pastAttendance, []);
});

test('updateAttendee refuses each invalid list with the field named, and writes nothing', async () => {
  const db = makeFakeDb({ 'users/uid-ada': account() });
  const long = 'x'.repeat(41);
  for (const [pastAttendance, message] of [
    [undefined, 'pastAttendance: must be a list of editions.'],
    ['2024', 'pastAttendance: must be a list of editions.'],
    [Array.from({ length: 21 }, (_, i) => `${2000 + i}`), 'pastAttendance: at most 20 editions.'],
    [['2024', 2025], 'pastAttendance: every edition must be text.'],
    [['2024', '   '], 'pastAttendance: an edition cannot be blank.'],
    [['2024\n2025'], 'pastAttendance: an edition cannot contain a line break, a tab, or another control character.'],
    [['20\t24'], 'pastAttendance: an edition cannot contain a line break, a tab, or another control character.'],
    [[long], `pastAttendance: "${'x'.repeat(40)}…" is longer than 40 characters.`],
    [['Spring 2024', 'spring 2024'], 'pastAttendance: "spring 2024" is listed twice.'],
  ]) {
    const res = await update(db, { uid: 'uid-ada', pastAttendance });
    assert.equal(res.statusCode, 400, JSON.stringify(pastAttendance));
    assert.equal(res.body.error.message, message);
  }
  // 40 characters and 20 entries are inside the limits.
  const edge = await update(db, {
    uid: 'uid-ada',
    pastAttendance: ['y'.repeat(40), ...Array.from({ length: 19 }, (_, i) => `${2000 + i}`)],
  });
  assert.equal(edge.statusCode, 200);
});

test('updateAttendee refuses any other key by name, an attendee-owned field included', async () => {
  const db = makeFakeDb({ 'users/uid-ada': account() });
  for (const key of ['displayName', 'registrationStatus', 'speakerId', 'role']) {
    const res = await update(db, { uid: 'uid-ada', pastAttendance: [], [key]: 'x' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error.message, `${key}: cannot be set here. Only pastAttendance is an organizer field.`);
  }
  assert.equal(db.read('users', 'uid-ada').pastAttendance, undefined);
  assert.equal(db.read('users', 'uid-ada').displayName, 'Ada Quill');

  const noUid = await update(db, { pastAttendance: [] });
  assert.equal(noUid.statusCode, 400);
  assert.equal(noUid.body.error.message, 'uid: is required.');
});

test('updateAttendee: 404 for an absent account, never a created one', async () => {
  const db = makeFakeDb();
  const res = await update(db, { uid: 'uid-nobody', pastAttendance: ['2024'] });
  assert.equal(res.statusCode, 404);
  assert.equal(db.read('users', 'uid-nobody'), undefined);
  assert.deepEqual(adminLogs(db), []);
});

test('updateAttendee refuses a wrong method, a stranger, an attendee, and an unverified admin', async () => {
  const db = makeFakeDb({ 'users/uid-ada': account() });
  const body = { uid: 'uid-ada', pastAttendance: ['2024'] };
  const wrong = makeRes();
  await createUpdateAttendeeHandler({ db, auth: makeAuth(), getConfig, log: QUIET })(req('admin', body, 'GET'), wrong);
  assert.equal(wrong.statusCode, 405);
  assert.equal((await update(db, body, null)).statusCode, 401);
  assert.equal((await update(db, body, 'ada')).statusCode, 403);
  assert.equal((await update(db, body, 'admin-unverified')).statusCode, 403);
  assert.equal(db.read('users', 'uid-ada').pastAttendance, undefined);
});

test('updateAttendee admits staff and writes an audit row', async () => {
  const db = makeFakeDb({ 'users/uid-ada': account() });
  const res = await update(db, { uid: 'uid-ada', pastAttendance: ['2024'] }, 'staff');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(adminLogs(db), [{
    action: 'updateAttendee',
    docPath: 'users/uid-ada',
    uid: 'staff-1',
    email: STAFF,
    at: T0,
  }]);
});

// ---------------------------------------------------------------------------
// deleteAttendee
// ---------------------------------------------------------------------------

/**
 * An attendee with something in every per-account store: a directory
 * profile, a schedule share, two saved sessions (one counter at 0 already,
 * to prove the floor), a note, a claimed ticket, a profile photo — and a
 * neighbour whose data must survive untouched.
 */
async function fullySeeded(overrides = {}) {
  const db = makeFakeDb({
    'users/uid-ada': account(overrides),
    'users_public/uid-ada': { displayName: 'Ada Quill', profileVisibility: 'public' },
    'ticket_access_grants/uid-ada': { policyRevision: 1, resources: { directory: true } },
    'schedule_shares/uid-ada': { sessionIds: ['s1', 's2'], scheduleVisibility: 'public' },
    'calendar_addresses/uid-ada': { code: 'fixture' },
    'sessionBookmarks/s1': { count: 3 },
    'sessionBookmarks/s2': { count: 0 },
    'tickets/tkt-1': { email: 'ada@example.com', status: 'valid', claimedByUid: 'uid-ada', claimedAt: T0 },
    'tickets/tkt-2': { email: 'bo@example.com', status: 'valid', claimedByUid: 'uid-bo', claimedAt: T0 },
    'users/uid-bo': account({ uid: 'uid-bo', email: 'bo@example.com', displayName: 'Bo Reyes' }),
    'users_public/uid-bo': { displayName: 'Bo Reyes', profileVisibility: 'public' },
    // Two change requests and a rate-limit window each (issue #188).
    'change_requests/cr-ada-1': { message: 'Fix the map.', status: 'new', uid: 'uid-ada', email: 'ada@example.com' },
    'change_requests/cr-ada-2': { message: 'Add a room.', status: 'done', uid: 'uid-ada', email: 'ada@example.com' },
    'change_requests/cr-bo-1': { message: 'Keep me.', status: 'new', uid: 'uid-bo', email: 'bo@example.com' },
    'request_screenshots/change_requests-cr-ada-1-0': { uid: 'uid-ada' },
    'request_screenshots/change_requests-cr-bo-1-0': { uid: 'uid-bo' },
    'profile_photo_uploads/uid-ada': { slots: {}, count: 2 },
    'change_request_rate_limits/uid-ada': { requests: [T0.getTime()], updatedAt: T0 },
    'change_request_rate_limits/uid-bo': { requests: [T0.getTime()], updatedAt: T0 },
    // Organization representative access and a queued edit each (issue #334).
    'organization_representatives/uid-ada': { uid: 'uid-ada', organizationId: 'beacon-fund' },
    'organization_representatives/uid-bo': { uid: 'uid-bo', organizationId: 'tide-media' },
    'organization_edit_requests/beacon-fund': { organizationId: 'beacon-fund', fields: { bio: 'x' }, submittedByUid: 'uid-ada' },
    'organization_edit_requests/tide-media': { organizationId: 'tide-media', fields: { bio: 'y' }, submittedByUid: 'uid-bo' },
    // Registration answers (ADR 0008 §4): Ada's go with her; Bo's stay.
    'ticket_answers/t-ada': { ticketId: 't-ada', uid: 'uid-ada', answers: { accessNeeds: 'Step-free stage.' } },
    'ticket_answers/t-bo': { ticketId: 't-bo', uid: 'uid-bo', answers: {} },
    // Session pitches and the pitch rate-limit row, keyed by a hash of the uid.
    'session_pitches/p-ada-1': { title: 'Data desks', uid: 'uid-ada', email: 'ada@example.com', status: 'new' },
    'session_pitches/p-ada-2': { title: 'Shared tips', uid: 'uid-ada', email: 'ada@example.com', status: 'declined' },
    'session_pitches/p-bo-1': { title: 'Keep me', uid: 'uid-bo', email: 'bo@example.com', status: 'new' },
    [`session_pitch_rate_limits/${rateLimitIdFor('uid-ada')}`]: { requests: [T0.getTime()], updatedAt: T0 },
    [`session_pitch_rate_limits/${rateLimitIdFor('uid-bo')}`]: { requests: [T0.getTime()], updatedAt: T0 },
    // The attendee feed (issue #506). Ada's root and her reply to Bo go with
    // her. Bo's root, Bo's reply under Ada's root, and a tombstone with no
    // author stay. Each sent one report; Bo's report of Ada's post stays.
    'social_posts/sp-ada-root': { state: 'active', authorUid: 'uid-ada', text: 'Who is at the data desk?', createdAt: T0, parentPostId: null },
    'social_posts/sp-ada-reply': { state: 'active', authorUid: 'uid-ada', text: 'Me too.', createdAt: T0, parentPostId: 'sp-bo-root' },
    'social_posts/sp-bo-root': { state: 'active', authorUid: 'uid-bo', text: 'Lunch at noon.', createdAt: T0, parentPostId: null },
    'social_posts/sp-bo-reply': { state: 'active', authorUid: 'uid-bo', text: 'At the desk.', createdAt: T0, parentPostId: 'sp-ada-root' },
    'social_posts/sp-gone': { state: 'removed', parentPostId: null, createdAt: T0, removedAt: T0 },
    'social_reports/sr-ada-1': { postId: 'sp-bo-root', reporterUid: 'uid-ada', createdAt: T0 },
    'social_reports/sr-bo-1': { postId: 'sp-ada-root', reporterUid: 'uid-bo', createdAt: T0 },
    'social_post_rate_limits/uid-ada': { requests: [T0.getTime()], updatedAt: T0 },
    'social_post_rate_limits/uid-bo': { requests: [T0.getTime()], updatedAt: T0 },
    // Custom badge removal decisions (ADR 0011): Ada's go with her account.
    'custom_badge_blocks/uid-ada': { uid: 'uid-ada', labels: ['news nerd'], updatedAt: T0 },
    'custom_badge_blocks/uid-bo': { uid: 'uid-bo', labels: ['bo'], updatedAt: T0 },
    'custom_badge_decisions/cbd-ada-1': { uid: 'uid-ada', label: 'news nerd', action: 'removed', reason: 'other', actorUid: 'admin-1', at: T0, policyVersion: null, reportId: null },
    'custom_badge_decisions/cbd-bo-1': { uid: 'uid-bo', label: 'bo', action: 'removed', reason: 'other', actorUid: 'admin-1', at: T0, policyVersion: null, reportId: null },
    'custom_badge_reports/cbr-ada-bo': { targetUid: 'uid-bo', label: 'Bo', labelKey: 'bo', reporterUid: 'uid-ada', createdAt: T0, status: 'open' },
    'custom_badge_reports/cbr-bo-ada': { targetUid: 'uid-ada', label: 'Ada', labelKey: 'ada', reporterUid: 'uid-bo', createdAt: T0, status: 'open' },
    'custom_badge_reports/cbr-bo-cy': { targetUid: 'uid-cy', label: 'Cy', labelKey: 'cy', reporterUid: 'uid-bo', createdAt: T0, status: 'open' },
    'custom_badge_report_rate_limits/uid-ada': { requests: [T0.getTime()], updatedAt: T0 },
    'custom_badge_report_rate_limits/uid-bo': { requests: [T0.getTime()], updatedAt: T0 },
  });
  await db.collection('users/uid-ada/bookmarks').doc('s1').set({ bookmarkedAt: T0 });
  await db.collection('users/uid-ada/bookmarks').doc('s2').set({ bookmarkedAt: T0 });
  await db.collection('users/uid-ada/sessionNotes').doc('s1').set({ text: 'Ask about the dataset.' });
  await db.collection('users/uid-ada/notifications').doc('sp-bo-reply').set({
    kind: 'post_reply', rootPostId: 'sp-ada-root', replyPostId: 'sp-bo-reply', createdAt: T0, readAt: null,
  });
  await db.collection('users/uid-ada/notifications').doc('sp-bo-reply-2').set({
    kind: 'post_reply', rootPostId: 'sp-ada-root', replyPostId: 'sp-bo-reply-2', createdAt: T0, readAt: T0,
  });
  await db.collection('users/uid-bo/bookmarks').doc('s1').set({ bookmarkedAt: T0 });
  await db.collection('users/uid-bo/sessionNotes').doc('s1').set({ text: 'Keep me.' });
  await db.collection('users/uid-bo/notifications').doc('sp-ada-reply').set({
    kind: 'post_reply', rootPostId: 'sp-bo-root', replyPostId: 'sp-ada-reply', createdAt: T0, readAt: null,
  });
  return db;
}

function deps(db, { auth = makeAuth({ 'uid-ada': 'ada@example.com', 'uid-bo': 'bo@example.com' }), bucket } = {}) {
  const files = bucket ?? makeBucket([
    'profile-photos/uid-ada/photo.jpg',
    'profile-photos/uid-ada/photo-small.jpg',
    'profile-photos/uid-bo/photo.jpg',
  ]);
  return { db, auth, bucket: files, getConfig, getBucket: () => files, now: () => T0, log: QUIET };
}

/** A delete from a screen that shows the account as stored now, unless the test names what it showed. */
async function remove(d, uid = 'uid-ada', token = 'admin', expected = undefined) {
  const res = makeRes();
  const stored = expected ? null : (await d.db.collection('users').doc(uid).get()).data();
  const shown = expected ?? { registrationStatus: stored?.registrationStatus ?? null, approvalSource: stored?.approvalSource ?? null };
  await createDeleteAttendeeHandler(d)(req(token, { uid, expected: shown }), res);
  return res;
}

/** A delete that found nothing left: it succeeds and removes nothing. */
function assertNothingRemoved(res) {
  assert.equal(res.statusCode, 200);
  assert.ok(Object.values(res.body.removed).every((count) => count === 0), JSON.stringify(res.body.removed));
}

/** Assert that nothing of uid-ada was touched. */
function assertUntouched(d) {
  const { db, auth, bucket } = d;
  assert.ok(db.read('users', 'uid-ada'));
  assert.ok(db.read('users_public', 'uid-ada'));
  assert.ok(db.read('schedule_shares', 'uid-ada'));
  assert.deepEqual(db.ids('users/uid-ada/bookmarks').sort(), ['s1', 's2']);
  assert.deepEqual(db.ids('users/uid-ada/sessionNotes'), ['s1']);
  assert.deepEqual(db.ids('users/uid-ada/notifications').sort(), ['sp-bo-reply', 'sp-bo-reply-2']);
  assert.equal(db.read('sessionBookmarks', 's1').count, 3);
  assert.equal(db.read('tickets', 'tkt-1').claimedByUid, 'uid-ada');
  assert.ok(auth.users.has('uid-ada'));
  assert.ok(bucket.files.has('profile-photos/uid-ada/photo.jpg'));
  assert.ok(db.read('change_requests', 'cr-ada-1'));
  assert.ok(db.read('change_request_rate_limits', 'uid-ada'));
  assert.ok(db.read('organization_representatives', 'uid-ada'));
  assert.ok(db.read('organization_edit_requests', 'beacon-fund'));
  assert.ok(db.read('session_pitches', 'p-ada-1'));
  assert.ok(db.read('session_pitch_rate_limits', rateLimitIdFor('uid-ada')));
  assert.ok(db.read('social_posts', 'sp-ada-root'));
  assert.ok(db.read('social_reports', 'sr-ada-1'));
  assert.deepEqual(adminLogs(db), []);
}

/** Assert that the neighbour's data survived a delete of uid-ada. */
function assertNeighbourKept({ db, auth, bucket }) {
  assert.ok(db.read('users', 'uid-bo'));
  assert.ok(db.read('users_public', 'uid-bo'));
  assert.deepEqual(db.ids('users/uid-bo/bookmarks'), ['s1']);
  assert.deepEqual(db.ids('users/uid-bo/sessionNotes'), ['s1']);
  assert.deepEqual(db.ids('users/uid-bo/notifications'), ['sp-ada-reply']);
  assert.equal(db.read('tickets', 'tkt-2').claimedByUid, 'uid-bo');
  assert.ok(auth.users.has('uid-bo'));
  assert.ok(bucket.files.has('profile-photos/uid-bo/photo.jpg'));
  assert.ok(db.read('change_requests', 'cr-bo-1'));
  assert.ok(db.read('change_request_rate_limits', 'uid-bo'));
  assert.ok(db.read('organization_representatives', 'uid-bo'));
  assert.ok(db.read('organization_edit_requests', 'tide-media'));
  assert.ok(db.read('ticket_answers', 't-bo'));
  assert.ok(db.read('session_pitches', 'p-bo-1'));
  assert.ok(db.read('session_pitch_rate_limits', rateLimitIdFor('uid-bo')));
  assert.ok(db.read('social_posts', 'sp-bo-root'));
  assert.ok(db.read('social_posts', 'sp-bo-reply'));
  assert.ok(db.read('social_reports', 'sr-bo-1'));
}

test('the per-account store list is one named constant the delete reads', () => {
  assert.deepEqual(
    PER_ACCOUNT_STORES.map((store) => store.collection ?? store.subcollection ?? store.prefix),
    [
      'users_public', 'schedule_shares', 'calendar_addresses', 'organization_representatives', 'tickets', 'bookmarks',
      'sessionNotes', 'notifications', 'profile-photos', 'profile_photo_uploads', 'ticket_access_grants', 'change_requests', 'request_screenshots', 'change_request_rate_limits',
      'organization_edit_requests', 'ticket_answers', 'session_pitch_rate_limits', 'session_pitches',
      'social_posts', 'social_reports', 'social_post_rate_limits', 'custom_badge_blocks', 'custom_badge_decisions',
      'custom_badge_reports', 'custom_badge_reports', 'custom_badge_report_rate_limits',
    ],
  );
  assert.ok(Object.isFrozen(PER_ACCOUNT_STORES));
  // The account itself, the audit row, two waiting grants, and the four directory documents.
  assert.equal(MAX_RELEASED_CLAIMS, 492);
});

// Issue #1780: in the first step, because after it nothing holds the address.
test('a delete removes the access that waits for either address of the account, also when the sweep fails', async () => {
  const d = deps(await fullySeeded());
  const { db, auth } = d;
  const grants = db.collection('organization_representatives');
  const signInEmail = 'ada.new@example.com';
  auth.users.set('uid-ada', signInEmail);
  auth.deleteUser = async () => { throw new Error('the sign-in service is down'); };
  for (const email of ['ada@example.com', signInEmail, 'cy@example.com']) {
    await grants.doc(waitingIdOf(email)).set({ waiting: true, email, organizationId: 'beacon-fund' });
  }
  assert.equal((await remove(d)).statusCode, 500);
  assert.deepEqual(db.ids('organization_representatives').sort(), ['uid-bo', waitingIdOf('cy@example.com')]);
});

test('a delete removes every per-account store, lowers counts to no less than 0, and releases tickets', async () => {
  const d = deps(await fullySeeded());
  const { db, auth, bucket } = d;

  const res = await remove(d);

  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, {
    ok: true,
    uid: 'uid-ada',
    removed: {
      tickets: 1, bookmarks: 2, notes: 1, notifications: 2, photos: 2, photoUploads: 1, changeRequests: 2,
      requestScreenshots: 1,
      ticketResourceGrants: 1,
      changeRequestLimits: 1, organizationEdits: 1, registrationAnswers: 1, sessionPitches: 2, sessionPitchLimits: 1,
      socialPosts: 2, socialReports: 1, socialPostLimits: 1, customBadgeBlocks: 1, customBadgeDecisions: 1,
      customBadgeReportsSent: 1, customBadgeReportsReceived: 1, customBadgeReportLimits: 1,
    },
  });
  assert.equal(db.read('custom_badge_blocks', 'uid-ada'), undefined);
  assert.ok(db.read('custom_badge_blocks', 'uid-bo'));
  assert.deepEqual(db.ids('custom_badge_decisions'), ['cbd-bo-1']);
  // Reports Ada sent and reports about Ada's badges go; Bo's report about
  // another attendee stays.
  assert.deepEqual(db.ids('custom_badge_reports'), ['cbr-bo-cy']);
  assert.equal(db.read('custom_badge_report_rate_limits', 'uid-ada'), undefined);
  assert.ok(db.read('custom_badge_report_rate_limits', 'uid-bo'));
  // Feed: Ada's active rows and her report go. Bo's rows, Bo's reply under
  // Ada's removed root, the authorless tombstone, and Bo's report stay.
  assert.deepEqual(db.ids('social_posts').sort(), ['sp-bo-reply', 'sp-bo-root', 'sp-gone']);
  assert.deepEqual(db.ids('social_reports'), ['sr-bo-1']);
  assert.deepEqual(db.ids('social_post_rate_limits'), ['uid-bo']);
  assert.equal(db.read('ticket_answers', 't-ada'), undefined);
  assert.deepEqual(db.ids('session_pitches'), ['p-bo-1']);
  assert.deepEqual(db.ids('request_screenshots'), ['change_requests-cr-bo-1-0']);
  // The window goes; a fence holding only the delete time takes its place.
  assert.deepEqual(db.read('session_pitch_rate_limits', rateLimitIdFor('uid-ada')), { accountDeletedAt: T0 });
  // Out of the directory, and no longer a representative.
  assert.equal(db.read('users', 'uid-ada'), undefined);
  assert.equal(db.read('ticket_access_grants', 'uid-ada'), undefined);
  assert.equal(db.read('organization_representatives', 'uid-ada'), undefined);
  assert.equal(db.read('organization_edit_requests', 'beacon-fund'), undefined);
  assert.equal(db.read('users_public', 'uid-ada'), undefined);
  assert.equal(db.read('schedule_shares', 'uid-ada'), undefined);
  assert.equal(db.read('calendar_addresses', 'uid-ada'), undefined);
  // The sweep.
  assert.ok(!auth.users.has('uid-ada'));
  assert.deepEqual(db.ids('users/uid-ada/bookmarks'), []);
  assert.deepEqual(db.ids('users/uid-ada/sessionNotes'), []);
  assert.deepEqual(db.ids('users/uid-ada/notifications'), []);
  assert.equal(db.read('sessionBookmarks', 's1').count, 2);
  assert.equal(db.read('sessionBookmarks', 's2').count, 0);
  assert.equal(bucket.files.has('profile-photos/uid-ada/photo.jpg'), false);
  assert.equal(bucket.files.has('profile-photos/uid-ada/photo-small.jpg'), false);
  assert.deepEqual(db.ids('change_requests'), ['cr-bo-1']);
  assert.equal(db.read('change_request_rate_limits', 'uid-ada'), undefined);
  assert.equal(db.read('profile_photo_uploads', 'uid-ada'), undefined);
  // The ticket record stays; its claim is released.
  assert.deepEqual(db.read('tickets', 'tkt-1'), {
    email: 'ada@example.com', status: 'valid', claimedByUid: null, claimedAt: null, updatedAt: T0,
  });
  // One audit row, the actor's, with no trace of the person deleted.
  assert.deepEqual(adminLogs(db), [{
    action: 'deleteAttendee', docPath: 'users/uid-ada', uid: 'admin-1', email: ADMIN, at: T0,
  }]);
  assertNeighbourKept(d);
});

test('the audit row commits in the same transaction as the directory removal', async () => {
  const d = deps(await fullySeeded());
  const { db } = d;
  let seenAtCommit = null;
  db.beforeCommit = async () => {
    seenAtCommit = {
      account: db.read('users', 'uid-ada') !== undefined,
      projection: db.read('users_public', 'uid-ada') !== undefined,
      logs: adminLogs(db).length,
    };
  };

  const res = await remove(d);

  assert.equal(res.statusCode, 200);
  // Nothing was applied before the commit…
  assert.deepEqual(seenAtCommit, { account: true, projection: true, logs: 0 });
  // …and the commit applied the delete and the row together.
  assert.equal(db.read('users', 'uid-ada'), undefined);
  assert.equal(adminLogs(db).length, 1);
});

test('existing audit rows survive the delete', async () => {
  const d = deps(await fullySeeded());
  await d.db.collection('admin_logs').doc('earlier').set({ action: 'approveUser', docPath: 'users/uid-ada' });
  assert.equal((await remove(d)).statusCode, 200);
  assert.deepEqual(d.db.read('admin_logs', 'earlier'), { action: 'approveUser', docPath: 'users/uid-ada' });
});

test('a staff admin may delete an attendee', async () => {
  const d = deps(await fullySeeded());
  const res = await remove(d, 'uid-ada', 'staff');
  assert.equal(res.statusCode, 200);
  assert.equal(adminLogs(d.db)[0].email, STAFF);
});

test('refuses a wrong method, a stranger, an attendee, an unverified admin, and a bad body', async () => {
  const d = deps(await fullySeeded());
  const wrong = makeRes();
  await createDeleteAttendeeHandler(d)(req('admin', { uid: 'uid-ada' }, 'GET'), wrong);
  assert.equal(wrong.statusCode, 405);
  assert.equal((await remove(d, 'uid-ada', null)).statusCode, 401);
  assert.equal((await remove(d, 'uid-ada', 'ada')).statusCode, 403);
  assert.equal((await remove(d, 'uid-ada', 'admin-unverified')).statusCode, 403);

  for (const body of [{}, { uid: '' }, { uid: 'users/uid-ada' }, { uid: 'uid-ada', force: true }, { uid: 'uid-ada', expectedVersion: 'v' }]) {
    const res = makeRes();
    await createDeleteAttendeeHandler(d)(req('admin', body), res);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
  assertUntouched(d);
});

test('refuses the caller’s own account and leaves every document in place', async () => {
  const d = deps(await fullySeeded(), {
    auth: makeAuth({ 'uid-ada': 'ada@example.com', 'admin-1': ADMIN }),
  });
  await d.db.collection('users').doc('admin-1').set(account({ uid: 'admin-1', email: ADMIN }));
  const res = await remove(d, 'admin-1');
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'own-account');
  assert.ok(d.db.read('users', 'admin-1'));
  assert.ok(d.auth.users.has('admin-1'));
  assert.deepEqual(adminLogs(d.db), []);
});

test('refuses an account whose address is on either admin list, by the account email or the sign-in email', async () => {
  for (const [label, accountEmail, signInEmail] of [
    ['operator on users.email', 'Admin@Example.com', 'ada@example.com'],
    ['staff on users.email', STAFF, 'ada@example.com'],
    ['operator on the sign-in', 'ada@example.com', 'Owner@example.com'],
    ['staff on the sign-in', 'ada@example.com', 'STAFF@example.com'],
  ]) {
    const d = deps(await fullySeeded({ email: accountEmail }), {
      auth: makeAuth({ 'uid-ada': signInEmail, 'uid-bo': 'bo@example.com' }),
    });
    const res = await remove(d);
    assert.equal(res.statusCode, 409, label);
    assert.equal(res.body.error.code, 'admin-account', label);
    assertUntouched(d);
  }
});

test('refuses a speaker-linked account with the reason, and leaves every document in place', async () => {
  const d = deps(await fullySeeded({ speakerId: 'spk-1' }));
  const res = await remove(d);
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body.error, {
    code: 'speaker-linked',
    message: 'This account is linked to a speaker. Delete the speaker record first.',
  });
  assertUntouched(d);
});

test('a speaker link made while the delete runs aborts it: the retried transaction refuses, nothing deleted', async () => {
  const d = deps(await fullySeeded());
  // The invite acceptance commits between the delete's read and its commit.
  d.db.beforeCommit = async () => {
    await d.db.collection('users').doc('uid-ada').set({ speakerId: 'spk-1' }, { merge: true });
  };

  const res = await remove(d);

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'speaker-linked');
  assert.equal(d.db.read('users', 'uid-ada').speakerId, 'spk-1');
  assert.ok(d.db.read('users_public', 'uid-ada'));
  assert.ok(d.db.read('schedule_shares', 'uid-ada'));
  assert.equal(d.db.read('tickets', 'tkt-1').claimedByUid, 'uid-ada');
  assert.ok(d.auth.users.has('uid-ada'));
  assert.deepEqual(adminLogs(d.db), []);
});

test('an admin grant made while the delete runs aborts it too', async () => {
  const d = deps(await fullySeeded());
  d.db.beforeCommit = async () => {
    await d.db.collection('config').doc('bootstrap').set({ ...BOOTSTRAP_DOC, staffEmails: [STAFF, 'ada@example.com'] });
  };
  const res = await remove(d);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'admin-account');
  assert.ok(d.db.read('users', 'uid-ada'));
});

test('an account whose staff grant has ended is still an admin account: the delete is refused (issue 331)', async () => {
  // The grant no longer works, but the address is still on the staff list.
  // Only an operator removes it from the list; an attendee delete does not.
  const db = await fullySeeded();
  await db.collection('config').doc('bootstrap').set({
    ...BOOTSTRAP_DOC,
    staffEmails: [STAFF, 'ada@example.com'],
    staffExpiry: { 'ada@example.com': new Date(T0.getTime() - 60_000) },
  });
  const res = await remove(deps(db));
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'admin-account');
  assert.ok(db.read('users', 'uid-ada'));
});

test('refuses more claimed tickets than one transaction can release, naming the count', async () => {
  const db = await fullySeeded();
  for (let i = 0; i < MAX_RELEASED_CLAIMS; i += 1) {
    await db.collection('tickets').doc(`bulk-${i}`).set({ claimedByUid: 'uid-ada', claimedAt: T0 });
  }
  // 1 seeded + 492 = 493 claims.
  const d = deps(db);
  const res = await remove(d);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'too-many-claims');
  assert.equal(res.body.error.message, 'This account holds 493 claimed tickets. One delete can release at most 492.');
  assertUntouched(d);

  // At the limit, it goes through.
  await db.collection('tickets').doc('bulk-0').delete();
  const ok = await remove(d);
  assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.removed.tickets, 492);
});

test('a sign-in that is already gone counts as removed', async () => {
  const d = deps(await fullySeeded(), { auth: makeAuth({ 'uid-bo': 'bo@example.com' }) });
  const res = await remove(d);
  assert.equal(res.statusCode, 200);
  assert.equal(d.db.read('users', 'uid-ada'), undefined);
});

for (const [step, breakIt] of [
  ['the sign-in', (d) => { d.auth.failDeleteOnce = true; }],
  ['the saved sessions', (d) => {
    const collection = d.db.collection.bind(d.db);
    let failed = false;
    d.db.collection = (name) => {
      const ref = collection(name);
      if (name !== 'users/uid-ada/bookmarks' || failed) return ref;
      const unavailable = {
        limit: () => unavailable,
        async get() {
          failed = true;
          throw new Error('bookmarks unavailable');
        },
      };
      return { ...ref, orderBy: () => unavailable };
    };
  }],
  ['a photo file', (d) => { d.bucket.failDeleteOnce = true; }],
]) {
  test(`a failure clearing ${step} is delete-incomplete with the account already gone, and a retry resumes and finishes`, async () => {
    const d = deps(await fullySeeded());
    breakIt(d);

    const first = await remove(d);

    assert.equal(first.statusCode, 500);
    assert.deepEqual(first.body.error, { code: 'delete-incomplete', message: DELETE_INCOMPLETE_MESSAGE });
    // The account is out of the directory already.
    assert.equal(d.db.read('users', 'uid-ada'), undefined);
    assert.equal(d.db.read('users_public', 'uid-ada'), undefined);
    assert.equal(adminLogs(d.db).length, 1);

    const second = await remove(d);

    assert.equal(second.statusCode, 200, JSON.stringify(second.body));
    assert.ok(!d.auth.users.has('uid-ada'));
    assert.deepEqual(d.db.ids('users/uid-ada/bookmarks'), []);
    assert.deepEqual(d.db.ids('users/uid-ada/sessionNotes'), []);
    assert.equal(d.bucket.files.has('profile-photos/uid-ada/photo.jpg'), false);
    assert.equal(d.bucket.files.has('profile-photos/uid-ada/photo-small.jpg'), false);
    // Each count went down exactly once across both calls.
    assert.equal(d.db.read('sessionBookmarks', 's1').count, 2);
    const logs = adminLogs(d.db);
    assert.equal(logs.length, 2);
    assert.deepEqual(logs.find((row) => row.details), {
      action: 'deleteAttendee',
      docPath: 'users/uid-ada',
      uid: 'admin-1',
      email: ADMIN,
      at: T0,
      details: { resumed: true },
    });
    assertNeighbourKept(d);

    // Nothing remains now, so a third call succeeds and records nothing.
    const third = await remove(d);
    assert.equal(third.statusCode, 200);
    assert.equal(adminLogs(d.db).length, 2);
  });
}

// #1790: the attendee list reads live, so a press may come from another
// tab, after the delete finished, or at the same moment as another press.
test('a second press after the delete finished succeeds and changes nothing', async () => {
  const d = deps(await fullySeeded());
  const first = await remove(d);
  assert.equal(first.statusCode, 200);
  const writes = d.db.writes.length;

  assertNothingRemoved(await remove(d));
  assert.equal(d.db.writes.length, writes);
  assert.equal(adminLogs(d.db).length, 1);
  assertNeighbourKept(d);
});

test('two presses at once both succeed, delete once, and release each claim once', async () => {
  const single = deps(await fullySeeded());
  await remove(single);
  const d = deps(await fullySeeded());
  const [a, b] = await Promise.all([remove(d), remove(d)]);
  assert.deepEqual([a.statusCode, b.statusCode], [200, 200]);
  assert.equal(d.db.read('users', 'uid-ada'), undefined);
  assert.ok(!d.auth.users.has('uid-ada'));
  // One delete. A press that found the sweep still running joins it as a
  // resumed delete, which the audit names.
  assert.deepEqual(adminLogs(d.db).filter((row) => !row.details?.resumed).length, 1);
  // Counts and claims end where one press leaves them.
  const touched = new Set([...d.db.writes, ...single.db.writes].map(({ path }) => path));
  for (const path of touched) {
    const cut = path.lastIndexOf('/');
    const [collection, id] = [path.slice(0, cut), path.slice(cut + 1)];
    if (collection === 'admin_logs') continue;
    assert.deepEqual(d.db.read(collection, id), single.db.read(collection, id), path);
  }
  assertNeighbourKept(d);
});

test('a delete with nothing left succeeds and records nothing; any account data left resumes it', async () => {
  const d = deps(makeFakeDb(), { auth: makeAuth({}), bucket: makeBucket([]) });
  const nothing = await remove(d, 'uid-nobody');
  assert.equal(nothing.statusCode, 200);
  assert.deepEqual(adminLogs(d.db), []);

  // A note left behind with no account and no sign-in is still work to do.
  await d.db.collection('users/uid-left/sessionNotes').doc('s1').set({ text: 'left behind' });
  const leftover = await remove(d, 'uid-left');
  assert.equal(leftover.statusCode, 200);
  assert.deepEqual(d.db.ids('users/uid-left/sessionNotes'), []);
  assert.deepEqual(adminLogs(d.db).map((row) => row.details), [{ resumed: true }]);

  // A notification is also recipient account data and resumes its sweep.
  const notification = deps(makeFakeDb(), { auth: makeAuth({}), bucket: makeBucket([]) });
  await notification.db.collection('users/uid-left/notifications').doc('reply-left').set({
    kind: 'post_reply', rootPostId: 'root-left', replyPostId: 'reply-left', createdAt: T0, readAt: null,
  });
  const notificationRes = await remove(notification, 'uid-left');
  assert.equal(notificationRes.statusCode, 200);
  assert.equal(notificationRes.body.removed.notifications, 1);
  assert.deepEqual(notification.db.ids('users/uid-left/notifications'), []);

  // So is a photo, or a sign-in.
  const photo = deps(makeFakeDb(), { auth: makeAuth({}), bucket: makeBucket(['profile-photos/uid-left/p.jpg']) });
  assert.equal((await remove(photo, 'uid-left')).statusCode, 200);
  const signIn = deps(makeFakeDb(), { auth: makeAuth({ 'uid-left': 'left@example.com' }), bucket: makeBucket([]) });
  assert.equal((await remove(signIn, 'uid-left')).statusCode, 200);
  assert.ok(!signIn.auth.users.has('uid-left'));

  // And a pitch rate-limit row, found by the hash of the uid.
  const limit = deps(makeFakeDb({
    [`session_pitch_rate_limits/${rateLimitIdFor('uid-left')}`]: { requests: [T0.getTime()], updatedAt: T0 },
  }), { auth: makeAuth({}), bucket: makeBucket([]) });
  const limitRes = await remove(limit, 'uid-left');
  assert.equal(limitRes.statusCode, 200);
  assert.equal(limitRes.body.removed.sessionPitchLimits, 1);
  assert.deepEqual(limit.db.read('session_pitch_rate_limits', rateLimitIdFor('uid-left')), { accountDeletedAt: T0 });
});

// #2136: another writer may remove users/{uid} alone.
test('a directory document that outlived the account is found and removed by the next delete', async () => {
  for (const collection of ['users_public', 'schedule_shares', 'calendar_addresses', 'organization_representatives']) {
    const d = deps(makeFakeDb({ [`${collection}/uid-left`]: { displayName: 'Left' } }), { auth: makeAuth({}), bucket: makeBucket([]) });
    const res = await remove(d, 'uid-left');
    assert.equal(res.statusCode, 200, collection);
    assert.equal(d.db.read(collection, 'uid-left'), undefined, collection);
    assert.deepEqual(adminLogs(d.db).map((row) => row.details), [{ resumed: true }], collection);
    assertNothingRemoved(await remove(d, 'uid-left'));
  }
});

test('a resumed delete re-checks the admin guard against the remaining sign-in', async () => {
  const d = deps(makeFakeDb(), { auth: makeAuth({ 'uid-left': STAFF }), bucket: makeBucket([]) });
  const res = await remove(d, 'uid-left');
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'admin-account');
  assert.ok(d.auth.users.has('uid-left'));
  assert.deepEqual(adminLogs(d.db), []);
});

test('a resumed delete that cannot record itself removes nothing', async () => {
  const d = deps(makeFakeDb(), { auth: makeAuth({ 'uid-left': 'left@example.com' }), bucket: makeBucket([]) });
  await d.db.collection('users/uid-left/sessionNotes').doc('s1').set({ text: 'left behind' });
  const collection = d.db.collection.bind(d.db);
  d.db.collection = (name) => {
    if (name !== 'admin_logs') return collection(name);
    return { doc: () => ({ async set() { throw new Error('admin_logs unavailable'); } }) };
  };

  const res = await remove(d, 'uid-left');

  assert.equal(res.statusCode, 500);
  assert.match(res.body.error.message, /could not be recorded, so nothing was removed/);
  assert.ok(d.auth.users.has('uid-left'));
  assert.deepEqual(d.db.ids('users/uid-left/sessionNotes'), ['s1']);
});

test('the sweep clears more than one page of every store, a page at a time', async () => {
  const db = makeFakeDb({ 'users/uid-ada': account() });
  for (let i = 0; i < 250; i += 1) {
    const id = `s${String(i).padStart(3, '0')}`;
    await db.collection('sessionBookmarks').doc(id).set({ count: 2 });
    await db.collection('users/uid-ada/bookmarks').doc(id).set({ bookmarkedAt: T0 });
  }
  for (let i = 0; i < 450; i += 1) {
    await db.collection('users/uid-ada/sessionNotes').doc(`n${i}`).set({ text: 'x' });
    await db.collection('change_requests').doc(`cr${i}`).set({ message: 'x', uid: 'uid-ada' });
  }
  const bucket = makeBucket(Array.from({ length: 501 }, (_, i) => `profile-photos/uid-ada/p${i}.jpg`));
  const d = deps(db, { auth: makeAuth({ 'uid-ada': 'ada@example.com' }), bucket });

  const res = await remove(d);

  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.removed, {
    tickets: 0, bookmarks: 250, notes: 450, notifications: 0, photos: 501, photoUploads: 0, changeRequests: 450,
    requestScreenshots: 0,
    ticketResourceGrants: 0,
    changeRequestLimits: 0, organizationEdits: 0, registrationAnswers: 0, sessionPitches: 0, sessionPitchLimits: 0,
    socialPosts: 0, socialReports: 0, socialPostLimits: 0, customBadgeBlocks: 0, customBadgeDecisions: 0,
    customBadgeReportsSent: 0, customBadgeReportsReceived: 0, customBadgeReportLimits: 0,
  });
  assert.deepEqual(db.ids('change_requests'), []);
  assert.deepEqual(db.ids('users/uid-ada/bookmarks'), []);
  assert.deepEqual(db.ids('users/uid-ada/sessionNotes'), []);
  assert.equal(bucket.files.size, 0);
  assert.ok(db.ids('sessionBookmarks').every((id) => db.read('sessionBookmarks', id).count === 1));
  // Every listing asked for one page, never the whole prefix.
  assert.ok(bucket.listings.length >= 3);
  assert.ok(bucket.listings.every(({ maxResults, autoPaginate }) => maxResults <= 500 && autoPaginate === false));
});


test('deleteAttendee states its own timeout, long enough for the sweep', () => {
  // The default HTTP timeout is 60 seconds; a gateway 504 then leaves the
  // admin guessing. projection.cjs states its budget the same way.
  const { handlers } = require('./records.cjs');
  assert.equal(handlers.deleteAttendee.__endpoint.timeoutSeconds, 540);
});

// Review finding: an ID token outlives its deleted sign-in by up to an
// hour. Claims now require a live account. Old orphan claims must still
// be swept so the person's next account can reclaim its ticket.
test('a deleted session cannot claim, and a legacy orphan claim is released by the next delete', async () => {
  const { claimTicket } = require('../ticketing/registration.cjs');
  const d = deps(await fullySeeded());
  await d.db.collection('tickets').doc('tkt-late').set({
    email: 'ada@example.com', status: 'valid', claimedByUid: null, claimedAt: null,
  });
  assert.equal((await remove(d)).statusCode, 200);

  // A stale token cannot create a new claim after account deletion.
  const ghost = await claimTicket({ db: d.db, externalId: 'tkt-late', uid: 'uid-ada', email: 'ada@example.com' });
  assert.deepEqual(ghost, { claimed: false, reason: 'account_missing' });
  // Simulate a persisted orphan from the previous implementation.
  await d.db.collection('tickets').doc('tkt-late').update({ claimedByUid: 'uid-ada', claimedAt: T0 });

  const retry = await remove(d);

  assert.equal(retry.statusCode, 200, JSON.stringify(retry.body));
  assert.equal(retry.body.removed.tickets, 1);
  assert.deepEqual(d.db.read('tickets', 'tkt-late'), {
    email: 'ada@example.com', status: 'valid', claimedByUid: null, claimedAt: null, updatedAt: T0,
  });
  assert.deepEqual(adminLogs(d.db).find((logRow) => logRow.details)?.details, { resumed: true });
  // The person's next account can claim their own ticket.
  await d.db.collection('users').doc('uid-ada-new').set({ registrationStatus: 'pending' });
  const again = await claimTicket({ db: d.db, externalId: 'tkt-late', uid: 'uid-ada-new', email: 'ada@example.com' });
  assert.equal(again.claimed, true);
  // And with nothing left, the call after that has nothing to remove.
  assertNothingRemoved(await remove(d));
});

test('the sweep releases a legacy concurrent claim, while new stale-token claims are refused', async () => {
  const { claimTicket } = require('../ticketing/registration.cjs');
  const d = deps(await fullySeeded());
  await d.db.collection('tickets').doc('tkt-late').set({
    email: 'ada@example.com', status: 'valid', claimedByUid: null, claimedAt: null,
  });
  // Between the directory commit and the rest of the sweep.
  const deleteUser = d.auth.deleteUser.bind(d.auth);
  d.auth.deleteUser = async (uid) => {
    const ghost = await claimTicket({ db: d.db, externalId: 'tkt-late', uid, email: 'ada@example.com' });
    assert.equal(ghost.claimed, false);
    await d.db.collection('tickets').doc('tkt-late').update({ claimedByUid: uid, claimedAt: T0 });
    return deleteUser(uid);
  };

  const res = await remove(d);

  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  // tkt-1 in the transaction, tkt-late in the sweep.
  assert.equal(res.body.removed.tickets, 2);
  assert.equal(d.db.read('tickets', 'tkt-1').claimedByUid, null);
  assert.equal(d.db.read('tickets', 'tkt-late').claimedByUid, null);
  assert.equal(d.db.read('tickets', 'tkt-2').claimedByUid, 'uid-bo');
});

// Issue #188: a change request is free text, so it must not outlive the
// account it was stored against. The requests here go through the real
// submitChangeRequest endpoint. After the delete, the deleted session's
// token is still valid, and the endpoint refuses it (review finding 6). A
// request that was stored in the moment before the sign-in went is cleared
// by the retry.
test('a delete clears the account’s change requests and rate-limit window, and the deleted session cannot send another', async () => {
  const { createSubmitChangeRequestHandler } = require('../admin/changeRequests.cjs');
  const d = deps(await fullySeeded());
  await d.db.collection('config').doc('features').set({ changeRequests: true });
  const send = async (submissionKey) => {
    const res = makeRes();
    await createSubmitChangeRequestHandler({ db: d.db, auth: d.auth, now: () => T0.getTime(), log: QUIET })(
      req('ada', { message: 'The map is wrong.', page: '/travel', submissionKey }),
      res,
    );
    return res;
  };
  assert.equal((await send('ada-request-1')).statusCode, 201);
  assert.equal(d.db.read('change_requests', 'ada-request-1').uid, 'uid-ada');

  const res = await remove(d);

  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.removed.changeRequests, 3);
  assert.equal(res.body.removed.changeRequestLimits, 1);
  assert.deepEqual(d.db.ids('change_requests'), ['cr-bo-1']);
  assert.equal(d.db.read('change_request_rate_limits', 'uid-ada'), undefined);
  assertNeighbourKept(d);
  // The audit rows stay: the submission's row and the delete's.
  assert.deepEqual(adminLogs(d.db).map((row) => row.action).sort(), ['deleteAttendee', 'submitChangeRequest']);

  // The deleted session, its token still valid, tries to send one more.
  const late = await send('ada-request-2');
  assert.equal(late.statusCode, 401);
  assert.deepEqual(d.db.ids('change_requests'), ['cr-bo-1']);
  assert.equal(d.db.read('change_request_rate_limits', 'uid-ada'), undefined);
  assert.equal(adminLogs(d.db).length, 2);

  // A request that is there when the delete is retried (the store reads the
  // account, so this is a request written some other way) is cleared too.
  await d.db.collection('change_requests').doc('ada-request-race').set({ message: 'x', uid: 'uid-ada' });
  const retry = await remove(d);

  assert.equal(retry.statusCode, 200, JSON.stringify(retry.body));
  assert.equal(retry.body.removed.changeRequests, 1);
  assert.deepEqual(d.db.ids('change_requests'), ['cr-bo-1']);
  assert.deepEqual(adminLogs(d.db).find((row) => row.details)?.details, { resumed: true });
  // Nothing of the account remains, so the call after that has nothing to remove.
  assertNothingRemoved(await remove(d));
});

// Review finding: the admin guide is what staff read when a delete is
// refused, so its list of refusals and its account of what goes when must
// match the handler.
test('the admin guide names every refusal the delete sends and when the ticket claims go', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const guide = fs.readFileSync(path.join(__dirname, '../../../docs/ADMIN_GUIDE.md'), 'utf8');
  const start = guide.indexOf('**Delete an account.**');
  // Through "If a delete stops part way", to the end of the Attendees section.
  const end = guide.indexOf('\n## ', start);
  assert.ok(start >= 0 && end > start, 'the guide has the delete section');
  const section = guide.slice(start, end);

  // own-account, admin-account, speaker-linked, too-many-claims.
  const refusals = section.split('\n').filter((line) => line.startsWith('- '));
  assert.equal(refusals.length, 4);
  assert.match(section, /refuses a delete in four cases/);
  assert.ok(section.includes(String(MAX_RELEASED_CLAIMS)), 'the claim limit is named');

  // The claims go in the first step, with the account, not in the sweep.
  const firstStep = section.split('. ').find((sentence) => sentence.includes('in one step'));
  assert.match(firstStep, /ticket claims?/);
  const sweep = section.split('. ').find((sentence) => sentence.startsWith('It then removes'));
  assert.doesNotMatch(sweep, /ticket claim/);
  // And a retry releases a claim made after the delete.
  assert.match(section, /retry[^.]*releases[^.]*claim[^.]*after the delete/i);
});

// An account deleted straight from Firebase Auth (the console, or a script)
// skips deleteAttendee. The auth onDelete trigger must still release its
// tickets and clear what it stored, or the tickets stay claimed by a uid
// that no longer exists and nobody can claim them again.
test('the auth onDelete trigger releases the account\'s tickets and clears its stores', async () => {
  const { createOnUserDeleted } = require('./lifecycle.cjs');
  const db = await fullySeeded();
  const { getBucket, bucket } = deps(db);
  await createOnUserDeleted({ db, getBucket, now: () => T0, log: QUIET })({ uid: 'uid-ada' });

  assert.equal(db.read('tickets', 'tkt-1').claimedByUid, null);
  assert.equal(db.read('tickets', 'tkt-1').claimedAt, null);
  assert.equal(db.read('tickets', 'tkt-2').claimedByUid, 'uid-bo');
  assert.equal(db.read('ticket_answers', 't-ada'), undefined);
  assert.ok(db.read('ticket_answers', 't-bo'));
  assert.equal(db.read('change_requests', 'cr-ada-1'), undefined);
  assert.ok(db.read('change_requests', 'cr-bo-1'));
  assert.deepEqual(db.ids('users/uid-ada/notifications'), []);
  assert.deepEqual(db.ids('users/uid-bo/notifications'), ['sp-ada-reply']);
  assert.deepEqual(db.ids('session_pitches'), ['p-bo-1']);
  assert.deepEqual(db.read('session_pitch_rate_limits', rateLimitIdFor('uid-ada')), { accountDeletedAt: T0 });
  assert.deepEqual([...bucket.files].filter((path) => path.includes('uid-ada')), []);
  assert.ok(bucket.files.has('profile-photos/uid-bo/photo.jpg'));
});

test('the deployed trigger passes on the sign-in address and the time of the deletion', async (t) => {
  const { waitingIdOf } = require('../cms/representativeGrants.cjs');
  const db = await fullySeeded();
  const { getBucket } = deps(db);
  t.mock.method(require('../core/firestore.cjs'), 'getDb', () => db);
  t.mock.method(require('../core/storage.cjs'), 'getBucket', getBucket);
  // Neither account document exists, so only the event holds the address.
  const deleted = T0.getTime();
  for (const [email, grantedAt] of [['before@example.org', deleted - 1000], ['after@example.org', deleted + 1000]]) {
    await db.collection('organization_representatives').doc(waitingIdOf(email))
      .set({ waiting: true, email, organizationId: 'tide-media', grantedAt: new Date(grantedAt) });
    await require('./lifecycle.cjs').handlers.onUserDeleted.run({ uid: `uid-${email.split('@')[0]}`, email }, { timestamp: T0.toISOString() });
  }
  assert.equal(db.read('organization_representatives', waitingIdOf('before@example.org')), undefined);
  assert.ok(db.read('organization_representatives', waitingIdOf('after@example.org')));
});

// Review finding: a pitch request can pass the ID-token check before the
// delete, pause, and run its transaction after the delete and the sweep.
// A pitch needs no account document, so the delete leaves a fence in the
// pitch rate-limit row, and the pitch transaction refuses on it.
test('a pitch verified before the delete cannot store after it, and one in flight is refused', async () => {
  const { createSubmitSessionPitchHandler } = require('../sessions/pitches.cjs');
  const limitId = rateLimitIdFor('uid-ada');
  const body = (submissionKey) => ({
    title: 'Local reporting beyond the breaking news cycle',
    description: 'A practical session about durable local reporting partnerships.',
    leadName: 'Ada Quill',
    submissionKey,
    consent: true,
  });
  const pitch = async (d, submissionKey) => {
    const res = makeRes();
    await createSubmitSessionPitchHandler({ db: d.db, auth: d.auth, getConfig, now: () => T0.getTime(), log: QUIET })(
      req('ada', body(submissionKey)),
      res,
    );
    return res;
  };
  const seedCall = (d) => d.db.collection('config').doc('pitch_call').set({
    enabled: true, closesAt: '2026-11-15T22:00:00.000Z', externalFormUrl: null,
  });

  // Verified, then the whole delete runs, then the transaction.
  const after = deps(await fullySeeded());
  await seedCall(after);
  const verify = after.auth.verifyIdToken.bind(after.auth);
  after.auth.verifyIdToken = async (...args) => {
    const decoded = await verify(...args);
    after.auth.verifyIdToken = verify;
    assert.equal((await remove(after)).statusCode, 200);
    return decoded;
  };
  const late = await pitch(after, 'ada-pitch-late-1');
  assert.equal(late.statusCode, 403, JSON.stringify(late.body));
  assert.equal(late.body.error.code, 'forbidden');
  assert.deepEqual(after.db.ids('session_pitches'), ['p-bo-1']);
  assert.deepEqual(after.db.read('session_pitch_rate_limits', limitId), { accountDeletedAt: T0 });
  // The fence is not data of the account: with nothing else left, a retry has nothing to remove.
  assertNothingRemoved(await remove(after));

  // The transaction has read, and the delete commits before it does.
  const during = deps(await fullySeeded());
  await seedCall(during);
  const verifyDuring = during.auth.verifyIdToken.bind(during.auth);
  during.auth.verifyIdToken = async (...args) => {
    const decoded = await verifyDuring(...args);
    during.auth.verifyIdToken = verifyDuring;
    during.db.beforeCommit = async () => {
      assert.equal((await remove(during)).statusCode, 200);
    };
    return decoded;
  };
  const raced = await pitch(during, 'ada-pitch-race-1');
  assert.equal(raced.statusCode, 403, JSON.stringify(raced.body));
  assert.deepEqual(during.db.ids('session_pitches'), ['p-bo-1']);
  assert.deepEqual(during.db.read('session_pitch_rate_limits', limitId), { accountDeletedAt: T0 });
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ADMIN_TIERS,
  BootstrapUnavailableError,
  resolveAdminTier,
  loadBootstrap,
  verifyAuthToken,
  requireAdmin,
  requireAttendeeAccess,
  requireAppCheck,
  internals,
} = require('./auth.cjs');

/** Minimal request fake: headers only, no Express methods. */
function reqWithAuth(value) {
  return value === undefined ? { headers: {} } : { headers: { authorization: value } };
}

/**
 * Fake Firebase Auth: resolves tokens present in the map, rejects (like the
 * Admin SDK on an expired/garbage token) for everything else.
 */
function fakeAuth(tokens, { revoked = new Set() } = {}) {
  return {
    async verifyIdToken(t, checkRevoked = false) {
      if (checkRevoked && revoked.has(t)) throw new Error('auth/id-token-revoked');
      if (t in tokens) return tokens[t];
      throw new Error('auth/argument-error');
    },
  };
}

function fakeGetConfig(adminEmails, staffEmails) {
  return async () => ({
    bootstrap: adminEmails === null ? null : { adminEmails, ...(staffEmails ? { staffEmails } : {}) },
  });
}

const ADMIN_TOKEN = {
  uid: 'u1',
  email: 'Admin@Example.org',
  email_verified: true,
};

const STAFF_TOKEN = {
  uid: 'u3',
  email: 'Staff@Example.org',
  email_verified: true,
};

test('extractBearerToken parses the header, case-insensitive scheme', () => {
  const { extractBearerToken } = internals;
  assert.equal(extractBearerToken(reqWithAuth('Bearer abc.def')), 'abc.def');
  assert.equal(extractBearerToken(reqWithAuth('bearer xyz')), 'xyz');
  assert.equal(extractBearerToken(reqWithAuth('Basic dXNlcg==')), null);
  assert.equal(extractBearerToken(reqWithAuth('Bearer ')), null);
  assert.equal(extractBearerToken(reqWithAuth(undefined)), null);
  assert.equal(extractBearerToken({}), null);
});

test('extractBearerToken prefers Express req.get when present', () => {
  const req = { get: (name) => (name === 'Authorization' ? 'Bearer viaget' : undefined) };
  assert.equal(internals.extractBearerToken(req), 'viaget');
});

test('verifyAuthToken returns the decoded token for a valid Bearer header', async () => {
  let sawRevocationCheck = false;
  const auth = {
    async verifyIdToken(token, checkRevoked) {
      sawRevocationCheck = checkRevoked === true;
      if (token === 'good') return ADMIN_TOKEN;
      throw new Error('auth/argument-error');
    },
  };
  const decoded = await verifyAuthToken({ auth }, reqWithAuth('Bearer good'));
  assert.equal(decoded.uid, 'u1');
  assert.equal(sawRevocationCheck, true);
});

test('verifyAuthToken rejects a revoked token from a deleted account', async () => {
  const auth = fakeAuth({ gone: ADMIN_TOKEN }, { revoked: new Set(['gone']) });
  assert.equal(await verifyAuthToken({ auth }, reqWithAuth('Bearer gone')), null);
});

test('verifyAuthToken asks Auth once for the same request', async () => {
  let calls = 0;
  const auth = {
    async verifyIdToken(token, checkRevoked) {
      calls += 1;
      assert.equal(checkRevoked, true);
      if (token === 'good') return ADMIN_TOKEN;
      throw new Error('auth/argument-error');
    },
  };
  const req = reqWithAuth('Bearer good');
  const first = await verifyAuthToken({ auth }, req);
  const second = await verifyAuthToken({ auth }, req);
  assert.equal(first, second);
  assert.equal(calls, 1);
  assert.equal(await verifyAuthToken({ auth }, { ...req, headers: {} }), null);
  assert.equal(calls, 1);
  await verifyAuthToken({ auth }, reqWithAuth('Bearer good'));
  assert.equal(calls, 2);
});

test('verifyAuthToken returns null (never throws) on missing or bad tokens', async () => {
  const auth = fakeAuth({ good: ADMIN_TOKEN });
  assert.equal(await verifyAuthToken({ auth }, reqWithAuth(undefined)), null);
  assert.equal(await verifyAuthToken({ auth }, reqWithAuth('Bearer expired')), null);
  assert.equal(await verifyAuthToken({ auth }, reqWithAuth('good')), null);
});

test('requireAdmin: no token → 401', async () => {
  const verdict = await requireAdmin(
    { auth: fakeAuth({}), getConfig: fakeGetConfig(['admin@example.org']) },
    reqWithAuth(undefined),
  );
  assert.deepEqual(
    { ok: verdict.ok, status: verdict.status, code: verdict.code },
    { ok: false, status: 401, code: 'unauthorized' },
  );
});

test('requireAdmin: unverifiable token → 401', async () => {
  const verdict = await requireAdmin(
    { auth: fakeAuth({}), getConfig: fakeGetConfig(['admin@example.org']) },
    reqWithAuth('Bearer forged'),
  );
  assert.equal(verdict.status, 401);
});

test('requireAdmin: verified token, email on the list (case-insensitive) → ok, as an operator', async () => {
  const verdict = await requireAdmin(
    { auth: fakeAuth({ good: ADMIN_TOKEN }), getConfig: fakeGetConfig(['  ADMIN@example.ORG ']) },
    reqWithAuth('Bearer good'),
  );
  assert.deepEqual(verdict, { ok: true, uid: 'u1', email: 'admin@example.org', tier: 'operator' });
});

// --- the two tiers (issue #186) ----------------------------------------------

test('ADMIN_TIERS lists operator first: the default an unlisted endpoint falls to', () => {
  assert.deepEqual([...ADMIN_TIERS], ['operator', 'staff']);
});

test('resolveAdminTier: adminEmails is operator, staffEmails is staff, neither is null', () => {
  const bootstrap = { adminEmails: ['ops@example.org'], staffEmails: ['Desk@Example.org'] };
  assert.equal(resolveAdminTier(bootstrap, 'OPS@example.org'), 'operator');
  assert.equal(resolveAdminTier(bootstrap, ' desk@example.org '), 'staff');
  assert.equal(resolveAdminTier(bootstrap, 'nobody@example.org'), null);
  assert.equal(resolveAdminTier(bootstrap, ''), null);
  assert.equal(resolveAdminTier(bootstrap, null), null);
});

test('resolveAdminTier: an address on both lists is an operator — the wider grant wins', () => {
  const bootstrap = { adminEmails: ['both@example.org'], staffEmails: ['both@example.org'] };
  assert.equal(resolveAdminTier(bootstrap, 'both@example.org'), 'operator');
});

test('resolveAdminTier: a missing document, a missing staff list, or a malformed list is "not an admin", never a throw', () => {
  assert.equal(resolveAdminTier(null, 'ops@example.org'), null);
  assert.equal(resolveAdminTier(undefined, 'ops@example.org'), null);
  // The pre-tier shape every existing deployment has: adminEmails only.
  assert.equal(resolveAdminTier({ adminEmails: ['ops@example.org'] }, 'ops@example.org'), 'operator');
  assert.equal(resolveAdminTier({ adminEmails: ['ops@example.org'] }, 'desk@example.org'), null);
  assert.equal(resolveAdminTier({ adminEmails: [], staffEmails: 'desk@example.org' }, 'desk@example.org'), null);
  assert.equal(resolveAdminTier({ adminEmails: [], staffEmails: [42, null] }, 'desk@example.org'), null);
});

test('requireAdmin: the default tier is operator, so a staff caller is refused by an endpoint that does not say', async () => {
  const verdict = await requireAdmin(
    { auth: fakeAuth({ good: STAFF_TOKEN }), getConfig: fakeGetConfig(['ops@example.org'], ['staff@example.org']) },
    reqWithAuth('Bearer good'),
  );
  assert.deepEqual(
    { ok: verdict.ok, status: verdict.status, code: verdict.code },
    { ok: false, status: 403, code: 'forbidden' },
  );
  assert.equal(verdict.message, 'Operator access required.');
});

test('requireAdmin: tier "staff" admits a staff caller and reports the tier held', async () => {
  const verdict = await requireAdmin(
    { auth: fakeAuth({ good: STAFF_TOKEN }), getConfig: fakeGetConfig(['ops@example.org'], ['staff@example.org']) },
    reqWithAuth('Bearer good'),
    { tier: 'staff' },
  );
  assert.deepEqual(verdict, { ok: true, uid: 'u3', email: 'staff@example.org', tier: 'staff' });
});

test('requireAdmin: tier "staff" admits an operator too, and still reports operator', async () => {
  const verdict = await requireAdmin(
    { auth: fakeAuth({ good: ADMIN_TOKEN }), getConfig: fakeGetConfig(['admin@example.org'], ['staff@example.org']) },
    reqWithAuth('Bearer good'),
    { tier: 'staff' },
  );
  assert.deepEqual(verdict, { ok: true, uid: 'u1', email: 'admin@example.org', tier: 'operator' });
});

test('requireAdmin: tier "operator" refuses a staff caller and admits an operator', async () => {
  const deps = {
    auth: fakeAuth({ staff: STAFF_TOKEN, ops: ADMIN_TOKEN }),
    getConfig: fakeGetConfig(['admin@example.org'], ['staff@example.org']),
  };
  const refused = await requireAdmin(deps, reqWithAuth('Bearer staff'), { tier: 'operator' });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 403);
  const admitted = await requireAdmin(deps, reqWithAuth('Bearer ops'), { tier: 'operator' });
  assert.equal(admitted.ok, true);
  assert.equal(admitted.tier, 'operator');
});

test('requireAdmin: a staff address is refused the same way a stranger is, with no tier oracle in the message', async () => {
  // A stranger and an unverified staff address both read "Admin access
  // required."; only a real staff member hitting an operator endpoint reads
  // "Operator access required." — that caller already knows they are staff.
  const stranger = await requireAdmin(
    { auth: fakeAuth({ good: { uid: 'u4', email: 'x@example.org', email_verified: true } }), getConfig: fakeGetConfig(['admin@example.org'], ['staff@example.org']) },
    reqWithAuth('Bearer good'),
    { tier: 'staff' },
  );
  assert.equal(stranger.message, 'Admin access required.');
  const unverified = await requireAdmin(
    { auth: fakeAuth({ good: { ...STAFF_TOKEN, email_verified: false } }), getConfig: fakeGetConfig(['admin@example.org'], ['staff@example.org']) },
    reqWithAuth('Bearer good'),
    { tier: 'staff' },
  );
  assert.equal(unverified.status, 403);
  assert.equal(unverified.message, 'Admin access required.');
});

test('requireAdmin: an unknown tier is a programming error and throws', async () => {
  await assert.rejects(
    () => requireAdmin(
      { auth: fakeAuth({ good: ADMIN_TOKEN }), getConfig: fakeGetConfig(['admin@example.org']) },
      reqWithAuth('Bearer good'),
      { tier: 'owner' },
    ),
    /unknown tier "owner"/,
  );
});

// --- the live bootstrap read (issue #187) ----------------------------------

/** A db whose config/bootstrap answers as given, or throws. */
function bootstrapDb(answer) {
  return {
    collection(name) {
      assert.equal(name, 'config');
      return {
        doc(id) {
          assert.equal(id, 'bootstrap');
          return {
            async get() {
              if (answer instanceof Error) throw answer;
              return { exists: answer !== null, data: () => answer ?? undefined };
            },
          };
        },
      };
    },
  };
}

test('loadBootstrap: the live document wins over the cached copy', async () => {
  const live = { adminEmails: ['ops@example.org'], staffEmails: ['fresh@example.org'] };
  const cached = async () => ({ bootstrap: { adminEmails: ['ops@example.org'] } });
  assert.deepEqual(await loadBootstrap({ db: bootstrapDb(live), getConfig: cached }), live);
});

test('loadBootstrap: without a db the cached copy is the source', async () => {
  const cached = async () => ({ bootstrap: { adminEmails: ['cached@example.org'] } });
  assert.deepEqual(await loadBootstrap({ getConfig: cached }), { adminEmails: ['cached@example.org'] });
  assert.equal(await loadBootstrap({}), null);
});

test('loadBootstrap: with a db, a failed live read is an error, never the cached copy', async () => {
  // A cached copy can still list an address revoked a moment ago; falling
  // back to it on a transport error would admit exactly the caller the
  // revocation was meant to stop. Fail closed instead.
  const cached = async () => ({ bootstrap: { adminEmails: ['cached@example.org'] } });
  await assert.rejects(
    () => loadBootstrap({ db: bootstrapDb(new Error('firestore down')), getConfig: cached }),
    (err) => err instanceof BootstrapUnavailableError,
  );
});

test('loadBootstrap: with a db, an absent document means no admins, even when the cached copy has some', async () => {
  const cached = async () => ({ bootstrap: { adminEmails: ['cached@example.org'] } });
  assert.equal(await loadBootstrap({ db: bootstrapDb(null), getConfig: cached }), null);
  assert.equal(await loadBootstrap({ db: bootstrapDb(null) }), null);
});

test('requireAdmin: a failed live read answers 500 and admits nobody', async () => {
  const cached = fakeGetConfig(['admin@example.org']);
  const verdict = await requireAdmin(
    { auth: fakeAuth({ good: ADMIN_TOKEN }), db: bootstrapDb(new Error('firestore down')), getConfig: cached },
    reqWithAuth('Bearer good'),
    { tier: 'staff' },
  );
  assert.deepEqual(
    { ok: verdict.ok, status: verdict.status, code: verdict.code },
    { ok: false, status: 500, code: 'internal' },
  );
  assert.doesNotMatch(verdict.message, /firestore/i);
});

test('requireAdmin: an absent bootstrap document admits nobody, even a caller the cached copy still lists', async () => {
  const cached = fakeGetConfig(['admin@example.org']);
  const verdict = await requireAdmin(
    { auth: fakeAuth({ good: ADMIN_TOKEN }), db: bootstrapDb(null), getConfig: cached },
    reqWithAuth('Bearer good'),
    { tier: 'staff' },
  );
  assert.equal(verdict.ok, false);
  assert.equal(verdict.status, 403);
});

test('requireAdmin: with a db, a grant made a moment ago is honoured although the cached copy predates it', async () => {
  // The cached copy knows nothing of the staff address; the document does.
  const stale = fakeGetConfig(['admin@example.org']);
  const live = bootstrapDb({ adminEmails: ['admin@example.org'], staffEmails: ['staff@example.org'] });
  const verdict = await requireAdmin(
    { auth: fakeAuth({ good: STAFF_TOKEN }), db: live, getConfig: stale },
    reqWithAuth('Bearer good'),
    { tier: 'staff' },
  );
  assert.equal(verdict.ok, true);
  assert.equal(verdict.tier, 'staff');
});

test('requireAdmin: with a db, a revocation made a moment ago is honoured although the cached copy still lists the address', async () => {
  const stale = fakeGetConfig(['admin@example.org'], ['staff@example.org']);
  const live = bootstrapDb({ adminEmails: ['admin@example.org'], staffEmails: [] });
  const verdict = await requireAdmin(
    { auth: fakeAuth({ good: STAFF_TOKEN }), db: live, getConfig: stale },
    reqWithAuth('Bearer good'),
    { tier: 'staff' },
  );
  assert.equal(verdict.ok, false);
  assert.equal(verdict.status, 403);
});

test('tierSatisfies: operator satisfies both, staff satisfies staff only, null satisfies nothing', () => {
  const { tierSatisfies } = internals;
  assert.equal(tierSatisfies('operator', 'operator'), true);
  assert.equal(tierSatisfies('operator', 'staff'), true);
  assert.equal(tierSatisfies('staff', 'staff'), true);
  assert.equal(tierSatisfies('staff', 'operator'), false);
  assert.equal(tierSatisfies(null, 'staff'), false);
  assert.equal(tierSatisfies(null, 'operator'), false);
});

test('requireAdmin: email_verified false → 403 even when listed', async () => {
  const token = { ...ADMIN_TOKEN, email_verified: false };
  const verdict = await requireAdmin(
    { auth: fakeAuth({ good: token }), getConfig: fakeGetConfig(['admin@example.org']) },
    reqWithAuth('Bearer good'),
  );
  assert.deepEqual(
    { ok: verdict.ok, status: verdict.status, code: verdict.code },
    { ok: false, status: 403, code: 'forbidden' },
  );
});

test('requireAdmin: token without an email → 403', async () => {
  const token = { uid: 'u2', email_verified: true };
  const verdict = await requireAdmin(
    { auth: fakeAuth({ good: token }), getConfig: fakeGetConfig(['admin@example.org']) },
    reqWithAuth('Bearer good'),
  );
  assert.equal(verdict.status, 403);
});

test('requireAdmin: verified email not on the list → 403', async () => {
  const verdict = await requireAdmin(
    { auth: fakeAuth({ good: ADMIN_TOKEN }), getConfig: fakeGetConfig(['other@example.org']) },
    reqWithAuth('Bearer good'),
  );
  assert.equal(verdict.status, 403);
});

// --- App Check (issue #45) ---------------------------------------------------

/** Fake admin App Check: resolves listed tokens, rejects everything else. */
function fakeAppCheck(validTokens) {
  return {
    async verifyToken(t) {
      if (validTokens.includes(t)) return { appId: 'app-1' };
      throw new Error('app-check/invalid-argument');
    },
  };
}

const reqWithAppCheck = (value) =>
  (value === undefined ? { headers: {} } : { headers: { 'x-firebase-appcheck': value } });

test('requireAppCheck: unenforced deployments pass everything through untouched', async () => {
  for (const req of [reqWithAppCheck(undefined), reqWithAppCheck('garbage')]) {
    const verdict = await requireAppCheck({ appCheck: null, enforced: false }, req);
    assert.deepEqual(verdict, { ok: true, enforced: false });
  }
});

test('requireAppCheck: a valid token passes, from either request shape', async () => {
  const appCheck = fakeAppCheck(['good']);
  assert.deepEqual(
    await requireAppCheck({ appCheck, enforced: true }, reqWithAppCheck('good')),
    { ok: true, enforced: true },
  );
  // Express-style req.get, with the canonical header casing.
  assert.deepEqual(
    await requireAppCheck(
      { appCheck, enforced: true },
      { get: (name) => (name === 'X-Firebase-AppCheck' ? 'good' : undefined) },
    ),
    { ok: true, enforced: true },
  );
});

test('requireAppCheck: missing, blank, and invalid tokens are all refused', async () => {
  const appCheck = fakeAppCheck(['good']);
  for (const value of [undefined, '', '   ', 'bad']) {
    const verdict = await requireAppCheck({ appCheck, enforced: true }, reqWithAppCheck(value));
    assert.equal(verdict.ok, false);
  }
});

test('requireAppCheck: fails CLOSED when the App Check service is unavailable', async () => {
  // An enforcement flag that stops enforcing because the SDK would not load
  // is worse than no flag at all.
  for (const appCheck of [null, undefined, {}]) {
    const verdict = await requireAppCheck({ appCheck, enforced: true }, reqWithAppCheck('good'));
    assert.equal(verdict.ok, false);
    assert.equal(verdict.reason, 'app-check-unavailable');
  }
});

test('requireAdmin: missing bootstrap doc or malformed adminEmails → 403, no throw', async () => {
  for (const getConfig of [
    fakeGetConfig(null), // config/bootstrap absent
    fakeGetConfig(undefined), // bootstrap present, adminEmails missing
    async () => ({ bootstrap: { adminEmails: 'admin@example.org' } }), // wrong type
    async () => ({ bootstrap: { adminEmails: [42, null] } }), // non-string entries
  ]) {
    const verdict = await requireAdmin(
      { auth: fakeAuth({ good: ADMIN_TOKEN }), getConfig },
      reqWithAuth('Bearer good'),
    );
    assert.equal(verdict.ok, false);
    assert.equal(verdict.status, 403);
  }
});

// -------------------------------------------------------- requireAttendeeAccess

/**
 * Fake `users` collection reader: db.collection('users').doc(uid).get().
 * With `live`, config/bootstrap answers that document too (the staff
 * branch of requireAttendeeAccess reads it live); `reads` counts those.
 */
function fakeUsersDb(profiles, live) {
  const db = {
    bootstrapReads: 0,
    collection(name) {
      if (name === 'config' && live !== undefined) {
        return {
          doc(id) {
            assert.equal(id, 'bootstrap');
            return {
              async get() {
                db.bootstrapReads += 1;
                if (live instanceof Error) throw live;
                return { exists: live !== null, data: () => live ?? undefined };
              },
            };
          },
        };
      }
      assert.equal(name, 'users');
      return {
        doc(uid) {
          return {
            async get() {
              const data = profiles[uid];
              return { exists: data !== undefined, data: () => data };
            },
          };
        },
      };
    },
  };
  return db;
}

const ATTENDEE_TOKEN = { uid: 'u9', email: 'attendee@example.org', email_verified: true };

test('requireAttendeeAccess: no token → 401', async () => {
  const verdict = await requireAttendeeAccess(
    { auth: fakeAuth({}), db: fakeUsersDb({}) },
    reqWithAuth(undefined),
  );
  assert.deepEqual(
    { ok: verdict.ok, status: verdict.status, code: verdict.code },
    { ok: false, status: 401, code: 'unauthorized' },
  );
});

test('requireAttendeeAccess: a missing users/{uid} doc fails closed (retried trigger, brand-new signup) → 403, no throw', async () => {
  const verdict = await requireAttendeeAccess(
    { auth: fakeAuth({ good: ATTENDEE_TOKEN }), db: fakeUsersDb({}) },
    reqWithAuth('Bearer good'),
  );
  assert.deepEqual(
    { ok: verdict.ok, status: verdict.status, code: verdict.code },
    { ok: false, status: 403, code: 'forbidden' },
  );
});

test('requireAttendeeAccess: registrationStatus pending → 403', async () => {
  const verdict = await requireAttendeeAccess(
    {
      auth: fakeAuth({ good: ATTENDEE_TOKEN }),
      db: fakeUsersDb({ u9: { registrationStatus: 'pending' } }),
    },
    reqWithAuth('Bearer good'),
  );
  assert.equal(verdict.ok, false);
  assert.equal(verdict.status, 403);
});

test('requireAttendeeAccess: registrationStatus approved → ok', async () => {
  const verdict = await requireAttendeeAccess(
    {
      auth: fakeAuth({ good: ATTENDEE_TOKEN }),
      db: fakeUsersDb({ u9: { registrationStatus: 'approved' } }),
    },
    reqWithAuth('Bearer good'),
  );
  // Admitted through the account document, which a write that must not
  // outlive the account re-reads in its transaction (bookmarks.cjs).
  assert.deepEqual(verdict, { ok: true, uid: 'u9', email: 'attendee@example.org', viaAccount: true });
});

test('requireAttendeeAccess: a linked speaker profile grants access even when pending', async () => {
  const verdict = await requireAttendeeAccess(
    {
      auth: fakeAuth({ good: ATTENDEE_TOKEN }),
      db: fakeUsersDb({ u9: { registrationStatus: 'pending', speakerId: 'spk-1' } }),
    },
    reqWithAuth('Bearer good'),
  );
  assert.equal(verdict.ok, true);
});

test('requireAttendeeAccess: revoked attendee is denied', async () => {
  const verdict = await requireAttendeeAccess(
    {
      auth: fakeAuth({ good: ATTENDEE_TOKEN }),
      db: fakeUsersDb({ u9: { registrationStatus: 'revoked' } }),
    },
    reqWithAuth('Bearer good'),
  );
  assert.equal(verdict.ok, false);
  assert.equal(verdict.status, 403);
});

// A bootstrap admin's users/{uid}.role is 'attendee' (the auth trigger has
// no way to know an email is on config/bootstrap.adminEmails) — see the
// module doc above requireAttendeeAccess. ProfileContext.jsx's isAdmin
// override already lets the UI enable the bookmark pill for this caller;
// these pin the server side of that same contract.
test('requireAttendeeAccess: a bootstrap admin passes even with a pending, non-speaker profile', async () => {
  const verdict = await requireAttendeeAccess(
    {
      auth: fakeAuth({ good: ATTENDEE_TOKEN }),
      db: fakeUsersDb({ u9: { registrationStatus: 'pending', speakerId: null, role: 'attendee' } }),
      getConfig: fakeGetConfig(['Attendee@Example.ORG']),
    },
    reqWithAuth('Bearer good'),
  );
  assert.deepEqual(verdict, { ok: true, uid: 'u9', email: 'attendee@example.org', viaAccount: false });
});

test('requireAttendeeAccess: a staff admin passes too — attendee access is the floor under every admin', async () => {
  const verdict = await requireAttendeeAccess(
    {
      auth: fakeAuth({ good: ATTENDEE_TOKEN }),
      db: fakeUsersDb(
        { u9: { registrationStatus: 'pending', speakerId: null, role: 'attendee' } },
        { adminEmails: ['ops@example.org'], staffEmails: ['attendee@example.org'] },
      ),
      getConfig: fakeGetConfig(['ops@example.org'], ['Attendee@Example.ORG']),
    },
    reqWithAuth('Bearer good'),
  );
  assert.deepEqual(verdict, { ok: true, uid: 'u9', email: 'attendee@example.org', viaAccount: false });
});

test('requireAttendeeAccess: a bootstrap admin with no users/{uid} doc at all still passes', async () => {
  const verdict = await requireAttendeeAccess(
    {
      auth: fakeAuth({ good: ATTENDEE_TOKEN }),
      db: fakeUsersDb({}),
      getConfig: fakeGetConfig(['attendee@example.org']),
    },
    reqWithAuth('Bearer good'),
  );
  assert.equal(verdict.ok, true);
});

test('requireAttendeeAccess: an unverified email on the bootstrap list is NOT treated as admin', async () => {
  const token = { ...ATTENDEE_TOKEN, email_verified: false };
  const verdict = await requireAttendeeAccess(
    {
      auth: fakeAuth({ good: token }),
      db: fakeUsersDb({}),
      getConfig: fakeGetConfig(['attendee@example.org']),
    },
    reqWithAuth('Bearer good'),
  );
  assert.equal(verdict.ok, false);
  assert.equal(verdict.status, 403);
});

test('requireAttendeeAccess: a pending, non-speaker caller NOT on the bootstrap list is still denied', async () => {
  const verdict = await requireAttendeeAccess(
    {
      auth: fakeAuth({ good: ATTENDEE_TOKEN }),
      db: fakeUsersDb({ u9: { registrationStatus: 'pending' } }),
      getConfig: fakeGetConfig(['someone-else@example.org']),
    },
    reqWithAuth('Bearer good'),
  );
  assert.equal(verdict.ok, false);
  assert.equal(verdict.status, 403);
});

test('requireAttendeeAccess: omitted getConfig degrades to the users-doc-only check (no crash)', async () => {
  const verdict = await requireAttendeeAccess(
    { auth: fakeAuth({ good: ATTENDEE_TOKEN }), db: fakeUsersDb({ u9: { registrationStatus: 'approved' } }) },
    reqWithAuth('Bearer good'),
  );
  assert.equal(verdict.ok, true);
});

// --- expiring staff access (issue #331) ------------------------------------
//
// A staff grant may carry an end time in `staffExpiry`, a map from the
// lowercased address to a Firestore Timestamp. The grant works while the
// request time is before that instant and stops at it. firestore.rules reads
// the same map with the same comparison (`request.time < expiry`), so these
// cases are the server half of tests/staff-expiry.rules.test.js.

const { Timestamp } = require('firebase-admin/firestore');
const { listedAdminTier } = require('./auth.cjs');

const ENDS = Date.parse('2026-10-27T17:00:00.000Z');
const temporaryStaff = (expiry) => ({
  adminEmails: ['ops@example.org'],
  staffEmails: ['desk@example.org', 'demo@example.org'],
  staffExpiry: { 'demo@example.org': expiry },
});

test('resolveAdminTier: a temporary staff grant works before its end, and not at or after it', () => {
  const bootstrap = temporaryStaff(Timestamp.fromMillis(ENDS));
  assert.equal(resolveAdminTier(bootstrap, 'demo@example.org', ENDS - 1), 'staff');
  assert.equal(resolveAdminTier(bootstrap, 'Demo@Example.org', ENDS - 1), 'staff');
  assert.equal(resolveAdminTier(bootstrap, 'demo@example.org', ENDS), null);
  assert.equal(resolveAdminTier(bootstrap, 'demo@example.org', ENDS + 1), null);
  // The other staff grant has no end and is not touched by this one.
  assert.equal(resolveAdminTier(bootstrap, 'desk@example.org', ENDS + 1), 'staff');
  // Operators never expire.
  assert.equal(resolveAdminTier(bootstrap, 'ops@example.org', ENDS + 1), 'operator');
});

test('resolveAdminTier: the end time is checked at call time, not when the document was read', () => {
  const realNow = Date.now;
  try {
    const bootstrap = temporaryStaff(Timestamp.fromMillis(ENDS));
    Date.now = () => ENDS - 1;
    assert.equal(resolveAdminTier(bootstrap, 'demo@example.org'), 'staff');
    Date.now = () => ENDS;
    assert.equal(resolveAdminTier(bootstrap, 'demo@example.org'), null);
  } finally {
    Date.now = realNow;
  }
});

test('resolveAdminTier: a Date end time (the test fake stores Dates) reads the same as a Timestamp', () => {
  const bootstrap = temporaryStaff(new Date(ENDS));
  assert.equal(resolveAdminTier(bootstrap, 'demo@example.org', ENDS - 1), 'staff');
  assert.equal(resolveAdminTier(bootstrap, 'demo@example.org', ENDS), null);
});

test('resolveAdminTier: a temporary grant with a missing or malformed end time fails closed', () => {
  for (const bad of [null, undefined, 'never', ENDS, '2026-10-27T17:00:00Z', { seconds: ENDS / 1000, nanoseconds: 0 }, new Date(Number.NaN), [], true]) {
    const bootstrap = temporaryStaff(bad);
    assert.equal(resolveAdminTier(bootstrap, 'demo@example.org', ENDS - 10_000), null, `end time ${String(bad)}`);
    // A bad entry for one address takes nobody else's access.
    assert.equal(resolveAdminTier(bootstrap, 'desk@example.org', ENDS - 10_000), 'staff');
    assert.equal(resolveAdminTier(bootstrap, 'ops@example.org', ENDS - 10_000), 'operator');
  }
});

test('resolveAdminTier: a staffExpiry field that is not a map refuses every staff grant, never an operator', () => {
  for (const bad of [null, 'demo@example.org', [], 42, Timestamp.fromMillis(ENDS)]) {
    const bootstrap = { adminEmails: ['ops@example.org'], staffEmails: ['desk@example.org'], staffExpiry: bad };
    assert.equal(resolveAdminTier(bootstrap, 'desk@example.org', ENDS), null, `staffExpiry ${String(bad)}`);
    assert.equal(resolveAdminTier(bootstrap, 'ops@example.org', ENDS), 'operator');
  }
});

test('resolveAdminTier: no staffExpiry field at all — every deployment before issue 331 — keeps every staff grant', () => {
  assert.equal(resolveAdminTier({ adminEmails: [], staffEmails: ['desk@example.org'] }, 'desk@example.org', ENDS), 'staff');
});

test('resolveAdminTier: an end time is matched on the lowercased key only, the key the rules can read', () => {
  // The rules look up request.auth.token.email.lower() in the map and
  // cannot lowercase its keys, so a mixed-case key is no end time there;
  // the server must read it the same way, or the two would disagree.
  const bootstrap = { adminEmails: [], staffEmails: ['demo@example.org'], staffExpiry: { 'Demo@Example.org': Timestamp.fromMillis(ENDS) } };
  assert.equal(resolveAdminTier(bootstrap, 'demo@example.org', ENDS + 1), 'staff');
});

test('resolveAdminTier: an end time on an operator address changes nothing — operators never expire', () => {
  const bootstrap = { adminEmails: ['ops@example.org'], staffEmails: ['ops@example.org'], staffExpiry: { 'ops@example.org': Timestamp.fromMillis(ENDS) } };
  assert.equal(resolveAdminTier(bootstrap, 'ops@example.org', ENDS + 1), 'operator');
});

test('listedAdminTier: reads the lists only, so an ended grant still counts as listed', () => {
  const bootstrap = temporaryStaff(Timestamp.fromMillis(ENDS));
  assert.equal(listedAdminTier(bootstrap, 'demo@example.org'), 'staff');
  assert.equal(listedAdminTier(bootstrap, 'ops@example.org'), 'operator');
  assert.equal(listedAdminTier(bootstrap, 'nobody@example.org'), null);
});

test('requireAdmin: an ended staff grant is refused at once, with the token it held before the end', async () => {
  const token = { uid: 'demo-1', email: 'demo@example.org', email_verified: true };
  const live = bootstrapDb(temporaryStaff(Timestamp.fromMillis(ENDS)));
  const deps = (nowMs) => ({ auth: fakeAuth({ demo: token }), db: live, getConfig: fakeGetConfig(['ops@example.org']), now: () => nowMs });
  const before = await requireAdmin(deps(ENDS - 1), reqWithAuth('Bearer demo'), { tier: 'staff' });
  assert.equal(before.ok, true);
  assert.equal(before.tier, 'staff');
  const after = await requireAdmin(deps(ENDS), reqWithAuth('Bearer demo'), { tier: 'staff' });
  assert.deepEqual(
    { ok: after.ok, status: after.status, message: after.message },
    { ok: false, status: 403, message: 'Admin access required.' },
  );
});

test('requireAttendeeAccess: an ended staff grant in the cached copy no longer stands in for attendee access', async () => {
  const token = { uid: 'demo-1', email: 'demo@example.org', email_verified: true };
  const realNow = Date.now;
  const db = {
    collection: () => ({ doc: () => ({ get: async () => ({ exists: false, data: () => undefined }) }) }),
  };
  try {
    Date.now = () => ENDS;
    const verdict = await requireAttendeeAccess(
      { auth: fakeAuth({ demo: token }), db, getConfig: async () => ({ bootstrap: temporaryStaff(Timestamp.fromMillis(ENDS)) }) },
      reqWithAuth('Bearer demo'),
    );
    assert.equal(verdict.ok, false);
    assert.equal(verdict.status, 403);
  } finally {
    Date.now = realNow;
  }
});

test('requireAdmin: a clock that answers a Date is read as its instant; one that answers nothing fails closed', async () => {
  const token = { uid: 'demo-1', email: 'demo@example.org', email_verified: true };
  const live = bootstrapDb(temporaryStaff(Timestamp.fromMillis(ENDS)));
  const gate = (now) => requireAdmin(
    { auth: fakeAuth({ demo: token }), db: live, getConfig: fakeGetConfig(['ops@example.org']), now },
    reqWithAuth('Bearer demo'),
    { tier: 'staff' },
  );
  assert.equal((await gate(() => new Date(ENDS - 1))).ok, true);
  assert.equal((await gate(() => new Date(ENDS))).ok, false);
  assert.equal((await gate(() => undefined)).ok, false);
  assert.equal((await gate(() => 'later')).ok, false);
});

// Codex review on #541: a warm container's cached bootstrap can predate a
// newly added end time. A decision that admits the caller only as staff is
// therefore made from the live document; operators and plain attendees
// keep the cached path.
test('requireAttendeeAccess: a cached permanent staff grant with a past end time in the live document is refused', async () => {
  const live = { adminEmails: ['ops@example.org'], staffEmails: ['attendee@example.org'], staffExpiry: { 'attendee@example.org': Timestamp.fromMillis(Date.now() - 60_000) } };
  const db = fakeUsersDb({ u9: { registrationStatus: 'pending', speakerId: null, role: 'attendee' } }, live);
  const verdict = await requireAttendeeAccess(
    { auth: fakeAuth({ good: ATTENDEE_TOKEN }), db, getConfig: fakeGetConfig(['ops@example.org'], ['attendee@example.org']) },
    reqWithAuth('Bearer good'),
  );
  assert.deepEqual({ ok: verdict.ok, status: verdict.status }, { ok: false, status: 403 });
  assert.equal(db.bootstrapReads, 1);
});

test('requireAttendeeAccess: a staff grant the live document still holds is admitted; a failed live read admits nobody', async () => {
  const profile = { u9: { registrationStatus: 'pending', speakerId: null, role: 'attendee' } };
  const cached = fakeGetConfig(['ops@example.org'], ['attendee@example.org']);
  const live = { adminEmails: ['ops@example.org'], staffEmails: ['attendee@example.org'], staffExpiry: { 'attendee@example.org': Timestamp.fromMillis(Date.now() + 3_600_000) } };
  const ok = await requireAttendeeAccess({ auth: fakeAuth({ good: ATTENDEE_TOKEN }), db: fakeUsersDb(profile, live), getConfig: cached }, reqWithAuth('Bearer good'));
  assert.equal(ok.ok, true);
  const down = await requireAttendeeAccess(
    { auth: fakeAuth({ good: ATTENDEE_TOKEN }), db: fakeUsersDb(profile, new Error('firestore down')), getConfig: cached },
    reqWithAuth('Bearer good'),
  );
  assert.equal(down.ok, false);
  assert.equal(down.status, 500);
});

test('requireAttendeeAccess: an operator, or a caller on no list, never pays the live read', async () => {
  const profile = { u9: { registrationStatus: 'approved', speakerId: null, role: 'attendee' } };
  for (const cached of [fakeGetConfig(['attendee@example.org']), fakeGetConfig(['ops@example.org'])]) {
    const db = fakeUsersDb(profile, { adminEmails: [] });
    const verdict = await requireAttendeeAccess({ auth: fakeAuth({ good: ATTENDEE_TOKEN }), db, getConfig: cached }, reqWithAuth('Bearer good'));
    assert.equal(verdict.ok, true);
    assert.equal(db.bootstrapReads, 0);
  }
});

test('a door volunteer has neither admin tier, and only the check-in call lets one in', async () => {
  const { resolveAdminTier: tierOf } = require('./auth.cjs');
  const bootstrap = { adminEmails: ['op@example.org'], staffEmails: ['staff@example.org'], doorAccess: { 'door@example.org': null } };
  const deps = {
    auth: { verifyIdToken: async () => ({ uid: 'uid-door', email: 'Door@example.org', email_verified: true }) },
    getConfig: async () => ({ bootstrap }),
  };
  const req = { headers: { authorization: 'Bearer token' } };
  assert.equal(tierOf(bootstrap, 'door@example.org'), null);
  for (const tier of ['operator', 'staff']) assert.equal((await requireAdmin(deps, req, { tier })).status, 403);
  assert.deepEqual(await requireAdmin(deps, req, { tier: 'staff', door: true }), { ok: true, uid: 'uid-door', email: 'door@example.org', tier: 'door' });

  // Every other server function calls requireAdmin without the option, so none of them can admit a volunteer.
  const { readdirSync, readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const src = join(__dirname, '..');
  const callers = readdirSync(src, { recursive: true }).filter((name) => /(?<!\.test)\.cjs$/.test(name) && /\bdoor: true\b/.test(readFileSync(join(src, name), 'utf8')
    .replace(/^\s*(?:\*|\/\/).*$/gm, '')));
  assert.deepEqual(callers, [join('ticketing', 'commerceAdmin.cjs')]);
});

test('a viewer has neither admin tier, and only a call that says view lets one in', async () => {
  const { resolveAdminTier: tierOf, listedOnTeam } = require('./auth.cjs');
  const VIEWER = 'viewer@example.org';
  const ask = (patch, options, now = 1_000) => requireAdmin({
    auth: { verifyIdToken: async () => ({ uid: 'uid-viewer', email: 'Viewer@example.org', email_verified: true, ...patch.token }) },
    getConfig: async () => ({ bootstrap: { adminEmails: ['op@example.org'], staffEmails: ['staff@example.org'], ...patch.bootstrap } }),
    now: () => now,
  }, { headers: { authorization: 'Bearer token' } }, options);
  const granted = { bootstrap: { viewAccess: { [VIEWER]: null } } };
  const viewer = { ok: true, uid: 'uid-viewer', email: VIEWER, tier: 'view' };

  assert.equal(tierOf(granted.bootstrap, VIEWER), null);
  assert.equal(listedOnTeam(granted.bootstrap, 'Viewer@example.org'), true);
  assert.equal(listedOnTeam(granted.bootstrap, 'nobody@example.org'), false);
  for (const tier of ['operator', 'staff']) {
    assert.equal((await ask(granted, { tier })).status, 403);
    assert.equal((await ask(granted, { tier, door: true })).status, 403);
    assert.deepEqual(await ask(granted, { tier, view: true }), viewer);
  }
  assert.equal((await ask({ ...granted, token: { email_verified: false } }, { view: true })).status, 403);

  // The end time stops the right, and one that cannot be read is no right.
  const until = { bootstrap: { viewAccess: { [VIEWER]: new Date(2_000) } } };
  assert.equal((await ask(until, { view: true }, 1_999)).ok, true);
  assert.equal((await ask(until, { view: true }, 2_000)).status, 403);
  for (const viewAccess of [undefined, [VIEWER], { [VIEWER]: true }, { [VIEWER]: '2099-01-01' }, { 'other@example.org': null }]) {
    assert.equal((await ask({ bootstrap: { viewAccess } }, { view: true })).status, 403);
  }

  // An admin list wins: the wider right is the one the call sees.
  assert.equal((await ask({ bootstrap: { ...granted.bootstrap, staffEmails: [VIEWER] } }, { tier: 'staff', view: true })).tier, 'staff');
  assert.equal((await ask({ bootstrap: { ...granted.bootstrap, doorAccess: { [VIEWER]: null } } }, { tier: 'staff', door: true, view: true })).tier, 'door');
});

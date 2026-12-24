'use strict';

// Organization representatives (issue #334): the staff grant and its
// revocation, the representative's own read and edit, and the review queue
// staff resolve into the organization's draft.

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb: makeBareFakeDb } = require('./firestoreFake.cjs');
const { publishDocs } = require('./store.cjs');
const { emailHash } = require('../auth/challenges.cjs');
const {
  REPRESENTATIVES,
  EDIT_REQUESTS,
  createOwnOrganizationProfileHandler,
  createOrganizationRepresentativesHandler,
  readOrganizationAccess,
  removeOrganizationAccess,
} = require('./organizationRepresentatives.cjs');

const OPERATOR = 'operator@example.org';
const STAFF = 'staff@example.org';
const BOOTSTRAP_DOC = { adminEmails: [OPERATOR], staffEmails: [STAFF] };
const getConfig = async () => ({ bootstrap: BOOTSTRAP_DOC });
const QUIET = { warn() {}, error() {}, info() {} };
const T0 = Date.parse('2026-10-20T10:00:00.000Z');
const now = () => T0;

const ORG_A = {
  name: 'Beacon Fund',
  tier: 'presenting',
  order: 0,
  logoPath: 'cms-images/beacon.webp',
  url: 'https://beacon.example.org/',
  description: 'Funds the travel grants.',
  bio: 'Beacon has funded local reporting since 2010.',
  supportDescription: 'Beacon pays for the opening reception.',
  visible: true,
  revision: 3,
  publishedBy: 'staff-1',
};
const ORG_B = {
  name: 'Tide Media',
  tier: 'partner',
  order: 1,
  url: 'https://tide.example.org/',
  description: 'A newsroom on the coast.',
  visible: true,
  revision: 1,
};

function seed(extra = {}) {
  return makeBareFakeDb({
    'config/bootstrap': BOOTSTRAP_DOC,
    'config/event': { name: 'Example event', historicalDemo: false },
    'cmsOrganizations/beacon-fund': ORG_A,
    'cmsOrganizations/tide-media': ORG_B,
    'users/uid-ada': { uid: 'uid-ada', email: 'ada@example.org' },
    'users/uid-bo': { uid: 'uid-bo', email: 'bo@example.org' },
    [`${REPRESENTATIVES}/uid-ada`]: {
      uid: 'uid-ada', email: 'ada@example.org', organizationId: 'beacon-fund',
      grantedAt: new Date(T0 - 1000), grantedBy: STAFF,
    },
    [`${REPRESENTATIVES}/uid-bo`]: {
      uid: 'uid-bo', email: 'bo@example.org', organizationId: 'tide-media',
      grantedAt: new Date(T0 - 1000), grantedBy: STAFF,
    },
    ...extra,
  });
}

const TOKENS = {
  operator: { uid: 'operator-1', email: OPERATOR, email_verified: true },
  staff: { uid: 'staff-1', email: STAFF, email_verified: true },
  ada: { uid: 'uid-ada', email: 'ada@example.org', email_verified: true },
  bo: { uid: 'uid-bo', email: 'bo@example.org', email_verified: true },
  cy: { uid: 'uid-cy', email: 'cy@example.org', email_verified: true },
  unverified: { uid: 'uid-ada', email: 'ada@example.org', email_verified: false },
  // Signed in after staff added the address.
  dee: { uid: 'uid-dee', email: 'Dee@Example.org', email_verified: true },
  deeUnconfirmed: { uid: 'uid-dee', email: 'dee@example.org', email_verified: false },
  deeTagged: { uid: 'uid-tag', email: 'dee+other@example.org', email_verified: true },
  adaNowDee: { uid: 'uid-ada', email: 'dee@example.org', email_verified: true },
};
const ACCOUNTS = {
  'ada@example.org': { uid: 'uid-ada', email: 'ada@example.org', emailVerified: true },
  'bo@example.org': { uid: 'uid-bo', email: 'bo@example.org', emailVerified: true },
  'cy@example.org': { uid: 'uid-cy', email: 'cy@example.org', emailVerified: true },
  'unverified@example.org': { uid: 'uid-un', email: 'unverified@example.org', emailVerified: false },
  'disabled@example.org': { uid: 'uid-off', email: 'disabled@example.org', emailVerified: true, disabled: true },
};
const auth = {
  revocationChecks: [],
  async verifyIdToken(token, checkRevoked = false) {
    auth.revocationChecks.push(checkRevoked);
    if (!TOKENS[token]) throw new Error('invalid token');
    return TOKENS[token];
  },
  async getUserByEmail(email) {
    const account = ACCOUNTS[email];
    if (!account) {
      const err = new Error('no user');
      err.code = 'auth/user-not-found';
      throw err;
    }
    return account;
  },
};

function makeRes() {
  const res = {
    statusCode: null, body: null, headers: {},
    set(name, value) { res.headers[name] = value; return res; },
    status(code) { res.statusCode = code; return res; },
    json(payload) { res.body = payload; return res; },
  };
  return res;
}

const req = (token, body, method = 'POST') => ({
  method,
  headers: token ? { authorization: `Bearer ${token}` } : {},
  body,
});

async function own(db, token, body, at = now) {
  const res = makeRes();
  await createOwnOrganizationProfileHandler({ db, auth, now: at, log: QUIET })(req(token, body), res);
  return res;
}

// The stamps the organization page shows (#1790): the queued edit's
// submittedAt and the draft's updatedAt, as the database holds them now.
function shownStamps(db, organizationId) {
  const millis = (at) => (at instanceof Date ? at.getTime() : typeof at?.toMillis === 'function' ? at.toMillis() : null);
  return {
    submittedAt: millis(db.read(EDIT_REQUESTS, organizationId)?.submittedAt),
    draftSavedAt: millis(db.read('cmsOrganizations_drafts', organizationId)?.updatedAt),
  };
}

async function staff(db, body, token = 'staff', at = now) {
  const res = makeRes();
  const reviewing = (body.action === 'apply' || body.action === 'discard') && body.reviewed === undefined;
  const sent = reviewing ? { ...body, reviewed: shownStamps(db, body.organizationId) } : body;
  await createOrganizationRepresentativesHandler({ db, auth, getConfig, now: at, log: QUIET })(req(token, sent), res);
  return res;
}

const auditRows = (db) => db.ids('admin_logs').map((id) => db.read('admin_logs', id));
const liveAndDraftWrites = (db) => db.writes.filter((write) => write.path.startsWith('cmsOrganizations'));

// ------------------------------------------------------------------ grants

test('staff grant an account representative status for one organization, with an audit row', async () => {
  const db = seed();
  const res = await staff(db, { action: 'grant', organizationId: 'tide-media', email: '  CY@Example.org ' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, { uid: 'uid-cy', organizationId: 'tide-media', changed: true });
  const grant = db.read(REPRESENTATIVES, 'uid-cy');
  assert.equal(grant.organizationId, 'tide-media');
  assert.equal(grant.email, 'cy@example.org');
  assert.equal(grant.grantedBy, STAFF);
  assert.equal(grant.grantedAt.getTime(), T0);
  const rows = auditRows(db);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    action: 'grantOrganizationRepresentative',
    docPath: `${REPRESENTATIVES}/uid-cy`,
    uid: 'staff-1',
    email: STAFF,
    at: new Date(T0),
    details: { organizationId: 'tide-media' },
  });

  // The same grant again changes nothing and writes no second row.
  const again = await staff(db, { action: 'grant', organizationId: 'tide-media', email: 'cy@example.org' });
  assert.equal(again.statusCode, 200);
  assert.equal(again.body.changed, false);
  assert.equal(auditRows(db).length, 1);
});

test('a grant refuses a second organization, a disabled account, and a missing organization', async () => {
  const db = seed();
  const other = await staff(db, { action: 'grant', organizationId: 'tide-media', email: 'ada@example.org' });
  assert.equal(other.statusCode, 409);
  assert.equal(other.body.error.code, 'already-representative');
  assert.equal(db.read(REPRESENTATIVES, 'uid-ada').organizationId, 'beacon-fund');

  const disabled = await staff(db, { action: 'grant', organizationId: 'tide-media', email: 'disabled@example.org' });
  assert.equal(disabled.statusCode, 409);
  assert.equal(disabled.body.error.code, 'account-disabled');

  const missingWaiting = await staff(db, { action: 'grant', organizationId: 'no-such-org', email: 'dee@example.org' });
  assert.equal(missingWaiting.statusCode, 404);

  const missing = await staff(db, { action: 'grant', organizationId: 'no-such-org', email: 'cy@example.org' });
  assert.equal(missing.statusCode, 404);

  for (const bad of [{ organizationId: 'tide-media' }, { email: 'cy@example.org' }, { organizationId: 'a/b', email: 'cy@example.org' }, { organizationId: 'tide-media', email: 'not-an-address' }]) {
    const res = await staff(db, { action: 'grant', ...bad });
    assert.equal(res.statusCode, 400, JSON.stringify(bad));
  }
  assert.deepEqual(db.ids(REPRESENTATIVES).sort(), ['uid-ada', 'uid-bo']);
  assert.equal(auditRows(db).length, 0);
});

// ---------------------------------------------------- waiting grants (#1780)

const DEE = 'dee@example.org';
const waitingId = (email) => `waiting-${emailHash(email)}`;
const grantDee = (db, organizationId = 'tide-media') => staff(db, { action: 'grant', organizationId, email: DEE });

test('an address with no confirmed account waits, and staff can see who', async () => {
  for (const email of [DEE, 'unverified@example.org']) {
    const db = seed();
    const res = await staff(db, { action: 'grant', organizationId: 'tide-media', email: ` ${email.toUpperCase()}` });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body, { waiting: true, organizationId: 'tide-media', changed: true });
    assert.deepEqual(db.read(REPRESENTATIVES, waitingId(email)), {
      waiting: true, email, organizationId: 'tide-media', grantedAt: new Date(T0), grantedBy: STAFF,
    });
    const [row, ...more] = auditRows(db);
    assert.equal(more.length, 0);
    assert.equal(row.action, 'grantOrganizationRepresentative');
    assert.equal(row.docPath, `${REPRESENTATIVES}/${waitingId(email)}`);
    assert.deepEqual(row.details, { organizationId: 'tide-media', waiting: true });
    assert.equal(JSON.stringify(row).includes(email), false, 'the audit row holds no address');
  }
});

test('the first visit with that confirmed address turns the waiting grant into the account’s own', async () => {
  const db = seed();
  await grantDee(db);
  // Any length of time later: a waiting grant has no end date.
  const later = () => T0 + 400 * 24 * 60 * 60 * 1000;
  const res = await own(db, 'dee', { action: 'get' }, later);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.organizationId, 'tide-media');
  assert.equal(db.read(REPRESENTATIVES, waitingId(DEE)), undefined);
  assert.deepEqual(db.read(REPRESENTATIVES, 'uid-dee'), {
    uid: 'uid-dee', email: DEE, organizationId: 'tide-media', grantedAt: new Date(T0), grantedBy: STAFF,
  });
  const started = auditRows(db).filter((row) => row.action === 'startOrganizationRepresentative');
  assert.deepEqual(started, [{
    action: 'startOrganizationRepresentative',
    docPath: `${REPRESENTATIVES}/uid-dee`,
    uid: 'uid-dee',
    email: DEE,
    at: new Date(later()),
    details: { organizationId: 'tide-media', waitingId: waitingId(DEE) },
  }]);
  // From here it is the grant every other action knows.
  assert.equal((await own(db, 'dee', { action: 'submit', fields: { description: 'Ours.' } })).statusCode, 200);
  assert.equal((await staff(db, { action: 'revoke', uid: 'uid-dee' })).body.discardedEdit, true);
  assert.equal((await own(db, 'dee', { action: 'get' })).statusCode, 403);
});

test('two tabs that open the page at once start the access once', async () => {
  const db = seed();
  await grantDee(db);
  const both = await Promise.all([own(db, 'dee', { action: 'get' }), own(db, 'dee', { action: 'get' })]);
  assert.deepEqual(both.map((res) => [res.statusCode, res.body.organizationId]), [[200, 'tide-media'], [200, 'tide-media']]);
  assert.equal(auditRows(db).filter((row) => row.action === 'startOrganizationRepresentative').length, 1);
});

test('a tab that read no grant before the other tab started the access still opens the page', async () => {
  const db = seed();
  await grantDee(db);
  let raced = false;
  const racing = {
    ...db,
    collection: (name) => {
      const collection = db.collection(name);
      return {
        ...collection,
        doc: (id) => {
          const ref = collection.doc(id);
          if (id !== waitingId(DEE) || raced) return ref;
          raced = true;
          return { ...ref, get: async () => { await own(db, 'dee', { action: 'get' }); return ref.get(); } };
        },
      };
    },
  };
  const res = await own(racing, 'dee', { action: 'get' });
  assert.equal(raced, true);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.organizationId, 'tide-media');
});

test('adding an address again while the person signs in makes no second grant', async (t) => {
  const lookup = auth.getUserByEmail;
  t.after(() => { auth.getUserByEmail = lookup; });
  for (const [organizationId, status] of [['tide-media', 200], ['beacon-fund', 409]]) {
    const db = seed();
    auth.getUserByEmail = lookup;
    await grantDee(db);
    // The lookup finds no account; the person then signs in and opens the page.
    auth.getUserByEmail = async (email) => {
      await own(db, 'dee', { action: 'get' });
      return lookup(email);
    };
    const res = await grantDee(db, organizationId);
    assert.equal(res.statusCode, status, JSON.stringify(res.body));
    if (status === 200) assert.deepEqual(res.body, { uid: 'uid-dee', organizationId, changed: false });
    assert.equal(db.read(REPRESENTATIVES, waitingId(DEE)), undefined);
    // So a removal is final.
    await staff(db, { action: 'revoke', uid: 'uid-dee' });
    assert.equal((await own(db, 'dee', { action: 'get' })).statusCode, 403);
  }
});

test('a waiting grant opens for no other address, and for no unconfirmed one', async () => {
  const db = seed();
  await grantDee(db);
  for (const token of ['cy', 'deeTagged', 'deeUnconfirmed']) {
    const res = await own(db, token, { action: 'get', email: DEE });
    assert.equal(res.statusCode, 403, token);
    assert.equal(res.body.error.code, 'not-representative');
  }
  assert.equal(db.read(REPRESENTATIVES, waitingId(DEE)).organizationId, 'tide-media');
  assert.equal(db.ids(REPRESENTATIVES).length, 3);
});

test('a removed waiting grant opens nothing, and a second removal says so', async () => {
  const db = seed();
  await grantDee(db);
  const res = await staff(db, { action: 'revoke', uid: waitingId(DEE) });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal((await own(db, 'dee', { action: 'get' })).statusCode, 403);
  const row = auditRows(db).find((entry) => entry.action === 'revokeOrganizationRepresentative');
  assert.equal(row.docPath, `${REPRESENTATIVES}/${waitingId(DEE)}`);
  assert.equal(JSON.stringify(row).includes(DEE), false);
  const again = await staff(db, { action: 'revoke', uid: waitingId(DEE) });
  assert.equal(again.statusCode, 404);
  assert.match(again.body.error.message, /no longer waits/);
});

test('one address waits for one organization, also when two staff add it at once', async () => {
  const db = seed();
  const both = await Promise.all([grantDee(db), grantDee(db, 'beacon-fund')]);
  assert.deepEqual(both.map((res) => res.statusCode).sort(), [200, 409]);
  assert.equal(both.find((res) => res.statusCode === 409).body.error.code, 'already-representative');
  const held = db.read(REPRESENTATIVES, waitingId(DEE)).organizationId;
  const again = await grantDee(db, held);
  assert.deepEqual(again.body, { waiting: true, organizationId: held, changed: false });
  assert.equal(auditRows(db).length, 1);
});

test('adding a person again after they signed in leaves one grant, not two', async (t) => {
  const db = seed();
  await grantDee(db);
  ACCOUNTS[DEE] = { uid: 'uid-dee', email: DEE, emailVerified: true };
  t.after(() => { delete ACCOUNTS[DEE]; });
  assert.equal((await grantDee(db, 'beacon-fund')).statusCode, 409, 'it still waits for the first organization');
  const res = await grantDee(db);
  assert.deepEqual(res.body, { uid: 'uid-dee', organizationId: 'tide-media', changed: true });
  assert.equal(db.read(REPRESENTATIVES, waitingId(DEE)), undefined);
  assert.equal(db.read(REPRESENTATIVES, 'uid-dee').organizationId, 'tide-media');
});

test('an account that already represents an organization keeps it, and the waiting grant stays', async () => {
  const db = seed();
  await grantDee(db);
  const res = await own(db, 'adaNowDee', { action: 'get' });
  assert.equal(res.body.organizationId, 'beacon-fund');
  assert.equal(db.read(REPRESENTATIVES, 'uid-ada').organizationId, 'beacon-fund');
  assert.equal(db.read(REPRESENTATIVES, waitingId(DEE)).organizationId, 'tide-media');
});

test('a read-only demo starts no access', async () => {
  const db = seed({ [`${REPRESENTATIVES}/${waitingId(DEE)}`]: { waiting: true, email: DEE, organizationId: 'tide-media' }, 'config/event': { historicalDemo: true } });
  const res = await own(db, 'dee', { action: 'get' });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.code, 'read-only-demo');
  assert.equal(db.read(REPRESENTATIVES, 'uid-dee'), undefined);
});

test('after the site deleted its accounts, no address is added and no access starts', async () => {
  const db = seed({
    'config/event': { name: 'Example event', accountsDeletedOn: '2027-10-20' },
    [`${REPRESENTATIVES}/${waitingId(DEE)}`]: { waiting: true, email: DEE, organizationId: 'tide-media' },
  });
  for (const email of ['new@example.org', 'cy@example.org']) {
    const res = await staff(db, { action: 'grant', organizationId: 'tide-media', email });
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error.code, 'accounts-deleted');
  }
  assert.equal((await own(db, 'dee', { action: 'get' })).body.error.code, 'accounts-deleted');
  assert.deepEqual(db.ids(REPRESENTATIVES).sort(), ['uid-ada', 'uid-bo', waitingId(DEE)]);
  assert.equal((await staff(db, { action: 'revoke', uid: waitingId(DEE) })).statusCode, 200);
});

test('deleting the organization removes the grant that waits for it', async () => {
  const db = seed();
  await grantDee(db);
  await db.runTransaction(async (tx) => {
    const access = await readOrganizationAccess({ db, tx, organizationId: 'tide-media' });
    removeOrganizationAccess({ db, tx, organizationId: 'tide-media', access, actor: { uid: 'staff-1', email: STAFF }, at: new Date(T0) });
  });
  assert.deepEqual(db.ids(REPRESENTATIVES), ['uid-ada']);
  assert.equal((await own(db, 'dee', { action: 'get' })).statusCode, 403);
});

test('a draft-only organization can take a representative', async () => {
  const db = seed({ 'cmsOrganizations_drafts/new-grant': { name: 'New Grant', status: 'dirty', visible: true } });
  const res = await staff(db, { action: 'grant', organizationId: 'new-grant', email: 'cy@example.org' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
});

test('only staff and operators reach the staff endpoint; a representative is refused', async () => {
  const db = seed({
    [`${EDIT_REQUESTS}/tide-media`]: {
      organizationId: 'tide-media', fields: { description: 'Forged.' }, base: { description: ORG_B.description },
      submittedByUid: 'uid-bo', submittedByEmail: 'bo@example.org', submittedAt: new Date(T0),
    },
  });
  assert.equal((await staff(db, { action: 'grant', organizationId: 'beacon-fund', email: 'cy@example.org' }, null)).statusCode, 401);
  // A representative of one organization cannot approve an edit, grant
  // access, or revoke anybody, on its own organization or another.
  for (const body of [
    { action: 'apply', organizationId: 'tide-media' },
    { action: 'apply', organizationId: 'beacon-fund' },
    { action: 'grant', organizationId: 'tide-media', email: 'ada@example.org' },
    { action: 'revoke', uid: 'uid-bo' },
    { action: 'discard', organizationId: 'tide-media' },
  ]) {
    const res = await staff(db, body, 'ada');
    assert.equal(res.statusCode, 403, JSON.stringify(body));
  }
  assert.equal(db.read(REPRESENTATIVES, 'uid-bo').organizationId, 'tide-media');
  assert.ok(db.read(EDIT_REQUESTS, 'tide-media'));
  assert.equal(db.read('cmsOrganizations_drafts', 'tide-media'), undefined);
  const op = await staff(db, { action: 'grant', organizationId: 'beacon-fund', email: 'cy@example.org' }, 'operator');
  assert.equal(op.statusCode, 200);
  assert.equal((await staff(db, { action: 'nope' })).statusCode, 400);
  assert.equal((await staff(db, { action: 'grant' }, 'staff', now)).statusCode, 400);
});

// ------------------------------------------------- the representative's view

test('a representative reads its own organization: the public profile and nothing staff-owned', async () => {
  const db = seed();
  const res = await own(db, 'ada', { action: 'get' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, {
    organizationId: 'beacon-fund',
    organization: {
      name: ORG_A.name,
      logoPath: ORG_A.logoPath,
      description: ORG_A.description,
      bio: ORG_A.bio,
      url: ORG_A.url,
    },
    pending: null,
    otherPending: false,
  });
  assert.ok(auth.revocationChecks.every(Boolean), 'every token is checked for revocation');
});

test('an account that represents nothing is refused, and an organization id in the body changes nothing', async () => {
  const db = seed();
  const res = await own(db, 'cy', { action: 'get', organizationId: 'beacon-fund' });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.code, 'not-representative');
  assert.equal((await own(db, null, { action: 'get' })).statusCode, 401);
  assert.equal((await own(db, 'unverified', { action: 'get' })).statusCode, 403);
  // A representative of B asking for A gets B.
  const bo = await own(db, 'bo', { action: 'get', organizationId: 'beacon-fund' });
  assert.equal(bo.body.organizationId, 'tide-media');
  assert.equal(bo.body.organization.name, 'Tide Media');
});

test('an organization that is not published yet shows no profile and takes no edit', async () => {
  const db = seed({
    [`${REPRESENTATIVES}/uid-cy`]: { uid: 'uid-cy', email: 'cy@example.org', organizationId: 'new-grant' },
    'cmsOrganizations_drafts/new-grant': { name: 'New Grant', description: 'Staff draft text.', status: 'dirty' },
  });
  const res = await own(db, 'cy', { action: 'get' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { organizationId: 'new-grant', organization: null, pending: null, otherPending: false });
  const edit = await own(db, 'cy', { action: 'submit', fields: { description: 'Mine.' } });
  assert.equal(edit.statusCode, 409);
  assert.equal(edit.body.error.code, 'not-published');
  assert.equal(db.read(EDIT_REQUESTS, 'new-grant'), undefined);
});

// ------------------------------------------------------- submitting an edit

test('a representative edit goes to the review queue, never to the live or draft organization', async () => {
  const db = seed();
  const res = await own(db, 'ada', {
    action: 'submit',
    fields: { description: '  Funds travel and child care.  ', url: 'https://beacon.example.org/grants' },
  });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.pending.fields, {
    description: 'Funds travel and child care.',
    url: 'https://beacon.example.org/grants',
  });
  assert.deepEqual(liveAndDraftWrites(db), [], 'nothing reaches cmsOrganizations or its drafts');
  assert.equal(db.read('cmsOrganizations', 'beacon-fund').description, ORG_A.description);
  const stored = db.read(EDIT_REQUESTS, 'beacon-fund');
  assert.deepEqual(stored.fields, {
    description: 'Funds travel and child care.',
    url: 'https://beacon.example.org/grants',
  });
  assert.deepEqual(stored.base, { description: ORG_A.description, url: ORG_A.url });
  assert.equal(stored.submittedByUid, 'uid-ada');
  assert.equal(stored.submittedByEmail, 'ada@example.org');
  assert.equal(stored.organizationId, 'beacon-fund');
  const rows = auditRows(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].action, 'submitOrganizationEdit');
  assert.equal(rows[0].docPath, `${EDIT_REQUESTS}/beacon-fund`);
  assert.equal(rows[0].uid, 'uid-ada');
  assert.equal(JSON.stringify(rows[0]).includes('child care'), false, 'the audit row holds no text');

  // The representative sees the queued edit apart from the live profile.
  const view = await own(db, 'ada', { action: 'get' });
  assert.equal(view.body.organization.description, ORG_A.description);
  assert.deepEqual(view.body.pending.fields, stored.fields);
  assert.equal(view.body.pending.submittedAt, new Date(T0).toISOString());
});

test('a representative cannot touch a staff-owned field, by name, and nothing is written', async () => {
  const db = seed();
  for (const field of ['tier', 'order', 'name', 'logoPath', 'visible', 'supportDescription', 'readMorePath', 'status', 'revision']) {
    const res = await own(db, 'ada', { action: 'submit', fields: { description: 'Fine.', [field]: 'x' } });
    assert.equal(res.statusCode, 400, field);
    assert.match(res.body.error.message, new RegExp(`^${field}: representatives cannot change this field`));
  }
  const script = await own(db, 'ada', { action: 'submit', fields: { url: 'javascript:alert(1)' } });
  assert.equal(script.statusCode, 400);
  assert.equal(db.read(EDIT_REQUESTS, 'beacon-fund'), undefined);
  assert.equal(auditRows(db).length, 0);
});

test('a representative of organization A cannot edit organization B, whatever the body names', async () => {
  const db = seed();
  const res = await own(db, 'ada', {
    action: 'submit',
    organizationId: 'tide-media',
    docId: 'tide-media',
    fields: { description: 'Written by A.' },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.organizationId, 'beacon-fund');
  assert.equal(db.read(EDIT_REQUESTS, 'tide-media'), undefined);
  assert.equal(db.read(EDIT_REQUESTS, 'beacon-fund').fields.description, 'Written by A.');
});

test('a second edit merges with the first and keeps the first base; reverting every field withdraws it', async () => {
  const db = seed();
  await own(db, 'ada', { action: 'submit', fields: { description: 'First.' } });
  await own(db, 'ada', { action: 'submit', fields: { description: 'Second.', bio: 'New bio.' } });
  let stored = db.read(EDIT_REQUESTS, 'beacon-fund');
  assert.deepEqual(stored.fields, { description: 'Second.', bio: 'New bio.' });
  assert.deepEqual(stored.base, { description: ORG_A.description, bio: ORG_A.bio });

  // Back to the live text: that field leaves the request.
  await own(db, 'ada', { action: 'submit', fields: { description: ORG_A.description } });
  stored = db.read(EDIT_REQUESTS, 'beacon-fund');
  assert.deepEqual(stored.fields, { bio: 'New bio.' });
  assert.deepEqual(stored.base, { bio: ORG_A.bio });

  const res = await own(db, 'ada', { action: 'submit', fields: { bio: ORG_A.bio } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.pending, null);
  assert.equal(db.read(EDIT_REQUESTS, 'beacon-fund'), undefined);
});

test('a historical demo refuses a representative edit', async () => {
  const db = seed({ 'config/event': { name: 'Example event', historicalDemo: true } });
  const res = await own(db, 'ada', { action: 'submit', fields: { description: 'Demo.' } });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.code, 'read-only-demo');
  assert.equal(db.read(EDIT_REQUESTS, 'beacon-fund'), undefined);
});

test('the representative endpoint takes POST only and a known action', async () => {
  const db = seed();
  assert.equal((await own(db, 'ada', { action: 'get' }, now)).statusCode, 200);
  const res = makeRes();
  await createOwnOrganizationProfileHandler({ db, auth, now, log: QUIET })(req('ada', {}, 'GET'), res);
  assert.equal(res.statusCode, 405);
  assert.equal((await own(db, 'ada', { action: 'grant' })).statusCode, 400);
});

// ------------------------------------------------------------- revocation

test('staff revoke a representative: the grant and its unreviewed edit go, with an audit row', async () => {
  const db = seed();
  await own(db, 'ada', { action: 'submit', fields: { description: 'Pending text.' } });
  const res = await staff(db, { action: 'revoke', uid: 'uid-ada' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, { uid: 'uid-ada', organizationId: 'beacon-fund', discardedEdit: true });
  assert.equal(db.read(REPRESENTATIVES, 'uid-ada'), undefined);
  assert.equal(db.read(EDIT_REQUESTS, 'beacon-fund'), undefined);
  const row = auditRows(db).find((entry) => entry.action === 'revokeOrganizationRepresentative');
  assert.deepEqual(row, {
    action: 'revokeOrganizationRepresentative',
    docPath: `${REPRESENTATIVES}/uid-ada`,
    uid: 'staff-1',
    email: STAFF,
    at: new Date(T0),
    details: { organizationId: 'beacon-fund', discardedEdit: true },
  });

  // The revoked account can no longer read or edit.
  assert.equal((await own(db, 'ada', { action: 'get' })).statusCode, 403);
  const after = await own(db, 'ada', { action: 'submit', fields: { description: 'Too late.' } });
  assert.equal(after.statusCode, 403);
  assert.equal(db.read(EDIT_REQUESTS, 'beacon-fund'), undefined);

  assert.equal((await staff(db, { action: 'revoke', uid: 'uid-ada' })).statusCode, 404);
  assert.equal((await staff(db, { action: 'revoke' })).statusCode, 400);
});

test('revoking one representative keeps an edit another representative sent', async () => {
  const db = seed({
    [`${REPRESENTATIVES}/uid-cy`]: { uid: 'uid-cy', email: 'cy@example.org', organizationId: 'beacon-fund' },
  });
  await own(db, 'cy', { action: 'submit', fields: { description: 'From Cy.' } });
  const res = await staff(db, { action: 'revoke', uid: 'uid-ada' });
  assert.equal(res.body.discardedEdit, false);
  assert.equal(db.read(EDIT_REQUESTS, 'beacon-fund').submittedByUid, 'uid-cy');
});

// ------------------------------------------------------- review and apply

test('staff apply an edit to the draft, keeping their own draft changes; the public page changes only on publish', async () => {
  const db = seed({
    // Staff are editing the same organization: a new tier and name in the draft.
    'cmsOrganizations_drafts/beacon-fund': {
      ...ORG_A, revision: undefined, publishedBy: undefined,
      name: 'Beacon Fund for Local News', tier: 'founding', status: 'dirty', basedOnRevision: 3,
    },
  });
  await own(db, 'ada', { action: 'submit', fields: { description: 'Funds travel and child care.', bio: 'A new history.' } });

  const res = await staff(db, { action: 'apply', organizationId: 'beacon-fund' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, {
    organizationId: 'beacon-fund',
    docPath: 'cmsOrganizations_drafts/beacon-fund',
    appliedFields: ['description', 'bio'],
    applied: { description: 'Funds travel and child care.', bio: 'A new history.' },
  });
  const draft = db.read('cmsOrganizations_drafts', 'beacon-fund');
  assert.equal(draft.description, 'Funds travel and child care.');
  assert.equal(draft.bio, 'A new history.');
  assert.equal(draft.name, 'Beacon Fund for Local News', 'the staff edit to the name is kept');
  assert.equal(draft.tier, 'founding', 'the staff edit to the tier is kept');
  assert.equal(draft.status, 'dirty');
  assert.equal(draft.updatedBy, STAFF);
  for (const key of Object.keys(draft)) {
    assert.equal(/submitted|representative/i.test(key), false, `no representative identity on the draft: ${key}`);
  }
  assert.equal(JSON.stringify(draft).includes('ada@example.org'), false);
  assert.equal(db.read(EDIT_REQUESTS, 'beacon-fund'), undefined);
  assert.equal(db.read('cmsOrganizations', 'beacon-fund').description, ORG_A.description, 'live is untouched until publish');
  const row = auditRows(db).find((entry) => entry.action === 'applyOrganizationEdit');
  assert.equal(row.docPath, 'cmsOrganizations_drafts/beacon-fund');
  assert.deepEqual(row.details, { fields: ['description', 'bio'], overwrite: false });

  await publishDocs({
    db, collection: 'cmsOrganizations', docIds: ['beacon-fund'], actor: { uid: 'staff-1', email: STAFF }, now,
  });
  const live = db.read('cmsOrganizations', 'beacon-fund');
  assert.equal(live.description, 'Funds travel and child care.');
  assert.equal(live.name, 'Beacon Fund for Local News');
  assert.equal(JSON.stringify(live).includes('ada@example.org'), false);
  assert.equal(JSON.stringify(live).includes('uid-ada'), false);
});

test('apply forks a draft from the live organization when staff have none, keeping visibility', async () => {
  const db = seed({ 'cmsOrganizations/beacon-fund': { ...ORG_A, visible: false } });
  await own(db, 'ada', { action: 'submit', fields: { url: 'https://beacon.example.org/new' } });
  const res = await staff(db, { action: 'apply', organizationId: 'beacon-fund' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const draft = db.read('cmsOrganizations_drafts', 'beacon-fund');
  assert.equal(draft.url, 'https://beacon.example.org/new');
  assert.equal(draft.visible, false);
  assert.equal(draft.basedOnRevision, 3);
  assert.equal(draft.supportDescription, ORG_A.supportDescription);
});

test('apply refuses a field staff changed since the edit was sent, until staff choose to overwrite', async () => {
  const db = seed();
  await own(db, 'ada', { action: 'submit', fields: { description: 'From the representative.', bio: 'New bio.' } });
  // Staff then change the description in their draft.
  await db.collection('cmsOrganizations_drafts').doc('beacon-fund').set({
    ...ORG_A, revision: undefined, publishedBy: undefined,
    description: 'From staff.', status: 'dirty', basedOnRevision: 3,
  });

  const refused = await staff(db, { action: 'apply', organizationId: 'beacon-fund' });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.error.code, 'staff-changed');
  assert.match(refused.body.error.message, /description/);
  assert.equal(refused.body.error.message.includes('bio'), false);
  assert.equal(db.read('cmsOrganizations_drafts', 'beacon-fund').description, 'From staff.');
  assert.ok(db.read(EDIT_REQUESTS, 'beacon-fund'));

  const forced = await staff(db, { action: 'apply', organizationId: 'beacon-fund', overwrite: true });
  assert.equal(forced.statusCode, 200, JSON.stringify(forced.body));
  assert.equal(db.read('cmsOrganizations_drafts', 'beacon-fund').description, 'From the representative.');
  const row = auditRows(db).find((entry) => entry.action === 'applyOrganizationEdit');
  assert.deepEqual(row.details, { fields: ['description', 'bio'], overwrite: true });
});

test('a staff change that matches the representative text is not a conflict', async () => {
  const db = seed();
  await own(db, 'ada', { action: 'submit', fields: { description: 'Same text.' } });
  await db.collection('cmsOrganizations_drafts').doc('beacon-fund').set({
    ...ORG_A, revision: undefined, publishedBy: undefined, description: 'Same text.', status: 'dirty',
  });
  const res = await staff(db, { action: 'apply', organizationId: 'beacon-fund' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
});

test('apply refuses an edit whose sender lost access, and an organization that is gone', async () => {
  const db = seed({
    [`${EDIT_REQUESTS}/beacon-fund`]: {
      organizationId: 'beacon-fund', fields: { description: 'Stale.' }, base: { description: ORG_A.description },
      submittedByUid: 'uid-gone', submittedByEmail: 'gone@example.org', submittedAt: new Date(T0),
    },
    // Bo represents tide-media, not beacon-fund.
    [`${EDIT_REQUESTS}/tide-media`]: {
      organizationId: 'tide-media', fields: { description: 'Crossed.' }, base: { description: ORG_B.description },
      submittedByUid: 'uid-ada', submittedByEmail: 'ada@example.org', submittedAt: new Date(T0),
    },
  });
  for (const organizationId of ['beacon-fund', 'tide-media']) {
    const res = await staff(db, { action: 'apply', organizationId });
    assert.equal(res.statusCode, 409, organizationId);
    assert.equal(res.body.error.code, 'representative-revoked');
  }
  assert.equal(db.read('cmsOrganizations_drafts', 'beacon-fund'), undefined);
  assert.equal(db.read('cmsOrganizations_drafts', 'tide-media'), undefined);

  // Nothing queued there: no edit to apply (#1790).
  const none = await staff(db, { action: 'apply', organizationId: 'no-such-org' });
  assert.equal(none.statusCode, 409);
  assert.equal(none.body.error.code, 'edit-resolved');
});

test('staff discard an edit: the request goes, the organization is untouched, and a row is written', async () => {
  const db = seed();
  await own(db, 'ada', { action: 'submit', fields: { description: 'Not wanted.' } });
  const res = await staff(db, { action: 'discard', organizationId: 'beacon-fund' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(db.read(EDIT_REQUESTS, 'beacon-fund'), undefined);
  assert.equal(db.read('cmsOrganizations_drafts', 'beacon-fund'), undefined);
  assert.ok(auditRows(db).some((row) => row.action === 'discardOrganizationEdit'
    && row.docPath === `${EDIT_REQUESTS}/beacon-fund`));
  // A second press finds the edit resolved and writes nothing (#1790).
  const rows = auditRows(db).length;
  const again = await staff(db, { action: 'discard', organizationId: 'beacon-fund' });
  assert.equal(again.statusCode, 409);
  assert.equal(again.body.error.code, 'edit-resolved');
  assert.equal(auditRows(db).length, rows);
});

// Issue #1790: apply and discard act on the edit the admin reviewed, named
// by its stamps. A second press, or two at once, act once.
test('apply twice, or twice at once, applies the edit once with one audit row', async () => {
  const db = seed();
  await own(db, 'ada', { action: 'submit', fields: { description: 'Once.' } });
  const reviewed = shownStamps(db, 'beacon-fund');
  const first = await staff(db, { action: 'apply', organizationId: 'beacon-fund', reviewed });
  const again = await staff(db, { action: 'apply', organizationId: 'beacon-fund', reviewed });
  assert.equal(first.statusCode, 200, JSON.stringify(first.body));
  assert.equal(again.statusCode, 409);
  assert.equal(again.body.error.code, 'edit-resolved');
  assert.equal(auditRows(db).filter((row) => row.action === 'applyOrganizationEdit').length, 1);

  const raced = seed();
  await own(raced, 'ada', { action: 'submit', fields: { description: 'Once.' } });
  const shown = shownStamps(raced, 'beacon-fund');
  const results = await Promise.all([
    staff(raced, { action: 'apply', organizationId: 'beacon-fund', reviewed: shown }),
    staff(raced, { action: 'apply', organizationId: 'beacon-fund', reviewed: shown }),
  ]);
  assert.deepEqual(results.map((res) => res.statusCode).sort(), [200, 409]);
  assert.equal(results.find((res) => res.statusCode === 409).body.error.code, 'edit-resolved');
  assert.equal(auditRows(raced).filter((row) => row.action === 'applyOrganizationEdit').length, 1);
  assert.equal(raced.read('cmsOrganizations_drafts', 'beacon-fund').description, 'Once.');
});

test('apply and discard refuse an edit sent again, or a draft changed, after the admin opened it', async () => {
  const db = seed();
  await own(db, 'ada', { action: 'submit', fields: { description: 'First.' } });
  const opened = shownStamps(db, 'beacon-fund');
  await own(db, 'ada', { action: 'submit', fields: { description: 'Second.' } }, () => now() + 60_000);
  for (const action of ['apply', 'discard']) {
    const res = await staff(db, { action, organizationId: 'beacon-fund', reviewed: opened });
    assert.equal(res.statusCode, 409, action);
    assert.equal(res.body.error.code, 'stale-confirmation');
  }
  assert.equal(db.read(EDIT_REQUESTS, 'beacon-fund').fields.description, 'Second.');
  assert.equal(db.read('cmsOrganizations_drafts', 'beacon-fund'), undefined);

  const reviewed = shownStamps(db, 'beacon-fund');
  await db.collection('cmsOrganizations_drafts').doc('beacon-fund').set({
    ...ORG_A, revision: undefined, publishedBy: undefined, status: 'dirty', basedOnRevision: 3, updatedAt: new Date(now() + 120_000),
  });
  const draftChanged = await staff(db, { action: 'apply', organizationId: 'beacon-fund', reviewed });
  assert.equal(draftChanged.statusCode, 409);
  assert.equal(draftChanged.body.error.code, 'stale-confirmation');
  assert.match(draftChanged.body.error.message, /organization changed/);
  assert.equal(db.read(EDIT_REQUESTS, 'beacon-fund').fields.description, 'Second.');
});

test('a second representative of the same organization cannot merge into, or read, the first one’s edit', async () => {
  const db = seed({
    [`${REPRESENTATIVES}/uid-cy`]: { uid: 'uid-cy', email: 'cy@example.org', organizationId: 'beacon-fund' },
  });
  await own(db, 'ada', { action: 'submit', fields: { description: 'From Ada.' } });
  const view = await own(db, 'cy', { action: 'get' });
  assert.equal(view.body.pending, null);
  assert.equal(view.body.otherPending, true);
  const res = await own(db, 'cy', { action: 'submit', fields: { bio: 'From Cy.' } });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'other-edit-waiting');
  const stored = db.read(EDIT_REQUESTS, 'beacon-fund');
  assert.deepEqual(stored.fields, { description: 'From Ada.' });
  assert.equal(stored.submittedByUid, 'uid-ada');
  // Ada's own view still shows her edit.
  const ada = await own(db, 'ada', { action: 'get' });
  assert.deepEqual(ada.body.pending.fields, { description: 'From Ada.' });
  assert.equal(ada.body.otherPending, false);
});

// Codex review on #540: the editor must adopt what apply actually wrote. A
// transaction that retries reads the queue again, so the values can be a
// newer edit than the one the page listed.
test('apply answers with the values it wrote to the draft, read inside its own transaction', async () => {
  const db = seed();
  await own(db, 'ada', { action: 'submit', fields: { description: 'First text.' } });
  // The representative sends again after the page listed the first text,
  // and the first attempt of the apply transaction meets that write.
  let raced = false;
  const runTransaction = db.runTransaction.bind(db);
  db.runTransaction = async (fn, options) => runTransaction(async (tx) => {
    const result = await fn(tx);
    if (!raced) {
      raced = true;
      await own(db, 'ada', { action: 'submit', fields: { description: '  Newer text.  ', url: 'HTTPS://Beacon.example.org/new' } });
    }
    return result;
  }, options);
  const res = await staff(db, { action: 'apply', organizationId: 'beacon-fund' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.ok(raced);
  const draft = db.read('cmsOrganizations_drafts', 'beacon-fund');
  assert.equal(draft.description, 'Newer text.');
  assert.deepEqual(res.body.applied, { description: draft.description, url: draft.url });
  assert.deepEqual(res.body.appliedFields, ['description', 'url']);
});

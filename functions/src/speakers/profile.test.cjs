'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  applyCreateSpeaker,
  applyUpdateSpeaker,
  applyGetOwnSpeakerProfile,
  applyUpdateOwnSpeakerProfile,
  applyApplySpeakerPendingEdits,
  applyDiscardSpeakerPendingEdits,
  createCreateSpeakerHandler,
  createUpdateSpeakerHandler,
  createGetOwnSpeakerProfileHandler,
  createUpdateOwnSpeakerProfileHandler,
  createApplySpeakerPendingEditsHandler,
  createDiscardSpeakerPendingEditsHandler,
} = require('./profile.cjs');
const { makeSpeakersDb: makeBareSpeakersDb } = require('./speakersFake.cjs');

// requireAdmin reads config/bootstrap LIVE from the db it is handed (issue
// #186 review: it fails closed on an absent document), so every fake this
// file builds carries the admin and the staff address the tests use.
const makeSpeakersDb = (seed = {}) => makeBareSpeakersDb({
  'config/bootstrap': { adminEmails: [ACTOR.email], staffEmails: ['staff@example.org'] },
  ...seed,
});

const ACTOR = { uid: 'admin-1', email: 'admin@example.org' };
const NOW = () => Date.parse('2026-08-21T12:00:00Z');
const AT = new Date('2026-08-21T12:00:00Z');

test('create writes a canonical record with server-owned defaults', async () => {
  const db = makeSpeakersDb();
  const result = await applyCreateSpeaker({
    db,
    payload: { firstName: 'Rae', lastName: 'Okonkwo', email: 'RAE@Example.org ', bio: 'Reporter.' },
    actor: ACTOR,
    now: NOW,
    newId: () => 'minted-rae',
  });

  assert.deepEqual(result, { ok: true, speakerId: 'minted-rae', docPath: 'speakers/minted-rae' });
  const stored = db.read('speakers', 'minted-rae');
  assert.equal(stored.slug, 'rae-okonkwo');
  assert.equal(stored.email, 'rae@example.org');
  assert.equal(stored.status, 'draft');
  assert.equal(stored.uid, null);
  assert.equal(stored.inviteToken, null);
  assert.equal(stored.approvedAt, null);
  assert.deepEqual(stored.createdAt, AT);
  assert.equal(stored.updatedBy, ACTOR.email);
  assert.deepEqual(stored.socialHandles, {});
});

test('create never writes speakers_public — the projection is the trigger', async () => {
  const db = makeSpeakersDb();
  await applyCreateSpeaker({
    db,
    payload: { firstName: 'Rae', lastName: 'Okonkwo', status: 'approved' },
    actor: ACTOR,
    now: NOW,
  });
  assert.deepEqual(db.writes.filter((w) => w.path.startsWith('speakers_public/')), []);
});

test('creating as approved stamps approvedAt', async () => {
  const db = makeSpeakersDb();
  await applyCreateSpeaker({
    db,
    payload: { firstName: 'Rae', lastName: 'Okonkwo', status: 'approved' },
    actor: ACTOR,
    now: NOW,
    newId: () => 'minted-rae',
  });
  assert.deepEqual(db.read('speakers', 'minted-rae').approvedAt, AT);
});

test('a caller-chosen speakerId is refused and the server mints the id', async () => {
  const db = makeSpeakersDb();
  const refused = await applyCreateSpeaker({
    db, speakerId: 'spk-7', payload: { firstName: 'A', lastName: 'B' }, actor: ACTOR, now: NOW,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 400);
  assert.match(refused.message, /^speakerId: the server assigns the document id$/);
  assert.deepEqual(db.writes, []);

  const minted = await applyCreateSpeaker({
    db, payload: { firstName: 'C', lastName: 'D' }, actor: ACTOR, now: NOW, newId: () => 'minted-1',
  });
  assert.equal(minted.ok, true);
  assert.equal(minted.speakerId, 'minted-1');
  assert.equal(db.read('speakers', 'minted-1').slug, 'c-d');
});

test('a duplicate id is a 409 and does not clobber the first record', async () => {
  const db = makeSpeakersDb();
  await applyCreateSpeaker({
    db, payload: { firstName: 'Rae', lastName: 'Okonkwo' }, actor: ACTOR, now: NOW, newId: () => 'same-id',
  });
  const again = await applyCreateSpeaker({
    db, payload: { firstName: 'Rae', lastName: 'Okonkwo', bio: 'clobber' }, actor: ACTOR, now: NOW, newId: () => 'same-id',
  });
  assert.equal(again.ok, false);
  assert.equal(again.status, 409);
  assert.equal(db.read('speakers', 'same-id').bio, '');
});

test('a slug already owned by another speaker is a 409 naming the owner', async () => {
  const db = makeSpeakersDb({
    'speakers/existing': { firstName: 'Rae', lastName: 'Okonkwo', slug: 'rae-okonkwo', status: 'draft' },
  });
  const result = await applyCreateSpeaker({
    db, payload: { firstName: 'Rae', lastName: 'Okonkwo' }, actor: ACTOR, now: NOW, newId: () => 'other',
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.match(result.message, /^slug: "rae-okonkwo" is already used by speaker "existing"$/);
  assert.equal(db.read('speakers', 'other'), undefined);
});

test('a payload carrying a server-owned field is rejected by name', async () => {
  const db = makeSpeakersDb();
  const result = await applyCreateSpeaker({
    db, payload: { firstName: 'A', lastName: 'B', uid: 'u1' }, actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.match(result.message, /^uid: read-only/);
  assert.deepEqual(db.writes, []);
});

test('update merges only the keys sent and stamps the actor', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': {
      firstName: 'Rae', lastName: 'Okonkwo', slug: 'rae-okonkwo', bio: 'old',
      status: 'draft', uid: 'u1', inviteToken: 'tok', approvedAt: null,
    },
  });
  const result = await applyUpdateSpeaker({
    db, speakerId: 's1', payload: { bio: 'new' }, actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  const stored = db.read('speakers', 's1');
  assert.equal(stored.bio, 'new');
  assert.equal(stored.firstName, 'Rae');
  assert.equal(stored.uid, 'u1', 'the linkage half must survive an unrelated edit');
  assert.equal(stored.updatedBy, ACTOR.email);
});

test('an open editor changes a name and email again after a save that stored them trimmed', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'Rae', lastName: 'Okonkwo', slug: 'rae-okonkwo', email: 'rae@example.org', status: 'draft' },
  });
  const save = (payload, expected) => applyUpdateSpeaker({ db, speakerId: 's1', payload, expected, actor: ACTOR, now: NOW });
  const typed = { firstName: 'Rachel ', email: 'Rachel@Example.org' };
  assert.equal((await save(typed, { firstName: 'Rae', email: 'rae@example.org' })).ok, true);
  assert.equal((await save({ firstName: 'Ray', email: 'ray@example.org' }, typed)).ok, true);
  assert.equal(db.read('speakers', 's1').firstName, 'Ray');
  assert.equal(db.read('speakers', 's1').email, 'ray@example.org');
  assert.equal((await save({ firstName: 'Rosa' }, typed)).code, 'edit-conflict');
});

test('a name change re-derives the slug unless one is sent explicitly', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'Rae', lastName: 'Okonkwo', slug: 'rae-okonkwo', status: 'draft' },
  });
  await applyUpdateSpeaker({ db, speakerId: 's1', payload: { lastName: 'Adeyemi' }, actor: ACTOR, now: NOW });
  assert.equal(db.read('speakers', 's1').slug, 'rae-adeyemi');

  await applyUpdateSpeaker({
    db, speakerId: 's1', payload: { lastName: 'Bello', slug: 'kept-slug' }, actor: ACTOR, now: NOW,
  });
  assert.equal(db.read('speakers', 's1').slug, 'kept-slug');
});

test('a rename onto another speaker slug is a 409', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'Rae', lastName: 'Okonkwo', slug: 'rae-okonkwo', status: 'draft' },
    'speakers/s2': { firstName: 'Sam', lastName: 'Example', slug: 'sam-example', status: 'draft' },
  });
  const result = await applyUpdateSpeaker({
    db, speakerId: 's1', payload: { slug: 'sam-example' }, actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(db.read('speakers', 's1').slug, 'rae-okonkwo');
});

test('approvedAt is stamped on entering approved and not rewritten afterwards', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'draft', approvedAt: null },
  });
  await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'approved' }, expectedStatus: 'draft', actor: ACTOR, now: NOW });
  assert.deepEqual(db.read('speakers', 's1').approvedAt, AT);

  const later = () => Date.parse('2026-09-01T00:00:00Z');
  await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'approved', bio: 'x' }, expectedStatus: 'approved', actor: ACTOR, now: later });
  assert.deepEqual(db.read('speakers', 's1').approvedAt, AT);
});

test('a status that is stored already is accepted again, and another one is still refused', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'approved', approvedAt: AT, uid: null },
  });
  const again = await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'approved' }, expectedStatus: 'draft', actor: ACTOR, now: NOW });
  assert.equal(again.ok, true, JSON.stringify(again));
  const other = await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'removed' }, expectedStatus: 'draft', actor: ACTOR, now: NOW });
  assert.equal(other.ok, false);
  assert.equal(other.status, 409);
  assert.equal(db.read('speakers', 's1').status, 'approved');
});

test('re-approval after a removal keeps the ORIGINAL approvedAt', async () => {
  // approvedAt is history: when this speaker was first approved. A later
  // save is not a new fact about that.
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'draft', approvedAt: null, uid: null },
  });
  await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'approved' }, expectedStatus: 'draft', actor: ACTOR, now: NOW });
  await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'removed' }, expectedStatus: 'approved', actor: ACTOR, now: NOW });

  const later = () => Date.parse('2026-09-01T00:00:00Z');
  await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'approved' }, expectedStatus: 'removed', actor: ACTOR, now: later });
  assert.deepEqual(db.read('speakers', 's1').approvedAt, AT);
});

test('setting status to removed ends speaker access and keeps the attendee account', async () => {
  // users.speakerId is cleared, so every speaker-only grant fails closed.
  // users.removedSpeakerId keeps attendee access; speakers.uid stays.
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'approved', uid: 'u1' },
    'users/u1': { uid: 'u1', speakerId: 's1', registrationStatus: 'pending' },
  });
  const result = await applyUpdateSpeaker({
    db, speakerId: 's1', payload: { status: 'removed' }, expectedStatus: 'approved', actor: ACTOR, now: NOW,
  });

  assert.equal(result.ok, true);
  assert.equal(db.read('users', 'u1').speakerId, null);
  assert.equal(db.read('users', 'u1').removedSpeakerId, 's1');
  assert.equal(db.read('speakers', 's1').uid, 'u1');
  assert.equal(db.read('speakers', 's1').status, 'removed');
});

test('a removed speaker set back to Draft relinks the kept account as accepted', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'removed', uid: 'u1' },
    'users/u1': { uid: 'u1', speakerId: null, removedSpeakerId: 's1', registrationStatus: 'pending' },
  });
  const result = await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'draft' }, expectedStatus: 'removed', actor: ACTOR, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 's1').status, 'accepted');
  assert.equal(db.read('speakers', 's1').uid, 'u1');
  assert.equal(db.read('users', 'u1').speakerId, 's1');
  assert.equal(db.read('users', 'u1').removedSpeakerId, null);
});

test('a removed speaker whose account now holds another speaker goes back to an unlinked draft', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'removed', uid: 'u1' },
    'users/u1': { uid: 'u1', speakerId: 's2', removedSpeakerId: 's1', registrationStatus: 'pending' },
  });
  const result = await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'draft' }, expectedStatus: 'removed', actor: ACTOR, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 's1').status, 'draft');
  assert.equal(db.read('speakers', 's1').uid, null);
  assert.equal(db.read('users', 'u1').speakerId, 's2');
  assert.equal(db.read('users', 'u1').removedSpeakerId, null);
});

test('a removed speaker whose account is gone goes back to an unlinked draft', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'removed', uid: 'ghost' },
  });
  const result = await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'draft' }, expectedStatus: 'removed', actor: ACTOR, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 's1').status, 'draft');
  assert.equal(db.read('speakers', 's1').uid, null);
});

test('unpublishing a speaker who has an account keeps them accepted and linked', async () => {
  // Staff can set only draft, approved or removed, so "Draft" is how they
  // unpublish. For a speaker with an account that stores 'accepted': the
  // person keeps their dashboard and access, and can be published again
  // without a new invite. 'draft' stays the state of a record with no account.
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'approved', uid: 'u1' },
    'users/u1': { uid: 'u1', speakerId: 's1', registrationStatus: 'pending' },
  });
  const result = await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'draft' }, expectedStatus: 'approved', actor: ACTOR, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 's1').status, 'accepted');
  assert.equal(db.read('speakers', 's1').uid, 'u1');
  assert.equal(db.read('users', 'u1').speakerId, 's1');

  // An accepted speaker set to draft stays accepted too.
  await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'draft' }, expectedStatus: 'accepted', actor: ACTOR, now: NOW });
  assert.equal(db.read('speakers', 's1').status, 'accepted');

  // With no account, draft is draft.
  const unlinked = makeSpeakersDb({ 'speakers/s2': { firstName: 'C', lastName: 'D', slug: 'c-d', status: 'approved', uid: null } });
  await applyUpdateSpeaker({ db: unlinked, speakerId: 's2', payload: { status: 'draft' }, expectedStatus: 'approved', actor: ACTOR, now: NOW });
  assert.equal(unlinked.read('speakers', 's2').status, 'draft');
});

test('removing a speaker whose account is already gone still succeeds', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'approved', uid: 'ghost' },
  });
  const result = await applyUpdateSpeaker({
    db, speakerId: 's1', payload: { status: 'removed' }, expectedStatus: 'approved', actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 's1').uid, null);
});

test('an unrelated edit to an already-removed speaker does not re-run the unlink', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'removed', uid: null },
  });
  await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'removed', bio: 'x' }, expectedStatus: 'removed', actor: ACTOR, now: NOW });
  assert.deepEqual(
    db.writes.map((w) => w.path),
    ['speakers/s1'],
  );
});

test('a removed speaker goes back only to draft; a draft may be published with no account', async () => {
  // Owner decision (2026-11-08): a removed speaker returns to draft, where
  // staff choose to publish or invite again.
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'removed', uid: null },
  });
  const refused = await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'approved' }, expectedStatus: 'removed', actor: ACTOR, now: NOW });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 409);
  assert.equal(refused.code, 'status-conflict');
  assert.match(refused.message, /Draft/);
  assert.equal(db.read('speakers', 's1').status, 'removed');
  assert.deepEqual(db.writes, []);
  const restored = await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'draft' }, expectedStatus: 'removed', actor: ACTOR, now: NOW });
  assert.equal(restored.ok, true);
  const published = await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'approved' }, expectedStatus: 'draft', actor: ACTOR, now: NOW });
  assert.equal(published.ok, true);
  assert.equal(db.read('speakers', 's1').status, 'approved');
});

test('a speaker stored without a status moves as a draft does', async () => {
  const db = makeSpeakersDb({ 'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', uid: null } });
  const published = await applyUpdateSpeaker({ db, speakerId: 's1', payload: { status: 'approved' }, expectedStatus: 'draft', actor: ACTOR, now: NOW });
  assert.equal(published.ok, true);
});

test('create reserves the slug, and the reservation blocks a second create', async () => {
  // The reservation document is the lock a `where('slug','==',…)` query
  // cannot be: an empty query result puts nothing in the read set.
  const db = makeSpeakersDb();
  await applyCreateSpeaker({
    db, payload: { firstName: 'Rae', lastName: 'Okonkwo' }, actor: ACTOR, now: NOW, newId: () => 'minted-rae',
  });
  assert.deepEqual(db.read('speaker_slugs', 'rae-okonkwo'), { speakerId: 'minted-rae', updatedAt: AT });

  const clash = await applyCreateSpeaker({
    db, payload: { firstName: 'Rae', lastName: 'Okonkwo' }, actor: ACTOR, now: NOW, newId: () => 'other',
  });
  assert.equal(clash.ok, false);
  assert.equal(clash.status, 409);
  assert.match(clash.message, /^slug: "rae-okonkwo" is already used by speaker "minted-rae"$/);
  assert.equal(db.read('speakers', 'other'), undefined);
});

test('a reservation with no matching speaker record still blocks the slug', async () => {
  // The record-level query would miss this; the reservation is what makes
  // the check atomic, so it has to be authoritative on its own.
  const db = makeSpeakersDb({ 'speaker_slugs/taken-name': { speakerId: 'someone' } });
  const result = await applyCreateSpeaker({
    db, payload: { firstName: 'Taken', lastName: 'Name' }, actor: ACTOR, now: NOW, newId: () => 'new-one',
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.match(result.message, /already used by speaker "someone"/);
});

test('renaming moves the reservation and releases the old slug', async () => {
  const db = makeSpeakersDb();
  await applyCreateSpeaker({
    db, payload: { firstName: 'Rae', lastName: 'Okonkwo' }, actor: ACTOR, now: NOW, newId: () => 'rae-okonkwo',
  });
  await applyUpdateSpeaker({
    db, speakerId: 'rae-okonkwo', payload: { lastName: 'Adeyemi' }, actor: ACTOR, now: NOW,
  });

  assert.equal(db.read('speaker_slugs', 'rae-okonkwo'), undefined);
  assert.deepEqual(db.read('speaker_slugs', 'rae-adeyemi'), { speakerId: 'rae-okonkwo', updatedAt: AT });
  // The freed slug is claimable again.
  const reuse = await applyCreateSpeaker({
    db, payload: { firstName: 'Rae', lastName: 'Okonkwo' }, actor: ACTOR, now: NOW, newId: () => 'second',
  });
  assert.equal(reuse.ok, true);
  assert.equal(reuse.speakerId, 'second');
});

test('a save that does not move the slug leaves the reservation alone', async () => {
  const db = makeSpeakersDb();
  await applyCreateSpeaker({
    db, payload: { firstName: 'Rae', lastName: 'Okonkwo' }, actor: ACTOR, now: NOW, newId: () => 'rae-okonkwo',
  });
  const before = db.writes.length;
  await applyUpdateSpeaker({ db, speakerId: 'rae-okonkwo', payload: { bio: 'x' }, actor: ACTOR, now: NOW });
  assert.deepEqual(db.writes.slice(before).map((w) => w.path), ['speakers/rae-okonkwo']);
});

test('updating a speaker that does not exist is a 404', async () => {
  const db = makeSpeakersDb();
  const result = await applyUpdateSpeaker({ db, speakerId: 'nope', payload: { bio: 'x' }, actor: ACTOR, now: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
});

test('an update with nothing editable in it is refused rather than stamped', async () => {
  const db = makeSpeakersDb({ 'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b' } });
  const result = await applyUpdateSpeaker({ db, speakerId: 's1', payload: {}, actor: ACTOR, now: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.deepEqual(db.writes, []);
});

// --- handlers -----------------------------------------------------------

function fakeRes() {
  const res = { statusCode: null, body: null, headers: {} };
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

function adminDeps(db, { admin = true } = {}) {
  return {
    db,
    // The gate reads the admin list live off the db, so "not an admin" is
    // a token whose address is not on it.
    auth: { verifyIdToken: async () => ({ uid: ACTOR.uid, email: admin ? ACTOR.email : 'stranger@example.org', email_verified: true }) },
    getConfig: async () => ({ bootstrap: { adminEmails: [ACTOR.email] } }),
    now: NOW,
    log: { error() {}, warn() {} },
  };
}

const adminReq = (body) => ({ method: 'POST', body, headers: { authorization: 'Bearer t' } });

test('both handlers are admin-gated and POST-only', async () => {
  for (const create of [createCreateSpeakerHandler, createUpdateSpeakerHandler]) {
    const db = makeSpeakersDb();
    const denied = fakeRes();
    await create(adminDeps(db, { admin: false }))(adminReq({ speaker: { firstName: 'A', lastName: 'B' } }), denied);
    assert.equal(denied.statusCode, 403);

    const wrongMethod = fakeRes();
    await create(adminDeps(db))({ method: 'GET' }, wrongMethod);
    assert.equal(wrongMethod.statusCode, 405);
    assert.deepEqual(db.writes, []);
  }
});

test('a successful create is audited and answers with the id', async () => {
  const db = makeSpeakersDb();
  const res = fakeRes();
  await createCreateSpeakerHandler({ ...adminDeps(db), newId: () => 'minted-rae' })(
    adminReq({ speaker: { firstName: 'Rae', lastName: 'Okonkwo' } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.speakerId, 'minted-rae');
  assert.equal(db.read('speakers', 'minted-rae').slug, 'rae-okonkwo');
  const logs = db.ids('admin_logs').map((id) => db.read('admin_logs', id));
  assert.equal(logs[0].action, 'createSpeaker');
});

test('a validation failure is returned verbatim so the form can mark the field', async () => {
  const db = makeSpeakersDb();
  const res = fakeRes();
  await createCreateSpeakerHandler(adminDeps(db))(adminReq({ speaker: { bio: 'x' } }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'firstName: required; lastName: required');
});

test('a successful update is audited', async () => {
  const db = makeSpeakersDb({ 'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'draft' } });
  const res = fakeRes();
  await createUpdateSpeakerHandler(adminDeps(db))(adminReq({ speakerId: 's1', speaker: { bio: 'x' } }), res);
  assert.equal(res.statusCode, 200);
  const logs = db.ids('admin_logs').map((id) => db.read('admin_logs', id));
  assert.equal(logs[0].action, 'updateSpeaker');
});

test('updating a missing speaker answers 404 through the handler', async () => {
  const res = fakeRes();
  await createUpdateSpeakerHandler(adminDeps(makeSpeakersDb()))(
    adminReq({ speakerId: 'nope', speaker: { bio: 'x' } }),
    res,
  );
  assert.equal(res.statusCode, 404);
});

// --- invitation invalidation on admin edits (issue #21) -------------------

const { SPEAKER_INVITES, hashInviteToken } = require('./inviteTokens.cjs');

/** A speaker with one outstanding invitation, seeded directly. */
function invitedWorld(token = 'tok-1', email = 'rae@example.org') {
  const hash = hashInviteToken(token);
  return {
    world: {
      'speakers/rae': {
        firstName: 'Rae',
        lastName: 'Okonkwo',
        slug: 'rae-okonkwo',
        email,
        status: 'invited',
        uid: null,
        inviteToken: hash,
      },
      [`${SPEAKER_INVITES}/${hash}`]: { speakerId: 'rae', email, status: 'pending' },
    },
    hash,
  };
}

test('changing an invited speaker’s email kills the token mailed to the old address', async () => {
  // Acceptance authorizes against the address stored on the speaker, so an
  // outstanding token left live after a re-point would hand the OLD
  // recipient a working credential for the new one.
  const { world, hash } = invitedWorld();
  const db = makeSpeakersDb(world);

  const result = await applyUpdateSpeaker({
    db, speakerId: 'rae', payload: { email: 'new@example.org' }, actor: ACTOR, now: NOW,
  });

  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 'rae').inviteToken, null);
  assert.equal(db.read('speakers', 'rae').email, 'new@example.org');
  // Back to the state §4.3 defines as "a record that has not been invited",
  // which is what the admin list reads to offer Invite again.
  assert.equal(db.read('speakers', 'rae').status, 'draft');
  assert.equal(db.read(SPEAKER_INVITES, hash).status, 'superseded');
});

test('a same-address save leaves an outstanding invitation alone', async () => {
  const { world, hash } = invitedWorld();
  const db = makeSpeakersDb(world);

  const result = await applyUpdateSpeaker({
    // The same address in different case, plus an unrelated edit: retyping
    // an address identically must not cost the speaker their live link.
    db, speakerId: 'rae', payload: { email: 'RAE@example.org', bio: 'Reporter.' }, actor: ACTOR, now: NOW,
  });

  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 'rae').status, 'invited');
  assert.equal(db.read('speakers', 'rae').inviteToken, hash);
  assert.equal(db.read(SPEAKER_INVITES, hash).status, 'pending');
});

test('an edit that leaves `invited` by status still kills the token', async () => {
  const { world, hash } = invitedWorld();
  const db = makeSpeakersDb(world);

  await applyUpdateSpeaker({
    db, speakerId: 'rae', payload: { status: 'removed' }, expectedStatus: 'invited', actor: ACTOR, now: NOW,
  });

  assert.equal(db.read('speakers', 'rae').status, 'removed');
  assert.equal(db.read('speakers', 'rae').inviteToken, null);
  assert.equal(db.read(SPEAKER_INVITES, hash).status, 'superseded');
});

// --- stale status saves (issue #1359) --------------------------------------

test('a status change names the status it saw; a teammate\'s newer status is not reverted', async () => {
  // Tab A loaded the speaker as a draft. A teammate then published them.
  // Tab A's "Draft" pick must not unpublish the speaker it never saw published.
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'approved', uid: null },
  });
  const stale = await applyUpdateSpeaker({
    db, speakerId: 's1', payload: { status: 'draft', bio: 'x' }, expectedStatus: 'draft', actor: ACTOR, now: NOW,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.status, 409);
  assert.equal(stale.code, 'status-conflict');
  assert.match(stale.message, /^status: Someone changed this speaker’s status to Published\. /);
  assert.deepEqual(db.writes, [], 'a refused status change writes nothing, the other fields included');
  assert.equal(db.read('speakers', 's1').status, 'approved');

  const missing = await applyUpdateSpeaker({
    db, speakerId: 's1', payload: { status: 'draft' }, actor: ACTOR, now: NOW,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 400);
  assert.match(missing.message, /expectedStatus/);
  assert.equal(db.read('speakers', 's1').status, 'approved');
});

test('a repeated removal from a stale tab cannot unlink a speaker who was restored and accepted', async () => {
  // Tab A removed the speaker. A teammate restored them to draft, invited
  // them, and they accepted. Tab A sending its old removal again must not
  // sever the new account link.
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'accepted', uid: 'u1' },
    'users/u1': { uid: 'u1', speakerId: 's1', registrationStatus: 'pending' },
  });
  const stale = await applyUpdateSpeaker({
    db, speakerId: 's1', payload: { status: 'removed' }, expectedStatus: 'removed', actor: ACTOR, now: NOW,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'status-conflict');
  assert.equal(db.read('speakers', 's1').uid, 'u1');
  assert.equal(db.read('users', 'u1').speakerId, 's1');
});

test('a stale status change cannot cancel a teammate\'s outstanding invitation', async () => {
  const { world, hash } = invitedWorld();
  const db = makeSpeakersDb(world);
  const stale = await applyUpdateSpeaker({
    db, speakerId: 'rae', payload: { status: 'approved' }, expectedStatus: 'draft', actor: ACTOR, now: NOW,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'status-conflict');
  assert.equal(db.read('speakers', 'rae').status, 'invited');
  assert.equal(db.read('speakers', 'rae').inviteToken, hash);
  assert.equal(db.read(SPEAKER_INVITES, hash).status, 'pending');
});

test('updateSpeaker passes expectedStatus from the request body', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'approved', uid: null },
  });
  const res = fakeRes();
  await createUpdateSpeakerHandler(adminDeps(db))(
    adminReq({ speakerId: 's1', speaker: { status: 'draft' }, expectedStatus: 'approved' }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('speakers', 's1').status, 'draft');
});

test('an email edit on a speaker with no invitation changes no invite row', async () => {
  const db = makeSpeakersDb({
    'speakers/rae': { firstName: 'Rae', lastName: 'O', slug: 'rae-o', email: 'a@example.org', status: 'draft', inviteToken: null },
  });
  const result = await applyUpdateSpeaker({
    db, speakerId: 'rae', payload: { email: 'b@example.org' }, actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 'rae').status, 'draft');
  assert.deepEqual(db.ids(SPEAKER_INVITES), []);
});

// --- speaker self-service profile wizard (issue #22) -----------------------

const SPEAKER_UID = 'speaker-uid-1';
const OTHER_UID = 'someone-else';
const SPEAKER_ACTOR = { uid: SPEAKER_UID, email: 'rae@example.org' };

function ownedWorld(extra = {}) {
  return {
    'speakers/rae': {
      firstName: 'Rae',
      lastName: 'Okonkwo',
      slug: 'rae-okonkwo',
      email: 'rae@example.org',
      bio: 'old bio',
      organization: '',
      jobTitle: '',
      socialHandles: {},
      headshotPath: null,
      status: 'accepted',
      uid: SPEAKER_UID,
      inviteToken: null,
      approvedAt: null,
      ...extra,
    },
  };
}

test('applyGetOwnSpeakerProfile: the owner sees their own record, minus server-only fields', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const result = await applyGetOwnSpeakerProfile({ db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false });
  assert.equal(result.ok, true);
  assert.deepEqual(result.speaker, {
    speakerId: 'rae',
    firstName: 'Rae',
    lastName: 'Okonkwo',
    pronouns: '',
    slug: 'rae-okonkwo',
    bio: 'old bio',
    headshotPath: null,
    organization: '',
    jobTitle: '',
    socialHandles: {},
    status: 'accepted',
    pendingEdits: null,
    profileSubmittedAt: null,
  });
  assert.deepEqual(result.logistics, { travel: null, accessNeeds: null, avNeeds: null });
  assert.equal('email' in result.speaker, false);
  assert.equal('uid' in result.speaker, false);
  assert.equal('inviteToken' in result.speaker, false);
});

test('applyGetOwnSpeakerProfile: queued edits carry only the fields a speaker can edit', async () => {
  // A staff import queues every reconciled field for a published speaker,
  // the address from the staff file among them. The own view never carries
  // an email.
  const world = ownedWorld();
  world['speakers/rae'] = {
    ...world['speakers/rae'],
    pendingEdits: { bio: 'New bio', email: 'assistant@example.org' },
  };
  const db = makeSpeakersDb(world);
  const result = await applyGetOwnSpeakerProfile({ db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false });
  assert.deepEqual(result.speaker.pendingEdits, { bio: 'New bio' });
});

test('applyGetOwnSpeakerProfile: a different uid is refused with 403', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const result = await applyGetOwnSpeakerProfile({ db, speakerId: 'rae', uid: OTHER_UID, isAdmin: false });
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
  assert.equal(result.message, 'You may only view your own speaker profile.');
});

test('applyGetOwnSpeakerProfile: an admin may view any speaker', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const result = await applyGetOwnSpeakerProfile({ db, speakerId: 'rae', uid: OTHER_UID, isAdmin: true });
  assert.equal(result.ok, true);
  assert.equal(result.speaker.speakerId, 'rae');
});

test('applyGetOwnSpeakerProfile: a missing speaker answers the same 403 as someone else\'s', async () => {
  const db = makeSpeakersDb();
  const result = await applyGetOwnSpeakerProfile({ db, speakerId: 'ghost', uid: SPEAKER_UID, isAdmin: false });
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
  assert.equal(result.message, 'You may only view your own speaker profile.');
});

test('applyGetOwnSpeakerProfile: an admin still gets 404 for a missing speaker', async () => {
  const db = makeSpeakersDb();
  const result = await applyGetOwnSpeakerProfile({ db, speakerId: 'ghost', uid: 'admin-1', isAdmin: true });
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
});

test('applyUpdateOwnSpeakerProfile: the owner may edit the self-editable fields', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { bio: 'new bio', organization: 'The Record', jobTitle: 'Reporter', socialHandles: { twitter: '@rae' } },
    actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  const stored = db.read('speakers', 'rae');
  assert.equal(stored.bio, 'new bio');
  assert.equal(stored.organization, 'The Record');
  assert.equal(stored.jobTitle, 'Reporter');
  assert.deepEqual(stored.socialHandles, { twitter: '@rae' });
  assert.equal(stored.updatedBy, SPEAKER_ACTOR.email);
});

test('applyUpdateOwnSpeakerProfile: a name edit does NOT re-derive the slug', async () => {
  // Unlike the admin path (applyUpdateSpeaker), a self-service name edit
  // must not move a public URL that may already be shared.
  const db = makeSpeakersDb(ownedWorld());
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { lastName: 'Adeyemi' },
    actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 'rae').slug, 'rae-okonkwo');
  assert.equal(db.read('speakers', 'rae').lastName, 'Adeyemi');
});

test('applyUpdateOwnSpeakerProfile: slug, email, and status are rejected by name', async () => {
  const db = makeSpeakersDb(ownedWorld());
  for (const payload of [
    { slug: 'new-slug' },
    { email: 'new@example.org' },
    { status: 'approved' },
  ]) {
    const result = await applyUpdateOwnSpeakerProfile({
      db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false, payload, actor: SPEAKER_ACTOR, now: NOW,
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 400);
    assert.match(result.message, /not editable here/);
  }
  assert.deepEqual(db.read('speakers', 'rae').slug, 'rae-okonkwo');
});

test('applyUpdateOwnSpeakerProfile: server-owned fields are rejected the same as the admin path', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false, payload: { uid: 'steal-me' }, actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.match(result.message, /^uid: read-only/);
});

test('applyUpdateOwnSpeakerProfile: a caller who is not the linked account is refused with 403', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: OTHER_UID, isAdmin: false, payload: { bio: 'hijack' }, actor: { uid: OTHER_UID, email: 'x@example.org' }, now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
  assert.equal(db.read('speakers', 'rae').bio, 'old bio');
});

test('applyUpdateOwnSpeakerProfile: a speaker never linked to an account (uid null) cannot self-edit', async () => {
  const db = makeSpeakersDb(ownedWorld({ uid: null }));
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false, payload: { bio: 'hijack' }, actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
});

test('applyUpdateOwnSpeakerProfile: an admin may edit on behalf of a speaker', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: 'admin-1', isAdmin: true, payload: { bio: 'admin edit' }, actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 'rae').bio, 'admin edit');
});

test('applyUpdateOwnSpeakerProfile: a missing speaker answers the same 403 as someone else\'s', async () => {
  const db = makeSpeakersDb();
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'ghost', uid: SPEAKER_UID, isAdmin: false, payload: { bio: 'x' }, actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
  assert.equal(result.message, 'You may only edit your own speaker profile.');
  assert.equal(db.read('speakers', 'ghost'), undefined);
});

test('applyUpdateOwnSpeakerProfile: an admin still gets 404 for a missing speaker', async () => {
  const db = makeSpeakersDb();
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'ghost', uid: 'admin-1', isAdmin: true, payload: { bio: 'x' }, actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
});

test('applyUpdateOwnSpeakerProfile: an empty payload is refused rather than stamped', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false, payload: {}, actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.deepEqual(db.writes, []);
});

// --- self-service handlers --------------------------------------------------

function speakerDeps(db, { uid = SPEAKER_UID, email = 'rae@example.org', verified = true } = {}) {
  return {
    db,
    auth: { verifyIdToken: async () => ({ uid, email, email_verified: verified }) },
    getConfig: async () => ({ bootstrap: { adminEmails: [] } }),
    now: NOW,
    log: { error() {}, warn() {} },
  };
}

const speakerReq = (body) => ({ method: 'POST', body, headers: { authorization: 'Bearer t' } });

test('getOwnSpeakerProfile handler: 401 with no token, 200 for the owner', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const noAuth = fakeRes();
  await createGetOwnSpeakerProfileHandler(speakerDeps(db))({ method: 'POST', body: { speakerId: 'rae' }, headers: {} }, noAuth);
  assert.equal(noAuth.statusCode, 401);

  const ok = fakeRes();
  await createGetOwnSpeakerProfileHandler(speakerDeps(db))(speakerReq({ speakerId: 'rae' }), ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.speaker.speakerId, 'rae');
});

test('updateOwnSpeakerProfile handler: 403 for a different uid, 200 and audited for the owner', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const forbidden = fakeRes();
  await createUpdateOwnSpeakerProfileHandler(speakerDeps(db, { uid: OTHER_UID }))(
    speakerReq({ speakerId: 'rae', speaker: { bio: 'hijack' } }),
    forbidden,
  );
  assert.equal(forbidden.statusCode, 403);

  const ok = fakeRes();
  await createUpdateOwnSpeakerProfileHandler(speakerDeps(db))(
    speakerReq({ speakerId: 'rae', speaker: { bio: 'updated via wizard' } }),
    ok,
  );
  assert.equal(ok.statusCode, 200);
  assert.equal(db.read('speakers', 'rae').bio, 'updated via wizard');
  const logs = db.ids('admin_logs').map((id) => db.read('admin_logs', id));
  assert.equal(logs[0].action, 'updateOwnSpeakerProfile');
});

test('updateOwnSpeakerProfile handler is POST-only and requires speakerId', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const wrongMethod = fakeRes();
  await createUpdateOwnSpeakerProfileHandler(speakerDeps(db))({ method: 'GET' }, wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);

  const missingId = fakeRes();
  await createUpdateOwnSpeakerProfileHandler(speakerDeps(db))(speakerReq({ speaker: { bio: 'x' } }), missingId);
  assert.equal(missingId.statusCode, 400);
});

// --- headshotPath own-prefix enforcement (issue #22 review P2-4) -----------

test("a self-service headshotPath must be null or under the speaker's own prefix", async () => {
  const db = makeSpeakersDb(ownedWorld());
  const stolen = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { headshotPath: 'speaker-photos/someone-else/photo.png' },
    actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(stolen.ok, false);
  assert.equal(stolen.status, 400);
  assert.match(stolen.message, /^headshotPath: must be null or under speaker-photos\/rae\//);

  const arbitrary = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { headshotPath: 'cms-images/whatever.png' },
    actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(arbitrary.ok, false);

  const ownPrefix = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { headshotPath: 'speaker-photos/rae/a1b2/photo.png' },
    actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(ownPrefix.ok, true);
  assert.equal(db.read('speakers', 'rae').headshotPath, 'speaker-photos/rae/a1b2/photo.png');

  const cleared = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { headshotPath: null },
    actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(cleared.ok, true);
});

// --- staged edits for an approved speaker (issue #22 review P1-1) ----------

function approvedWorld(extra = {}) {
  return ownedWorld({ status: 'approved', organization: 'Old Org', ...extra });
}

test("an approved speaker's self-edit is staged, not written onto the live fields", async () => {
  const db = makeSpeakersDb(approvedWorld());
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { bio: 'new bio', organization: 'New Org' },
    actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(result.staged, true);

  const stored = db.read('speakers', 'rae');
  // The live fields — and therefore what speakers_public would project —
  // are UNTOUCHED.
  assert.equal(stored.bio, 'old bio');
  assert.equal(stored.organization, 'Old Org');
  assert.deepEqual(stored.pendingEdits, { bio: 'new bio', organization: 'New Org' });
  assert.deepEqual(stored.pendingEditsAt, AT);
  assert.equal(stored.pendingEditsBy, SPEAKER_ACTOR.email);
});

test("a non-approved speaker's self-edit still writes directly (no review needed yet)", async () => {
  const db = makeSpeakersDb(ownedWorld({ status: 'accepted' }));
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { bio: 'new bio' }, actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(result.staged, false);
  assert.equal(db.read('speakers', 'rae').bio, 'new bio');
  assert.equal(db.read('speakers', 'rae').pendingEdits, undefined);
});

test('a direct save drops the queued values it replaces, so a later Apply cannot bring them back', async () => {
  const db = makeSpeakersDb(ownedWorld({
    status: 'accepted',
    pendingEdits: { bio: 'older bio', organization: 'Queued Org' },
    pendingEditsAt: new Date('2026-08-20T00:00:00Z'),
    pendingEditsBy: SPEAKER_ACTOR.email,
  }));
  const save = (payload) => applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false, payload, actor: SPEAKER_ACTOR, now: NOW,
  });
  await save({ bio: 'newest bio' });
  assert.equal(db.read('speakers', 'rae').bio, 'newest bio');
  assert.deepEqual(db.read('speakers', 'rae').pendingEdits, { organization: 'Queued Org' });
  assert.deepEqual(db.read('speakers', 'rae').pendingEditsAt, new Date('2026-08-20T00:00:00Z'));

  await save({ organization: 'Newest Org' });
  const stored = db.read('speakers', 'rae');
  assert.equal(stored.organization, 'Newest Org');
  assert.deepEqual([stored.pendingEdits, stored.pendingEditsAt, stored.pendingEditsBy], [null, null, null]);
});

// A link is a key of the socialHandles map, so a write that merges maps keeps it.
const TWO_LINKS = { Website: 'https://rae.example.org', Mastodon: '@rae' };
const ONE_LINK = { Website: 'https://rae.example.org' };
const saveOneLink = (db) => applyUpdateOwnSpeakerProfile({
  db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
  payload: { socialHandles: ONE_LINK }, actor: SPEAKER_ACTOR, now: NOW,
});

test('a link a published speaker removes leaves the queue, and Apply removes it from the live links', async () => {
  const db = makeSpeakersDb(approvedWorld({ socialHandles: TWO_LINKS, pendingEdits: { socialHandles: { ...TWO_LINKS, Bluesky: '@rae' } } }));
  await saveOneLink(db);
  assert.deepEqual(db.read('speakers', 'rae').pendingEdits, { socialHandles: ONE_LINK });
  await applyApplySpeakerPendingEdits({ db, bucket: fakeBucket(), speakerId: 'rae', actor: ACTOR, now: NOW, reviewedAt: AT.getTime() });
  assert.deepEqual(db.read('speakers', 'rae').socialHandles, ONE_LINK);
});

test('a direct save removes a link, from the speaker and from staff', async () => {
  for (const save of [
    saveOneLink,
    (db) => applyUpdateSpeaker({ db, speakerId: 'rae', payload: { socialHandles: ONE_LINK }, actor: ACTOR, now: NOW }),
  ]) {
    const db = makeSpeakersDb(ownedWorld({ status: 'accepted', socialHandles: TWO_LINKS }));
    assert.equal((await save(db)).ok, true);
    assert.deepEqual(db.read('speakers', 'rae').socialHandles, ONE_LINK);
  }
});

test('a second staged edit MERGES onto the first — nothing already queued is dropped', async () => {
  const db = makeSpeakersDb(approvedWorld());
  await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { bio: 'first edit' }, actor: SPEAKER_ACTOR, now: NOW,
  });
  await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { organization: 'Second Org' }, actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.deepEqual(db.read('speakers', 'rae').pendingEdits, {
    bio: 'first edit',
    organization: 'Second Org',
  });
  // A THIRD edit to the same key overwrites only that key.
  await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { bio: 'revised again' }, actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.deepEqual(db.read('speakers', 'rae').pendingEdits, {
    bio: 'revised again',
    organization: 'Second Org',
  });
});

test('a self-save cannot adopt a headshot a delete already claimed', async () => {
  const path = 'speaker-photos/rae/old/photo.png';
  const db = makeSpeakersDb(ownedWorld({
    headshotPath: 'speaker-photos/rae/new/photo.png',
    headshotDeleteClaims: [path],
  }));
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { headshotPath: path },
    actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.code, 'photo-in-use');
  assert.equal(db.read('speakers', 'rae').headshotPath, 'speaker-photos/rae/new/photo.png');
  assert.deepEqual(db.read('speakers', 'rae').headshotDeleteClaims, [path]);
});

test('an approved speaker cannot stage a headshot a delete already claimed', async () => {
  const path = 'speaker-photos/rae/old/photo.png';
  const db = makeSpeakersDb(approvedWorld({
    headshotPath: 'speaker-photos/rae/live/photo.png',
    headshotDeleteClaims: [path],
  }));
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { headshotPath: path },
    actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.code, 'photo-in-use');
  assert.equal(db.read('speakers', 'rae').headshotPath, 'speaker-photos/rae/live/photo.png');
  assert.equal(db.read('speakers', 'rae').pendingEdits, undefined);
});

test('a self-save of a different headshot keeps an existing delete claim', async () => {
  const claimed = 'speaker-photos/rae/old/photo.png';
  const next = 'speaker-photos/rae/newer/photo.png';
  const db = makeSpeakersDb(ownedWorld({ headshotDeleteClaims: [claimed] }));
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { headshotPath: next },
    actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 'rae').headshotPath, next);
  assert.deepEqual(db.read('speakers', 'rae').headshotDeleteClaims, [claimed]);
});

test('pendingEdits and its stamps are rejected by name if a payload names them directly', async () => {
  const db = makeSpeakersDb(approvedWorld());
  const result = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false,
    payload: { pendingEdits: { bio: 'sneaky' } }, actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /^pendingEdits: read-only/);
});

// --- applyApplySpeakerPendingEdits (admin resolves the queue) --------------

function fakeBucket() {
  const deleted = [];
  return {
    deleted,
    file(path) {
      return {
        async delete() {
          deleted.push(path);
        },
      };
    },
  };
}

test('applyApplySpeakerPendingEdits merges the queue onto the live fields and clears it', async () => {
  const db = makeSpeakersDb(approvedWorld({
    pendingEdits: { bio: 'queued bio', organization: 'Queued Org' },
    pendingEditsAt: new Date('2026-08-20T00:00:00Z'),
    pendingEditsBy: 'rae@example.org',
  }));
  const bucket = fakeBucket();
  const result = await applyApplySpeakerPendingEdits({ db, bucket, speakerId: 'rae', actor: ACTOR, now: NOW, reviewedAt: Date.parse('2026-08-20T00:00:00Z') });

  assert.equal(result.ok, true);
  assert.deepEqual(result.appliedFields.sort(), ['bio', 'organization']);
  const stored = db.read('speakers', 'rae');
  assert.equal(stored.bio, 'queued bio');
  assert.equal(stored.organization, 'Queued Org');
  assert.equal(stored.pendingEdits, null);
  assert.equal(stored.pendingEditsAt, null);
  assert.equal(stored.pendingEditsBy, null);
  assert.equal(stored.updatedBy, ACTOR.email);
  assert.deepEqual(stored.updatedAt, AT);
});

test('applyApplySpeakerPendingEdits deletes the superseded headshot, best-effort, after commit', async () => {
  const db = makeSpeakersDb(approvedWorld({
    headshotPath: 'speaker-photos/rae/old/photo.png',
    pendingEdits: { headshotPath: 'speaker-photos/rae/new/photo.png' },
  }));
  const bucket = fakeBucket();
  const result = await applyApplySpeakerPendingEdits({ db, bucket, speakerId: 'rae', actor: ACTOR, now: NOW, reviewedAt: null });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 'rae').headshotPath, 'speaker-photos/rae/new/photo.png');
  assert.deepEqual(bucket.deleted, ['speaker-photos/rae/old/photo.png']);
});

test('applyApplySpeakerPendingEdits does not delete anything when the photo was not part of the queue', async () => {
  const db = makeSpeakersDb(approvedWorld({
    headshotPath: 'speaker-photos/rae/old/photo.png',
    pendingEdits: { bio: 'text only' },
  }));
  const bucket = fakeBucket();
  await applyApplySpeakerPendingEdits({ db, bucket, speakerId: 'rae', actor: ACTOR, now: NOW, reviewedAt: null });
  assert.deepEqual(bucket.deleted, []);
});

test('applyApplySpeakerPendingEdits: a Storage cleanup failure does not fail the apply', async () => {
  const db = makeSpeakersDb(approvedWorld({
    headshotPath: 'speaker-photos/rae/old/photo.png',
    pendingEdits: { headshotPath: 'speaker-photos/rae/new/photo.png' },
  }));
  const bucket = { file: () => ({ delete: async () => { throw new Error('bucket unavailable'); } }) };
  const result = await applyApplySpeakerPendingEdits({
    db, bucket, speakerId: 'rae', actor: ACTOR, now: NOW, log: { warn() {}, error() {} }, reviewedAt: null,
  });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 'rae').headshotPath, 'speaker-photos/rae/new/photo.png');
});

test('applyApplySpeakerPendingEdits refuses when the edits were already applied or discarded', async () => {
  const db = makeSpeakersDb(approvedWorld());
  const result = await applyApplySpeakerPendingEdits({ db, bucket: fakeBucket(), speakerId: 'rae', actor: ACTOR, now: NOW, reviewedAt: null });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.code, 'edits-resolved');
});

test('applyApplySpeakerPendingEdits 404s for an unknown speaker', async () => {
  const db = makeSpeakersDb();
  const result = await applyApplySpeakerPendingEdits({ db, bucket: fakeBucket(), speakerId: 'ghost', actor: ACTOR, now: NOW, reviewedAt: null });
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
});

// --- applyDiscardSpeakerPendingEdits ----------------------------------------

test('applyDiscardSpeakerPendingEdits clears the queue and leaves the live fields alone', async () => {
  const db = makeSpeakersDb(approvedWorld({ pendingEdits: { bio: 'queued bio' } }));
  const result = await applyDiscardSpeakerPendingEdits({ db, speakerId: 'rae', reviewedAt: null });
  assert.equal(result.ok, true);
  const stored = db.read('speakers', 'rae');
  assert.equal(stored.bio, 'old bio');
  assert.equal(stored.pendingEdits, null);
  assert.equal(stored.pendingEditsAt, null);
  assert.equal(stored.pendingEditsBy, null);
});

test('applyDiscardSpeakerPendingEdits deletes the discarded photo, and an open page cannot save it again', async () => {
  const queued = 'speaker-photos/rae/queued/photo.png';
  const db = makeSpeakersDb(approvedWorld({
    headshotPath: 'speaker-photos/rae/live/photo.png',
    headshotDeleteClaims: ['speaker-photos/rae/older/photo.png'],
    pendingEdits: { headshotPath: queued },
  }));
  const bucket = fakeBucket();
  assert.equal((await applyDiscardSpeakerPendingEdits({ db, bucket, speakerId: 'rae', reviewedAt: null })).ok, true);
  assert.deepEqual(bucket.deleted, [queued]);
  assert.equal(db.read('speakers', 'rae').headshotPath, 'speaker-photos/rae/live/photo.png');
  assert.deepEqual(db.read('speakers', 'rae').headshotDeleteClaims, ['speaker-photos/rae/older/photo.png', queued]);

  const saved = await applyUpdateOwnSpeakerProfile({
    db, speakerId: 'rae', uid: SPEAKER_UID, isAdmin: false, payload: { bio: 'new bio', headshotPath: queued }, actor: SPEAKER_ACTOR, now: NOW,
  });
  assert.equal(saved.code, 'photo-in-use');
});

test('applyDiscardSpeakerPendingEdits keeps the live photo and every file outside the speaker’s folder', async () => {
  const live = 'speaker-photos/rae/live/photo.png';
  for (const headshotPath of [live, null, 'default-avatars/avatar-01.svg', 'speaker-photos/rae2/live/photo.png', 'cms-images/a1/team.png']) {
    const db = makeSpeakersDb(approvedWorld({ headshotPath: live, pendingEdits: { bio: 'queued bio', headshotPath } }));
    const bucket = fakeBucket();
    assert.equal((await applyDiscardSpeakerPendingEdits({ db, bucket, speakerId: 'rae', reviewedAt: null })).ok, true);
    assert.deepEqual(bucket.deleted, [], String(headshotPath));
    assert.equal(db.read('speakers', 'rae').headshotDeleteClaims, undefined);
  }
});

test('applyDiscardSpeakerPendingEdits refuses when the edits were already applied or discarded', async () => {
  const db = makeSpeakersDb(approvedWorld());
  const result = await applyDiscardSpeakerPendingEdits({ db, speakerId: 'rae', reviewedAt: null });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.code, 'edits-resolved');
});

// #1790: the speakers list reads live, so a press can repeat one that
// already finished, come after the speaker queued new edits, or land at the
// same moment as another press.
const QUEUED_AT = Date.parse('2026-08-20T00:00:00Z');
const queuedWorld = () => approvedWorld({
  pendingEdits: { bio: 'queued bio' }, pendingEditsAt: new Date(QUEUED_AT), pendingEditsBy: 'rae@example.org',
});

for (const [name, run] of [
  ['apply', (db) => applyApplySpeakerPendingEdits({ db, bucket: fakeBucket(), speakerId: 'rae', actor: ACTOR, now: NOW, reviewedAt: QUEUED_AT })],
  ['discard', (db) => applyDiscardSpeakerPendingEdits({ db, speakerId: 'rae', reviewedAt: QUEUED_AT })],
]) {
  test(`${name}: a repeated press and two presses at once act once; the other is told the edits are resolved`, async () => {
    for (const together of [false, true]) {
      const db = makeSpeakersDb(queuedWorld());
      const results = together ? await Promise.all([run(db), run(db)]) : [await run(db), await run(db)];
      assert.deepEqual(results.map((result) => result.ok).sort(), [false, true], `together=${together}`);
      assert.equal(results.find((result) => !result.ok).code, 'edits-resolved');
      assert.equal(db.read('speakers', 'rae').pendingEdits, null);
      assert.equal(db.read('speakers', 'rae').bio === 'queued bio', name === 'apply');
    }
  });

  test(`${name}: edits the speaker queued after the admin looked are not touched`, async () => {
    const db = makeSpeakersDb(queuedWorld());
    await db.collection('speakers').doc('rae').set({ pendingEdits: { bio: 'newer bio' }, pendingEditsAt: new Date(QUEUED_AT + 60_000) }, { merge: true });
    const result = await run(db);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'stale-confirmation');
    assert.deepEqual(db.read('speakers', 'rae').pendingEdits, { bio: 'newer bio' });
  });
}

// --- pending-edit handlers ---------------------------------------------------

test('applySpeakerPendingEdits handler is admin-gated and audits the apply', async () => {
  const db = makeSpeakersDb(approvedWorld({ pendingEdits: { bio: 'queued bio' } }));
  const denied = fakeRes();
  await createApplySpeakerPendingEditsHandler({ ...adminDeps(db, { admin: false }), bucket: fakeBucket() })(
    adminReq({ speakerId: 'rae', pendingEditsAt: null }), denied,
  );
  assert.equal(denied.statusCode, 403);

  const ok = fakeRes();
  await createApplySpeakerPendingEditsHandler({ ...adminDeps(db), bucket: fakeBucket() })(
    adminReq({ speakerId: 'rae', pendingEditsAt: null }), ok,
  );
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.savedAt, AT.getTime());
  assert.equal(db.read('speakers', 'rae').bio, 'queued bio');
  const logs = db.ids('admin_logs').map((id) => db.read('admin_logs', id));
  assert.equal(logs[0].action, 'applySpeakerPendingEdits');
});

test('discardSpeakerPendingEdits handler is admin-gated and audits the discard', async () => {
  const db = makeSpeakersDb(approvedWorld({ pendingEdits: { bio: 'queued bio', headshotPath: 'speaker-photos/rae/queued/photo.png' } }));
  const bucket = fakeBucket();
  const denied = fakeRes();
  await createDiscardSpeakerPendingEditsHandler({ ...adminDeps(db, { admin: false }), bucket })(
    adminReq({ speakerId: 'rae', pendingEditsAt: null }), denied,
  );
  assert.equal(denied.statusCode, 403);
  assert.deepEqual(bucket.deleted, []);

  const ok = fakeRes();
  await createDiscardSpeakerPendingEditsHandler({ ...adminDeps(db), bucket })(adminReq({ speakerId: 'rae', pendingEditsAt: null }), ok);
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(bucket.deleted, ['speaker-photos/rae/queued/photo.png']);
  assert.equal(db.read('speakers', 'rae').bio, 'old bio');
  assert.equal(db.read('speakers', 'rae').pendingEdits, null);
  const logs = db.ids('admin_logs').map((id) => db.read('admin_logs', id));
  assert.equal(logs[0].action, 'discardSpeakerPendingEdits');
});

test('updateOwnSpeakerProfile handler reports staged:true and audits the stage action for an approved speaker', async () => {
  const db = makeSpeakersDb(approvedWorld());
  const res = fakeRes();
  await createUpdateOwnSpeakerProfileHandler(speakerDeps(db))(
    speakerReq({ speakerId: 'rae', speaker: { bio: 'staged via wizard' } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.staged, true);
  assert.equal(db.read('speakers', 'rae').bio, 'old bio');
  assert.deepEqual(db.read('speakers', 'rae').pendingEdits, { bio: 'staged via wizard' });
  const logs = db.ids('admin_logs').map((id) => db.read('admin_logs', id));
  assert.equal(logs[0].action, 'stageOwnSpeakerProfileEdit');
});

test('getOwnSpeakerProfile handler surfaces pendingEdits to the owner', async () => {
  const db = makeSpeakersDb(approvedWorld({ pendingEdits: { bio: 'queued bio' } }));
  const res = fakeRes();
  await createGetOwnSpeakerProfileHandler(speakerDeps(db))(speakerReq({ speakerId: 'rae' }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.speaker.pendingEdits, { bio: 'queued bio' });
  assert.equal(res.body.speaker.bio, 'old bio');
});

// ------------------------------------------------------- the two tiers (#186)

test('createSpeaker admits a staff admin — speakers are staff work', async () => {
  const db = makeSpeakersDb();
  const staffDeps = {
    ...adminDeps(db),
    auth: { verifyIdToken: async () => ({ uid: 'staff-1', email: 'staff@example.org', email_verified: true }) },
    getConfig: async () => ({ bootstrap: { adminEmails: [ACTOR.email], staffEmails: ['staff@example.org'] } }),
  };
  const res = fakeRes();
  await createCreateSpeakerHandler(staffDeps)(adminReq({ speaker: { firstName: 'Rae', lastName: 'Okonkwo' } }), res);
  assert.equal(res.statusCode, 200);
});

test('getOwnSpeakerProfile treats a staff admin as an admin and reads any record', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const staff = {
    ...speakerDeps(db, { uid: 'staff-1', email: 'staff@example.org' }),
    getConfig: async () => ({ bootstrap: { adminEmails: [], staffEmails: ['staff@example.org'] } }),
  };
  const res = fakeRes();
  await createGetOwnSpeakerProfileHandler(staff)(speakerReq({ speakerId: 'rae' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.speaker.speakerId, 'rae');
});

// ------------------------------- headshotPath on the admin paths (issue 186)

test("an admin create refuses a headshotPath outside the speaker's own prefix", async () => {
  const db = makeSpeakersDb();
  for (const headshotPath of ['branding/logo.svg', 'speaker-photos/someone-else/photo.png', 'cms-images/x.png']) {
    const result = await applyCreateSpeaker({
      db,
      payload: { firstName: 'Rae', lastName: 'Okonkwo', headshotPath },
      actor: ACTOR, now: NOW,
      newId: () => 'rae',
    });
    assert.equal(result.ok, false, headshotPath);
    assert.equal(result.status, 400);
    assert.match(result.message, /^headshotPath: must be null or a default avatar/);
  }
  assert.deepEqual(db.writes, []);
});

test('an admin create refuses a speaker photo until the speaker id exists', async () => {
  const db = makeSpeakersDb();
  const photo = await applyCreateSpeaker({
    db,
    payload: { firstName: 'Rae', lastName: 'Okonkwo', headshotPath: 'speaker-photos/rae/a1/photo.png' },
    actor: ACTOR, now: NOW,
    newId: () => 'rae',
  });
  assert.equal(photo.ok, false);
  assert.equal(photo.status, 400);
  assert.match(photo.message, /^headshotPath: must be null or a default avatar/);
  assert.deepEqual(db.writes, []);

  const avatar = await applyCreateSpeaker({
    db,
    payload: { firstName: 'Ada', lastName: 'Ng', headshotPath: 'default-avatars/03.svg' },
    actor: ACTOR, now: NOW,
    newId: () => 'ada',
  });
  assert.equal(avatar.ok, true);
  assert.equal(db.read('speakers', 'ada').headshotPath, 'default-avatars/03.svg');
});

test("an admin update refuses a headshotPath outside the speaker's own prefix and writes nothing", async () => {
  const db = makeSpeakersDb(ownedWorld());
  const before = db.writes.length;
  for (const headshotPath of ['branding/logo.svg', 'speaker-photos/someone-else/photo.png']) {
    const result = await applyUpdateSpeaker({
      db, speakerId: 'rae', payload: { headshotPath }, actor: ACTOR, now: NOW,
    });
    assert.equal(result.ok, false, headshotPath);
    assert.equal(result.status, 400);
    assert.match(result.message, /^headshotPath: must be null or under speaker-photos\/rae\//);
  }
  assert.equal(db.writes.length, before);
  assert.equal(db.read('speakers', 'rae').headshotPath, null);

  const own = await applyUpdateSpeaker({
    db, speakerId: 'rae', payload: { headshotPath: 'speaker-photos/rae/c3/photo.png' }, actor: ACTOR, now: NOW,
  });
  assert.equal(own.ok, true);
  const cleared = await applyUpdateSpeaker({
    db, speakerId: 'rae', payload: { headshotPath: null }, actor: ACTOR, now: NOW,
  });
  assert.equal(cleared.ok, true);
});

test('the admin update handler returns the headshotPath refusal verbatim', async () => {
  const db = makeSpeakersDb(ownedWorld());
  const res = fakeRes();
  await createUpdateSpeakerHandler(adminDeps(db))(
    adminReq({ speakerId: 'rae', speaker: { headshotPath: 'branding/logo.svg' } }), res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^headshotPath: must be null or under speaker-photos\/rae\//);
});

test("applying pending edits only ever deletes the speaker's own superseded headshot", async () => {
  // A stored path outside the speaker's prefix (however it got there) is
  // not this speaker's object to delete: a branding file or another
  // speaker's photo must survive the apply.
  for (const stale of ['branding/logo.svg', 'speaker-photos/someone-else/photo.png', 'default-avatars/03.svg']) {
    const db = makeSpeakersDb(approvedWorld({
      headshotPath: stale,
      pendingEdits: { headshotPath: 'speaker-photos/rae/new/photo.png' },
    }));
    const bucket = fakeBucket();
    const result = await applyApplySpeakerPendingEdits({ db, bucket, speakerId: 'rae', actor: ACTOR, now: NOW, reviewedAt: null });
    assert.equal(result.ok, true, stale);
    assert.equal(db.read('speakers', 'rae').headshotPath, 'speaker-photos/rae/new/photo.png');
    assert.deepEqual(bucket.deleted, [], stale);
  }
});

// ------------------------------------ the gates fail closed (issue 186 review)

function bootstrapDownDb(seed = {}) {
  const db = makeSpeakersDb(seed);
  const realCollection = db.collection.bind(db);
  db.collection = (name) => {
    if (name === 'config') return { doc: () => ({ async get() { throw new Error('firestore down'); } }) };
    return realCollection(name);
  };
  return db;
}

test('createSpeaker answers 500 and writes nothing when config/bootstrap cannot be read', async () => {
  const db = bootstrapDownDb();
  const res = fakeRes();
  await createCreateSpeakerHandler(adminDeps(db))(adminReq({ speaker: { firstName: 'Rae', lastName: 'Okonkwo' } }), res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.error.code, 'internal');
  assert.deepEqual(db.writes, []);
});

test('the speaker self-or-admin gate answers 500 and writes nothing when config/bootstrap cannot be read', async () => {
  const db = bootstrapDownDb(ownedWorld());
  const read = fakeRes();
  await createGetOwnSpeakerProfileHandler(speakerDeps(db))(speakerReq({ speakerId: 'rae' }), read);
  assert.equal(read.statusCode, 500);
  assert.equal(read.body.error.code, 'internal');

  const write = fakeRes();
  await createUpdateOwnSpeakerProfileHandler(speakerDeps(db))(speakerReq({ speakerId: 'rae', speaker: { bio: 'new' } }), write);
  assert.equal(write.statusCode, 500);
  assert.equal(write.body.error.code, 'internal');
  assert.deepEqual(db.writes, []);
  assert.equal(db.read('speakers', 'rae').bio, 'old bio');
});

// ------------------------- legacy headshot paths (connector review, issue 186)

test('an admin edit that carries a legacy headshotPath UNCHANGED goes through', async () => {
  // Records written before the prefix rule may hold any Storage path, and
  // the admin editor sends the current headshotPath on every save.
  const db = makeSpeakersDb(ownedWorld({ headshotPath: 'speakers/rae.jpg' }));
  const result = await applyUpdateSpeaker({
    db, speakerId: 'rae', payload: { bio: 'edited', headshotPath: 'speakers/rae.jpg' }, actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, true, result.message);
  assert.equal(db.read('speakers', 'rae').bio, 'edited');
  assert.equal(db.read('speakers', 'rae').headshotPath, 'speakers/rae.jpg');
});

test('an admin edit that CHANGES a legacy headshotPath to another foreign path is refused', async () => {
  const db = makeSpeakersDb(ownedWorld({ headshotPath: 'speakers/rae.jpg' }));
  const result = await applyUpdateSpeaker({
    db, speakerId: 'rae', payload: { headshotPath: 'speakers/other.jpg' }, actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.match(result.message, /^headshotPath: must be null or under speaker-photos\/rae\//);
  assert.equal(db.read('speakers', 'rae').headshotPath, 'speakers/rae.jpg');

  const own = await applyUpdateSpeaker({
    db, speakerId: 'rae', payload: { headshotPath: 'speaker-photos/rae/new/photo.png' }, actor: ACTOR, now: NOW,
  });
  assert.equal(own.ok, true);
});

test('an admin update deletes a superseded speaker photo after the save commits', async () => {
  const db = makeSpeakersDb(ownedWorld({ headshotPath: 'speaker-photos/rae/old/photo.png' }));
  const deleted = [];
  const bucket = { file(path) { return { async delete() { deleted.push(path); } }; } };
  const result = await applyUpdateSpeaker({
    db, bucket, speakerId: 'rae',
    payload: { headshotPath: 'speaker-photos/rae/new/photo.png' },
    actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 'rae').headshotPath, 'speaker-photos/rae/new/photo.png');
  assert.deepEqual(deleted, ['speaker-photos/rae/old/photo.png']);
});

test('an admin update leaves the photo object when the path does not change', async () => {
  const path = 'speaker-photos/rae/keep/photo.png';
  const db = makeSpeakersDb(ownedWorld({ headshotPath: path }));
  const deleted = [];
  const bucket = { file(item) { return { async delete() { deleted.push(item); } }; } };
  const result = await applyUpdateSpeaker({
    db, bucket, speakerId: 'rae', payload: { bio: 'edited', headshotPath: path }, actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(deleted, []);
});

test('an admin update does not delete a legacy path outside speaker-photos', async () => {
  const db = makeSpeakersDb(ownedWorld({ headshotPath: 'speakers/rae.jpg' }));
  const deleted = [];
  const bucket = { file(path) { return { async delete() { deleted.push(path); } }; } };
  const result = await applyUpdateSpeaker({
    db, bucket, speakerId: 'rae',
    payload: { headshotPath: 'default-avatars/avatar-01.svg' },
    actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(deleted, []);
});

test('a headshot cleanup failure does not fail the admin update', async () => {
  const db = makeSpeakersDb(ownedWorld({ headshotPath: 'speaker-photos/rae/old/photo.png' }));
  const bucket = { file: () => ({ delete: async () => { throw new Error('bucket unavailable'); } }) };
  const result = await applyUpdateSpeaker({
    db, bucket, speakerId: 'rae',
    payload: { headshotPath: null },
    actor: ACTOR, now: NOW,
    log: { warn() {} },
  });
  assert.equal(result.ok, true);
  assert.equal(db.read('speakers', 'rae').headshotPath, null);
});

test('two staff who change different speaker fields both keep their change; the same field is refused', async () => {
  const opened = { firstName: 'Rae', lastName: 'Okonkwo', slug: 'rae-okonkwo', bio: 'old', organization: 'Old Co', status: 'draft' };
  const db = makeSpeakersDb({ 'speakers/s1': { ...opened } });
  const save = (payload) => applyUpdateSpeaker({ db, speakerId: 's1', payload, expected: opened, actor: ACTOR, now: NOW });

  assert.equal((await save({ bio: 'bio from A', organization: 'Old Co' })).ok, true);
  assert.equal((await save({ bio: 'old', organization: 'New Co' })).ok, true);
  assert.equal(db.read('speakers', 's1').bio, 'bio from A');
  assert.equal(db.read('speakers', 's1').organization, 'New Co');

  const refused = await save({ bio: 'bio from B' });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 409);
  assert.equal(refused.code, 'edit-conflict');
  assert.deepEqual(refused.details.fields, ['bio']);
  assert.equal(refused.details.updatedBy, ACTOR.email);
  assert.equal(db.read('speakers', 's1').bio, 'bio from A');

  // Without the opened values the save writes as it did before.
  assert.equal((await applyUpdateSpeaker({ db, speakerId: 's1', payload: { bio: 'last' }, actor: ACTOR, now: NOW })).ok, true);
  assert.equal(db.read('speakers', 's1').bio, 'last');
});

test('a stale full-form save that leaves the name alone keeps the slug another editor set', async () => {
  const opened = { firstName: 'Rae', lastName: 'Okonkwo', slug: 'rae-okonkwo', bio: 'old', status: 'draft' };
  const db = makeSpeakersDb({ 'speakers/s1': { ...opened, lastName: 'Adeyemi' } });
  const result = await applyUpdateSpeaker({
    db, speakerId: 's1', payload: { firstName: 'Rae', lastName: 'Okonkwo', bio: 'new' }, expected: opened, actor: ACTOR, now: NOW,
  });
  assert.equal(result.ok, true);
  const stored = db.read('speakers', 's1');
  assert.equal(stored.lastName, 'Adeyemi');
  assert.equal(stored.slug, 'rae-okonkwo');
  assert.equal(stored.bio, 'new');
});

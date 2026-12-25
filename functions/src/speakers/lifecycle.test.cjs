'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  applyDeleteSpeaker: deleteSpeaker,
  applySpeakerLinkInTx,
  createDeleteSpeakerHandler,
  internals,
} = require('./lifecycle.cjs');
const { makeSpeakersDb: makeBareSpeakersDb } = require('./speakersFake.cjs');
const { draftStamp } = require('../cms/store.cjs');
const { hasAttendeeAccess } = require('shared/registration');

/** A delete from a screen that shows the speaker as stored now. */
async function applyDeleteSpeaker({ db, speakerId, ...rest }) {
  const stored = typeof speakerId === 'string' && speakerId && !speakerId.includes('/')
    ? (await db.collection('speakers').doc(speakerId).get()).data() : null;
  return deleteSpeaker({ db, speakerId, seen: { updatedAt: draftStamp(stored) }, ...rest });
}

// requireAdmin reads config/bootstrap LIVE from the db it is handed (issue
// #186 review: it fails closed on an absent document), so every fake this
// file builds carries the admin and the staff address the tests use.
const makeSpeakersDb = (seed = {}) => makeBareSpeakersDb({
  'config/bootstrap': { adminEmails: [ACTOR.email], staffEmails: ['staff@example.org'] },
  ...seed,
});

const ACTOR = { uid: 'admin-1', email: 'admin@example.org' };
const NOW = () => Date.parse('2026-08-21T12:00:00Z');

function baseWorld(overrides = {}) {
  return {
    'speakers/s1': { firstName: 'Rae', lastName: 'Okonkwo', slug: 'rae-okonkwo', status: 'approved', uid: 'u1' },
    'speakers/s2': { firstName: 'Sam', lastName: 'Example', slug: 'sam-example', status: 'approved', uid: null },
    'speaker_logistics/s1': { travel: 'Private itinerary' },
    'speakers_public/s1': { speakerId: 's1', displayName: 'Rae Okonkwo' },
    'users/u1': { uid: 'u1', speakerId: 's1', registrationStatus: 'approved' },
    'cmsSchedule/sess-1': { title: 'Opening', speakerIds: ['s1', 's2'], visible: true },
    'cmsSchedule/sess-2': { title: 'Closing', speakerIds: ['s1'], visible: true },
    'cmsSchedule/sess-3': { title: 'Break', speakerIds: [], visible: true },
    'cmsSchedule_drafts/sess-4': { title: 'Draft panel', speakerIds: ['s1'], status: 'dirty' },
    ...overrides,
  };
}

test('one transaction unlinks sessions, drafts, the account, and both documents', async () => {
  const db = makeSpeakersDb(baseWorld({
    'speaker_invites/pending': { speakerId: 's1', status: 'pending' },
  }));
  const result = await applyDeleteSpeaker({ db, speakerId: 's1', actor: ACTOR, now: NOW });

  assert.equal(result.ok, true);
  assert.equal(result.mode, 'hard');
  assert.deepEqual(result.unlinkedSessions.sort(), ['sess-1', 'sess-2']);
  assert.deepEqual(result.unlinkedDrafts, ['sess-4']);
  assert.equal(result.clearedUid, 'u1');

  assert.deepEqual(db.read('cmsSchedule', 'sess-1').speakerIds, ['s2']);
  assert.deepEqual(db.read('cmsSchedule', 'sess-2').speakerIds, []);
  assert.deepEqual(db.read('cmsSchedule', 'sess-3').speakerIds, []);
  assert.deepEqual(db.read('cmsSchedule_drafts', 'sess-4').speakerIds, []);
  // The draft's stamp moves with its content (#1790); the live session has none.
  assert.equal(db.read('cmsSchedule_drafts', 'sess-4').updatedAt.getTime(), NOW());
  assert.equal(db.read('cmsSchedule_drafts', 'sess-4').updatedBy, ACTOR.email);
  assert.equal(db.read('cmsSchedule', 'sess-1').updatedAt, undefined);
  assert.equal(db.read('users', 'u1').speakerId, null);
  assert.equal(db.read('speakers_public', 's1'), undefined);
  assert.equal(db.read('speakers', 's1'), undefined);
  assert.equal(db.read('speaker_logistics', 's1'), undefined);
  assert.equal(db.read('speaker_invites', 'pending'), undefined);
});

test('deleting a speaker leaves zero dangling references anywhere', async () => {
  const db = makeSpeakersDb(baseWorld());
  await applyDeleteSpeaker({ db, speakerId: 's1', actor: ACTOR, now: NOW });
  for (const collection of ['cmsSchedule', 'cmsSchedule_drafts']) {
    for (const id of db.ids(collection)) {
      assert.equal(
        (db.read(collection, id).speakerIds ?? []).includes('s1'),
        false,
        `${collection}/${id} still names the deleted speaker`,
      );
    }
  }
  assert.equal(db.read('users', 'u1').speakerId, null);
});

test('a speaker with no account and no sessions deletes cleanly', async () => {
  const db = makeSpeakersDb({ 'speakers/s9': { firstName: 'A', lastName: 'B', status: 'draft', uid: null } });
  const result = await applyDeleteSpeaker({ db, speakerId: 's9', actor: ACTOR, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.clearedUid, null);
  assert.deepEqual(result.unlinkedSessions, []);
  assert.equal(db.read('speakers', 's9'), undefined);
});

test('a uid naming an account that no longer exists does not fail the delete', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', status: 'draft', uid: 'ghost' },
  });
  const result = await applyDeleteSpeaker({ db, speakerId: 's1', actor: ACTOR, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.clearedUid, null);
  assert.equal(db.read('speakers', 's1'), undefined);
  assert.equal(db.read('speaker_logistics', 's1'), undefined);
});

test('sessions and invites share the transaction limit, and a refusal changes nothing', async () => {
  const seed = {
    'speakers/s1': { firstName: 'A', lastName: 'B', status: 'approved', uid: 'u1' },
    'speaker_logistics/s1': { travel: 'Private itinerary' },
    'speakers_public/s1': { speakerId: 's1' },
    'users/u1': { uid: 'u1', speakerId: 's1' },
    'speaker_invites/accepted': { speakerId: 's1', status: 'accepted' },
  };
  for (let i = 0; i < internals.MAX_RELATED_WRITES; i += 1) {
    seed[`cmsSchedule/sess-${i}`] = { speakerIds: ['s1'] };
  }
  const db = makeSpeakersDb(seed);
  const result = await applyDeleteSpeaker({ db, speakerId: 's1', actor: ACTOR, now: NOW });

  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.code, 'too-many-references');
  assert.match(result.message, new RegExp(`${internals.MAX_RELATED_WRITES + 1} linked session and invitation records`));
  assert.match(result.message, /"soft": true/);
  assert.deepEqual(db.writes, [], 'a refused unlink must be a no-op, not a half-applied one');
  assert.notEqual(db.read('speakers', 's1'), undefined);
  assert.deepEqual(db.read('cmsSchedule', 'sess-0').speakerIds, ['s1']);
});

test('the soft delete hides the speaker without touching sessions', async () => {
  const db = makeSpeakersDb(baseWorld());
  const result = await applyDeleteSpeaker({ db, speakerId: 's1', soft: true, actor: ACTOR, now: NOW });

  assert.equal(result.ok, true);
  assert.equal(result.mode, 'soft');
  assert.equal(db.read('speakers', 's1').status, 'removed');
  assert.equal(db.read('speakers', 's1').updatedBy, ACTOR.email);
  // The projection is the trigger's job, not the delete's — the record
  // changing status is what makes it fire.
  assert.deepEqual(db.read('cmsSchedule', 'sess-1').speakerIds, ['s1', 's2']);
  // The slug reservation survives: the record still exists and still owns
  // its slug, so the name must not become claimable by somebody else.
  assert.equal(
    db.writes.some((w) => w.path.startsWith('speaker_slugs/')),
    false,
  );
});

test('the soft delete ends speaker access and keeps the attendee account', async () => {
  // users.speakerId != null is what firestore.rules reads as "this account
  // is a speaker", so it is cleared. users.removedSpeakerId keeps attendee
  // access, and speakers.uid stays so a later "Draft" can relink.
  const db = makeSpeakersDb(baseWorld());
  const result = await applyDeleteSpeaker({ db, speakerId: 's1', soft: true, actor: ACTOR, now: NOW });

  assert.equal(result.clearedUid, 'u1');
  assert.equal(db.read('users', 'u1').speakerId, null);
  assert.equal(db.read('users', 'u1').removedSpeakerId, 's1');
  assert.equal(db.read('speakers', 's1').uid, 'u1');
  assert.equal(db.read('speakers', 's1').status, 'removed');
  assert.equal(result.keptAccess, true);

  const refunded = makeSpeakersDb({ ...baseWorld(), 'users/u1': { uid: 'u1', speakerId: 's1', registrationStatus: 'revoked', revocationReason: 'entitlement_lost' } });
  assert.equal((await applyDeleteSpeaker({ db: refunded, speakerId: 's1', soft: true, actor: ACTOR, now: NOW })).keptAccess, false);
});

test('a hard delete of a removed speaker clears removedSpeakerId and leaves another speaker link alone', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'removed', uid: 'u1' },
    'users/u1': { uid: 'u1', speakerId: 's2', removedSpeakerId: 's1', registrationStatus: 'pending' },
  });
  const result = await applyDeleteSpeaker({ db, speakerId: 's1', actor: ACTOR, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(db.read('users', 'u1').removedSpeakerId, null);
  assert.equal(db.read('users', 'u1').speakerId, 's2');
});

test('a hard delete ends speaker access, keeps the attendee access the account had, and says whether it did', async () => {
  const speaker = { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'approved', uid: 'u1' };
  const after = async (user) => {
    const db = makeSpeakersDb({ 'speakers/s1': speaker, 'users/u1': { uid: 'u1', ...user } });
    const result = await applyDeleteSpeaker({ db, speakerId: 's1', actor: ACTOR, now: NOW });
    assert.equal(result.ok, true);
    const { speakerId, removedSpeakerId = null, registrationStatus } = db.read('users', 'u1');
    const access = hasAttendeeAccess({ speakerId, removedSpeakerId, registrationStatus });
    assert.equal(result.keptAccess, access);
    return { speakerId, removedSpeakerId, access };
  };
  const kept = { speakerId: null, removedSpeakerId: 's1', access: true };
  const none = { speakerId: null, removedSpeakerId: null, access: false };
  assert.deepEqual(await after({ speakerId: 's1', registrationStatus: 'pending' }), kept);
  // First marked removed, then deleted.
  assert.deepEqual(await after({ speakerId: null, removedSpeakerId: 's1', registrationStatus: 'pending' }), kept);
  // A revoke outlasts the record.
  assert.deepEqual(await after({ speakerId: 's1', registrationStatus: 'revoked' }), none);
  // A refund revoked it, so only the speaker link still gave access.
  assert.deepEqual(await after({ speakerId: 's1', registrationStatus: 'revoked', revocationReason: 'entitlement_lost' }), none);
  assert.deepEqual(await after({ speakerId: null, removedSpeakerId: 's1', registrationStatus: 'revoked' }), none);
  // An account that does not hold this record gains nothing.
  assert.deepEqual(await after({ speakerId: null, registrationStatus: 'pending' }), none);
});

test('a soft delete of an unlinked speaker touches only the speaker', async () => {
  const db = makeSpeakersDb({
    'speakers/s9': { firstName: 'A', lastName: 'B', slug: 'a-b', status: 'approved', uid: null },
  });
  const result = await applyDeleteSpeaker({ db, speakerId: 's9', soft: true, actor: ACTOR, now: NOW });
  assert.equal(result.clearedUid, null);
  assert.deepEqual(db.writes, [{ type: 'set', path: 'speakers/s9' }]);
});

test('a hard delete releases the slug reservation', async () => {
  const db = makeSpeakersDb({
    ...baseWorld(),
    'speaker_slugs/rae-okonkwo': { speakerId: 's1' },
  });
  await applyDeleteSpeaker({ db, speakerId: 's1', actor: ACTOR, now: NOW });
  assert.equal(db.read('speaker_slugs', 'rae-okonkwo'), undefined);
});

test('deleting a speaker that does not exist succeeds and writes nothing', async () => {
  const db = makeSpeakersDb();
  const result = await applyDeleteSpeaker({ db, speakerId: 'nope', actor: ACTOR, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.already, true);
});

// #1790: the speakers list reads live, so a press can repeat one that
// already finished, or land at the same moment as another.
for (const soft of [false, true]) {
  test(`a repeated ${soft ? 'soft' : 'hard'} delete and two at once each delete and record once`, async () => {
    const press = async (db) => {
      const res = fakeRes();
      await createDeleteSpeakerHandler(adminDeps(db))(adminReq({ speakerId: 's1', soft, expected: { updatedAt: null } }), res);
      return res;
    };
    const logs = (db) => db.ids('admin_logs').length;
    const db = makeSpeakersDb(baseWorld());
    const first = await press(db);
    const again = await press(db);
    assert.deepEqual([first.statusCode, again.statusCode], [200, 200]);
    assert.equal(again.body.mode, first.body.mode);
    assert.equal(logs(db), 1);

    const both = makeSpeakersDb(baseWorld());
    const [x, y] = await Promise.all([press(both), press(both)]);
    assert.deepEqual([x.statusCode, y.statusCode], [200, 200]);
    assert.equal(logs(both), 1);
    if (soft) assert.equal(both.read('speakers', 's1').status, 'removed');
    else assert.equal(both.read('speakers', 's1'), undefined);
    assert.equal(both.read('users', 'u1').speakerId, null);
  });
}

test('a hard delete still acts on a soft-removed speaker', async () => {
  const db = makeSpeakersDb(baseWorld());
  await applyDeleteSpeaker({ db, speakerId: 's1', soft: true, actor: ACTOR, now: NOW });
  const hard = await applyDeleteSpeaker({ db, speakerId: 's1', actor: ACTOR, now: NOW });
  assert.equal(hard.ok, true);
  assert.equal(hard.already, undefined);
  assert.equal(db.read('speakers', 's1'), undefined);
});

test('an invalid speakerId is refused before any read', async () => {
  const db = makeSpeakersDb();
  for (const speakerId of [undefined, '', 'a/b', 42]) {
    const result = await applyDeleteSpeaker({ db, speakerId, actor: ACTOR, now: NOW });
    assert.equal(result.ok, false);
    assert.equal(result.status, 400);
  }
  assert.deepEqual(db.reads, []);
});

// applySpeakerLinkInTx runs inside its caller's transaction. This runs it
// in one of its own and merges the patch, the way the acceptance path does.
async function writeLink({ db, speakerId, uid }) {
  const at = new Date(NOW());
  const ref = db.collection('speakers').doc(speakerId);
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const patch = await applySpeakerLinkInTx({ tx, db, speakerId, speaker: snap.data(), uid, at });
      tx.set(ref, { ...patch, updatedAt: at }, { merge: true });
    });
  } catch (err) {
    if (err?.conflict) return { ok: false, ...err.conflict };
    throw err;
  }
  return { ok: true };
}

test('a link sets both halves of the pair in one commit', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', uid: null, status: 'accepted' },
    'users/u1': { uid: 'u1', speakerId: null },
  });
  assert.deepEqual(await writeLink({ db, speakerId: 's1', uid: 'u1' }), { ok: true });
  assert.equal(db.read('speakers', 's1').uid, 'u1');
  assert.equal(db.read('users', 'u1').speakerId, 's1');
});

test('relinking a speaker clears the previous account in the same commit', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', uid: 'u1' },
    'users/u1': { uid: 'u1', speakerId: 's1' },
    'users/u2': { uid: 'u2', speakerId: null },
  });
  await writeLink({ db, speakerId: 's1', uid: 'u2' });
  assert.equal(db.read('users', 'u1').speakerId, null);
  assert.equal(db.read('users', 'u2').speakerId, 's1');
  assert.equal(db.read('speakers', 's1').uid, 'u2');
});

test('an unlink clears both halves', async () => {
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', uid: 'u1' },
    'users/u1': { uid: 'u1', speakerId: 's1' },
  });
  assert.deepEqual(await writeLink({ db, speakerId: 's1', uid: null }), { ok: true });
  assert.equal(db.read('speakers', 's1').uid, null);
  assert.equal(db.read('users', 'u1').speakerId, null);
});

test('linking to an account already claimed by another speaker is REFUSED', async () => {
  // users.speakerId is single-valued. Stealing it would either orphan the
  // other record (its uid still names this account) or silently revoke a
  // third party's speaker access as a side effect of somebody accepting an
  // invitation. Refusing keeps the evidence; an operator resolves it
  // deliberately by removing or deleting the other speaker.
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', uid: null },
    'speakers/s2': { firstName: 'C', lastName: 'D', uid: 'u1' },
    'users/u1': { uid: 'u1', speakerId: 's2' },
  });
  const result = await writeLink({ db, speakerId: 's1', uid: 'u1' });

  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.code, 'link-occupied');
  assert.match(result.message, /already linked to speaker "s2"/);
  assert.deepEqual(db.writes, [], 'a refused link must change nothing');
  assert.equal(db.read('speakers', 's2').uid, 'u1', 'the other speaker keeps its link');
  assert.equal(db.read('users', 'u1').speakerId, 's2');
});

test('re-linking a speaker to the account it already holds is idempotent', async () => {
  // Retry safety: the acceptance transaction may be delivered twice.
  const db = makeSpeakersDb({
    'speakers/s1': { firstName: 'A', lastName: 'B', uid: 'u1' },
    'users/u1': { uid: 'u1', speakerId: 's1' },
  });
  assert.deepEqual(await writeLink({ db, speakerId: 's1', uid: 'u1' }), { ok: true });
  assert.equal(db.read('speakers', 's1').uid, 'u1');
  assert.equal(db.read('users', 'u1').speakerId, 's1');
});

test('linking to an account document that does not exist yet FAILS, writing nothing', async () => {
  // The account is seeded asynchronously by the auth onCreate trigger.
  // Writing speakers.uid anyway would leave a permanent one-sided link
  // that no later write repairs.
  const db = makeSpeakersDb({ 'speakers/s1': { firstName: 'A', lastName: 'B', uid: null } });
  const result = await writeLink({ db, speakerId: 's1', uid: 'not-yet' });

  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.code, 'link-target-missing');
  assert.match(result.message, /retry once the account has been created/);
  assert.deepEqual(db.writes, []);
  assert.equal(db.read('speakers', 's1').uid, null);
});

test('unlink tolerates a previous account that is already gone', async () => {
  // Only the TARGET of a link must exist; a vanished previous account
  // means the link is already broken in that direction.
  const db = makeSpeakersDb({ 'speakers/s1': { firstName: 'A', lastName: 'B', uid: 'ghost' } });
  assert.deepEqual(await writeLink({ db, speakerId: 's1', uid: null }), { ok: true });
  assert.equal(db.read('speakers', 's1').uid, null);
});

// --- handler ------------------------------------------------------------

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

function adminReq(body) {
  return { method: 'POST', body, headers: { authorization: 'Bearer t' } };
}

test('the handler is admin-gated', async () => {
  const db = makeSpeakersDb(baseWorld());
  const res = fakeRes();
  await createDeleteSpeakerHandler(adminDeps(db, { admin: false }))(adminReq({ speakerId: 's1' }), res);
  assert.equal(res.statusCode, 403);
  assert.notEqual(db.read('speakers', 's1'), undefined);
});

test('the handler rejects anything but POST', async () => {
  const res = fakeRes();
  await createDeleteSpeakerHandler(adminDeps(makeSpeakersDb()))({ method: 'GET' }, res);
  assert.equal(res.statusCode, 405);
});

test('a successful delete writes an admin_logs audit row', async () => {
  const db = makeSpeakersDb(baseWorld());
  const res = fakeRes();
  await createDeleteSpeakerHandler(adminDeps(db))(adminReq({ speakerId: 's1', expected: { updatedAt: null } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.mode, 'hard');
  assert.equal(res.body.keptAccess, true);
  const logs = db.ids('admin_logs').map((id) => db.read('admin_logs', id));
  assert.equal(logs.length, 1);
  assert.equal(logs[0].action, 'deleteSpeaker');
  assert.equal(logs[0].email, ACTOR.email);
});

test('a soft delete is audited under its own action name', async () => {
  const db = makeSpeakersDb(baseWorld());
  const res = fakeRes();
  await createDeleteSpeakerHandler(adminDeps(db))(adminReq({ speakerId: 's1', soft: true, expected: { updatedAt: null } }), res);
  assert.equal(res.statusCode, 200);
  const logs = db.ids('admin_logs').map((id) => db.read('admin_logs', id));
  assert.equal(logs[0].action, 'softDeleteSpeaker');
});

test('a non-boolean soft flag is refused', async () => {
  const res = fakeRes();
  await createDeleteSpeakerHandler(adminDeps(makeSpeakersDb(baseWorld())))(
    adminReq({ speakerId: 's1', soft: 'yes' }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^soft: /);
});

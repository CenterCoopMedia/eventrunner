'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createOnSpeakerWritten, createSpeakerPhotoCleanup, createSyncSpeakerPublic } = require('./projection.cjs');
const { applyUpdateSpeaker, applyApplySpeakerPendingEdits } = require('./profile.cjs');
const { makeSpeakersDb } = require('./speakersFake.cjs');

const NOW = new Date('2026-08-21T12:00:00Z');

function speakerDoc(overrides = {}) {
  return {
    firstName: 'Rae',
    lastName: 'Okonkwo',
    slug: 'rae-okonkwo',
    email: 'rae@example.org',
    bio: 'Community reporter.',
    headshotPath: 'speakers/rae.jpg',
    organization: '[Demo] Cooperative',
    jobTitle: 'Editor',
    socialHandles: { web: 'https://example.org' },
    status: 'approved',
    uid: 'u1',
    inviteToken: 'tok_secret',
    approvedAt: NOW,
    ...overrides,
  };
}

function build(seed = {}) {
  const db = makeSpeakersDb(seed);
  const errors = [];
  const sync = createSyncSpeakerPublic({
    db,
    now: () => NOW,
    log: { error: (...args) => errors.push(args) },
  });
  return { db, sync, errors };
}

test('projects an approved speaker down to public-safe fields', async () => {
  const { db, sync } = build({ 'speakers/s1': speakerDoc() });
  assert.deepEqual(await sync({ speakerId: 's1' }), { action: 'written' });

  const projected = db.read('speakers_public', 's1');
  assert.equal(projected.displayName, 'Rae Okonkwo');
  assert.equal(projected.speakerId, 's1');
  assert.deepEqual(projected.updatedAt, NOW);
  for (const secret of ['email', 'uid', 'inviteToken', 'status', 'approvedAt']) {
    assert.equal(secret in projected, false, `${secret} leaked into speakers_public`);
  }
});

test('the projection is one-way: nothing ever writes speakers', async () => {
  const { db, sync } = build({ 'speakers/s1': speakerDoc() });
  await sync({ speakerId: 's1' });
  assert.deepEqual(
    db.writes.filter((w) => w.path.startsWith('speakers/')),
    [],
    'a write to speakers would be the reverse-sync trigger §4.3 removes',
  );
});

test('a deleted speaker takes its projection with it', async () => {
  const { db, sync } = build({
    'speakers_public/s1': { speakerId: 's1', displayName: 'Rae Okonkwo' },
  });
  assert.deepEqual(await sync({ speakerId: 's1' }), { action: 'deleted' });
  assert.equal(db.read('speakers_public', 's1'), undefined);
});

test('a soft-deleted speaker is removed from the public surface', async () => {
  const { db, sync } = build({
    'speakers/s1': speakerDoc({ status: 'removed' }),
    'speakers_public/s1': { speakerId: 's1', displayName: 'Rae Okonkwo' },
  });
  assert.deepEqual(await sync({ speakerId: 's1' }), { action: 'deleted' });
  assert.equal(db.read('speakers_public', 's1'), undefined);
  assert.notEqual(db.read('speakers', 's1'), undefined, 'the canonical record survives a soft delete');
});

/** Cloud Storage, as far as the photo cleanup uses it. `added` holds the time of a file where a test reads it. */
function photoBucket(paths, added = {}) {
  const files = new Set(paths);
  const bucket = {
    files,
    failDeleteOnce: false,
    file(name) {
      return {
        name,
        metadata: { timeCreated: added[name] },
        async delete() {
          if (bucket.failDeleteOnce) {
            bucket.failDeleteOnce = false;
            throw new Error('storage unavailable');
          }
          files.delete(name);
        },
      };
    },
    async getFiles({ prefix }) {
      return [[...files].filter((name) => name.startsWith(prefix)).map((name) => bucket.file(name))];
    },
  };
  return bucket;
}

const RAE_PHOTOS = [
  'speaker-photos/s1/live/rae.png',
  'speaker-photos/s1/live/_sizes/manifest.json',
  'speaker-photos/s1/live/_sizes/17/320.webp',
  'speaker-photos/s1/queued/rae.png',
];
const OTHER_FILES = ['speaker-photos/s10/live/lee.png', 'profile-photos/s1/a/photo.webp', 'cms-images/s1/team.png'];

function onWritten(db, bucket, auth = {}) {
  return createOnSpeakerWritten({ db, auth, getBucket: () => bucket, now: () => NOW, env: {} });
}

test('a hard delete removes the whole photo folder of that speaker and nothing else, and a failure is retried', async () => {
  const { db } = build();
  const bucket = photoBucket([...RAE_PHOTOS, ...OTHER_FILES]);
  bucket.failDeleteOnce = true;
  const deleted = { speakerId: 's1', before: speakerDoc({ email: null }), after: null };
  await assert.rejects(onWritten(db, bucket)(deleted), /storage unavailable/);
  await onWritten(db, bucket)(deleted);
  assert.deepEqual([...bucket.files], OTHER_FILES);
});

test('a soft delete keeps the photos', async () => {
  const removed = speakerDoc({ email: null, status: 'removed' });
  const { db } = build({ 'speakers/s1': removed });
  const bucket = photoBucket(RAE_PHOTOS);
  await onWritten(db, bucket)({ speakerId: 's1', before: speakerDoc({ email: null }), after: removed });
  assert.deepEqual([...bucket.files], RAE_PHOTOS);
});

test('a hard delete keeps a photo that another speaker record names, with its display sizes', async () => {
  const { db } = build({ 'speakers/s2': speakerDoc({ email: null, slug: 'lee', headshotPath: RAE_PHOTOS[0] }) });
  const bucket = photoBucket([...RAE_PHOTOS, ...OTHER_FILES]);
  await onWritten(db, bucket)({ speakerId: 's1', before: speakerDoc({ email: null }), after: null });
  assert.deepEqual([...bucket.files], [...RAE_PHOTOS.slice(0, 3), ...OTHER_FILES]);
});

for (const [location, data] of [
  ['cmsUpdates/update', { featuredImage: { url: RAE_PHOTOS[0] } }],
  ['cmsOrganizations_drafts/org', { logoPath: RAE_PHOTOS[0] }],
  ['cmsPages_drafts/page', { sections: [{ image: `https://example.test/o/${encodeURIComponent(RAE_PHOTOS[2])}?alt=media` }] }],
  ['config/event', { comingSoon: { image: RAE_PHOTOS[0] } }],
]) {
  test(`a hard delete keeps a photo and its sizes when ${location} uses them`, async () => {
    const { db } = build({ [location]: data });
    const bucket = photoBucket(RAE_PHOTOS);
    await onWritten(db, bucket)({ speakerId: 's1', before: speakerDoc({ email: null }), after: null });
    assert.deepEqual([...bucket.files], RAE_PHOTOS.slice(0, 3));
  });
}

test('an unreadable content collection keeps the whole photo folder', async () => {
  const { db } = build();
  const { collection } = db;
  db.collection = (name) => name === 'cmsUpdates_drafts'
    ? { _kind: 'query', async get() { throw new Error('read unavailable'); } }
    : collection(name);
  const bucket = photoBucket(RAE_PHOTOS);
  await assert.rejects(onWritten(db, bucket)({ speakerId: 's1', before: speakerDoc({ email: null }), after: null }),
    /cmsUpdates_drafts: read unavailable/);
  assert.deepEqual([...bucket.files], RAE_PHOTOS);
});

for (const change of ['admin save', 'apply queued changes']) {
  test(`replacing a headshot by ${change} keeps other uses and retries an unreadable content check`, async () => {
    const path = RAE_PHOTOS[0];
    const next = RAE_PHOTOS[3];
    const before = speakerDoc({
      email: null, status: 'approved', headshotPath: path,
      ...(change === 'apply queued changes' ? { pendingEdits: { headshotPath: next } } : {}),
    });
    const { db } = build({
      'speakers/s1': before,
      'speakers_public/s1': { headshotPath: path },
      'cmsUpdates/update': { featuredImage: { url: path } },
    });
    const actor = { uid: 'organizer', email: 'organizer@example.test' };
    const result = change === 'admin save'
      ? await applyUpdateSpeaker({ db, speakerId: 's1', actor, payload: { headshotPath: next } })
      : await applyApplySpeakerPendingEdits({ db, speakerId: 's1', actor, reviewedAt: null });
    assert.equal(result.ok, true);
    const after = db.read('speakers', 's1');
    const bucket = photoBucket(RAE_PHOTOS);
    const event = { speakerId: 's1', before, after };
    const { collection } = db;
    db.collection = (name) => name === 'cmsUpdates_drafts'
      ? { _kind: 'query', async get() { throw new Error('read unavailable'); } }
      : collection(name);
    await assert.rejects(onWritten(db, bucket)(event), /cmsUpdates_drafts: read unavailable/);
    assert.equal(db.read('speakers_public', 's1').headshotPath, next);
    assert.deepEqual([...bucket.files], RAE_PHOTOS);
    db.collection = collection;
    await onWritten(db, bucket)(event);
    assert.deepEqual([...bucket.files], RAE_PHOTOS);
    await db.collection('cmsUpdates').doc('update').delete();
    bucket.failDeleteOnce = true;
    await assert.rejects(onWritten(db, bucket)(event), /storage unavailable/);
    await onWritten(db, bucket)(event);
    assert.deepEqual([...bucket.files], [next]);
  });
}

test('a discard keeps shared photos and retries deleting an unused photo and its display sizes', async () => {
  const path = RAE_PHOTOS[0];
  const before = speakerDoc({ email: null, pendingEdits: { headshotPath: path } });
  const after = { ...before, pendingEdits: null, headshotDeleteClaims: [path] };
  const { db } = build({
    'speakers/s1': after,
    'speakers/s2': speakerDoc({ email: null, pendingEdits: { headshotPath: path } }),
  });
  const bucket = photoBucket([...RAE_PHOTOS, ...OTHER_FILES]);
  const event = { speakerId: 's1', before, after };
  await onWritten(db, bucket)(event);
  assert.equal(bucket.files.has(path), true);
  await db.collection('speakers').doc('s2').update({ pendingEdits: null });
  bucket.failDeleteOnce = true;
  await assert.rejects(onWritten(db, bucket)(event), /storage unavailable/);
  await onWritten(db, bucket)(event);
  assert.deepEqual([...bucket.files], [...RAE_PHOTOS.slice(3), ...OTHER_FILES]);
});

test('a speaker recreated during the Storage list keeps its named and newly uploaded photos', async () => {
  const [live, , , queued] = RAE_PHOTOS;
  const fresh = 'speaker-photos/s1/fresh/rae.png';
  const changedAt = Date.parse('2026-08-21T11:00:00Z');
  const added = { [live]: '2026-08-01T00:00:00Z', [queued]: '2026-08-02T00:00:00Z', [fresh]: '2026-08-21T11:00:05Z' };
  for (const [headshotPath, kept] of [[null, [fresh]], [live, [live, fresh]]]) {
    const { db } = build();
    const bucket = photoBucket(Object.keys(added), added);
    const { getFiles } = bucket;
    bucket.getFiles = async (options) => {
      await db.collection('speakers').doc('s1').set(speakerDoc({ email: null, headshotPath }));
      return getFiles(options);
    };
    await onWritten(db, bucket)({ speakerId: 's1', before: speakerDoc({ email: null }), after: null, changedAt });
    assert.deepEqual([...bucket.files], kept);
  }
});

test('an orphan upload cleanup request stays until Storage cleanup succeeds', async () => {
  const path = RAE_PHOTOS[0];
  const { db } = build({ 'speaker_photo_cleanup/request': { path } });
  const ref = db.collection('speaker_photo_cleanup').doc('request');
  const request = await ref.get();
  const bucket = photoBucket([...RAE_PHOTOS, ...OTHER_FILES]);
  const cleanup = createSpeakerPhotoCleanup({ db, getBucket: () => bucket });
  bucket.failDeleteOnce = true;
  await assert.rejects(cleanup(request), /storage unavailable/);
  assert.equal((await ref.get()).exists, true);
  await cleanup(request);
  assert.equal((await ref.get()).exists, false);
  assert.deepEqual([...bucket.files], [...RAE_PHOTOS.slice(3), ...OTHER_FILES]);
});

test('an orphan upload cleanup keeps a photo used by a live organization', async () => {
  const path = RAE_PHOTOS[0];
  const { db } = build({
    'speaker_photo_cleanup/request': { path },
    'cmsOrganizations/org': { logoPath: path },
  });
  const ref = db.collection('speaker_photo_cleanup').doc('request');
  const bucket = photoBucket(RAE_PHOTOS);
  await createSpeakerPhotoCleanup({ db, getBucket: () => bucket })(await ref.get());
  assert.deepEqual([...bucket.files], RAE_PHOTOS);
  assert.equal((await ref.get()).exists, false);
});

test('the speaker left at an address joins the account also while Storage fails', async () => {
  const { db } = build({
    'config/event': {},
    'speakers/keep': speakerDoc({ slug: 'keep', uid: null }),
    'users/u1': { uid: 'u1', registrationStatus: 'pending', speakerId: null },
  });
  const bucket = photoBucket(RAE_PHOTOS);
  bucket.failDeleteOnce = true;
  const auth = { getUserByEmail: async (email) => ({ uid: 'u1', email, emailVerified: true, disabled: false }) };
  await assert.rejects(onWritten(db, bucket, auth)({ speakerId: 's1', before: speakerDoc({ uid: null }), after: null }), /storage unavailable/);
  assert.equal(db.read('users', 'u1').speakerId, 'keep');
});

test('only approved speakers get a projection', async () => {
  for (const status of ['draft', 'invited', 'accepted']) {
    const { db, sync } = build({ 'speakers/s1': speakerDoc({ status }) });
    assert.deepEqual(await sync({ speakerId: 's1' }), { action: 'unchanged' });
    assert.equal(db.read('speakers_public', 's1'), undefined, `${status} must not publish`);
  }
});

test('a re-delivery that changes nothing writes nothing', async () => {
  const { db, sync } = build({ 'speakers/s1': speakerDoc() });
  await sync({ speakerId: 's1' });
  const writesAfterFirst = db.writes.length;
  assert.deepEqual(await sync({ speakerId: 's1' }), { action: 'unchanged' });
  assert.equal(db.writes.length, writesAfterFirst);
});

test('the handler re-reads the source rather than trusting a stale event', async () => {
  // The delivery that arrives is for the OLD (approved) state; the stored
  // document has since been soft-deleted. Projecting the event payload
  // would put the speaker back on the open web.
  const { db, sync } = build({
    'speakers/s1': speakerDoc({ status: 'removed' }),
    'speakers_public/s1': { speakerId: 's1', displayName: 'Rae Okonkwo' },
  });
  await sync({ speakerId: 's1', after: speakerDoc() });
  assert.equal(db.read('speakers_public', 's1'), undefined);
  assert.ok(db.reads.includes('speakers/s1'), 'the source document must be re-read');
});

test('a missing speakerId is logged, not thrown', async () => {
  const { sync, errors } = build();
  assert.deepEqual(await sync({}), { action: 'unchanged' });
  assert.equal(errors.length, 1);
});

// The issue's done-when, asserted rather than asserted-about: the tri-sync
// trigger set is verifiably absent from the deployable barrel. A future PR
// that reintroduces a reverse sync or a periodic drift detector fails here.
test('the tri-sync trigger set and the drift detector do not exist', () => {
  const deployable = require('../../index.js');
  const exports_ = Object.keys(deployable);
  for (const name of [
    'syncSessionInfoToSpeakers',
    'reverseJoinSpeakerToSessions',
    'onCmsSpeakerWritten',
    'syncSessionSpeakerIds',
    'cleanupRevokedInviteSessionIds',
    'detectSpeakerSoTDrift',
  ]) {
    assert.equal(exports_.includes(name), false, `${name} must not exist (§4.3, §9)`);
  }
  assert.deepEqual(
    exports_.filter((name) => /speaker/i.test(name)).sort(),
    [
      // The invite pipeline (issue #21). Listed here on purpose: this
      // assertion is the guard against a speaker export nobody reviewed,
      // so adding one is meant to fail it until the name is written down.
      'acceptSpeakerInvite',
      // Staged-edit review (issue #22 review finding P1-1): an admin
      // resolves an approved speaker's queued self-edit either way.
      'applySpeakerPendingEdits',
      'cancelSpeakerInvite',
      'createSpeaker',
      'deleteSpeaker',
      'discardSpeakerPendingEdits',
      // The self-service profile wizard (issue #22): getOwnSpeakerProfile
      // and updateOwnSpeakerProfile live in speakers/profile.cjs alongside
      // the admin CRUD; speakerPhotoUpload/speakerPhotoDelete live in
      // media/upload.cjs (they match /speaker/i too) because they share
      // that module's upload machinery, not because they belong to a
      // different collection.
      'getOwnSpeakerProfile',
      'getSpeakerDiscussionPoints',
      'listSpeakerInvites',
      'onSpeakerPhotoCleanupRequested',
      'onSpeakerWritten',
      'resendSpeakerInvite',
      // The profile steps' Logistics save (ADR 0008 §3,
      // speakers/profileSteps.cjs): writes speaker_logistics, never speakers.
      'saveOwnSpeakerLogistics',
      'saveSpeakerDiscussionPoints',
      'sendSpeakerInvite',
      // Staff wording of the invite and acceptance mail (issue #204,
      // speakers/mailTemplates.cjs): read, preview, save, reset.
      'speakerMailTemplates',
      'speakerPhotoDelete',
      'speakerPhotoUpload',
      // Staff reminders to accepted speakers about missing items
      // (speakers/reminders.cjs): list, preview, send, export, wording.
      'speakerReminders',
      // The profile steps' Review submit (speakers/profileSteps.cjs):
      // stamps profileSubmittedAt and sends speaker.profile_received once.
      'submitOwnSpeakerProfile',
      'updateOwnSpeakerProfile',
      'updateSpeaker',
      'validateSpeakerInvite',
    ],
  );
});

test('speaker projection and photo cleanup are deployed with retries enabled', () => {
  // This projection is the only thing that removes a speaker from the
  // public site, and §4.3 leaves no reconciliation to heal it — so a
  // dropped delivery on a soft delete would leave a removed speaker
  // publicly readable indefinitely. Retries are safe: the handler re-reads
  // the source and writes nothing when the projection is already correct.
  const { handlers } = require('./projection.cjs');
  const endpoint = Object.getOwnPropertyDescriptor(handlers.onSpeakerWritten, '__endpoint')?.value;
  assert.equal(endpoint.eventTrigger.retry, true);
  const cleanup = Object.getOwnPropertyDescriptor(handlers.onSpeakerPhotoCleanupRequested, '__endpoint')?.value;
  assert.equal(cleanup.eventTrigger.retry, true);
});

test('a malformed stored document still projects renderable strings', async () => {
  const { db, sync } = build({
    'speakers/s1': { status: 'approved', firstName: 'Sam', lastName: 'Example', bio: { oops: true } },
  });
  await sync({ speakerId: 's1' });
  assert.equal(db.read('speakers_public', 's1').bio, '');
  assert.equal(db.read('speakers_public', 's1').slug, 'sam-example');
});

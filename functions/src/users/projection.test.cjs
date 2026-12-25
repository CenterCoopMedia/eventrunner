'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createSyncUserPublic,
  createRefreshUserPublicBadges,
  internals,
} = require('./projection.cjs');

const BADGES_CONFIG = {
  categories: [
    { id: 'craft', maxPicks: 2, badges: [{ id: 'writer' }, { id: 'editor' }] },
  ],
};

/**
 * Minimal Firestore fake: doc refs plus a transaction with get/set/delete
 * and a write audit. The transaction applies its writes immediately —
 * enough to pin the property that matters here, that the handler projects
 * the SOURCE document it reads rather than anything an event handed it.
 */
function fakeDb(seed = {}) {
  const docs = new Map(Object.entries(seed));
  const writes = [];
  const reads = [];
  const ref = (key) => ({ key, id: key.split('/').at(-1) });
  return {
    docs,
    writes,
    reads,
    collection(name) {
      return {
        doc: (id) => ref(`${name}/${id}`),
        async listDocuments() {
          return [...docs.keys()]
            .filter((key) => key.startsWith(`${name}/`) && key.split('/').length === 2)
            .map(ref);
        },
      };
    },
    async runTransaction(fn) {
      return fn({
        async get({ key }) {
          reads.push(key);
          const data = docs.get(key);
          return { exists: data !== undefined, data: () => data };
        },
        set({ key }, data) {
          docs.set(key, data);
          writes.push({ type: 'set', path: key });
        },
        delete({ key }) {
          docs.delete(key);
          writes.push({ type: 'delete', path: key });
        },
      });
    },
  };
}

function userDoc(overrides = {}) {
  return {
    uid: 'u1',
    email: 'rae@example.org',
    displayName: 'Rae Okonkwo',
    bio: 'Community reporter.',
    badges: ['writer'],
    profileVisibility: 'attendees_only',
    registrationStatus: 'approved',
    approvalSource: 'admin',
    role: 'attendee',
    speakerId: null,
    ...overrides,
  };
}

function build(seed = {}, { badges = BADGES_CONFIG, failConfig = false } = {}) {
  const db = fakeDb({ 'config/badges': badges, ...seed });
  const errors = [];
  const sync = createSyncUserPublic({
    db,
    getBadgesConfig: failConfig ? async () => { throw new Error('firestore down'); } : undefined,
    now: () => new Date('2026-08-21T12:00:00Z'),
    log: { error: (...args) => errors.push(args) },
  });
  return { db, sync, errors };
}

test('projects a public-safe document and leaves private fields behind', async () => {
  const { db, sync } = build({ 'users/u1': userDoc() });
  const result = await sync({ uid: 'u1' });

  assert.equal(result.action, 'written');
  const pub = db.docs.get('users_public/u1');
  assert.equal(pub.displayName, 'Rae Okonkwo');
  assert.equal(pub.profileVisibility, 'attendees_only');
  assert.equal(pub.uid, 'u1');
  assert.deepEqual(pub.updatedAt, new Date('2026-08-21T12:00:00Z'));
  for (const secret of ['email', 'registrationStatus', 'approvalSource', 'role']) {
    assert.equal(pub[secret], undefined, `${secret} must not reach users_public`);
  }
});

test('projects the CURRENT account document, so an out-of-order delivery cannot republish a stale one', async () => {
  // The user went public, then private. The private write already landed;
  // the public write's (older) trigger delivery arrives afterwards. It must
  // project what the account says now, not what its event carried.
  const { db, sync } = build({ 'config/features': { publicAttendeeProfiles: true }, 'users/u1': userDoc({ profileVisibility: 'public' }) });
  await sync({ uid: 'u1' });
  assert.equal(db.docs.get('users_public/u1').profileVisibility, 'public');

  db.docs.set('users/u1', userDoc({ profileVisibility: 'private' }));
  await sync({ uid: 'u1' }); // the private write's own delivery
  await sync({ uid: 'u1' }); // the older public write's delayed delivery

  assert.equal(db.docs.get('users_public/u1').profileVisibility, 'private');
  // Both documents are read inside the transaction, so the write is
  // conditioned on the source it just read.
  assert.ok(db.reads.includes('users/u1'));
  assert.ok(db.reads.includes('users_public/u1'));
});

test('rewrites badges to the intersection with config/badges', async () => {
  const { db, sync } = build({ 'users/u1': userDoc({ badges: ['writer', 'unconfigured'] }) });
  await sync({ uid: 'u1' });
  assert.deepEqual(db.docs.get('users_public/u1').badges, ['writer']);
});

test('a badge config change refreshes every stored public projection', async () => {
  const db = fakeDb({
    'config/badges': {
      categories: [
        { id: 'craft', maxPicks: 1, badges: [{ id: 'editor' }] },
      ],
    },
    'users/u1': userDoc({ badges: ['writer', 'editor'] }),
    'users/u2': userDoc({ uid: 'u2', badges: ['writer'] }),
    'users_public/u1': { uid: 'u1', badges: ['writer', 'editor'] },
    'users_public/u2': { uid: 'u2', badges: ['writer'] },
  });
  const refresh = createRefreshUserPublicBadges({ db, concurrency: 1 });

  const result = await refresh();

  assert.deepEqual(result, { scanned: 2 });
  assert.deepEqual(db.docs.get('users_public/u1').badges, ['editor']);
  assert.deepEqual(db.docs.get('users_public/u2').badges, []);
});

test('a refresh attempts every user before a partial failure requests a retry', async () => {
  const db = fakeDb({
    'users/u1': userDoc(),
    'users/u2': userDoc({ uid: 'u2' }),
    'users/u3': userDoc({ uid: 'u3' }),
  });
  const attempted = [];
  const errors = [];
  const refresh = createRefreshUserPublicBadges({
    db,
    concurrency: 1,
    syncUserPublic: async ({ uid }) => {
      attempted.push(uid);
      if (uid === 'u2') throw new Error('projection failed');
    },
    log: { error: (message) => errors.push(message) },
  });

  await assert.rejects(refresh(), /Could not refresh 1 public profile projection/);
  assert.deepEqual(attempted, ['u1', 'u2', 'u3']);
  assert.equal(errors.length, 1);
});

test('a refresh retries a config read failure without clearing stored badges', async () => {
  const db = fakeDb({
    'users/u1': userDoc(),
    'users_public/u1': { uid: 'u1', badges: ['writer'] },
  });
  const sync = createSyncUserPublic({
    db,
    getBadgesConfig: async () => { throw new Error('firestore down'); },
    failClosedOnConfigError: false,
  });
  const refresh = createRefreshUserPublicBadges({
    db,
    syncUserPublic: sync,
    log: { error() {} },
  });

  await assert.rejects(refresh(), /Could not refresh 1 public profile projection/);
  assert.deepEqual(db.docs.get('users_public/u1').badges, ['writer']);
});

test('an unreadable config/badges publishes no badges but still projects the profile', async () => {
  const { db, sync, errors } = build({ 'users/u1': userDoc() }, { failConfig: true });
  await sync({ uid: 'u1' });
  const pub = db.docs.get('users_public/u1');
  assert.deepEqual(pub.badges, []);
  assert.equal(pub.profileVisibility, 'attendees_only');
  assert.equal(errors.length, 1);
});

test('an unreadable config/badges leaves a public profile public', async () => {
  const { db, sync, errors } = build(
    { 'config/features': { publicAttendeeProfiles: true, customBadges: true }, 'users/u1': userDoc({ profileVisibility: 'public', customBadges: ['Reader'] }) },
    { failConfig: true },
  );
  await sync({ uid: 'u1' });
  const pub = db.docs.get('users_public/u1');
  assert.deepEqual(pub.badges, []);
  // Nothing can check the label against the block list now.
  assert.deepEqual(pub.customBadges ?? [], []);
  assert.equal(pub.profileVisibility, 'public');
  assert.equal(errors.length, 1);
});

test('a deleted account deletes its projection', async () => {
  const { db, sync } = build({ 'users_public/u1': { displayName: 'Rae Okonkwo' } });
  const result = await sync({ uid: 'u1' });
  assert.equal(result.action, 'deleted');
  assert.equal(db.docs.has('users_public/u1'), false);
});

test('a write that does not change the projection writes nothing', async () => {
  const { db, sync } = build({ 'users/u1': userDoc() });
  await sync({ uid: 'u1' });
  db.writes.length = 0;

  // Only private fields moved: registrationStatus is not projected.
  db.docs.set('users/u1', userDoc({ lastSeenAt: 'now' }));
  const result = await sync({ uid: 'u1' });
  assert.equal(result.action, 'unchanged');
  assert.deepEqual(db.writes, []);
});

test('a visibility change is projected, because the read rules branch on it', async () => {
  const { db, sync } = build({ 'users/u1': userDoc() });
  await sync({ uid: 'u1' });
  db.docs.set('users/u1', userDoc({ profileVisibility: 'private' }));
  const result = await sync({ uid: 'u1' });
  assert.equal(result.action, 'written');
  assert.equal(db.docs.get('users_public/u1').profileVisibility, 'private');
});

test('a non-string value in a rendered field is coerced, never projected as an object', async () => {
  const { db, sync } = build({
    'users/u1': userDoc({ displayName: { first: 'Rae' }, bio: ['line'], photoPath: 7 }),
  });
  await sync({ uid: 'u1' });
  const pub = db.docs.get('users_public/u1');
  assert.equal(pub.displayName, '');
  assert.equal(pub.bio, '');
  assert.equal(pub.photoPath, null);
});

test('a missing uid is logged and writes nothing', async () => {
  const { db, sync, errors } = build({ 'users/u1': userDoc() });
  const result = await sync({ uid: '' });
  assert.equal(result.action, 'unchanged');
  assert.deepEqual(db.writes, []);
  assert.equal(errors.length, 1);
});

test('turning public attendee profiles off closes the profiles published while it was on', async () => {
  const db = fakeDb({
    'config/features': { publicAttendeeProfiles: true },
    'users/u1': userDoc({ profileVisibility: 'public' }),
    'users/u2': userDoc({ profileVisibility: 'private' }),
  });
  const refresh = createRefreshUserPublicBadges({ db });
  const visibility = () => ['u1', 'u2'].map((uid) => db.docs.get(`users_public/${uid}`).profileVisibility);
  await refresh();
  assert.deepEqual(visibility(), ['public', 'private']);
  assert.equal(internals.projectedFeaturesChanged({ publicAttendeeProfiles: true }, { publicAttendeeProfiles: false }), true);
  assert.equal(internals.projectedFeaturesChanged({ customBadges: true, socialFeed: true }, { customBadges: true }), false);
  db.docs.set('config/features', { publicAttendeeProfiles: false });
  await refresh();
  assert.deepEqual(visibility(), ['attendees_only', 'private']);
  // The person's own choice is kept, and returns with the feature.
  assert.equal(db.docs.get('users/u1').profileVisibility, 'public');
  db.docs.set('config/features', { publicAttendeeProfiles: true });
  await refresh();
  assert.deepEqual(visibility(), ['public', 'private']);
});

test('a features refresh removes stored custom badges when the flag is disabled', async () => {
  const db = fakeDb({
    'config/badges': BADGES_CONFIG,
    'config/features': { customBadges: true },
    'users/u1': userDoc({ customBadges: ['Reader'] }),
  });
  const refresh = createRefreshUserPublicBadges({ db });
  await refresh();
  assert.deepEqual(db.docs.get('users_public/u1').customBadges, ['Reader']);
  db.docs.set('config/features', { customBadges: false });
  await refresh();
  assert.equal(Object.hasOwn(db.docs.get('users_public/u1'), 'customBadges'), false);
});

test('a list change hides a retained label and re-enabling publishes only labels that pass (ADR 0011)', async () => {
  const db = fakeDb({
    'config/badges': BADGES_CONFIG,
    'config/features': { customBadges: true },
    'users/u1': userDoc({ customBadges: ['Reader', 'Old term'] }),
  });
  const refresh = createRefreshUserPublicBadges({ db });
  await refresh();
  assert.deepEqual(db.docs.get('users_public/u1').customBadges, ['Reader', 'Old term']);
  db.docs.set('config/badges', { ...BADGES_CONFIG, customBadgeBlockList: ['old term'] });
  await refresh();
  assert.deepEqual(db.docs.get('users_public/u1').customBadges, ['Reader']);
  // The label stays on the account, hidden.
  assert.deepEqual(db.docs.get('users/u1').customBadges, ['Reader', 'Old term']);
});

test('a label with a removal decision does not publish, and the decisions stay private', async () => {
  const { db, sync } = build({
    'config/features': { customBadges: true },
    'users/u1': userDoc({ customBadges: ['Reader', 'News Nerd'] }),
    'custom_badge_blocks/u1': { uid: 'u1', labels: ['news nerd'] },
  });
  await sync({ uid: 'u1' });
  const pub = db.docs.get('users_public/u1');
  assert.deepEqual(pub.customBadges, ['Reader']);
  assert.equal(JSON.stringify(pub).includes('news nerd'), false);
  assert.ok(db.reads.includes('custom_badge_blocks/u1'));
});

test('pastAttendance never reaches users_public', async () => {
  // An organizer-owned field (issue 185, users/records.cjs): it is on the
  // export and the account document, and on no public projection.
  const { db, sync } = build({ 'users/u1': userDoc({ pastAttendance: ['2024', '2025'] }) });
  assert.equal((await sync({ uid: 'u1' })).action, 'written');
  assert.equal(Object.hasOwn(db.docs.get('users_public/u1'), 'pastAttendance'), false);

  // An edit to the list alone changes nothing public, so nothing is written.
  db.docs.set('users/u1', userDoc({ pastAttendance: ['2023', '2024', '2025'] }));
  const before = db.writes.length;
  assert.equal((await sync({ uid: 'u1' })).action, 'unchanged');
  assert.equal(db.writes.length, before);
});

test('deletes the previous own photo only after the public projection names the new one', async () => {
  const oldPath = 'profile-photos/u1/old-id/photo.png';
  const nextPath = 'profile-photos/u1/new-id/photo.png';
  const db = fakeDb({
    'config/badges': BADGES_CONFIG,
    'users/u1': userDoc({ photoPath: nextPath }),
    'users_public/u1': { uid: 'u1', displayName: 'Rae Okonkwo', photoPath: oldPath, profileVisibility: 'attendees_only', badges: ['writer'] },
  });
  const deleted = [];
  const sync = createSyncUserPublic({
    db,
    now: () => new Date('2026-08-21T12:00:00Z'),
    deleteReplacedPhoto: async (path) => {
      assert.equal(db.docs.get('users_public/u1').photoPath, nextPath);
      deleted.push(path);
    },
  });

  assert.equal((await sync({ uid: 'u1' })).action, 'written');
  assert.deepEqual(deleted, [oldPath]);

  // The projection already matches, so a retry must not delete the new object.
  assert.equal((await sync({ uid: 'u1' })).action, 'unchanged');
  assert.deepEqual(deleted, [oldPath]);
});

test('does not delete a photo path outside this account prefix', async () => {
  const foreign = 'profile-photos/other/photo.png';
  const nextPath = 'profile-photos/u1/new-id/photo.png';
  const db = fakeDb({
    'config/badges': BADGES_CONFIG,
    'users/u1': userDoc({ photoPath: nextPath }),
    'users_public/u1': { photoPath: foreign, profileVisibility: 'attendees_only', badges: ['writer'], displayName: 'Rae Okonkwo' },
  });
  const deleted = [];
  const sync = createSyncUserPublic({
    db,
    deleteReplacedPhoto: async (path) => { deleted.push(path); },
  });

  assert.equal((await sync({ uid: 'u1' })).action, 'written');
  assert.deepEqual(deleted, []);
  assert.equal(db.docs.get('users_public/u1').photoPath, nextPath);
});

test('a failed photo delete still leaves the new public path in place', async () => {
  const oldPath = 'profile-photos/u1/old-id/photo.png';
  const nextPath = 'profile-photos/u1/new-id/photo.png';
  const db = fakeDb({
    'config/badges': BADGES_CONFIG,
    'users/u1': userDoc({ photoPath: nextPath }),
    'users_public/u1': { photoPath: oldPath, profileVisibility: 'attendees_only', badges: ['writer'], displayName: 'Rae Okonkwo' },
  });
  const errors = [];
  const sync = createSyncUserPublic({
    db,
    log: { error: (...args) => errors.push(args) },
    deleteReplacedPhoto: async () => { throw new Error('storage down'); },
  });

  assert.equal((await sync({ uid: 'u1' })).action, 'written');
  assert.equal(db.docs.get('users_public/u1').photoPath, nextPath);
  assert.equal(errors.length, 1);
});

test('refresh replaces oversized legacy public profiles with bounded projections', async () => {
  const oversized = userDoc({ bio: 'x'.repeat(900000), socialHandles: { site: 'x'.repeat(20000) } });
  const db = fakeDb({
    'config/badges': BADGES_CONFIG,
    'users/u1': oversized,
    'users_public/u1': oversized,
  });
  const refresh = createRefreshUserPublicBadges({ db });
  await refresh();
  const pub = db.docs.get('users_public/u1');
  assert.equal(pub.bio.length, 2000);
  assert.deepEqual(pub.socialHandles, {});
  assert.ok(Buffer.byteLength(JSON.stringify(pub)) < 4000);
});

test('an account without attendee access gets a private card', async () => {
  for (const registrationStatus of ['pending', 'ticketed', 'revoked']) {
    const db = fakeDb({ 'users/u1': userDoc({ registrationStatus, profileVisibility: 'public' }) });
    await createSyncUserPublic({ db })({ uid: 'u1' });
    assert.equal(db.docs.get('users_public/u1').profileVisibility, 'private', registrationStatus);
  }
  const speaker = fakeDb({ 'users/u1': userDoc({ registrationStatus: 'pending', speakerId: 's1' }) });
  await createSyncUserPublic({ db: speaker })({ uid: 'u1' });
  assert.equal(speaker.docs.get('users_public/u1').profileVisibility, 'attendees_only');
});

test('revocation hides the card, approval restores it, and a removed photo is still deleted', async () => {
  const photoPath = 'profile-photos/u1/a.jpg';
  const deleted = [];
  const db = fakeDb({ 'users/u1': userDoc({ photoPath }) });
  const sync = createSyncUserPublic({ db, deleteReplacedPhoto: async (path) => deleted.push(path) });
  await sync({ uid: 'u1' });
  db.docs.set('users/u1', userDoc({ photoPath, registrationStatus: 'revoked' }));
  await sync({ uid: 'u1' });
  assert.equal(db.docs.get('users_public/u1').profileVisibility, 'private');
  db.docs.set('users/u1', userDoc({ photoPath: null, registrationStatus: 'revoked' }));
  await sync({ uid: 'u1' });
  assert.deepEqual(deleted, [photoPath]);
  db.docs.set('users/u1', userDoc({ photoPath: null }));
  await sync({ uid: 'u1' });
  assert.equal(db.docs.get('users_public/u1').profileVisibility, 'attendees_only');
});

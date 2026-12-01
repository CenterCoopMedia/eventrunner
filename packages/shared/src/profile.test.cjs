'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_PROFILE_VISIBILITY,
  PUBLIC_PROFILE_FIELDS,
  SELF_EDITABLE_PROFILE_FIELDS,
  isProfileComplete,
  isValidProfileVisibility,
} = require('./profile.cjs');
const { buildPublicProfile } = require('./publicProfile.cjs');

const BADGES_CONFIG = {
  categories: [
    { id: 'craft', maxPicks: 2, badges: [{ id: 'writer' }, { id: 'editor' }] },
  ],
};

test('custom badges are omitted when the flag is off, missing, or malformed', () => {
  for (const features of [null, {}, { customBadges: false }, { customBadges: 'true' }]) {
    const pub = buildPublicProfile(user({ customBadges: ['Admin', 'Reader'] }), BADGES_CONFIG, features);
    assert.equal(Object.hasOwn(pub, 'customBadges'), false);
  }
});

test('enabled custom badges are validated against the platform and event block lists', () => {
  const pub = buildPublicProfile(user({ customBadges: ['Admin', 'Reader', 'Writer'] }),
    { ...BADGES_CONFIG, customBadgeBlockList: ['Reader'] }, { customBadges: true });
  assert.deepEqual(pub.customBadges, ['Writer']);
});

test('custom badges follow the ADR 0011 matching rule and the removal decisions', () => {
  const source = user({ customBadges: ['Impressionist', 'Cafe\u0301', 'News nerd'] });
  const pub = buildPublicProfile(source, BADGES_CONFIG, { customBadges: true }, 'u1', {
    removedCustomBadges: ['news nerd'],
  });
  assert.deepEqual(pub.customBadges, ['Impressionist', 'Caf\u00E9']);
});

test('custom badges are omitted when the removal decisions could not be read', () => {
  const pub = buildPublicProfile(user({ customBadges: ['Reader'] }), BADGES_CONFIG, { customBadges: true }, 'u1', {
    removedCustomBadges: null,
  });
  assert.equal(Object.hasOwn(pub, 'customBadges'), false);
});

function user(overrides = {}) {
  return {
    displayName: 'Rae Okonkwo',
    email: 'rae@example.org',
    registrationStatus: 'approved',
    approvalSource: 'admin',
    role: 'attendee',
    speakerId: null,
    profileVisibility: 'attendees_only',
    badges: ['writer'],
    ...overrides,
  };
}

test('default visibility for a new account is attendees_only', () => {
  assert.equal(DEFAULT_PROFILE_VISIBILITY, 'attendees_only');
});

test('server-owned fields are never self-editable', () => {
  for (const field of ['speakerId', 'registrationStatus', 'approvalSource', 'role', 'email', 'createdAt', 'uid', 'profileComplete']) {
    assert.equal(SELF_EDITABLE_PROFILE_FIELDS.includes(field), false, `${field} must stay server-owned`);
  }
});

test('the projection never carries account-private fields', () => {
  for (const field of ['email', 'registrationStatus', 'approvalSource', 'role', 'phone', 'answers']) {
    assert.equal(PUBLIC_PROFILE_FIELDS.includes(field), false, `${field} must not be public`);
  }
});

test('projection copies only public-safe fields', () => {
  const pub = buildPublicProfile(user(), BADGES_CONFIG);
  assert.equal(pub.displayName, 'Rae Okonkwo');
  assert.equal(pub.email, undefined);
  assert.equal(pub.registrationStatus, undefined);
  assert.equal(pub.approvalSource, undefined);
  assert.equal(pub.role, undefined);
});

test('projection drops fields that are not on the public list', () => {
  const pub = buildPublicProfile(user({ secretNote: 'internal', dietaryNeeds: 'none', phone: '+12015550123', answers: { phone: { entered: '+1 (201) 555-0123', normalized: '+12015550123' } } }), BADGES_CONFIG);
  assert.equal(pub.secretNote, undefined);
  assert.equal(pub.dietaryNeeds, undefined);
  assert.equal(pub.phone, undefined);
  assert.equal(pub.answers, undefined);
});

test('badges are rewritten to the intersection with config/badges', () => {
  const pub = buildPublicProfile(user({ badges: ['writer', 'not-configured', 'editor'] }), BADGES_CONFIG);
  assert.deepEqual(pub.badges, ['writer', 'editor']);
});

test('badges honor the per-category maxPicks cap', () => {
  const pub = buildPublicProfile(
    user({ badges: ['writer', 'editor'] }),
    { categories: [{ id: 'craft', maxPicks: 1, badges: [{ id: 'writer' }, { id: 'editor' }] }] },
  );
  assert.deepEqual(pub.badges, ['writer']);
});

test('badges become empty when no badge config exists', () => {
  const pub = buildPublicProfile(user({ badges: ['writer'] }), null);
  assert.deepEqual(pub.badges, []);
});

test('a missing or invalid visibility fails closed to the default, never to public', () => {
  assert.equal(buildPublicProfile(user({ profileVisibility: undefined }), BADGES_CONFIG).profileVisibility, 'attendees_only');
  assert.equal(buildPublicProfile(user({ profileVisibility: 'everyone' }), BADGES_CONFIG).profileVisibility, 'attendees_only');
  assert.equal(buildPublicProfile(user({ profileVisibility: 'public' }), BADGES_CONFIG).profileVisibility, 'public');
});

test('projection is total for a garbage or missing document', () => {
  for (const input of [null, undefined, 'nope', 42, []]) {
    const pub = buildPublicProfile(input, BADGES_CONFIG);
    assert.equal(pub.displayName, '');
    assert.deepEqual(pub.badges, []);
    assert.deepEqual(pub.socialHandles, {});
    assert.equal(pub.speakerId, null);
    assert.equal(pub.profileVisibility, 'attendees_only');
  }
});

test('rendered text fields are coerced to strings, never published as objects', () => {
  const pub = buildPublicProfile(
    user({
      displayName: { first: 'Rae' },
      pronouns: ['they', 'them'],
      bio: { html: '<b>hi</b>' },
      organization: 7,
      jobTitle: null,
      photoPath: 12,
    }),
    BADGES_CONFIG,
  );
  for (const field of ['displayName', 'pronouns', 'bio', 'organization', 'jobTitle']) {
    assert.equal(typeof pub[field], 'string', `${field} must be a string`);
    assert.equal(pub[field], '');
  }
  assert.equal(pub.photoPath, null);
});

test('a photo path is published only when it belongs to this account', () => {
  const own = 'profile-photos/u1/photo.png';
  const fresh = 'profile-photos/u1/abc/photo.png';
  const avatar = 'default-avatars/avatar-03.svg';
  assert.equal(buildPublicProfile(user({ uid: 'u1', photoPath: own }), BADGES_CONFIG).photoPath, own);
  assert.equal(buildPublicProfile(user({ uid: 'u1', photoPath: fresh }), BADGES_CONFIG).photoPath, fresh);
  assert.equal(buildPublicProfile(user({ uid: 'u1', photoPath: avatar }), BADGES_CONFIG).photoPath, avatar);
  assert.equal(buildPublicProfile(user({ uid: 'u1', photoPath: 'profile-photos/other/photo.png' }), BADGES_CONFIG).photoPath, null);
  assert.equal(
    buildPublicProfile(user({ uid: 'u1', photoPath: 'profile-photos/u1/../../other/photo.png' }), BADGES_CONFIG).photoPath,
    null,
  );
  assert.equal(buildPublicProfile(user({ photoPath: own }), BADGES_CONFIG).photoPath, null);
});

test('absent optional fields stay absent rather than becoming empty strings', () => {
  const pub = buildPublicProfile({ displayName: 'Rae', profileVisibility: 'public' }, BADGES_CONFIG);
  assert.equal('bio' in pub, false);
  assert.equal('jobTitle' in pub, false);
  assert.equal(pub.displayName, 'Rae');
});

test('socialHandles keeps only string values', () => {
  const pub = buildPublicProfile(
    user({ socialHandles: { mastodon: '@rae@example.social', nested: { url: 'x' } } }),
    BADGES_CONFIG,
  );
  assert.deepEqual(pub.socialHandles, { mastodon: '@rae@example.social' });
});

test('socialHandles is copied only when it is a plain object', () => {
  assert.deepEqual(
    buildPublicProfile(user({ socialHandles: { mastodon: '@rae@example.social' } }), BADGES_CONFIG).socialHandles,
    { mastodon: '@rae@example.social' },
  );
  assert.deepEqual(buildPublicProfile(user({ socialHandles: 'twitter' }), BADGES_CONFIG).socialHandles, {});
  assert.deepEqual(buildPublicProfile(user({ socialHandles: ['x'] }), BADGES_CONFIG).socialHandles, {});
});

test('speakerId is normalized to a string id or null', () => {
  assert.equal(buildPublicProfile(user({ speakerId: 'spk-1' }), BADGES_CONFIG).speakerId, 'spk-1');
  assert.equal(buildPublicProfile(user({ speakerId: '' }), BADGES_CONFIG).speakerId, null);
  assert.equal(buildPublicProfile(user({ speakerId: 7 }), BADGES_CONFIG).speakerId, null);
});

test('isValidProfileVisibility accepts the three values and nothing else', () => {
  assert.equal(isValidProfileVisibility('public'), true);
  assert.equal(isValidProfileVisibility('attendees_only'), true);
  assert.equal(isValidProfileVisibility('private'), true);
  assert.equal(isValidProfileVisibility('Private'), false);
  assert.equal(isValidProfileVisibility(null), false);
});

test('isProfileComplete needs a display name and a valid visibility', () => {
  assert.equal(isProfileComplete(user()), true);
  assert.equal(isProfileComplete(user({ displayName: '   ' })), false);
  assert.equal(isProfileComplete(user({ profileVisibility: null })), false);
  assert.equal(isProfileComplete(null), false);
});

const { PROFILE_TEXT_LIMITS, validateProfileBounds } = require('./profile.cjs');

test('profile text accepts the boundary and rejects overflow before a write', () => {
  for (const [field, max] of Object.entries(PROFILE_TEXT_LIMITS)) {
    assert.doesNotThrow(() => validateProfileBounds({ [field]: 'a'.repeat(max) }));
    assert.throws(() => validateProfileBounds({ [field]: 'a'.repeat(max + 1) }));
    const pub = buildPublicProfile(user({ [field]: 'a'.repeat(900000) }), BADGES_CONFIG);
    assert.equal(pub[field].length, max);
  }
});

test('social handles bound every key and value as well as the count', () => {
  const handles = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`site-${i}`, 'x'.repeat(512)]));
  assert.doesNotThrow(() => validateProfileBounds({ socialHandles: handles }));
  for (const invalid of [
    { ...handles, extra: 'x' }, { ['k'.repeat(65)]: 'x' },
    { site: 'x'.repeat(513) }, { site: { url: 'x' } }, { '': 'x' },
  ]) assert.throws(() => validateProfileBounds({ socialHandles: invalid }));
  const pub = buildPublicProfile(user({ socialHandles: {
    ...handles, extra: 'x', ['k'.repeat(65)]: 'x', huge: 'x'.repeat(900000),
  } }), BADGES_CONFIG);
  assert.deepEqual(pub.socialHandles, handles);
  assert.ok(Buffer.byteLength(JSON.stringify(pub)) < 8000);
});

test('oversized photo paths are rejected and never projected', () => {
  const photoPath = `profile-photos/u1/${'a'.repeat(512)}`;
  assert.throws(() => validateProfileBounds({ photoPath }));
  assert.equal(buildPublicProfile(user({ uid: 'u1', photoPath }), BADGES_CONFIG).photoPath, null);
});

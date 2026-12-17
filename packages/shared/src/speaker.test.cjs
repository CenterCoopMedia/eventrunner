'use strict';

const test = require('node:test');
const { describe, it } = test;
const assert = require('node:assert/strict');
const { assertLinearTime } = require('../../../scripts/lib/linear-time.cjs');

const {
  ADMIN_SETTABLE_STATUSES,
  PUBLIC_SPEAKER_FIELDS,
  SELF_EDITABLE_SPEAKER_FIELDS,
  speakerDisplayName,
  isPubliclyVisibleSpeaker,
  buildPublicSpeaker,
  validateSpeaker,
} = require('./speaker.cjs');

const CANONICAL = Object.freeze({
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
  approvedAt: new Date('2026-01-01T00:00:00Z'),
  updatedBy: 'admin@example.org',
});

test('speakerDisplayName joins the two name halves and never throws', () => {
  assert.equal(speakerDisplayName(CANONICAL), 'Rae Okonkwo');
  assert.equal(speakerDisplayName({ firstName: ' Rae ' }), 'Rae');
  assert.equal(speakerDisplayName(null), '');
  assert.equal(speakerDisplayName({ firstName: 42 }), '');
});

test('the projection carries only public-safe fields', () => {
  const projected = buildPublicSpeaker(CANONICAL);
  assert.deepEqual(Object.keys(projected).sort(), [...PUBLIC_SPEAKER_FIELDS].sort());
  for (const secret of ['email', 'uid', 'inviteToken', 'status', 'approvedAt', 'updatedBy']) {
    assert.equal(secret in projected, false, `${secret} must never reach speakers_public`);
  }
  assert.equal(projected.displayName, 'Rae Okonkwo');
});

test('the projection is total over a malformed stored document', () => {
  const projected = buildPublicSpeaker({
    firstName: { nope: true },
    bio: ['array'],
    headshotPath: 7,
    socialHandles: { good: 'x', bad: { nested: true } },
  });
  assert.equal(projected.firstName, '');
  assert.equal(projected.bio, '');
  assert.equal(projected.headshotPath, null);
  assert.deepEqual(projected.socialHandles, { good: 'x' });
  assert.deepEqual(buildPublicSpeaker(null).socialHandles, {});
});

test('a missing slug is derived rather than published empty', () => {
  assert.equal(buildPublicSpeaker({ firstName: 'Sam', lastName: 'Example' }).slug, 'sam-example');
});

test('only approved speakers are publicly visible', () => {
  for (const status of ['draft', 'invited', 'accepted', 'removed', '', undefined]) {
    assert.equal(isPubliclyVisibleSpeaker({ status }), false, `${status} must not publish`);
  }
  assert.equal(isPubliclyVisibleSpeaker({ status: 'approved' }), true);
});

test('create requires both name halves and derives the slug', () => {
  const missing = validateSpeaker({ bio: 'x' });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.errors, ['firstName: required', 'lastName: required']);

  const created = validateSpeaker({ firstName: ' Rae ', lastName: 'Okonkwo' });
  assert.equal(created.ok, true);
  assert.equal(created.fields.slug, 'rae-okonkwo');
  assert.equal(created.fields.firstName, 'Rae');
});

test('a partial update checks only the keys present', () => {
  const updated = validateSpeaker({ bio: 'New bio.' }, { partial: true });
  assert.equal(updated.ok, true);
  assert.deepEqual(updated.fields, { bio: 'New bio.' });
  assert.equal('slug' in updated.fields, false);
});

test('server-owned fields are rejected by name', () => {
  const verdict = validateSpeaker(
    { firstName: 'Rae', lastName: 'Okonkwo', uid: 'u1', inviteToken: 't', approvedAt: 1 },
  );
  assert.equal(verdict.ok, false);
  assert.equal(verdict.errors.length, 3);
  assert.match(verdict.errors[0], /^uid: read-only/);
  assert.match(verdict.errors[0], /invite\/acceptance transaction and deleteSpeaker/);
  assert.match(verdict.errors[1], /^inviteToken: read-only/);
  assert.match(verdict.errors[2], /^approvedAt: read-only/);
});

test('unknown fields are rejected by name', () => {
  const verdict = validateSpeaker({ firstName: 'A', lastName: 'B', sessionInfo: {} });
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.errors, ['sessionInfo: unknown speaker field']);
});

test('a long hostile email is refused in linear time', async () => {
  // The previous address pattern backtracked over every dot in the domain
  // and took over 30 s at the larger size.
  await assertLinearTime('hostile speaker email', (n) => `!@!.${'!.'.repeat(n)}@`, (email) => {
    const verdict = validateSpeaker({ email }, { partial: true });
    assert.equal(verdict.ok, false);
    assert.match(verdict.errors[0], /^email: /);
  }, 10000);
});

test('invited and accepted are not admin-settable statuses', () => {
  assert.deepEqual([...ADMIN_SETTABLE_STATUSES], ['draft', 'approved', 'removed']);
  for (const status of ['invited', 'accepted', 'nonsense']) {
    const verdict = validateSpeaker({ status }, { partial: true });
    assert.equal(verdict.ok, false);
    assert.match(verdict.errors[0], /^status: must be one of draft, approved, removed$/);
  }
});

test('field shapes are validated with messages that name the field', () => {
  const cases = [
    [{ slug: 'Not A Slug' }, /^slug: /],
    [{ email: 'nope' }, /^email: /],
    [{ bio: 42 }, /^bio: /],
    [{ organization: 'x'.repeat(300) }, /^organization: /],
    [{ headshotPath: 3 }, /^headshotPath: /],
    [{ socialHandles: [] }, /^socialHandles: /],
    [{ socialHandles: { a: 1 } }, /^socialHandles: /],
    [{ firstName: '   ' }, /^firstName: /],
  ];
  for (const [payload, pattern] of cases) {
    const verdict = validateSpeaker(payload, { partial: true });
    assert.equal(verdict.ok, false, `${JSON.stringify(payload)} should fail`);
    assert.match(verdict.errors[0], pattern);
  }
});

test('socialHandles caps each label and handle length, not just the entry count', () => {
  const { internals } = require('./speaker.cjs');
  const tooLongLabel = validateSpeaker(
    { socialHandles: { ['x'.repeat(internals.MAX_SOCIAL_LABEL_LENGTH + 1)]: 'ok' } },
    { partial: true },
  );
  assert.equal(tooLongLabel.ok, false);
  assert.match(tooLongLabel.errors[0], /^socialHandles: every label must be at most \d+ characters$/);

  const tooLongHandle = validateSpeaker(
    { socialHandles: { web: 'x'.repeat(internals.MAX_SOCIAL_HANDLE_LENGTH + 1) } },
    { partial: true },
  );
  assert.equal(tooLongHandle.ok, false);
  assert.match(tooLongHandle.errors[0], /^socialHandles: every handle must be at most \d+ characters$/);

  const atCap = validateSpeaker(
    {
      socialHandles: {
        [`x`.repeat(internals.MAX_SOCIAL_LABEL_LENGTH)]: 'y'.repeat(internals.MAX_SOCIAL_HANDLE_LENGTH),
      },
    },
    { partial: true },
  );
  assert.equal(atCap.ok, true);
});

test('pendingEdits and its stamps are server-owned, rejected by name (issue #22 review P1-1)', () => {
  for (const key of ['pendingEdits', 'pendingEditsAt', 'pendingEditsBy']) {
    const verdict = validateSpeaker({ firstName: 'A', lastName: 'B', [key]: {} }, { partial: true });
    assert.equal(verdict.ok, false);
    assert.match(verdict.errors[0], new RegExp(`^${key}: read-only`));
  }
});

test('an explicitly cleared slug is re-derived from the names in the same payload', () => {
  const verdict = validateSpeaker({ firstName: 'Sam', lastName: 'Example', slug: '' });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.fields.slug, 'sam-example');
});

test('null clears the optional scalars rather than storing a string', () => {
  const verdict = validateSpeaker({ email: null, headshotPath: null }, { partial: true });
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.fields, { email: null, headshotPath: null });
});

test('a non-object payload is refused', () => {
  assert.deepEqual(validateSpeaker(null).errors, ['speaker: must be an object']);
  assert.deepEqual(validateSpeaker([]).errors, ['speaker: must be an object']);
});

// --- fieldsAllowed (self-service narrowing, issue #22) ----------------------

test('fieldsAllowed accepts a field on the allowed list', () => {
  const verdict = validateSpeaker(
    { bio: 'New bio.' },
    { partial: true, fieldsAllowed: SELF_EDITABLE_SPEAKER_FIELDS },
  );
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.fields, { bio: 'New bio.' });
});

test('fieldsAllowed rejects an otherwise-editable field with "not editable here"', () => {
  for (const payload of [{ slug: 'x' }, { email: 'a@example.org' }, { status: 'approved' }]) {
    const verdict = validateSpeaker(payload, { partial: true, fieldsAllowed: SELF_EDITABLE_SPEAKER_FIELDS });
    assert.equal(verdict.ok, false);
    assert.match(verdict.errors[0], /not editable here/);
  }
});

test('fieldsAllowed still rejects a genuinely unknown field, and server-owned fields the same as always', () => {
  const unknown = validateSpeaker({ sessionInfo: {} }, { partial: true, fieldsAllowed: SELF_EDITABLE_SPEAKER_FIELDS });
  assert.match(unknown.errors[0], /unknown speaker field/);

  const serverOwned = validateSpeaker({ approvedAt: 1 }, { partial: true, fieldsAllowed: SELF_EDITABLE_SPEAKER_FIELDS });
  assert.match(serverOwned.errors[0], /read-only — server-owned/);
});

test('pronouns are a short public field a speaker may set', () => {
  const ok = validateSpeaker({ pronouns: 'they/them' }, { partial: true, fieldsAllowed: SELF_EDITABLE_SPEAKER_FIELDS });
  assert.deepEqual(ok, { ok: true, fields: { pronouns: 'they/them' } });
  const long = validateSpeaker({ pronouns: 'x'.repeat(81) }, { partial: true, fieldsAllowed: SELF_EDITABLE_SPEAKER_FIELDS });
  assert.equal(long.ok, false);
  assert.match(long.errors[0], /^pronouns: must be at most 80/);
  assert.equal(buildPublicSpeaker({ firstName: 'A', lastName: 'B', pronouns: ' she/her ' }).pronouns, 'she/her');
  assert.equal(buildPublicSpeaker({ firstName: 'A', lastName: 'B' }).pronouns, '');
});

describe('speaker status moves', () => {
  const { SPEAKER_STATUSES, SPEAKER_TRANSITIONS, canMoveSpeaker } = require('./speaker.cjs');

  it('names every status, and only statuses', () => {
    assert.deepEqual(Object.keys(SPEAKER_TRANSITIONS).sort(), [...SPEAKER_STATUSES].sort());
    for (const targets of Object.values(SPEAKER_TRANSITIONS)) {
      for (const to of targets) assert.ok(SPEAKER_STATUSES.includes(to), to);
    }
  });

  it('publishes a draft, and restores a removed speaker only to draft or a relinked accepted', () => {
    assert.equal(canMoveSpeaker('draft', 'approved'), true);
    assert.equal(canMoveSpeaker('removed', 'approved'), false);
    assert.equal(canMoveSpeaker('removed', 'draft'), true);
    // Only the server's relink of a kept account stores accepted (#1815).
    assert.equal(canMoveSpeaker('removed', 'accepted'), true);
    assert.equal(canMoveSpeaker('accepted', 'draft'), false);
    assert.equal(canMoveSpeaker('approved', 'accepted'), true);
  });

  it('an account owns its speaker record only while the speaker is not removed', () => {
    const { accountOwnsSpeaker } = require('./speaker.cjs');
    assert.equal(accountOwnsSpeaker({ uid: 'u1', status: 'accepted' }, 'u1'), true);
    assert.equal(accountOwnsSpeaker({ uid: 'u1', status: 'removed' }, 'u1'), false);
    assert.equal(accountOwnsSpeaker({ uid: 'u1', status: 'approved' }, 'u2'), false);
    assert.equal(accountOwnsSpeaker({ uid: null, status: 'draft' }, ''), false);
    assert.equal(accountOwnsSpeaker(null, 'u1'), false);
  });

  it('always lets a speaker keep its status, and refuses unknown values', () => {
    for (const status of SPEAKER_STATUSES) assert.equal(canMoveSpeaker(status, status), true);
    assert.equal(canMoveSpeaker('other', 'draft'), false);
    assert.equal(canMoveSpeaker('draft', 'other'), false);
  });
});

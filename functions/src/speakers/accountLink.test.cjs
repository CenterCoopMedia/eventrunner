'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { linkSpeakerForAccount, linkSpeakerAtSignIn, addressesToLink } = require('./accountLink.cjs');
const { createOnSpeakerWritten } = require('./projection.cjs');
const { makeSpeakersDb } = require('./speakersFake.cjs');

const NOW = new Date('2026-12-21T12:00:00Z');
const EMAIL = 'rae@example.org';
const rae = (overrides = {}) => ({ firstName: 'Rae', lastName: 'Okonkwo', slug: 'rae', email: EMAIL, status: 'approved', uid: null, ...overrides });
const user = (overrides = {}) => ({ uid: 'u1', email: EMAIL, registrationStatus: 'pending', speakerId: null, ...overrides });

function world(overrides = {}) {
  return makeSpeakersDb({
    'config/event': { name: 'Example Summit' },
    'speakers/rae': rae(),
    'users/u1': user(),
    ...overrides,
  });
}
const link = (db, email = EMAIL) => linkSpeakerForAccount({ db, uid: 'u1', email, now: () => NOW });

for (const status of ['accepted', 'approved']) {
  test(`an ${status} speaker joins the account with its address, and a repeat writes nothing`, async () => {
    const db = world({ 'speakers/rae': rae({ status }) });
    assert.deepEqual(await link(db, ' RAE@Example.org '), { speakerId: 'rae' });
    assert.equal(db.read('speakers', 'rae').uid, 'u1');
    assert.equal(db.read('speakers', 'rae').status, status);
    assert.equal(db.read('users', 'u1').speakerId, 'rae');
    const writes = db.writes.length;
    assert.deepEqual(await link(db), { speakerId: 'rae' });
    assert.equal(db.writes.length, writes);
  });
}

test('two sign-ins at once link the record once', async () => {
  const db = world();
  assert.deepEqual(await Promise.all([link(db), link(db)]), [{ speakerId: 'rae' }, { speakerId: 'rae' }]);
  assert.equal(db.read('speakers', 'rae').uid, 'u1');
  assert.equal(db.read('users', 'u1').speakerId, 'rae');
});

const REFUSALS = [
  ['a draft', 'not-approved', { 'speakers/rae': rae({ status: 'draft' }) }],
  ['an invited speaker', 'not-approved', { 'speakers/rae': rae({ status: 'invited' }) }],
  ['a removed speaker', 'no-speaker', { 'speakers/rae': rae({ status: 'removed' }) }],
  ['a revoked account', 'revoked', { 'users/u1': user({ registrationStatus: 'revoked' }) }],
  ['two current records at one address', 'ambiguous', { 'speakers/two': rae({ status: 'draft' }) }],
  ['a record another account holds', 'linked-to-other', { 'speakers/rae': rae({ uid: 'u2' }) }],
  ['an account that holds another speaker', 'link-occupied', { 'users/u1': user({ speakerId: 'sam' }) }],
  ['an account with no record yet', 'account-missing', { 'users/u1': undefined }],
  ['a read-only demo', 'read-only-demo', { 'config/event': { historicalDemo: true } }],
];
for (const [name, reason, seed] of REFUSALS) {
  test(`${name} is not linked`, async () => {
    const merged = { 'config/event': { name: 'Example Summit' }, 'speakers/rae': rae(), 'users/u1': user(), ...seed };
    const db = makeSpeakersDb(Object.fromEntries(Object.entries(merged).filter(([, data]) => data)));
    assert.deepEqual(await link(db), { speakerId: null, reason });
    assert.deepEqual(db.writes, []);
  });
}

test('a removed duplicate does not make the address ambiguous', async () => {
  const db = world({ 'speakers/old': rae({ status: 'removed', uid: 'u1' }), 'users/u1': user({ removedSpeakerId: 'old' }) });
  assert.deepEqual(await link(db), { speakerId: 'rae' });
});

test('a first sign-in seeds the account record only when a speaker waits for it', async () => {
  const decoded = { uid: 'new', email: EMAIL, name: 'Rae' };
  const db = world({ 'speakers/rae': rae() });
  assert.deepEqual(await linkSpeakerAtSignIn({ db, decoded, now: () => NOW }), { speakerId: 'rae' });
  assert.equal(db.read('users', 'new').speakerId, 'rae');

  const none = world({ 'speakers/rae': rae({ status: 'draft' }) });
  assert.equal((await linkSpeakerAtSignIn({ db: none, decoded, now: () => NOW })).speakerId, null);
  assert.equal(none.read('users', 'new'), undefined);
});

test('only a write that can change a link looks an address up', () => {
  assert.deepEqual(addressesToLink(rae({ status: 'draft' }), rae()), [EMAIL]);
  assert.deepEqual(addressesToLink(null, rae()), [EMAIL]);
  assert.deepEqual(addressesToLink(rae(), rae({ bio: 'New.' })), []);
  assert.deepEqual(addressesToLink(rae(), rae({ uid: 'u1' })), []);
  assert.deepEqual(addressesToLink(rae({ status: 'draft' }), rae({ status: 'invited' })), []);
  assert.deepEqual(addressesToLink(rae(), rae({ email: 'new@example.org' })), ['new@example.org', EMAIL]);
  assert.deepEqual(addressesToLink(rae(), null), [EMAIL]);
});

test('staff approval links a verified, enabled account and no other', async () => {
  const run = async (account) => {
    const db = world();
    const auth = { async getUserByEmail() {
      if (account) return { uid: 'u1', email: EMAIL, emailVerified: true, ...account };
      throw Object.assign(new Error('none'), { code: 'auth/user-not-found' });
    } };
    const result = await createOnSpeakerWritten({ db, auth, now: () => NOW })({ speakerId: 'rae', before: rae({ status: 'draft' }), after: rae() });
    assert.equal(result.action, 'written');
    return db.read('speakers', 'rae').uid;
  };
  assert.equal(await run({}), 'u1');
  assert.equal(await run({ emailVerified: false }), null);
  assert.equal(await run({ disabled: true }), null);
  assert.equal(await run(null), null);
});

test('removing a duplicate links the record left at the address', async () => {
  const db = world({ 'speakers/two': rae({ status: 'removed' }) });
  const auth = { getUserByEmail: async () => ({ uid: 'u1', email: EMAIL, emailVerified: true }) };
  await createOnSpeakerWritten({ db, auth, now: () => NOW })({ speakerId: 'two', before: rae({ status: 'draft' }), after: rae({ status: 'removed' }) });
  assert.equal(db.read('speakers', 'rae').uid, 'u1');
});

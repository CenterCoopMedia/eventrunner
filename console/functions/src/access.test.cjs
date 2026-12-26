'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { makeFakeDb } = require('./fakes.cjs');
const {
  ROLES, hostingLevel, isOperator, normalizeEmail, readMember, requireMemberOrOperator, requireOwner, toIso, validOrgId,
} = require('./access.cjs');

const seed = {
  'console_config/operators': { emails: ['ops@ccm.example', ' Mixed@CCM.example '] },
  'organizations/o1': { name: 'Org one' },
  'organizations/o1/members/owner1': { uid: 'owner1', email: 'owner@example.org', role: 'owner' },
  'organizations/o1/members/ed1': { uid: 'ed1', email: 'ed@example.org', role: 'editor' },
};

test('roles are owner and editor only', () => {
  assert.deepEqual(ROLES, ['owner', 'editor']);
});

test('normalizeEmail trims, lowercases and refuses a malformed address', () => {
  assert.equal(normalizeEmail('  Ana@Example.ORG '), 'ana@example.org');
  for (const bad of ['', 'ana', 'ana@', '@x.org', 'a b@x.org', 42, null, `${'a'.repeat(250)}@x.org`]) {
    assert.equal(normalizeEmail(bad), null, String(bad));
  }
});

test('validOrgId accepts a document id and refuses a path', () => {
  assert.equal(validOrgId('o1'), true);
  for (const bad of ['', 'a/b', '..', '.', 7, null, 'x'.repeat(200)]) assert.equal(validOrgId(bad), false, String(bad));
});

test('isOperator reads the allowlist live and compares lowercase', async () => {
  const db = makeFakeDb(seed);
  assert.equal(await isOperator(db, 'ops@ccm.example'), true);
  assert.equal(await isOperator(db, 'mixed@ccm.example'), true);
  assert.equal(await isOperator(db, 'owner@example.org'), false);
  assert.equal(await isOperator(makeFakeDb(), 'ops@ccm.example'), false);
  assert.equal(await isOperator(makeFakeDb({ 'console_config/operators': { emails: 'ops@ccm.example' } }), 'ops@ccm.example'), false);
});

test('a view-only person is not an operator, and an address in both lists is one', async () => {
  const level = (lists, email = 'vi@ccm.example') => hostingLevel(makeFakeDb({ 'console_config/operators': lists }), email);
  assert.equal(await level({ emails: [], viewers: [' Vi@CCM.example '] }), 'viewer');
  assert.equal(await level({ emails: ['vi@ccm.example'], viewers: ['vi@ccm.example'] }), 'operator');
  assert.equal(await isOperator(makeFakeDb({ 'console_config/operators': { emails: [], viewers: ['vi@ccm.example'] } }), 'vi@ccm.example'), false);
  // A missing or malformed list of viewers admits nobody and takes nothing from an operator.
  for (const viewers of [undefined, null, 'vi@ccm.example', { 0: 'vi@ccm.example' }, [null, 7]]) {
    assert.equal(await level({ emails: ['ops@ccm.example'], viewers }), null);
    assert.equal(await level({ emails: ['ops@ccm.example'], viewers }, 'ops@ccm.example'), 'operator');
  }
});

test('readMember returns the member record or null', async () => {
  const db = makeFakeDb(seed);
  assert.equal((await readMember(db, 'o1', 'ed1')).role, 'editor');
  assert.equal(await readMember(db, 'o1', 'nobody'), null);
});

test('requireOwner admits an owner and refuses an editor, a stranger and an operator', async () => {
  const db = makeFakeDb(seed);
  assert.equal((await requireOwner(db, 'o1', { uid: 'owner1', email: 'owner@example.org' })).role, 'owner');
  for (const user of [
    { uid: 'ed1', email: 'ed@example.org' },
    { uid: 'x', email: 'x@example.org' },
    { uid: 'op', email: 'ops@ccm.example' },
  ]) {
    await assert.rejects(requireOwner(db, 'o1', user), (err) => err.status === 403 || err.status === 404);
  }
});

test('requireOwner answers 404 for an organization that does not exist', async () => {
  await assert.rejects(requireOwner(makeFakeDb(seed), 'missing', { uid: 'owner1' }), { status: 404 });
  await assert.rejects(requireOwner(makeFakeDb(seed), 'a/b', { uid: 'owner1' }), { status: 400 });
});

test('requireMemberOrOperator admits members and operators, and hides the org from others', async () => {
  const db = makeFakeDb(seed);
  assert.deepEqual(
    await requireMemberOrOperator(db, 'o1', { uid: 'ed1', email: 'ed@example.org' }),
    { role: 'editor', operator: false, viewOnly: false },
  );
  assert.deepEqual(
    await requireMemberOrOperator(db, 'o1', { uid: 'op', email: 'ops@ccm.example' }),
    { role: null, operator: true, viewOnly: false },
  );
  const viewers = makeFakeDb({ ...seed, 'console_config/operators': { viewers: ['vi@ccm.example', 'ed@example.org'] } });
  assert.deepEqual(
    await requireMemberOrOperator(viewers, 'o1', { uid: 'vi', email: 'vi@ccm.example' }),
    { role: null, operator: false, viewOnly: true },
  );
  // A member keeps what the role allows.
  assert.deepEqual(
    await requireMemberOrOperator(viewers, 'o1', { uid: 'ed1', email: 'ed@example.org' }),
    { role: 'editor', operator: false, viewOnly: false },
  );
  await assert.rejects(requireMemberOrOperator(db, 'o1', { uid: 'x', email: 'x@example.org' }), { status: 404 });
});

test('toIso reads a Date, a Firestore Timestamp and a missing value', () => {
  const at = new Date('2026-11-04T12:00:00Z');
  assert.equal(toIso(at), '2026-11-04T12:00:00.000Z');
  assert.equal(toIso({ toDate: () => at }), '2026-11-04T12:00:00.000Z');
  assert.equal(toIso(undefined), null);
});

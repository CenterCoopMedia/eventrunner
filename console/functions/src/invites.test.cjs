'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash } = require('node:crypto');
const { makeFakeDb } = require('./fakes.cjs');
const { acceptInvite, getInvite, inviteMember, withdrawInvite } = require('./invites.cjs');
const { getTeam } = require('./organizations.cjs');

const NOW = Date.parse('2026-11-04T15:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ana = { uid: 'ana', email: 'ana@example.org' };
const ben = { uid: 'ben', email: 'ben@example.org' };
const sam = { uid: 'sam', email: 'sam@example.org' };
const PUBLIC_URL = 'https://console.eventrunner.org';
const sha = (t) => createHash('sha256').update(t).digest('hex');

function fakeMailer({ fail = false } = {}) {
  return {
    sent: [],
    async sendInvite(message) {
      if (fail) throw new Error('provider down');
      this.sent.push(message);
    },
  };
}

function seeded(extra = {}) {
  return makeFakeDb({
    'console_config/operators': { emails: ['ops@ccm.example'] },
    'organizations/o1': { name: 'Org one' },
    'organizations/o1/members/ana': { uid: 'ana', email: 'ana@example.org', role: 'owner' },
    'organizations/o1/members/ben': { uid: 'ben', email: 'ben@example.org', role: 'editor' },
    ...extra,
  });
}

function deps(db, mailer = fakeMailer(), now = () => NOW) {
  return { db, mailer, now, publicUrl: PUBLIC_URL };
}

/** Pull the id and token out of the link in the sent email. */
function linkParts(mailer) {
  const match = mailer.sent.at(-1).link.match(/\/invite\/([^#]+)#token=(.+)$/);
  return { inviteId: match[1], token: match[2] };
}

test('an Owner invites a teammate: the invite stores a hash of the token, and the email has the link', async () => {
  const db = seeded();
  const mailer = fakeMailer();
  const result = await inviteMember(deps(db, mailer), { body: { orgId: 'o1', email: ' Sam@Example.org ', role: 'owner' }, user: ana });
  assert.equal(result.status, 201);
  const { inviteId, token } = linkParts(mailer);
  assert.equal(result.body.invite.id, inviteId);
  assert.equal(result.body.invite.email, 'sam@example.org');
  assert.ok(token.length >= 40);
  const stored = db.read(`invites/${inviteId}`);
  assert.deepEqual(stored, {
    orgId: 'o1',
    email: 'sam@example.org',
    role: 'owner',
    tokenHash: sha(token),
    status: 'pending',
    invitedBy: 'ana',
    invitedByEmail: 'ana@example.org',
    createdAt: new Date(NOW),
    expiresAt: new Date(NOW + 7 * DAY),
    sentAt: new Date(NOW),
  });
  assert.ok(!JSON.stringify(stored).includes(token), 'the token itself is never stored');
  assert.ok(!JSON.stringify(result.body).includes(token), 'the token is never in the response');
  assert.deepEqual(mailer.sent[0], {
    to: 'sam@example.org',
    organizationName: 'Org one',
    inviterEmail: 'ana@example.org',
    role: 'owner',
    link: `${PUBLIC_URL}/invite/${inviteId}#token=${token}`,
    expiresInDays: 7,
  });
});

test('inviteMember checks the email, the role and that the person is not on the team yet', async () => {
  const db = seeded();
  await assert.rejects(inviteMember(deps(db), { body: { orgId: 'o1', email: 'nope', role: 'editor' }, user: ana }), { status: 400 });
  await assert.rejects(inviteMember(deps(db), { body: { orgId: 'o1', email: 'x@example.org', role: 'boss' }, user: ana }), { status: 400 });
  await assert.rejects(
    inviteMember(deps(db), { body: { orgId: 'o1', email: 'BEN@example.org', role: 'owner' }, user: ana }),
    { status: 409, code: 'already-member' },
  );
});

test('only an Owner invites', async () => {
  const db = seeded();
  const mailer = fakeMailer();
  await assert.rejects(inviteMember(deps(db, mailer), { body: { orgId: 'o1', email: 'x@example.org', role: 'editor' }, user: ben }), { status: 403 });
  await assert.rejects(
    inviteMember(deps(db, mailer), { body: { orgId: 'o1', email: 'x@example.org', role: 'editor' }, user: { uid: 'ops', email: 'ops@ccm.example' } }),
    { status: 404 },
  );
  assert.equal(mailer.sent.length, 0);
});

test('a new invite to the same address replaces the open one', async () => {
  const db = seeded();
  const mailer = fakeMailer();
  await inviteMember(deps(db, mailer), { body: { orgId: 'o1', email: 'sam@example.org', role: 'editor' }, user: ana });
  const first = linkParts(mailer);
  await inviteMember(deps(db, mailer), { body: { orgId: 'o1', email: 'sam@example.org', role: 'owner' }, user: ana });
  const second = linkParts(mailer);
  assert.equal(db.read(`invites/${first.inviteId}`).status, 'replaced');
  assert.equal(db.read(`invites/${second.inviteId}`).status, 'pending');
  await assert.rejects(acceptInvite(deps(db), { body: first, user: sam }), { status: 410, code: 'invite-replaced' });
});

test('a failed send removes the new invite and keeps the open one', async () => {
  const db = seeded();
  const mailer = fakeMailer();
  await inviteMember(deps(db, mailer), { body: { orgId: 'o1', email: 'sam@example.org', role: 'editor' }, user: ana });
  const first = linkParts(mailer);
  await assert.rejects(
    inviteMember(deps(db, fakeMailer({ fail: true })), { body: { orgId: 'o1', email: 'sam@example.org', role: 'owner' }, user: ana }),
    { status: 502, code: 'mail-failed' },
  );
  assert.deepEqual(db.paths('invites/'), [`invites/${first.inviteId}`]);
  assert.equal(db.read(`invites/${first.inviteId}`).status, 'pending');
});

test('an organization can send 20 invites a day', async () => {
  const db = seeded();
  for (let i = 0; i < 20; i += 1) {
    await inviteMember(deps(db), { body: { orgId: 'o1', email: `p${i}@example.org`, role: 'editor' }, user: ana });
  }
  await assert.rejects(
    inviteMember(deps(db), { body: { orgId: 'o1', email: 'p21@example.org', role: 'editor' }, user: ana }),
    { status: 429, code: 'rate-limited' },
  );
  await inviteMember(deps(db, fakeMailer(), () => NOW + DAY), { body: { orgId: 'o1', email: 'p21@example.org', role: 'editor' }, user: ana });
});

test('the invitee accepts once and joins with the invited role', async () => {
  const db = seeded();
  const mailer = fakeMailer();
  await inviteMember(deps(db, mailer), { body: { orgId: 'o1', email: 'sam@example.org', role: 'owner' }, user: ana });
  const parts = linkParts(mailer);
  const result = await acceptInvite(deps(db, mailer, () => NOW + DAY), { body: parts, user: sam });
  assert.deepEqual(result.body, { organization: { id: 'o1', name: 'Org one' }, role: 'owner' });
  assert.deepEqual(db.read('organizations/o1/members/sam'), {
    uid: 'sam', email: 'sam@example.org', role: 'owner', joinedAt: new Date(NOW + DAY),
  });
  const invite = db.read(`invites/${parts.inviteId}`);
  assert.equal(invite.status, 'accepted');
  assert.equal(invite.acceptedBy, 'sam');
  await assert.rejects(acceptInvite(deps(db), { body: parts, user: sam }), { status: 410, code: 'invite-used' });
});

test('acceptInvite refuses a different signed-in email', async () => {
  const db = seeded();
  const mailer = fakeMailer();
  await inviteMember(deps(db, mailer), { body: { orgId: 'o1', email: 'sam@example.org', role: 'editor' }, user: ana });
  await assert.rejects(
    acceptInvite(deps(db), { body: linkParts(mailer), user: { uid: 'eve', email: 'eve@example.org' } }),
    { status: 403, code: 'wrong-email' },
  );
  assert.equal(db.read('organizations/o1/members/eve'), undefined);
});

test('acceptInvite refuses an expired invite', async () => {
  const db = seeded();
  const mailer = fakeMailer();
  await inviteMember(deps(db, mailer), { body: { orgId: 'o1', email: 'sam@example.org', role: 'editor' }, user: ana });
  await assert.rejects(
    acceptInvite(deps(db, mailer, () => NOW + 7 * DAY), { body: linkParts(mailer), user: sam }),
    { status: 410, code: 'invite-expired' },
  );
});

test('acceptInvite gives one answer for a wrong token and a missing invite', async () => {
  const db = seeded();
  const mailer = fakeMailer();
  await inviteMember(deps(db, mailer), { body: { orgId: 'o1', email: 'sam@example.org', role: 'editor' }, user: ana });
  const { inviteId } = linkParts(mailer);
  for (const body of [
    { inviteId, token: 'x'.repeat(43) },
    { inviteId: 'missing', token: 'x'.repeat(43) },
    { inviteId, token: '' },
    { inviteId: 'a/b', token: 'x'.repeat(43) },
  ]) {
    await assert.rejects(acceptInvite(deps(db), { body, user: sam }), { status: 404, code: 'invite-invalid' });
  }
});

test('getInvite names the organization and role, and refuses every invite that acceptInvite would refuse', async () => {
  const db = seeded();
  const mailer = fakeMailer();
  await inviteMember(deps(db, mailer), { body: { orgId: 'o1', email: 'sam@example.org', role: 'owner' }, user: ana });
  const replaced = linkParts(mailer);
  await inviteMember(deps(db, mailer), { body: { orgId: 'o1', email: 'sam@example.org', role: 'editor' }, user: ana });
  const open = linkParts(mailer);
  assert.deepEqual((await getInvite(deps(db), { body: open, user: sam })).body, { organization: { name: 'Org one' }, role: 'editor', member: false });
  assert.equal(db.read(`invites/${open.inviteId}`).status, 'pending', 'reading the invite does not use it');

  const refusals = [
    [{ body: replaced, user: sam }, deps(db), { status: 410, code: 'invite-replaced' }],
    [{ body: open, user: { uid: 'eve', email: 'eve@example.org' } }, deps(db), { status: 403, code: 'wrong-email' }],
    [{ body: open, user: sam }, deps(db, mailer, () => NOW + 7 * DAY), { status: 410, code: 'invite-expired' }],
    [{ body: { ...open, token: 'x'.repeat(43) }, user: sam }, deps(db), { status: 404, code: 'invite-invalid' }],
    [{ body: { inviteId: 'missing', token: open.token }, user: sam }, deps(db), { status: 404, code: 'invite-invalid' }],
  ];
  for (const [request, using, refusal] of refusals) {
    await assert.rejects(getInvite(using, request), refusal);
    await assert.rejects(acceptInvite(using, request), refusal);
  }
  await acceptInvite(deps(db), { body: open, user: sam });
  await assert.rejects(getInvite(deps(db), { body: open, user: sam }), { status: 410, code: 'invite-used' });
});

test('getInvite and acceptInvite keep the role of someone who is already a member', async () => {
  const db = seeded({
    'invites/i9': {
      orgId: 'o1', email: 'ben@example.org', role: 'owner', tokenHash: sha('t'.repeat(43)), status: 'pending',
      expiresAt: new Date(NOW + DAY), invitedBy: 'ana', invitedByEmail: 'ana@example.org', createdAt: new Date(NOW),
    },
  });
  const preview = await getInvite(deps(db), { body: { inviteId: 'i9', token: 't'.repeat(43) }, user: ben });
  assert.deepEqual(preview.body, { organization: { name: 'Org one' }, role: 'editor', member: true }, 'the page never promises Owner');
  const result = await acceptInvite(deps(db), { body: { inviteId: 'i9', token: 't'.repeat(43) }, user: ben });
  assert.equal(result.body.role, 'editor');
  assert.equal(db.read('organizations/o1/members/ben').role, 'editor');
  assert.equal(db.read('invites/i9').status, 'accepted');
});

test('with no console address set, no invite is made and no email with a broken link is sent', async () => {
  const db = seeded();
  const mailer = fakeMailer();
  await assert.rejects(
    inviteMember({ ...deps(db, mailer), publicUrl: '' }, { body: { orgId: 'o1', email: 'sam@example.org', role: 'editor' }, user: ana }),
    (err) => err.status === 502 && err.code === 'mail-failed',
  );
  assert.equal(mailer.sent.length, 0);
  assert.equal((await db.collection('invites').get()).size, 0);
});

// #1790: each repeat minted a new token, sent another email and killed the
// link already sent.
test('a repeat, a second tab or a second Owner gets the open invite: one token, one email, and the first link works', async () => {
  const db = seeded();
  const releases = [];
  const sent = [];
  const slowMailer = { async sendInvite(message) { await new Promise((resolve) => { releases.push(resolve); }); sent.push(message); } };
  const body = { orgId: 'o1', email: 'sam@example.org', role: 'editor' };
  const first = inviteMember({ ...deps(db), mailer: slowMailer }, { body, user: ana });
  while (releases.length < 1) await new Promise((resolve) => setImmediate(resolve));
  // The first email is still being sent.
  // A repeat while it is sending is told so, never that the email went out:
  // the client retries it with the same key.
  await assert.rejects(inviteMember({ ...deps(db), mailer: slowMailer }, { body, user: ana }), { status: 409, code: 'request-in-progress' });
  releases[0]();
  const made = await first;
  const during = await inviteMember({ ...deps(db), mailer: slowMailer }, { body, user: ana });
  const after = await inviteMember({ ...deps(db), mailer: slowMailer }, { body: { ...body, email: 'SAM@example.org' }, user: ana });
  assert.equal(made.status, 201);
  for (const repeat of [during, after]) {
    assert.equal(repeat.status, 200);
    assert.equal(repeat.body.alreadyOpen, true);
    assert.equal(repeat.body.invite.id, made.body.invite.id);
  }
  assert.equal(sent.length, 1);
  const invites = (await db.collection('invites').get()).docs.map((doc) => doc.data());
  assert.deepEqual(invites.map((invite) => invite.status), ['pending']);
  const [, inviteId, token] = sent[0].link.match(/invite\/([^#]+)#token=(.+)$/);
  await assert.doesNotReject(acceptInvite(deps(db), { body: { inviteId, token }, user: sam }));
});

test('a repeat while the first invite email fails ends with one invite that was emailed', async () => {
  const db = seeded();
  const releases = [];
  const sent = [];
  let fail = true;
  const mailer = { async sendInvite(message) {
    await new Promise((resolve) => { releases.push(resolve); });
    if (fail) throw new Error('provider refused');
    sent.push(message);
  } };
  const body = { orgId: 'o1', email: 'sam@example.org', role: 'editor' };
  const first = inviteMember({ ...deps(db), mailer }, { body, user: ana });
  while (releases.length < 1) await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(inviteMember({ ...deps(db), mailer }, { body, user: ana }), { code: 'request-in-progress' });
  releases[0]();
  await assert.rejects(first, { code: 'mail-failed' });
  fail = false;
  const retry = inviteMember({ ...deps(db), mailer }, { body, user: ana });
  while (releases.length < 2) await new Promise((resolve) => setImmediate(resolve));
  releases[1]();
  const made = await retry;
  assert.equal(made.status, 201);
  assert.equal(sent.length, 1);
  const invites = (await db.collection('invites').get()).docs.map((doc) => doc.data());
  assert.equal(invites.length, 1);
  assert.ok(invites[0].sentAt instanceof Date);
});

test('a failed read before the invite email leaves no invite behind, and the next press sends it', async () => {
  const db = seeded();
  const realCollection = db.collection.bind(db);
  let orgReads = 0;
  // The owner check reads the organization first; the second read, for its
  // name in the email, fails once.
  db.collection = (name) => {
    const col = realCollection(name);
    if (name !== 'organizations') return col;
    return new Proxy(col, { get(target, prop) {
      const value = Reflect.get(target, prop);
      if (prop !== 'doc') return typeof value === 'function' ? value.bind(target) : value;
      return (id) => new Proxy(target.doc(id), { get(ref, key) {
        if (key === 'get') {
          return async () => {
            orgReads += 1;
            if (orgReads === 2) throw new Error('read failed');
            return ref.get();
          };
        }
        const field = Reflect.get(ref, key);
        return typeof field === 'function' ? field.bind(ref) : field;
      } });
    } });
  };
  const mailer = fakeMailer();
  const body = { orgId: 'o1', email: 'sam@example.org', role: 'editor' };
  await assert.rejects(inviteMember(deps(db, mailer), { body, user: ana }), { code: 'mail-failed' });
  assert.equal((await realCollection('invites').get()).docs.length, 0);
  const made = await inviteMember(deps(db, mailer), { body, user: ana });
  assert.equal(made.status, 201);
  assert.equal(mailer.sent.length, 1);
});

test('a new link for an open invite is a deliberate replace, and only the latest link works', async () => {
  const db = seeded();
  const mailer = fakeMailer();
  const body = { orgId: 'o1', email: 'sam@example.org', role: 'editor' };
  const made = await inviteMember(deps(db, mailer), { body, user: ana });
  const first = linkParts(mailer);
  const fresh = await inviteMember(deps(db, mailer), { body: { ...body, replaces: made.body.invite.id }, user: ana });
  assert.equal(fresh.status, 201);
  assert.equal(mailer.sent.length, 2);
  assert.equal(db.read(`invites/${first.inviteId}`).status, 'replaced');
  // A second press of the same "new link" (it names the invite already replaced) gets the newer one.
  const again = await inviteMember(deps(db, mailer), { body: { ...body, replaces: made.body.invite.id }, user: ana });
  assert.equal(again.body.alreadyOpen, true);
  assert.equal(again.body.invite.id, fresh.body.invite.id);
  assert.equal(mailer.sent.length, 2);
});

test('an Owner withdraws an open invite: its link stops working, and the address can be invited again', async () => {
  const db = seeded({ 'organizations/o1/members/cy': { uid: 'cy', email: 'cy@example.org', role: 'owner' } });
  const mailer = fakeMailer();
  const invite = { body: { orgId: 'o1', email: 'sam@example.org', role: 'editor' }, user: ana };
  await inviteMember(deps(db, mailer), invite);
  const first = linkParts(mailer);
  const before = db.read(`invites/${first.inviteId}`);
  // Any Owner of the organization may withdraw it, not only the one who sent it.
  const result = await withdrawInvite(deps(db, mailer, () => NOW + DAY), { body: { orgId: 'o1', inviteId: first.inviteId }, user: { uid: 'cy', email: 'cy@example.org' } });
  assert.deepEqual(result.body, { inviteId: first.inviteId, withdrawn: true });
  assert.deepEqual(db.read(`invites/${first.inviteId}`), { ...before, status: 'withdrawn', withdrawnBy: 'cy', withdrawnAt: new Date(NOW + DAY) });
  assert.deepEqual((await getTeam(deps(db), { body: { orgId: 'o1' }, user: ana })).body.invites, []);

  // A page that still lists it cannot send it again.
  await assert.rejects(inviteMember(deps(db, mailer), { ...invite, body: { ...invite.body, replaces: first.inviteId } }), { status: 409, code: 'invite-not-open' });
  assert.equal(mailer.sent.length, 1);

  const again = await inviteMember(deps(db, mailer), invite);
  assert.equal(again.status, 201);
  const second = linkParts(mailer);
  assert.notEqual(second.token, first.token);
  for (const action of [getInvite, acceptInvite]) {
    await assert.rejects(action(deps(db), { body: first, user: sam }), { status: 404, code: 'invite-invalid', message: /use the link in it/ });
  }
  assert.equal(db.read('organizations/o1/members/sam'), undefined);
  await acceptInvite(deps(db), { body: second, user: sam });
  assert.equal(db.read('organizations/o1/members/sam').role, 'editor');
});

test('withdrawInvite refuses anyone but an Owner of that organization, and an invite that is not open', async () => {
  const zed = { uid: 'zed', email: 'zed@example.org' };
  const stored = (status, orgId = 'o1') => ({ orgId, email: 'sam@example.org', role: 'editor', status, expiresAt: new Date(NOW + DAY) });
  const db = seeded({
    'organizations/o2': { name: 'Org two' },
    'organizations/o2/members/zed': { uid: 'zed', email: 'zed@example.org', role: 'owner' },
    'invites/open': stored('pending'),
    'invites/used': stored('accepted'),
    'invites/old': stored('replaced'),
    'invites/gone': stored('withdrawn'),
  });
  for (const [orgId, inviteId, user, refusal] of [
    ['o1', 'open', ben, { status: 403, code: 'forbidden' }],
    ['o1', 'open', { uid: 'ops', email: 'ops@ccm.example' }, { status: 404, code: 'not-found' }],
    ['o1', 'open', zed, { status: 404, code: 'not-found' }],
    ['o2', 'open', zed, { status: 404, code: 'not-found' }],
    ['o1', 'missing', ana, { status: 404, code: 'not-found' }],
    ['o1', 'a/b', ana, { status: 400, code: 'bad-request' }],
    ['o1', 'used', ana, { status: 410, code: 'invite-used' }],
    ['o1', 'old', ana, { status: 409, code: 'invite-not-open' }],
    ['o1', 'gone', ana, { status: 409, code: 'invite-not-open' }],
  ]) {
    await assert.rejects(withdrawInvite(deps(db), { body: { orgId, inviteId }, user }), refusal, `${user.uid} ${orgId} ${inviteId}`);
  }
  assert.deepEqual(db.writes, []);
});

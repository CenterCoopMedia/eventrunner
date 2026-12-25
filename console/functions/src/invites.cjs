'use strict';

/**
 * Team invites (ADR 0007).
 *
 * `invites/{inviteId}` {
 *   orgId, email (lowercase), role: 'owner'|'editor',
 *   tokenHash,            // sha256 hex of the random token, never the token
 *   status: 'pending'|'accepted'|'replaced'|'withdrawn',
 *   invitedBy, invitedByEmail, createdAt, expiresAt,
 *   acceptedBy?, acceptedAt?, withdrawnBy?, withdrawnAt?
 * }
 *
 * The token exists only in the email. The link puts it after `#`, so the
 * browser never sends it to a server log; the web app reads it and posts
 * it to acceptInvite.
 *
 * One open invite per address (#1790). A repeat, a second tab or a second
 * Owner inviting an address that has an open invite with the same role gets
 * that invite back: no new token and no second email, so the link already
 * sent keeps working. `invite_locks/{hash(org, email)}` names the open
 * invite and is read in the transaction that creates one. A new link is a
 * deliberate choice: `replaces` names the open invite it replaces, and only
 * the latest email then works.
 */

const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { ConsoleError } = require('./http.cjs');
const { ROLES, normalizeEmail, requireOwner, toMillis, validOrgId } = require('./access.cjs');
const { takeSlot } = require('./rateLimit.cjs');
const { markTeamChange } = require('./teamSync.cjs');

const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRES_IN_DAYS = 7;
const INVITES_PER_ORG_PER_DAY = 20;
const INVITES_PER_USER_PER_DAY = 30;
const TOKEN_MAX_LEN = 200;

const INVALID = 'This invite link is not valid. Ask an Owner to send a new invite.';

const notOpen = () => new ConsoleError(409, 'invite-not-open', 'This invite was already replaced or withdrawn. Reload the page to see the team.');

const hashToken = (token) => createHash('sha256').update(token, 'utf8').digest('hex');

function sameHash(a, b) {
  const left = Buffer.from(String(a), 'hex');
  const right = Buffer.from(String(b), 'hex');
  return left.length === 32 && right.length === 32 && timingSafeEqual(left, right);
}

async function inviteMember({ db, mailer, now = Date.now, publicUrl }, { body, user }) {
  const { orgId } = body;
  const inviter = await requireOwner(db, orgId, user);
  // Without the console address the link in the email would be broken.
  // A setup fault: refuse before an invite exists or a rate slot is spent.
  if (typeof publicUrl !== 'string' || !/^https?:\/\//.test(publicUrl)) {
    const failed = new ConsoleError(502, 'mail-failed', 'We could not send the invite email. Try again.');
    failed.cause = new Error('CONSOLE_PUBLIC_URL is not set');
    throw failed;
  }
  const email = normalizeEmail(body.email);
  if (!email) throw new ConsoleError(400, 'bad-request', 'Enter a valid email address.');
  if (!ROLES.includes(body.role)) throw new ConsoleError(400, 'bad-request', 'Choose Owner or Editor.');

  const orgRef = db.collection('organizations').doc(orgId);
  const members = await orgRef.collection('members').where('email', '==', email).get();
  if (!members.empty) throw new ConsoleError(409, 'already-member', 'That person is already on the team.');

  const replaces = typeof body.replaces === 'string' ? body.replaces : null;
  const lockRef = db.collection('invite_locks').doc(createHash('sha256').update(`${orgId}\n${email}`, 'utf8').digest('hex'));
  // A repeat spends no rate slot: the open invite answers it.
  const reusable = async (read) => {
    // A page that still lists an invite another Owner withdrew must not send it again.
    const replaced = validOrgId(replaces) ? (await read(db.collection('invites').doc(replaces))).data() : null;
    if (replaced?.orgId === orgId && replaced.status === 'withdrawn') throw notOpen();
    const lock = await read(lockRef);
    const openId = lock.exists ? lock.data().inviteId : null;
    if (!openId) return null;
    const snap = await read(db.collection('invites').doc(openId));
    const open = snap.exists ? snap.data() : null;
    if (!open || open.status !== 'pending' || toMillis(open.expiresAt) <= now()) return null;
    if (open.role !== body.role || replaces === openId) return null;
    return { id: openId, ...open };
  };
  const earlier = await reusable((ref) => ref.get());
  if (earlier) return alreadyOpen(earlier);

  const message = 'This organization has sent too many invites today. Try again tomorrow.';
  await takeSlot(db, { key: `invite-org-${orgId}`, max: INVITES_PER_ORG_PER_DAY, windowMs: DAY_MS, now, message });
  await takeSlot(db, { key: `invite-user-${user.uid}`, max: INVITES_PER_USER_PER_DAY, windowMs: DAY_MS, now, message });

  const token = randomBytes(32).toString('base64url');
  const at = now();
  const inviteRef = db.collection('invites').doc();
  const invite = {
    orgId,
    email,
    role: body.role,
    tokenHash: hashToken(token),
    status: 'pending',
    invitedBy: user.uid,
    invitedByEmail: inviter.email || user.email,
    createdAt: new Date(at),
    expiresAt: new Date(at + EXPIRES_IN_DAYS * DAY_MS),
    // Stamped once the email is accepted. Until then a repeat is told the
    // first is still sending, so it never reports an email that may fail.
    sentAt: null,
  };
  // A concurrent invite to the same address that won the lock answers this one.
  const raced = await db.runTransaction(async (tx) => {
    const winner = await reusable((ref) => tx.get(ref));
    if (winner) return winner;
    tx.create(inviteRef, invite);
    tx.set(lockRef, { orgId, inviteId: inviteRef.id });
    return null;
  });
  if (raced) return alreadyOpen(raced);

  try {
    // Inside the cleanup: a failure here leaves no unsent invite behind.
    const organizationName = (await orgRef.get()).data().name;
    await mailer.sendInvite({
      to: email,
      organizationName,
      inviterEmail: invite.invitedByEmail,
      role: body.role,
      link: `${publicUrl}/invite/${inviteRef.id}#token=${token}`,
      expiresInDays: EXPIRES_IN_DAYS,
    });
  } catch (err) {
    await inviteRef.delete();
    const failed = new ConsoleError(502, 'mail-failed', 'We could not send the invite email. Try again.');
    failed.cause = err;
    throw failed;
  }

  // The email went out, so this invite counts, and it replaces only older
  // ones. Two sends to one address that overlap then leave the newer link
  // working, whichever email finishes first. One transaction, so an older
  // invite that someone accepts or withdraws meanwhile keeps that status.
  // Created in the same millisecond counts as older, as before this rule.
  const mine = toMillis(invite.createdAt);
  const older = (data) => toMillis(data.createdAt) <= mine;
  await db.runTransaction(async (tx) => {
    const open = await tx.get(db.collection('invites').where('orgId', '==', orgId).where('email', '==', email));
    tx.update(inviteRef, { sentAt: new Date(now()) });
    for (const doc of open.docs) {
      if (doc.id !== inviteRef.id && doc.data().status === 'pending' && older(doc.data())) {
        tx.update(doc.ref, { status: 'replaced' });
      }
    }
  });

  return {
    status: 201,
    body: { invite: { id: inviteRef.id, email, role: body.role, expiresAt: invite.expiresAt.toISOString() } },
  };
}

/**
 * The answer for an address that already has an open invite. One whose email
 * is still going out answers request-in-progress, which the console client
 * retries with the same key. An invite from before `sentAt` has none.
 */
function alreadyOpen(open) {
  if (open.sentAt === null) {
    throw new ConsoleError(409, 'request-in-progress', 'An invite to this address is being sent. Check the team list in a moment.');
  }
  return {
    status: 200,
    body: {
      invite: { id: open.id, email: open.email, role: open.role, expiresAt: new Date(toMillis(open.expiresAt)).toISOString() },
      alreadyOpen: true,
    },
  };
}

function inviteRefFor(db, { inviteId, token }) {
  if (!validOrgId(inviteId) || typeof token !== 'string' || !token || token.length > TOKEN_MAX_LEN) {
    throw new ConsoleError(404, 'invite-invalid', INVALID);
  }
  return db.collection('invites').doc(inviteId);
}

/**
 * The invite, if this person can accept it now; otherwise the refusal that
 * accepting would give. getInvite and acceptInvite share it, so the page
 * shows a dead invite before anyone presses Join.
 */
function openInvite(snap, token, user, at) {
  // A wrong token and a missing invite get the same answer, and the token
  // is checked before anything else is said about the invite.
  if (!snap.exists || !sameHash(snap.data().tokenHash, hashToken(token))) {
    throw new ConsoleError(404, 'invite-invalid', INVALID);
  }
  const invite = snap.data();
  if (invite.status === 'accepted') throw new ConsoleError(410, 'invite-used', 'This invite was already used.');
  if (invite.status === 'replaced') {
    throw new ConsoleError(410, 'invite-replaced', 'A newer invite replaced this one. Use the link in the latest email.');
  }
  if (invite.status === 'withdrawn') {
    throw new ConsoleError(404, 'invite-invalid', 'This invite link no longer works. If you have a later invite email, use the link in it. If not, ask an Owner to send a new invite.');
  }
  if (invite.status !== 'pending') throw new ConsoleError(404, 'invite-invalid', INVALID);
  if (!(toMillis(invite.expiresAt) > at)) {
    throw new ConsoleError(410, 'invite-expired', 'This invite has expired. Ask an Owner to send a new one.');
  }
  if (invite.email !== user.email) {
    throw new ConsoleError(403, 'wrong-email', 'This invite was sent to a different email address. Sign in with that address to accept it.');
  }
  return invite;
}

/**
 * getInvite: what accepting the invite gives (organization and role), read
 * when the page opens. Someone already on the team keeps their role, as
 * acceptInvite does, so the page never promises another.
 */
async function getInvite({ db, now = Date.now }, { body, user }) {
  const inviteRef = inviteRefFor(db, body);
  const invite = openInvite(await inviteRef.get(), body.token, user, now());
  const orgRef = db.collection('organizations').doc(invite.orgId);
  const [org, member] = await Promise.all([orgRef.get(), orgRef.collection('members').doc(user.uid).get()]);
  if (!org.exists) throw new ConsoleError(404, 'invite-invalid', INVALID);
  const role = member.exists ? member.data().role : invite.role;
  return { body: { organization: { name: org.data().name }, role, member: member.exists } };
}

async function acceptInvite({ db, now = Date.now }, { body, user }) {
  const inviteRef = inviteRefFor(db, body);
  return db.runTransaction(async (tx) => {
    const at = now();
    const invite = openInvite(await tx.get(inviteRef), body.token, user, at);
    const orgRef = db.collection('organizations').doc(invite.orgId);
    const memberRef = orgRef.collection('members').doc(user.uid);
    const [org, member] = await Promise.all([tx.get(orgRef), tx.get(memberRef)]);
    if (!org.exists) throw new ConsoleError(404, 'invite-invalid', INVALID);
    let role = invite.role;
    if (member.exists) {
      role = member.data().role;
    } else {
      tx.create(memberRef, { uid: user.uid, email: user.email, role, joinedAt: new Date(at) });
    }
    tx.update(inviteRef, { status: 'accepted', acceptedBy: user.uid, acceptedAt: new Date(at) });
    markTeamChange(db, tx);
    return { body: { organization: { id: orgRef.id, name: org.data().name }, role } };
  });
}

/**
 * Withdraw an invite that nobody has accepted yet. Owners only. This and
 * acceptInvite both read the invite in the transaction that writes it, so
 * when they meet, one runs and the other is refused. An invite's address and
 * role never change, so its id names exactly what the Owner confirmed.
 */
async function withdrawInvite({ db, now = Date.now }, { body, user }) {
  const { orgId, inviteId } = body;
  await db.runTransaction(async (tx) => {
    const get = (ref) => tx.get(ref);
    await requireOwner(db, orgId, user, undefined, get);
    if (!validOrgId(inviteId)) throw new ConsoleError(400, 'bad-request', 'Choose an invite.');
    const inviteRef = db.collection('invites').doc(inviteId);
    const snap = await get(inviteRef);
    // Another organization's invite gets the answer of a missing one.
    if (!snap.exists || snap.data().orgId !== orgId) throw new ConsoleError(404, 'not-found', 'We could not find that invite.');
    const { status } = snap.data();
    if (status === 'accepted') throw new ConsoleError(410, 'invite-used', 'This invite was already used. Reload the page to see the team.');
    if (status !== 'pending') throw notOpen();
    tx.update(inviteRef, { status: 'withdrawn', withdrawnBy: user.uid, withdrawnAt: new Date(now()) });
    markTeamChange(db, tx);
  });
  return { body: { inviteId, withdrawn: true } };
}

module.exports = { acceptInvite, getInvite, inviteMember, withdrawInvite, hashToken, sameHash, EXPIRES_IN_DAYS };

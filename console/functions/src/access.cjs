'use strict';

/**
 * Who may do what in the console (ADR 0007).
 *
 * - A member of an organization is `organizations/{orgId}/members/{uid}`.
 *   Its role is `owner` or `editor`.
 * - Owners manage the team. Editors and owners can read the team.
 * - CCM operators are the lowercase emails in `console_config/operators`.
 *   They can read every organization. They do not change a client's team.
 * - View-only people are the lowercase `viewers` in the same document. They
 *   read what an operator reads and change nothing. An address in both lists
 *   is an operator.
 *
 * The lists are read live on each request, so removing a person takes
 * effect at once. console/firestore.rules reads the same document the
 * same way.
 */

const { ConsoleError } = require('./http.cjs');

const ROLES = Object.freeze(['owner', 'editor']);
const MAX_EMAIL_LEN = 254;
// Deliberately simple: one @, no spaces, a dot in the domain. The address
// is proved by the sign-in that accepts the invite, not by this pattern.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** @returns {string|null} the lowercase address, or null when it is not one */
function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length > MAX_EMAIL_LEN || !EMAIL_RE.test(email)) return null;
  return email;
}

/** A single Firestore document id: no slash, not `.` or `..`, not too long. */
function validOrgId(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 128
    && !value.includes('/')
    && value !== '.'
    && value !== '..';
}

/** @returns {Promise<'operator'|'viewer'|null>} */
async function hostingLevel(db, email, get = (ref) => ref.get()) {
  const { emails, viewers } = (await get(db.collection('console_config').doc('operators'))).data() || {};
  const names = (list) => Array.isArray(list)
    && list.some((entry) => typeof entry === 'string' && entry.trim().toLowerCase() === email);
  if (names(emails)) return 'operator';
  return names(viewers) ? 'viewer' : null;
}

/** False for a view-only person: every caller of this lets the person act. @returns {Promise<boolean>} */
async function isOperator(db, email, get) {
  return (await hostingLevel(db, email, get)) === 'operator';
}

/** @returns {Promise<object|null>} */
async function readMember(db, orgId, uid, get = (ref) => ref.get()) {
  const snap = await get(db.collection('organizations').doc(orgId).collection('members').doc(uid));
  return snap.exists ? snap.data() : null;
}

async function requireOrganization(db, orgId, get = (ref) => ref.get()) {
  if (!validOrgId(orgId)) throw new ConsoleError(400, 'bad-request', 'Choose an organization.');
  const snap = await get(db.collection('organizations').doc(orgId));
  if (!snap.exists) throw new ConsoleError(404, 'not-found', 'We could not find that organization.');
  return snap.data();
}

/**
 * The caller must be an Owner of the organization. `refusal` is what an
 * Editor is told, so each action can say what only an Owner can do.
 * @returns {Promise<object>} the caller's member record
 */
async function requireOwner(db, orgId, user, refusal = 'Only an Owner can change the team.', get) {
  await requireOrganization(db, orgId, get);
  const member = await readMember(db, orgId, user.uid, get);
  if (!member) throw new ConsoleError(404, 'not-found', 'We could not find that organization.');
  if (member.role !== 'owner') {
    throw new ConsoleError(403, 'forbidden', refusal);
  }
  return member;
}

/**
 * For reads: the caller must be a member of the organization, an operator or
 * a view-only person. A stranger gets the same answer as for an organization
 * that does not exist, so ids cannot be probed. `viewOnly` is false for a
 * member, who keeps what the role allows.
 *
 * @returns {Promise<{ role: 'owner'|'editor'|null, operator: boolean, viewOnly: boolean }>}
 */
async function requireMemberOrOperator(db, orgId, user) {
  await requireOrganization(db, orgId);
  const member = await readMember(db, orgId, user.uid);
  const level = await hostingLevel(db, user.email);
  if (!member && !level) {
    throw new ConsoleError(404, 'not-found', 'We could not find that organization.');
  }
  return { role: member ? member.role : null, operator: level === 'operator', viewOnly: !member && level === 'viewer' };
}

/** A stored time (Date, Firestore Timestamp or millis) as ISO text, or null. */
function toIso(value) {
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value.toDate === 'function') return value.toDate().toISOString();
  if (typeof value === 'number') return new Date(value).toISOString();
  return null;
}

/** A stored time as milliseconds, or NaN. */
function toMillis(value) {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  if (value && typeof value.toDate === 'function') return value.toDate().getTime();
  if (typeof value === 'number') return value;
  return Number.NaN;
}

module.exports = {
  ROLES,
  hostingLevel,
  isOperator,
  normalizeEmail,
  readMember,
  requireMemberOrOperator,
  requireOwner,
  toIso,
  toMillis,
  validOrgId,
};

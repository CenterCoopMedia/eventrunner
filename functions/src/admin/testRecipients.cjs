'use strict';

/**
 * Who a test email can go to: the people who can sign in to this site's admin
 * now. The Email design and Announcements test sends share it, and both ask
 * again at the moment of the send, so a removed person gets nothing.
 *
 * An address can be given access before its owner ever signs in. It is not
 * offered until Firebase Auth has confirmed it, because until then nobody has
 * shown that the address belongs to that person.
 */

const { loadBootstrap, resolveAdminTier } = require('../core/auth.cjs');
const { normalizeEmail } = require('shared/email');

// The most identifiers Firebase Auth takes in one getUsers call.
const LOOKUP_MAX = 100;

/**
 * @param {{ db: object, auth: object, now?: () => number }} deps
 * @returns {Promise<Array<{ email: string, name: string }>>} by name; `name` is '' where the person gave none
 */
async function listTeam({ db, auth, now = Date.now }) {
  const bootstrap = await loadBootstrap({ db });
  const listed = [bootstrap?.adminEmails, bootstrap?.staffEmails].flatMap((list) => (Array.isArray(list) ? list : []));
  const emails = [...new Set(listed.map(normalizeEmail).filter(Boolean))]
    .filter((email) => resolveAdminTier(bootstrap, email, now()) !== null);
  const accounts = [];
  for (let at = 0; at < emails.length; at += LOOKUP_MAX) {
    const { users } = await auth.getUsers(emails.slice(at, at + LOOKUP_MAX).map((email) => ({ email })));
    accounts.push(...users.filter((user) => user.emailVerified === true && !user.disabled));
  }
  const team = await Promise.all(accounts.map(async (account) => {
    const profile = (await db.collection('users').doc(account.uid).get()).data();
    const name = [profile?.displayName, account.displayName].find((value) => typeof value === 'string' && value.trim());
    return { email: normalizeEmail(account.email), name: (name ?? '').replace(/\s+/g, ' ').trim() };
  }));
  return team.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
}

/**
 * The address a test goes to, and the name of the person who sends it.
 *
 * @param {{ db: object, auth: object, now?: () => number }} deps
 * @param {{ email: string }} gate the signed-in organizer
 * @param {unknown} to a team address, or nothing for the organizer's own
 * @returns {Promise<{ email: string, sentBy: string }|null>} null when `to` is not on the team
 */
async function testRecipient(deps, gate, to) {
  const team = await listTeam(deps);
  const email = to ? normalizeEmail(to) : gate.email;
  if (email !== gate.email && !team.some((person) => person.email === email)) return null;
  return { email, sentBy: team.find((person) => person.email === gate.email)?.name || gate.email };
}

const NOT_ON_TEAM = 'This person cannot sign in to the admin now, so the test was not sent. Choose somebody else.';

module.exports = { listTeam, testRecipient, NOT_ON_TEAM };

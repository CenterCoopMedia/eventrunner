'use strict';

/**
 * Where an organization representative's access is stored (issue #334,
 * organizationRepresentatives.cjs): one document for each account, keyed by
 * its id, or for an address that waits for its first sign-in (issue #1780),
 * keyed by a hash of the address.
 */

const { emailHash } = require('../auth/challenges.cjs');

const REPRESENTATIVES = 'organization_representatives';
const EDIT_REQUESTS = 'organization_edit_requests';

// Firebase Auth makes no account id with this prefix, so a waiting grant
// is never read as an account's own.
const WAITING_PREFIX = 'waiting-';
const waitingIdOf = (email) => `${WAITING_PREFIX}${emailHash(email)}`;

/** The grants that wait for any of an account's addresses. */
function waitingGrantRefs(db, emails) {
  return [...new Set(emails.filter(Boolean).map(waitingIdOf))].map((id) => db.collection(REPRESENTATIVES).doc(id));
}

module.exports = { REPRESENTATIVES, EDIT_REQUESTS, WAITING_PREFIX, waitingIdOf, waitingGrantRefs };

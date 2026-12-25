'use strict';

/**
 * The accounts in ticket-access-accounts.json as stored documents. The
 * expected answers there are written by hand, so each reader of the grant
 * (server, Firestore rules, Storage) is checked against the same table and
 * not against another reader.
 */
const { createHash } = require('node:crypto');
const TABLE = require('./ticket-access-accounts.json');

const { provider, eventId, revision } = TABLE.policy;
const ENV = Object.freeze({ EVENT_TICKETING_PROVIDER: provider, EVENT_TICKETING_EVENT_ID: eventId });
// No order is stored under this ID, so the seat does not count as paid.
const UNPAID_ORDER = `ord_${'0'.repeat(40)}`;

const uidOf = (index) => `holder-${String(index).padStart(2, '0')}`;

const accounts = TABLE.accounts.map((entry, index) => ({ ...entry, uid: uidOf(index) }));

/** Every account `copies` times, with uids that follow no order, as real ones do. */
const crowd = (copies) => Array.from({ length: copies }, (_, copy) => TABLE.accounts.map((entry, index) => ({ ...entry,
  uid: createHash('sha256').update(`${copy}-${index}`).digest('hex').slice(0, 28) }))).flat();

/** Path to data for these accounts, their tickets, the program and a published policy. */
function accessDocuments(people = accounts) {
  const documents = {
    'config/event': TABLE.event,
    'config/features': { autoApproveTicketHolders: true },
    'ticket_access_policies/current': { effectiveRevision: revision, candidateRevision: null, cursor: null, processed: 0, remaining: 0 },
    [`ticket_access_policies/revision-${revision}`]: { policy: TABLE.policy },
  };
  for (const [id, session] of Object.entries(TABLE.sessions)) {
    documents[`cmsSchedule/${id}`] = { ...session, title: id, visible: true };
  }
  for (const { uid, account, tickets } of people) {
    documents[`users/${uid}`] = { speakerId: null, displayName: uid, ...account };
    tickets.forEach(({ type, unpaid, provider: source = provider, ...ticket }, index) => {
      const id = `${uid}-ticket-${index}`;
      documents[`tickets/${id}`] = { externalId: id, provider: source, eventId, status: 'valid', claimedByUid: uid,
        [source === 'stripe' ? 'ticketTypeId' : 'ticketClassId']: type, ...(unpaid ? { orderId: UNPAID_ORDER } : {}), ...ticket };
    });
  }
  return documents;
}

module.exports = { ...TABLE, accounts, crowd, ENV, accessDocuments };

'use strict';

const { isCommerceOrderId, isOrderFulfilled } = require('shared/ticketCommerce');
const { internals: { TICKETS } } = require('../ticketing/index.cjs');
const { ORDERS, isPaidSeat } = require('../ticketing/stripeCommerce.cjs');
const { ANSWERS, HOLDS, holderAnswers } = require('../ticketing/ticketAnswers.cjs');

const emailOf = (value) => typeof value === 'string' ? value.trim().toLowerCase() : '';
const { SITE_TEAM } = require('./lifecycle.cjs');

const rowOf = (doc) => ({ id: doc.id, data: doc.data() });

/** A claim is authoritative. Before claim, only a unique account email can match. */
function attendeeTicketLinks(accounts, tickets) {
  const byEmail = new Map();
  for (const { id, data } of accounts) {
    const email = emailOf(data.email);
    if (email) byEmail.set(email, byEmail.has(email) ? null : id);
  }
  return tickets.map(({ id, data }) => ({
    id, ticket: data, uid: data.claimedByUid || byEmail.get(emailOf(data.email)) || null,
  }));
}

function ticketHolderNames(links) {
  const names = new Map();
  for (const { uid, ticket } of links) {
    if (!uid || ticket.status !== 'valid') continue;
    const name = [ticket.firstName, ticket.lastName].filter((part) => typeof part === 'string' && part.trim())
      .map((part) => part.trim()).join(' ');
    if (name) names.set(uid, !names.has(uid) || names.get(uid) === name ? name : null);
  }
  return names;
}

async function documentsIn(tx, collection, field, values) {
  const unique = [...new Set(values)];
  const reads = [];
  for (let start = 0; start < unique.length; start += 30) {
    reads.push(tx.get(collection.where(field, 'in', unique.slice(start, start + 30))));
  }
  return (await Promise.all(reads)).flatMap((snapshot) => snapshot.docs.map(rowOf));
}

async function documentsById(tx, collection, ids) {
  const unique = [...new Set(ids)];
  const reads = [];
  for (let start = 0; start < unique.length; start += 100) {
    reads.push(tx.getAll(...unique.slice(start, start + 100).map((id) => collection.doc(id))));
  }
  const docs = (await Promise.all(reads)).flat();
  return new Map(docs.filter((doc) => doc.exists).map((doc) => [doc.id, doc.data()]));
}

function unclaimedRecord({ id, ticket, uid }, order, hold) {
  const seat = order?.seats?.find((entry) => entry?.externalId === id && emailOf(entry.email) === emailOf(ticket.email));
  const source = seat?.answers ? { answers: seat.answers, questions: order.registrationQuestions } : hold;
  if (!source?.answers) return null;
  const answers = holderAnswers(source.answers);
  if (!Object.keys(answers).length) return null;
  const questions = (Array.isArray(source.questions) ? source.questions : [])
    .filter((question) => Object.hasOwn(answers, question?.id));
  return { id, uid, answers, questions, ticketStatus: ticket.status, unclaimed: true };
}

function paidClaimAccounts(links, orders) {
  const accounts = new Set();
  for (const { id, ticket, uid } of links) {
    if (!uid || ticket.provider !== 'stripe' || ticket.status !== 'valid' || ticket.claimedByUid) continue;
    const order = orders.get(ticket.orderId);
    if (isOrderFulfilled(order) && isPaidSeat(order, id)) accounts.add(uid);
  }
  return [...accounts];
}

async function unclaimedOrders(db, tx, links) {
  return documentsById(tx, db.collection(ORDERS), links.map(({ ticket }) => ticket.orderId).filter(isCommerceOrderId));
}

async function readUnclaimedPaidUids({ db, tx }) {
  const snap = await tx.get(db.collection(TICKETS).where('provider', '==', 'stripe')
    .where('status', '==', 'valid').select('provider', 'status', 'claimedByUid', 'email', 'orderId'));
  const tickets = snap.docs.map(rowOf).filter(({ data }) =>
    !data.claimedByUid && isCommerceOrderId(data.orderId) && emailOf(data.email));
  // The overview counts no site-team account (issue #1850), so neither does this figure.
  const users = (await documentsIn(tx, db.collection('users').select('email', 'role'), 'email', tickets.map(({ data }) => emailOf(data.email))))
    .filter(({ data }) => data.role !== SITE_TEAM);
  const links = attendeeTicketLinks(users, tickets).filter(({ uid }) => uid);
  return paidClaimAccounts(links, await unclaimedOrders(db, tx, links));
}

/**
 * Staff-only read for names, account details, the planning summary and the
 * audited CSV. One snapshot covers ticket ownership and answer movement.
 */
async function readStaffRegistration({ db, accounts, includeAnswers = true }) {
  return db.runTransaction(async (tx) => {
    const users = db.collection('users');
    const tickets = db.collection(TICKETS);
    const answers = db.collection(ANSWERS);
    const uids = accounts?.map(({ id }) => id);
    const emails = accounts?.map(({ data }) => emailOf(data.email)).filter(Boolean);
    const [usersForMatching, claimedTickets, addressedTickets, savedAnswers] = await Promise.all([
      accounts ? documentsIn(tx, users, 'email', emails) : tx.get(users.select('email')).then((snap) => snap.docs.map(rowOf)),
      accounts ? documentsIn(tx, tickets, 'claimedByUid', uids) : tx.get(tickets).then((snap) => snap.docs.map(rowOf)),
      accounts ? documentsIn(tx, tickets, 'email', emails) : [],
      !includeAnswers ? [] : accounts ? documentsIn(tx, answers, 'uid', uids) : tx.get(answers).then((snap) => snap.docs.map(rowOf)),
    ]);
    const ticketsById = new Map([...claimedTickets, ...addressedTickets].map((row) => [row.id, row]));
    const selected = uids && new Set(uids);
    const links = attendeeTicketLinks(usersForMatching, [...ticketsById.values()])
      .filter(({ uid }) => !selected || selected.has(uid));
    const names = ticketHolderNames(links);
    if (!includeAnswers) return { names, records: [] };

    const records = savedAnswers.flatMap(({ id, data }) => {
      const ticket = ticketsById.get(id)?.data;
      if (!data.answers || (ticket && ticket.claimedByUid !== data.uid)) return [];
      return [{ id, uid: data.uid, answers: data.answers, questions: data.questions, ticketStatus: ticket?.status ?? data.ticketStatus }];
    });
    const unclaimed = links.filter(({ ticket }) => !ticket.claimedByUid);
    const orders = await unclaimedOrders(db, tx, unclaimed);
    const holds = await documentsById(tx, db.collection(HOLDS), unclaimed
      .filter(({ ticket }) => !isCommerceOrderId(ticket.orderId)).map(({ id }) => id));
    for (const link of unclaimed) {
      const record = unclaimedRecord(link, orders.get(link.ticket.orderId), holds.get(link.id));
      if (record) records.push(record);
    }
    return { names, records, unclaimedPaidUids: paidClaimAccounts(unclaimed, orders) };
  }, { readOnly: true });
}

module.exports = { readStaffRegistration, readUnclaimedPaidUids, attendeeTicketLinks, ticketHolderNames };

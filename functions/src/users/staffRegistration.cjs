'use strict';

const { isCommerceOrderId, isOrderFulfilled } = require('shared/ticketCommerce');
const { internals: { TICKETS } } = require('../ticketing/index.cjs');
const { ORDERS, isPaidSeat } = require('../ticketing/stripeCommerce.cjs');
const { ANSWERS, HOLDS, heldAnswers, holderAnswers } = require('../ticketing/ticketAnswers.cjs');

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

const ticketName = (ticket) => [ticket.firstName, ticket.lastName]
  .filter((part) => typeof part === 'string' && part.trim()).map((part) => part.trim()).join(' ');

function ticketHolderNames(links) {
  const names = new Map();
  for (const { uid, ticket } of links) {
    if (!uid || ticket.status !== 'valid') continue;
    const name = ticketName(ticket);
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
  // The claim moves the same record, in the same order of preference.
  const source = heldAnswers(hold, ticket) ?? (seat?.answers ? { answers: seat.answers, questions: order.registrationQuestions } : null);
  if (!source?.answers) return null;
  const answers = holderAnswers(source.answers);
  if (!Object.keys(answers).length) return null;
  const questions = (Array.isArray(source.questions) ? source.questions : [])
    .filter((question) => Object.hasOwn(answers, question?.id));
  return { id, uid, name: ticketName(ticket), answers, questions, ticketStatus: ticket.status, unclaimed: true };
}

/**
 * Every valid ticket nobody has claimed (#1776), whatever sold or imported
 * it. `uid` is the one account with the ticket's email, or null when no
 * account can be named. `paid` says that money was taken for the seat.
 * A site-team account runs the event and does not attend (#1850), so its
 * tickets are left out.
 */
function unclaimedTickets(links, orders, siteTeam) {
  return links.filter(({ ticket, uid }) => ticket.status === 'valid' && !ticket.claimedByUid && !siteTeam.has(emailOf(ticket.email)) && !siteTeam.has(uid))
    .map(({ id, ticket, uid }) => {
      const order = orders.get(ticket.orderId);
      return {
        id, uid, name: ticketName(ticket), email: emailOf(ticket.email),
        paid: ticket.provider === 'stripe' && isOrderFulfilled(order) && isPaidSeat(order, id),
      };
    });
}

/** The emails and uids of the site-team accounts. */
function siteTeamKeys(users) {
  return new Set(users.filter(({ data }) => data.role === SITE_TEAM).flatMap(({ id, data }) => [id, emailOf(data.email)]).filter(Boolean));
}

/** The words the attendee page and its CSV show for an account's or a holder's unclaimed tickets. */
function ticketClaimLabel(tickets) {
  if (!tickets?.length) return '';
  return tickets.some(({ paid }) => paid) ? 'Paid ticket not yet claimed' : 'Ticket not yet claimed';
}

async function unclaimedOrders(db, tx, links) {
  return documentsById(tx, db.collection(ORDERS), links.map(({ ticket }) => ticket.orderId).filter(isCommerceOrderId));
}

/** The unclaimed tickets alone, for the overview's counts. */
async function readUnclaimedTickets({ db, tx }) {
  const snap = await tx.get(db.collection(TICKETS).where('status', '==', 'valid')
    .select('provider', 'status', 'claimedByUid', 'email', 'orderId'));
  const tickets = snap.docs.map(rowOf).filter(({ data }) => !data.claimedByUid);
  const users = await documentsIn(tx, db.collection('users').select('email', 'role'), 'email', tickets.map(({ data }) => emailOf(data.email)).filter(Boolean));
  const links = attendeeTicketLinks(users, tickets);
  return unclaimedTickets(links, await unclaimedOrders(db, tx, links), siteTeamKeys(users));
}

/**
 * Staff-only read for names, account details, the planning summary and the
 * audited CSV. One snapshot covers ticket ownership and answer movement.
 * With `accounts`, it covers those accounts and the `ticketIds` tickets.
 * The two do not mix: a caller sends one or the other. `tickets` lists every
 * ticket by its account, whatever its status and with or without answers.
 */
async function readStaffRegistration({ db, accounts, ticketIds = [], includeAnswers = true }) {
  return db.runTransaction(async (tx) => {
    const users = db.collection('users');
    const tickets = db.collection(TICKETS);
    const answers = db.collection(ANSWERS);
    const uids = accounts?.map(({ id }) => id);
    const emails = accounts?.map(({ data }) => emailOf(data.email)).filter(Boolean);
    const [usersForMatching, claimedTickets, addressedTickets, savedAnswers, namedTickets] = await Promise.all([
      accounts ? documentsIn(tx, users, 'email', emails) : tx.get(users.select('email', 'role')).then((snap) => snap.docs.map(rowOf)),
      accounts ? documentsIn(tx, tickets, 'claimedByUid', uids) : tx.get(tickets).then((snap) => snap.docs.map(rowOf)),
      accounts ? documentsIn(tx, tickets, 'email', emails) : [],
      !includeAnswers ? [] : accounts ? documentsIn(tx, answers, 'uid', uids) : tx.get(answers).then((snap) => snap.docs.map(rowOf)),
      documentsById(tx, tickets, ticketIds),
    ]);
    // The named tickets are matched to today's accounts, as a full read does.
    if (namedTickets.size) usersForMatching.push(...await documentsIn(tx, users, 'email', [...namedTickets.values()].map((ticket) => emailOf(ticket.email)).filter(Boolean)));
    const ticketsById = new Map([
      ...claimedTickets, ...addressedTickets, ...[...namedTickets].map(([id, data]) => ({ id, data })),
    ].map((row) => [row.id, row]));
    const selected = uids && new Set(uids);
    const links = attendeeTicketLinks(usersForMatching, [...ticketsById.values()])
      .filter(({ id, uid }) => !selected || selected.has(uid) || namedTickets.has(id));
    const names = ticketHolderNames(links);
    const held = links.map(({ id, uid, ticket }) => ({ id, uid, name: ticketName(ticket), status: ticket.status }));
    const waiting = links.filter(({ ticket }) => !ticket.claimedByUid);
    const orders = await unclaimedOrders(db, tx, waiting);
    const unclaimed = unclaimedTickets(waiting, orders, siteTeamKeys(usersForMatching));
    if (!includeAnswers) return { names, tickets: held, records: [], unclaimed };

    const records = savedAnswers.flatMap(({ id, data }) => {
      const ticket = ticketsById.get(id)?.data;
      if (!data.answers || (ticket && ticket.claimedByUid !== data.uid)) return [];
      return [{ id, uid: data.uid, name: ticket ? ticketName(ticket) : '', answers: data.answers, questions: data.questions, ticketStatus: ticket?.status ?? data.ticketStatus }];
    });
    const holds = await documentsById(tx, db.collection(HOLDS), waiting.map(({ id }) => id));
    for (const link of waiting) {
      const record = unclaimedRecord(link, orders.get(link.ticket.orderId), holds.get(link.id));
      if (record) records.push(record);
    }
    return { names, tickets: held, records, unclaimed };
  }, { readOnly: true });
}

module.exports = { readStaffRegistration, readUnclaimedTickets, ticketClaimLabel, attendeeTicketLinks, ticketHolderNames };

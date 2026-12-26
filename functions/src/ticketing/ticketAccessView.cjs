'use strict';

/**
 * What each ticket opens, for staff (#557).
 *
 *   getTicketAccess  POST {} → { state, types, sessions, staffApproved }
 *
 * `state` is 'off' (every ticket opens the whole event), 'starting' (so it is
 * still, while the first limits reach the accounts), 'on', 'changing' (limited
 * tickets wait for a later revision) or 'unreadable' (the stored limits do not
 * fit this site). Only 'starting', 'on' and 'changing' come with types.
 *
 * THE CHECKS THEMSELVES ANSWER. Each ticket type gets the grant that a holder
 * of it gets, and decideSessionGrant and decideResourceGrant say what that
 * grant opens. holdsPaidTicket says which seats wait for staff (`afterReview`):
 * it reads the price of the sold seat, because the catalog price can change and
 * a complimentary order gives a paid type away. This file has no rule of its
 * own, so the screen cannot promise something that the site refuses.
 *
 * WHAT LEAVES: names of ticket types, titles of sessions, and counts. Nothing
 * about a person.
 */

const { requireAdmin } = require('../core/auth.cjs');
const { internal, methodNotAllowed, sendError } = require('../core/errors.cjs');
const { sessionCancelled } = require('shared/sessionCancelled');
const { deriveTicketResourceGrant, ticketClassIdentity, ticketEventId } = require('shared/ticketAccess');
const { isCommerceOrderId } = require('shared/ticketCommerce');
const { compareStartTimes } = require('shared/time');
const { readTicketResourcePolicy, internals: { POLICIES } } = require('./resourceGrants.cjs');
const { decideResourceGrant, decideSessionGrant } = require('./resourceAccess.cjs');
const { internals: { holdsPaidTicket } } = require('./entitlement.cjs');
const { ORDERS } = require('./stripeCommerce.cjs');

const HOLDER = 'holder';
const TICKET_FIELDS = ['provider', 'eventId', 'ticketTypeId', 'ticketClassId', 'ticketClass', 'dayIds', 'orderId', 'externalId'];
const READER = { get: (target) => target.get() };

const isOff = (control) => !control || (control.effectiveRevision === 0 && control.candidateRevision === null);
const readControl = async (db) => (await db.collection(POLICIES).doc('current').get()).data() ?? null;

/** Whether limits exist on this site, applied already or on their way. */
const hasTicketLimits = async (db) => !isOff(await readControl(db));

function stateOf(control, policy) {
  // The checks read no limits before the first ones are complete, so broken ones refuse nobody yet.
  if (!policy) return control.effectiveRevision === 0 ? 'off' : 'unreadable';
  if (control.candidateRevision !== null) return control.effectiveRevision === 0 ? 'starting' : 'changing';
  return 'on';
}

/** What an approved person whose only ticket is this one can use. */
function opensFor(ticket, { policy, context, sessions }) {
  const account = { registrationStatus: 'approved', approvalSource: 'ticket' };
  const grant = deriveTicketResourceGrant({ policy, context, uid: HOLDER, registration: account,
    tickets: [{ ...ticket, status: 'valid', claimedByUid: HOLDER }] });
  const access = { control: { effectiveRevision: policy.revision, candidateRevision: null }, account, grant };
  const resource = (name) => decideResourceGrant({ ...access, resource: name }).ok;
  return {
    inLimits: grant.classIds.length > 0,
    allSessions: grant.resources.sessions.all,
    dayIds: grant.resources.sessions.dayIds,
    sessionIds: sessions.filter((session) => decideSessionGrant({ ...access, session, sessionId: session.id }).ok).map(({ id }) => id),
    // Named in the limits and not published yet, so no title leaves.
    hiddenSessions: grant.resources.sessions.sessionIds.filter((sessionId) => !sessions.some(({ id }) => id === sessionId)).length,
    interactions: resource('interactions'), directory: resource('directory'), attendeeUpdates: resource('attendeeUpdates'),
  };
}

/** The tickets that do not approve their holder on a site where staff review free seats. */
async function ticketsForReview(db, tickets) {
  const orderIds = [...new Set(tickets.map(({ orderId }) => orderId).filter(isCommerceOrderId))];
  const refs = orderIds.map((id) => db.collection(ORDERS).doc(id));
  const orders = new Map((refs.length ? await db.getAll(...refs, { fieldMask: ['seats', 'lines'] }) : []).map((order) => [order.id, order]));
  const tx = { get: async (ref) => orders.get(ref.id) };
  const waits = await Promise.all(tickets.map(async (ticket) => !await holdsPaidTicket({ db, tx, tickets: [ticket] })));
  return new Set(tickets.filter((_ticket, index) => waits[index]));
}

/**
 * One row for each ticket type, each set of days it was sold for, and for the
 * seats of it that staff review. A type of the catalog that nobody has bought
 * yet is there too, with a count of 0, unless staff turned it off.
 */
function ticketTypes({ tickets, catalog, reviewsFree, forReview, ...rules }) {
  const { provider, eventId } = rules.context;
  const sold = new Map((catalog?.ticketTypes ?? []).map((type) => [type.id, type]));
  const rows = new Map();
  const add = (ticket, count, afterReview) => {
    const identity = ticketClassIdentity(ticket, eventId);
    const otherEvent = ticketEventId(ticket, eventId) !== eventId;
    const dayIds = ticket.dayIds ? [...ticket.dayIds].sort() : null;
    const key = JSON.stringify([identity ?? [ticket.provider, ticket.ticketClass], otherEvent, dayIds, afterReview]);
    const type = identity?.provider === 'stripe' ? sold.get(identity.classId) : null;
    const row = rows.get(key) ?? {
      id: key, afterReview,
      name: type?.name || ticket.ticketClass || identity?.classId || null,
      typeId: identity?.classId ?? null, imported: ticket.provider !== provider, otherEvent,
      soldForDays: dayIds, tickets: 0, opens: opensFor(ticket, rules),
    };
    row.tickets += count;
    rows.set(key, row);
  };
  for (const ticket of tickets) add(ticket, 1, forReview.has(ticket));
  if (provider === 'stripe') for (const { id, dayIds, active, unitAmount } of catalog?.ticketTypes ?? []) {
    if (active !== false) add({ provider, eventId, ticketTypeId: id, dayIds }, 0, reviewsFree && unitAmount === 0);
  }
  return [...rows.values()].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') ||
    String(a.soldForDays ?? '').localeCompare(String(b.soldForDays ?? '')) || a.afterReview - b.afterReview);
}

/** @param {{ db: object, env?: object }} deps */
async function readTicketAccess({ db, env = process.env }) {
  const control = await readControl(db);
  if (isOff(control)) return { state: 'off', types: [], sessions: [], staffApproved: 0 };
  const { policy, context } = await readTicketResourcePolicy({ db, tx: READER, env });
  if (!policy) return { state: stateOf(control, null), types: [], sessions: [], staffApproved: 0 };
  const [program, sold, catalog, features, staffApproved] = await Promise.all([
    db.collection('cmsSchedule').where('visible', '==', true).get(),
    db.collection('tickets').where('status', '==', 'valid').select(...TICKET_FIELDS).get(),
    db.collection('ticket_catalog').doc('current').get(),
    db.collection('config').doc('features').get(),
    db.collection('users').where('registrationStatus', '==', 'approved').where('approvalSource', '==', 'admin').count().get(),
  ]);
  const sessions = program.docs.map((doc) => {
    const { title = '', dayId = null, startTime = null, order } = doc.data();
    return { id: doc.id, title, dayId, startTime, order, cancelled: sessionCancelled(doc.data()) };
  }).sort((a, b) => compareStartTimes(a, b) || (a.order ?? 0) - (b.order ?? 0));
  const tickets = sold.docs.map((doc) => doc.data());
  const { autoApproveTicketHolders, autoApproveFreeTickets } = features.data() ?? {};
  const reviewsFree = autoApproveTicketHolders === true && autoApproveFreeTickets !== true;
  const forReview = reviewsFree ? await ticketsForReview(db, tickets) : new Set();
  return { state: stateOf(control, policy), sessions, staffApproved: staffApproved.data().count,
    types: ticketTypes({ tickets, catalog: catalog.data(), reviewsFree, forReview, policy, context, sessions }) };
}

/** @param {{ db, auth, getConfig, env?: object, log?: Pick<Console, 'error'> }} deps */
function createGetTicketAccessHandler({ db, auth, getConfig, env, log = console }) {
  return async function getTicketAccess(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff', view: true });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    res.set('Cache-Control', 'no-store');
    try {
      return res.status(200).json(await readTicketAccess({ db, env }));
    } catch (error) {
      log.error('getTicketAccess failed', error);
      return internal(res, 'What each ticket opens could not be loaded. Try again.');
    }
  };
}

/** Deployable export: getTicketAccess (staff POST). */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { withEventCors } = require('../core/http.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  return {
    getTicketAccess: onRequest({ region }, withEventCors(async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getAuth } = require('firebase-admin/auth');
      const { getEventConfig } = require('../core/config.cjs');
      const db = getDb();
      await createGetTicketAccessHandler({ db, auth: getAuth(), getConfig: () => getEventConfig({ db }) })(req, res);
    }, ['POST'])),
  };
}

module.exports = { createGetTicketAccessHandler, hasTicketLimits, get handlers() { return buildHandlers(); } };

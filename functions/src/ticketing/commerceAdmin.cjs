'use strict';

// Organizer operations use live role checks and transactions. Financial facts
// belong to reconciliation; cancelling admission never issues a money refund.
const { randomUUID } = require('node:crypto');
const { requireAdmin, verifyAuthToken } = require('../core/auth.cjs');
const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { sendError } = require('../core/errors.cjs');
const { confirmationVersion, requireConfirmation, mergeOpenedFields, requireSeen, ConfirmationConflict } = require('../core/confirmation.cjs');
const { internals: { safeDocId, TICKETS } } = require('./index.cjs');
const { arrivalsOf, arrivalPatch, arrivalOnDay, dateOf, eventDayId } = require('./ticketArrivals.cjs');
const { listPromoCodes, savePromoCode, deletePromoCode, promoRef, releasedPromoUse } = require('./promoCodes.cjs');
const { HOLDS } = require('./ticketAnswers.cjs');
const { ORDERS, CATALOG, CONNECTION, INVENTORY, CommerceError, normalizeInventory, inventoryTransitionPatch, addOnViews } = require('./stripeCommerce.cjs');
const { internals: { scopeMatches } } = require('./providers/stripe.cjs');
const { startReconnect, finishReconnect, readStripeStart } = require('./stripeReconnect.cjs');
const { eventAllowedOrigins } = require('../core/http.cjs');

const AUDIT = 'admin_logs';
const MAX_PAGE = 50;
const MAX_SCAN = 250;
const COMP_CSV_BATCH = 50;
const ADMITTING = ['valid', 'pending_info'];
const OPERATOR_ACTIONS = new Set(['saveCatalog', 'pauseSales', 'issueComp', 'issueCompCsv', 'allocateRefund', 'releaseHold', 'startStripe', 'finishStripe']);
const READ_ACTIONS = new Set(['catalog', 'orders', 'order', 'tickets', 'promoCodes', 'promoRedemptions', 'dayTickets', 'stripeStart', 'importedTicket']);
// A site that imports its tickets can only connect a first Stripe account (#1804).
const FIRST_STRIPE_ACTIONS = new Set(['stripeStart', 'startStripe', 'finishStripe']);
// Promo codes are staff-editable (ADR 0008 §6); they live in promoCodes.cjs.
const ACTIONS = new Set([...READ_ACTIONS, ...OPERATOR_ACTIONS, 'updateAttendee', 'cancelTickets', 'cancelImportedTicket', 'resend', 'resendNotice', 'reconcile', 'savePromoCode', 'deletePromoCode']);
const { EMAIL_ADDRESS_RE: EMAIL_RE, normalizeEmail } = require('shared/email');
const { isOrderFulfilled, normalizePromoCode, MAX_ORDER_SEATS, MAX_ADD_ONS } = require('shared/ticketCommerce');
// Every add-on of a full order: each seat with every add-on.
const MAX_ADD_ON_PICKS = MAX_ORDER_SEATS * MAX_ADD_ONS;

// An organizer check answers with its own status, 5xx included. A 5xx
// CommerceError from the checkout or inventory code gets the generic answer.
const ORGANIZER_ERRORS = new WeakSet();
function fail(status, code, message) {
  const error = new CommerceError(code, message, status);
  ORGANIZER_ERRORS.add(error);
  throw error;
}
async function requireWrites(db, transaction) {
  const policy = await checkDemoWrites({ db, transaction });
  if (!policy.ok) fail(policy.status, policy.code, policy.message);
}
function idOf(value, label = 'Reference') {
  const id = safeDocId(value);
  if (!id) fail(400, 'bad-request', `${label} is required.`);
  return id;
}
function textOf(value, max = 200) { return typeof value === 'string' ? value.trim().slice(0, max) : ''; }
function reasonOf(body) {
  const reason = textOf(body.reason, 500);
  if (!reason) fail(400, 'bad-request', 'Describe the reason for this change.');
  return reason;
}
function confirm(body) {
  if (body.confirmed !== true) fail(400, 'confirmation-required', 'Confirm the selected tickets and their access consequences.');
}
function iso(value) {
  if (typeof value?.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'string' ? value : null;
}
function requireOrder(snap, provider) {
  const order = snap.exists ? snap.data() : null;
  if (!order || !scopeMatches(order, provider)) fail(404, 'not-found', 'Order not found.');
  return { ...order, id: snap.id };
}
/** A ticket the organizer imported before the site sold its own. It has no order here, so no payment to check. */
function isImported(ticket) { return ticket.provider === 'manual'; }
function auditRef(db) { return db.collection(AUDIT).doc(randomUUID()); }
function audit(tx, ref, { action, actor, now, orderId = null, ticketIds = [], reason = null, details = {}, docPath = null }) {
  tx.create(ref, {
    action: `ticketing.${action}`, docPath: docPath || (orderId ? `${ORDERS}/${orderId}` : `${CATALOG}/current`),
    uid: actor.uid, actorUid: actor.uid, actorEmail: actor.email || null, at: now(), orderId, ticketIds, reason, details,
  });
}
function publicTicket(ticket, id) {
  return {
    id, externalId: id, orderId: ticket.orderId, ticketTypeId: ticket.ticketTypeId || null,
    ticketClass: ticket.ticketClass || '', email: ticket.email || '',
    firstName: ticket.firstName || '', lastName: ticket.lastName || '', status: ticket.status,
    addOns: addOnViews(ticket),
    claimedByUid: ticket.claimedByUid || null, checkedInAt: iso(ticket.checkedInAt),
    arrivals: arrivalsOf(ticket).map(({ at }) => iso(at)),
    dayIds: ticket.dayIds || null,
    createdAt: iso(ticket.createdAt), updatedAt: iso(ticket.updatedAt),
  };
}
/** The ticket for staff: whether it was imported, and the arrivals they allowed on the wrong day. An attendee never gets these. */
function staffTicket(ticket, id) {
  return {
    ...publicTicket(ticket, id),
    imported: isImported(ticket),
    wrongDays: arrivalsOf(ticket).filter(({ wrongDay }) => wrongDay)
      .map(({ at, wrongDay }) => ({ at: iso(at), day: wrongDay.day, reason: wrongDay.reason })),
  };
}
/** The ticket for a door volunteer: what the door screen shows, without the address, the order or the account. */
function doorTicket(ticket, id) {
  const { externalId, firstName, lastName, ticketClass, status, addOns, checkedInAt, arrivals, dayIds } = publicTicket(ticket, id);
  return { id, externalId, firstName, lastName, ticketClass, status, addOns, checkedInAt, arrivals, dayIds };
}
/**
 * The order as a staff view confirms it. The resend round is left out: a
 * resend changes no admission, so it must not make another open view of the
 * order stale.
 */
function reviewedOrder(order) {
  const { confirmationResends: _rounds, ...rest } = order;
  return rest;
}

function confirmationResends(order) {
  return Number.isSafeInteger(order.confirmationResends) && order.confirmationResends >= 0 ? order.confirmationResends : 0;
}

function publicOrder(order) {
  return {
    id: order.id, orderId: order.id, eventId: order.eventId,
    purchaserEmail: order.purchaserEmail || '', purchaser: { email: order.purchaserEmail || '' },
    status: order.status, paymentStatus: order.paymentStatus, currency: order.currency,
    subtotalAmount: order.subtotalAmount, totalAmount: order.totalAmount,
    discountAmount: order.discountAmount || 0, taxAmount: order.taxAmount || 0, feeAmount: order.feeAmount || 0,
    promo: order.promo || null,
    refundStatus: order.refundStatus || 'none', refundedAmount: order.refundedAmount || 0,
    refunds: (order.refunds || []).map((refund) => ({
      id: refund.id, amount: refund.amount, currency: refund.currency, status: refund.status,
      createdAt: iso(refund.createdAt), failureReason: refund.failureReason || null,
    })),
    refundAllocations: order.refundAllocations || {}, refundAllocationDecisions: order.refundAllocationDecisions || {},
    lines: order.lines || [], addOnLines: order.addOnLines || [], source: order.source || 'checkout', inventoryState: order.inventoryState,
    stripeAccountId: order.stripeAccountId, livemode: order.livemode,
    createdAt: iso(order.createdAt), updatedAt: iso(order.updatedAt), namesDeletedAt: iso(order.namesDeletedAt),
    reconciliationException: order.reconciliationException ? {
      code: order.reconciliationException.code, message: order.reconciliationException.message,
    } : null,
    disputes: (order.disputes || []).map(({ id, status, amount, currency }) => ({ id, status, amount, currency })),
    confirmationResends: confirmationResends(order),
  };
}
function dashboardUrl(order) {
  if (!/^acct_[A-Za-z0-9]+$/.test(order.stripeAccountId || '')) return null;
  const base = `https://dashboard.stripe.com/${order.stripeAccountId}/${order.livemode ? '' : 'test/'}`;
  if (/^pi_[A-Za-z0-9]+$/.test(order.stripePaymentIntentId || '')) return `${base}payments/${order.stripePaymentIntentId}`;
  if (/^cs_[A-Za-z0-9_]+$/.test(order.stripeSessionId || '')) return `${base}checkout/sessions/${order.stripeSessionId}`;
  return null;
}

async function readOrderTickets(db, order, get) {
  const ids = Array.isArray(order.ticketIds) ? order.ticketIds.slice(0, 20) : [];
  const snaps = await Promise.all(ids.map((id) => get(db.collection(TICKETS).doc(id))));
  return snaps.filter((snap) => snap.exists && snap.data().orderId === order.id)
    .map((snap) => ({ ...snap.data(), id: snap.id }));
}

/**
 * Check the order against the view the operator confirmed. Required for
 * every action but the attendee correction, whose field-level `expected`
 * merge is its own guard.
 */
async function confirmOrder({ db, tx, order, body, required = true }) {
  if (!required && body.expectedVersion === undefined) return undefined;
  const tickets = await readOrderTickets(db, order, (ref) => tx.get(ref));
  requireConfirmation(body.expectedVersion, reviewedOrder(order), tickets);
  return { order, tickets };
}

function publicAudit(snap) {
  const row = snap.data();
  return {
    id: snap.id, action: row.action, actorUid: row.actorUid || row.uid, actorEmail: row.actorEmail || null, at: iso(row.at), reason: row.reason || null, ticketIds: row.ticketIds || [],
    ...(row.action === 'ticketing.admitted-wrong-day' ? { dayIds: row.details.dayIds, day: row.details.day } : {}),
  };
}

async function readOrderDetail({ db, provider, orderId }) {
  const { order, tickets } = await db.runTransaction(async (tx) => {
    const order = requireOrder(await tx.get(db.collection(ORDERS).doc(idOf(orderId, 'Order'))), provider);
    return { order, tickets: await readOrderTickets(db, order, (ref) => tx.get(ref)) };
  });
  const { noticeResend } = require('./commerceEmail.cjs');
  const logs = await db.collection(AUDIT).where('orderId', '==', order.id).orderBy('at', 'desc').limit(50).get();
  return {
    confirmationVersion: confirmationVersion(reviewedOrder(order), tickets),
    order: publicOrder(order),
    tickets: tickets.map((ticket) => staffTicket(ticket, ticket.id)),
    audit: logs.docs.map((snap) => ({ ...publicAudit(snap), resend: noticeResend({ id: snap.id, row: snap.data(), order, tickets }) })),
    stripeDashboardUrl: dashboardUrl(order),
  };
}

function requireImported(snap) {
  if (!snap.exists || !isImported(snap.data())) fail(404, 'not-found', 'Ticket not found.');
  return snap.data();
}

/** One imported ticket for staff. It has no order here, so the ticket itself is what a change confirms. */
async function readImportedTicket({ db, ticketId }) {
  const ref = db.collection(TICKETS).doc(idOf(ticketId, 'Ticket'));
  const ticket = requireImported(await ref.get());
  const logs = await db.collection(AUDIT).where('docPath', '==', ref.path).get();
  return {
    confirmationVersion: confirmationVersion(ref.path, ticket),
    ticket: staffTicket(ticket, ref.id),
    audit: logs.docs.map(publicAudit).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 50),
  };
}

async function readCatalog({ db, provider }) {
  const [[catalogSnap, inventorySnap, connectionSnap], ...imported] = await Promise.all([
    db.getAll(
      db.collection(CATALOG).doc('current'), db.collection(INVENTORY).doc('current'),
      db.collection(CATALOG).doc(CONNECTION),
    ),
    // The capacity counts what this site sold, so an organizer must see how many people the list adds.
    // One count for each status: two equal signs need no index of their own.
    ...ADMITTING.map((status) => db.collection(TICKETS).where('provider', '==', 'manual').where('status', '==', status).count().get()),
  ]);
  const { ended, reconnect } = connectionSnap.data() || {};
  return {
    importedTickets: imported.reduce((sum, snap) => sum + snap.data().count, 0),
    provider: provider.name, mode: provider.livemode ? 'live' : 'test',
    connectionEnded: ended === true,
    // `ready` waits for the next two-minute check, which is still the same step for an organizer.
    reconnect: { ready: 'moving' }[reconnect?.state] || reconnect?.state || null,
    // What Stripe wanted at that check, before it allows payments.
    missing: reconnect?.missing || [],
    catalog: catalogSnap.exists ? catalogSnap.data() : null,
    inventory: inventorySnap.exists ? inventorySnap.data() : { eventId: provider.externalEventId, held: 0, sold: 0, types: {} },
  };
}

async function saveCatalog({ db, provider, actor, body, now }) {
  const { validateTicketCatalog } = require('shared/ticketCommerce');
  const verdict = validateTicketCatalog(body.catalog);
  // Each issue keeps its field path (`ticketTypes.0.maxPerOrder`), so the
  // admin client can mark the field (adminApi fieldErrorsOf, #1431).
  if (!verdict.ok) fail(400, 'bad-request', `Invalid catalog: ${verdict.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}`);
  if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0) fail(400, 'bad-request', 'A catalog revision is required.');
  const logRef = auditRef(db);
  await db.runTransaction(async (tx) => {
    await requireWrites(db, tx);
    const ref = db.collection(CATALOG).doc('current');
    const [oldSnap, invSnap, eventSnap] = await Promise.all([
      tx.get(ref), tx.get(db.collection(INVENTORY).doc('current')), tx.get(db.collection('config').doc('event')),
    ]);
    const old = oldSnap.exists ? oldSnap.data() : null;
    const inventory = normalizeInventory(invSnap.data(), provider.externalEventId);
    if ((old?.revision || 0) !== body.expectedRevision) fail(409, 'conflict', 'The catalog changed. Reload it before saving.');
    const next = verdict.value;
    const eventDayIds = new Set((eventSnap.data()?.days || []).map((day) => day?.id));
    next.ticketTypes.forEach((type, index) => {
      if (type.dayIds?.some((id) => !eventDayIds.has(id))) {
        fail(400, 'bad-request', `Invalid catalog: ticketTypes.${index}.dayIds: A chosen day is no longer an event day. Choose the days again.`);
      }
    });
    if (old && old.currency !== next.currency) fail(409, 'conflict', 'Keep the event currency unchanged. Use a separate deployment for another currency.');
    // Each refusal names its field path so the catalog form can mark it (#2616).
    const taken = inventory.held + inventory.sold;
    if (next.capacity < taken) fail(400, 'bad-request', `Invalid catalog: capacity: Use at least ${taken}, the seats already held or sold.`);
    for (const [id, used] of Object.entries(inventory.types || {})) {
      const index = next.ticketTypes.findIndex((candidate) => candidate.id === id);
      const typeTaken = (used.held || 0) + (used.sold || 0);
      if (typeTaken > 0 && index < 0) fail(400, 'bad-request', 'Invalid catalog: ticketTypes: Keep every ticket type that has held or sold seats.');
      if (typeTaken > 0 && next.ticketTypes[index].capacity < typeTaken) {
        fail(400, 'bad-request', `Invalid catalog: ticketTypes.${index}.capacity: Use at least ${typeTaken}, the seats of this type already held or sold.`);
      }
    }
    for (const [id, used] of Object.entries(inventory.addOns || {})) {
      const index = next.addOns.findIndex((candidate) => candidate.id === id);
      const addOnTaken = used.held + used.sold;
      if (addOnTaken > 0 && index < 0) fail(400, 'bad-request', 'Invalid catalog: addOns: Keep every add-on that has held or sold units. Turn an add-on off instead of removing it.');
      const capacity = addOnTaken > 0 ? next.addOns[index].capacity : null;
      if (capacity !== null && capacity < addOnTaken) {
        fail(400, 'bad-request', `Invalid catalog: addOns.${index}.capacity: Use at least ${addOnTaken}, the units of this add-on already held or sold.`);
      }
    }
    tx.set(ref, { ...next, revision: body.expectedRevision + 1, updatedAt: now(), updatedBy: actor.uid });
    audit(tx, logRef, { action: 'catalog-saved', actor, now, details: { revision: body.expectedRevision + 1 } });
  });
  return readCatalog({ db, provider });
}

async function pauseSales({ db, provider, actor, body, now }) {
  if (typeof body.paused !== 'boolean') fail(400, 'bad-request', 'Choose whether ticket sales are paused.');
  const reason = reasonOf(body);
  const logRef = auditRef(db);
  await db.runTransaction(async (tx) => {
    await requireWrites(db, tx);
    const ref = db.collection(CATALOG).doc('current');
    const snap = await tx.get(ref);
    if (!snap.exists) fail(404, 'not-found', 'Set up the ticket catalog first.');
    const catalog = snap.data();
    if ((catalog.salesPaused === true) === body.paused) return;
    requireSeen({
      seen: body.expectedRevision,
      current: catalog.revision || 0,
      now: () => `Ticket sales are ${catalog.salesPaused === true ? 'paused' : 'not paused'} now. Go back and check the ticket settings, then try again.`,
    });
    tx.update(ref, { salesPaused: body.paused, revision: (catalog.revision || 0) + 1, updatedAt: now(), updatedBy: actor.uid });
    audit(tx, logRef, { action: body.paused ? 'sales-paused' : 'sales-resumed', actor, now, reason });
  });
  return readCatalog({ db, provider });
}

// Letters that NFKD keeps whole. Staff at a door type them on a plain keyboard.
const PLAIN_LETTERS = { ł: 'l', ø: 'o', đ: 'd', ð: 'd', ħ: 'h', ı: 'i', ß: 'ss', æ: 'ae', œ: 'oe', þ: 'th' };

/** A name as staff type it: "Łukasz O’Brien-Núñez" and "lukasz obrien nunez" are the same. */
function foldName(value) {
  return value.normalize('NFKD').toLowerCase().replace(/[łøđðħıßæœþ]/g, (letter) => PLAIN_LETTERS[letter])
    .replace(/[\u0300-\u036f'’‘ʼ`´]/g, '').replace(/[\s,.\-‐‑–]+/g, ' ').trim();
}

function matchesFilters(row, body, kind) {
  if (kind === 'orders') {
    if (body.paymentStatus && body.paymentStatus !== row.paymentStatus) return false;
    if (body.refundStatus && body.refundStatus !== (row.refundStatus || 'none')) return false;
    if (body.status && body.status !== row.status) return false;
  } else {
    if (body.ticketTypeId && body.ticketTypeId !== row.ticketTypeId) return false;
    if (body.status && body.status !== row.status) return false;
    if (body.claimState === 'claimed' && !row.claimedByUid) return false;
    if (body.claimState === 'unclaimed' && row.claimedByUid) return false;
    if (body.checkInState === 'checked_in' && !row.checkedInAt) return false;
    if (body.checkInState === 'not_checked_in' && row.checkedInAt) return false;
  }
  const search = textOf(body.search, 150).toLowerCase();
  if (!search || [row.id, row.externalId, row.orderId, row.purchaserEmail, row.email]
    .some((value) => typeof value === 'string' && value.toLowerCase().includes(search))) return true;
  const words = foldName(search).split(' ').filter(Boolean);
  const name = foldName(`${row.firstName || ''} ${row.lastName || ''}`);
  return words.length > 0 && words.every((word) => name.includes(word));
}

// Orders list by creation time, newest first unless `created` is 'oldest',
// with the document id breaking ties; every order is written with createdAt
// (stripeCheckout.cjs). The (provider, createdAt, __name__) indexes are in
// firestore.indexes.json. An order cursor is { createdAt, id } of that row.
function orderPage(query, body) {
  const created = body.created === undefined ? 'newest' : body.created;
  if (created !== 'newest' && created !== 'oldest') fail(400, 'bad-request', 'Sort orders by newest or oldest.');
  const direction = created === 'newest' ? 'desc' : 'asc';
  query = query.orderBy('createdAt', direction).orderBy('__name__', direction);
  if (!body.cursor) return query;
  const { createdAt, id } = body.cursor;
  const at = typeof createdAt === 'string' ? new Date(createdAt) : null;
  if (!at || Number.isNaN(at.getTime())) fail(400, 'bad-request', 'Page reference must come from the previous page.');
  return query.startAfter(at, idOf(id, 'Page reference'));
}

// A read takes MAX_SCAN records, and a search or filter reads on until the page
// is full or every record is read, so an empty answer means that nobody
// matches. This needs no index for each combination of filters. The cursor is
// the last examined row, including when filters skip it.
async function listCommerce({ db, provider, body, kind }) {
  const limit = body.limit === undefined ? 25 : Number(body.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) fail(400, 'bad-request', `Choose a page size from 1 to ${MAX_PAGE}.`);
  const isOrders = kind === 'orders';
  const pageAfter = (cursor) => {
    if (isOrders) return orderPage(db.collection(ORDERS).where('provider', '==', 'stripe'), { ...body, cursor });
    const query = db.collection(TICKETS).where('provider', 'in', ['stripe', 'manual']).orderBy('externalId');
    return cursor ? query.startAfter(idOf(cursor, 'Page reference')) : query;
  };
  const rows = [];
  let last = body.cursor;
  let more;
  const orderCache = new Map();
  do {
    const snap = await pageAfter(last).limit(MAX_SCAN + 1).get();
    let examined = 0;
    for (const doc of snap.docs.slice(0, MAX_SCAN)) {
      const row = { ...doc.data(), id: doc.id };
      examined += 1;
      last = isOrders ? { createdAt: iso(row.createdAt), id: doc.id } : row.externalId || doc.id;
      // Before the scope check, which reads the ticket's order.
      if (!matchesFilters(row, body, kind)) continue;
      let inScope = false;
      if (isOrders) inScope = scopeMatches(row, provider);
      else if (isImported(row)) inScope = true;
      else if (safeDocId(row.orderId)) {
        if (!orderCache.has(row.orderId)) {
          const parent = await db.collection(ORDERS).doc(row.orderId).get();
          orderCache.set(row.orderId, parent.exists && scopeMatches(parent.data(), provider));
        }
        inScope = orderCache.get(row.orderId);
      }
      if (inScope) rows.push(isOrders ? publicOrder(row) : staffTicket(row, doc.id));
      if (rows.length >= limit) break;
    }
    more = snap.docs.length > examined;
  } while (more && rows.length < limit);
  return { [kind]: rows, nextCursor: more ? last : null };
}

// The buyer's organization: the checkout answer of the seats with the buyer's
// email (on the order until claimed, then in ticket_answers) when every one of
// them gives the same answer, else the organization on the buyer's account.
// Seats can share an email, and a blank answer may be the buyer's own.
async function buyerOrganization(db, order) {
  const email = normalizeEmail(order.purchaserEmail);
  const seats = (order.seats || []).filter((entry) => normalizeEmail(entry?.email) === email);
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const given = new Set();
  for (const seat of seats) {
    const answers = safeDocId(seat.externalId) ? await db.collection('ticket_answers').doc(seat.externalId).get() : null;
    given.add(text(seat.answers?.organization) || text(answers?.exists ? answers.data().answers?.organization : ''));
  }
  if (given.size === 1 && !given.has('')) return [...given][0];
  if (!safeDocId(order.purchaserUid)) return '';
  const profile = await db.collection('users').doc(order.purchaserUid).get();
  return text(profile.exists ? profile.data().organization : '');
}

async function listPromoRedemptions({ db, provider, body }) {
  const code = normalizePromoCode(body.code);
  if (!code) fail(400, 'bad-request', 'Choose a promo code.');
  let query = db.collection(ORDERS).where('promo.code', '==', code).orderBy('__name__');
  if (body.cursor) query = query.startAfter(idOf(body.cursor, 'Page reference'));
  const snapshot = await query.limit(MAX_PAGE + 1).get();
  const docs = snapshot.docs.slice(0, MAX_PAGE);
  const redemptions = [];
  for (const doc of docs) {
    const order = doc.data();
    if (!scopeMatches(order, provider) || !isOrderFulfilled(order)) continue;
    // Each discounted line stores its original price at checkout. Current
    // catalog names and current promo eligibility can change independently.
    const types = (order.lines || []).filter((line) => Object.hasOwn(line, 'listUnitAmount')).map((line) => ({
      id: line.ticketTypeId, name: line.name || line.ticketClass || line.ticketTypeId, quantity: line.quantity,
    }));
    const count = types.reduce((sum, type) => sum + type.quantity, 0);
    if (!count || count !== order.promo.discountedSeats) {
      fail(409, 'promo-report-incomplete', 'A completed order is missing its promo ticket breakdown.');
    }
    redemptions.push({ orderId: doc.id, purchaserEmail: order.purchaserEmail || '', purchaserOrganization: await buyerOrganization(db, order), count, types });
  }
  return { redemptions, nextCursor: snapshot.docs.length > docs.length ? docs.at(-1).id : null };
}

/** The attendee fields the correction form opened, compared as the save writes them. */
function openedAttendee(expected) {
  if (expected === undefined) return undefined;
  if (!expected || typeof expected !== 'object' || Array.isArray(expected)) fail(400, 'bad-request', 'expected: must be an object');
  const trim = (value) => (typeof value === 'string' ? value.trim() : value);
  return { email: trim(expected.email)?.toLowerCase(), firstName: trim(expected.firstName), lastName: trim(expected.lastName) };
}

async function correctAttendee({ db, provider, actor, body, now }) {
  const ticketId = idOf(body.ticketId, 'Ticket');
  const reason = reasonOf(body);
  const email = textOf(body.email, 254).toLowerCase();
  if (!EMAIL_RE.test(email)) fail(400, 'bad-request', 'Enter a valid attendee email.');
  const firstName = textOf(body.firstName, 100);
  const lastName = textOf(body.lastName, 100);
  const expected = openedAttendee(body.expected);
  const logRef = auditRef(db);
  let orderId;
  await db.runTransaction(async (tx) => {
    await requireWrites(db, tx);
    const ref = db.collection(TICKETS).doc(ticketId);
    const snap = await tx.get(ref);
    const ticket = snap.exists ? snap.data() : {};
    const imported = isImported(ticket);
    if (!imported && ticket.provider !== 'stripe') fail(404, 'not-found', 'Ticket not found.');
    orderId = imported ? null : idOf(ticket.orderId, 'Order');
    const orderRef = imported ? null : db.collection(ORDERS).doc(orderId);
    const order = imported ? null : requireOrder(await tx.get(orderRef), provider);
    if (order) {
      if (!order.ticketIds?.includes(ticketId)) fail(404, 'not-found', 'Ticket not found.');
      await confirmOrder({ db, tx, order, body, required: false });
    }
    // `expected` holds the email and names the form opened. Omitted: last save wins.
    const changes = mergeOpenedFields({
      sent: { email, firstName: firstName || null, lastName: lastName || null }, expected, stored: ticket, comparable: (value) => value || null,
    });
    // A spreadsheet can leave a name out, and then it can stay empty.
    if (!changes.firstName && !(imported && !ticket.firstName)) fail(400, 'bad-request', 'Enter the attendee first name.');
    if (!changes.lastName && !(imported && !ticket.lastName)) fail(400, 'bad-request', 'Enter the attendee last name.');
    if (changes.email !== ticket.email && (ticket.claimedByUid || ticket.checkedInAt)) {
      fail(409, 'conflict', 'A claimed or checked-in ticket cannot change owners. Correct the name or use the organizer support process.');
    }
    tx.update(ref, { ...changes, updatedAt: now() });
    // A new email is a new person: registration answers given for the first
    // one (ADR 0008 §5) never pass to them. A name fix keeps the answers.
    const newHolder = changes.email !== ticket.email;
    if (newHolder) tx.delete(db.collection(HOLDS).doc(ticketId));
    if (order) tx.update(orderRef, {
      seats: (order.seats || []).map((seat) => {
        if (seat.externalId !== ticketId) return seat;
        const { answers, ...rest } = seat;
        return newHolder || answers === undefined ? { ...rest, ...changes } : { ...rest, answers, ...changes };
      }),
      updatedAt: now(),
    });
    audit(tx, logRef, { action: 'attendee-corrected', actor, now, orderId, ticketIds: [ticketId], reason, docPath: imported ? ref.path : null });
  });
  return orderId ? readOrderDetail({ db, provider, orderId }) : readImportedTicket({ db, ticketId });
}

/** Take admission from an imported ticket. It has no order, so no seat, add-on or refund changes with it. */
async function cancelImportedTicket({ db, actor, body, now }) {
  confirm(body);
  const ticketId = idOf(body.ticketId, 'Ticket');
  const reason = reasonOf(body);
  const logRef = auditRef(db);
  await db.runTransaction(async (tx) => {
    await requireWrites(db, tx);
    const ref = db.collection(TICKETS).doc(ticketId);
    const ticket = requireImported(await tx.get(ref));
    requireConfirmation(body.expectedVersion, ref.path, ticket);
    if (!ADMITTING.includes(ticket.status)) fail(409, 'conflict', 'This ticket is already cancelled or refunded.');
    if (ticket.checkedInAt && actor.tier !== 'operator') fail(403, 'forbidden', 'An operator must change admission for a checked-in ticket.');
    tx.update(ref, { status: 'cancelled', cancelledAt: now(), cancelledByUid: actor.uid, cancellationReason: reason, updatedAt: now() });
    audit(tx, logRef, { action: 'tickets-cancelled', actor, now, ticketIds: [ticketId], reason, docPath: ref.path });
  });
  return readImportedTicket({ db, ticketId });
}

/** Add-ons to remove while their tickets keep admission: `[{ ticketId, addOnId }]`. */
function selectedAddOns(body) {
  if (body.addOns === undefined) return [];
  if (!Array.isArray(body.addOns) || body.addOns.length > MAX_ADD_ON_PICKS) fail(400, 'bad-request', `Select at most ${MAX_ADD_ON_PICKS} add-ons.`);
  const picks = body.addOns.map((pick) => ({ ticketId: idOf(pick?.ticketId, 'Ticket'), addOnId: idOf(pick?.addOnId, 'Add-on') }));
  if (new Set(picks.map((pick) => `${pick.ticketId}/${pick.addOnId}`)).size !== picks.length) fail(400, 'bad-request', 'Select each add-on only once.');
  return picks;
}

function selectedTickets(body, allowEmpty = false) {
  if (!Array.isArray(body.ticketIds) || body.ticketIds.length > 20 || (!allowEmpty && body.ticketIds.length === 0)) {
    fail(400, 'bad-request', 'Select between 1 and 20 tickets.');
  }
  const ids = body.ticketIds.map((id) => idOf(id, 'Ticket'));
  if (new Set(ids).size !== ids.length) fail(400, 'bad-request', 'Select each ticket only once.');
  return ids;
}

async function changeAdmission({ db, provider, actor, body, now, allocate = false }) {
  confirm(body);
  const orderId = idOf(body.orderId, 'Order');
  const reason = reasonOf(body);
  const preserve = allocate && body.preserveAdmission === true;
  const addOnPicks = selectedAddOns(body);
  const ids = selectedTickets(body, preserve || addOnPicks.length > 0);
  if (preserve && ids.length !== 0) fail(400, 'bad-request', 'Choose either keeping admission or selecting tickets to remove.');
  if (addOnPicks.some((pick) => ids.includes(pick.ticketId))) fail(400, 'bad-request', 'A removed ticket already removes its add-ons.');
  if (allocate && !preserve && ids.length === 0) fail(400, 'bad-request', 'A refund for add-ons only keeps admission. Choose keeping admission.');
  const refundId = allocate ? idOf(body.refundId, 'Refund') : null;
  const logRef = auditRef(db);
  await db.runTransaction(async (tx) => {
    await requireWrites(db, tx);
    const orderRef = db.collection(ORDERS).doc(orderId);
    const order = requireOrder(await tx.get(orderRef), provider);
    if (order.inventoryState !== 'sold') fail(409, 'conflict', 'Only completed orders have admission tickets to change.');
    const addOnTicketIds = [...new Set(addOnPicks.map((pick) => pick.ticketId))];
    if ([...ids, ...addOnTicketIds].some((id) => !order.ticketIds?.includes(id))) fail(404, 'not-found', 'A selected ticket does not belong to this order.');
    const refs = ids.map((id) => db.collection(TICKETS).doc(id));
    const addOnRefs = addOnTicketIds.map((id) => db.collection(TICKETS).doc(id));
    const [snaps, addOnSnaps] = await Promise.all([
      Promise.all(refs.map((ref) => tx.get(ref))), Promise.all(addOnRefs.map((ref) => tx.get(ref))),
    ]);
    if ([...snaps, ...addOnSnaps].some((snap) => !snap.exists || snap.data().orderId !== orderId)) fail(404, 'not-found', 'A selected ticket could not be found.');
    for (const pick of addOnPicks) {
      const ticket = addOnSnaps[addOnTicketIds.indexOf(pick.ticketId)].data();
      if (!(ticket.addOns || []).some((addOn) => addOn.id === pick.addOnId)) fail(404, 'not-found', 'A selected add-on is not on its ticket.');
    }
    await confirmOrder({ db, tx, order, body });
    if ([...snaps, ...addOnSnaps].some((snap) => snap.data().checkedInAt) && actor.tier !== 'operator') fail(403, 'forbidden', 'An operator must change admission for a checked-in ticket.');
    let patch = { updatedAt: now() };
    if (allocate) {
      const refund = (order.refunds || []).find((candidate) => candidate.id === refundId);
      if (!refund || refund.status !== 'succeeded' || refund.currency !== order.currency) {
        fail(409, 'conflict', 'Reconcile a successful refund in this currency before allocating tickets.');
      }
      if (order.refundStatus === 'full' && preserve) fail(409, 'conflict', 'A fully refunded order cannot keep valid admission.');
      if (Object.prototype.hasOwnProperty.call(order.refundAllocations || {}, refundId)) {
        fail(409, 'conflict', 'This refund already has an admission decision. Review the audit trail.');
      }
      patch = {
        ...patch,
        refundAllocations: { ...order.refundAllocations, [refundId]: ids },
        refundAllocationDecisions: { ...order.refundAllocationDecisions, [refundId]: {
          preserveAdmission: preserve, actorUid: actor.uid, at: now(), reason, ...(addOnPicks.length ? { addOns: addOnPicks } : {}),
        } },
      };
      const stillUnallocated = (order.refunds || []).some((refund) => refund.status === 'succeeded' &&
        !Object.prototype.hasOwnProperty.call(patch.refundAllocations, refund.id));
      if (!stillUnallocated && order.reconciliationException?.code === 'refund-allocation-required') patch.reconciliationException = null;
    }
    snaps.forEach((snap, index) => {
      const ticket = snap.data();
      if (ticket.status === 'refunded' || (ticket.status === 'cancelled' && !allocate)) return;
      tx.update(refs[index], {
        status: allocate ? 'refunded' : 'cancelled', cancelledAt: ticket.cancelledAt || now(),
        cancelledByUid: actor.uid, cancellationReason: reason, updatedAt: now(),
      });
    });
    addOnSnaps.forEach((snap, index) => {
      const removed = new Set(addOnPicks.filter((pick) => pick.ticketId === addOnTicketIds[index]).map((pick) => pick.addOnId));
      tx.update(addOnRefs[index], {
        addOns: snap.data().addOns.map((addOn) => (removed.has(addOn.id) && addOn.status !== 'refunded'
          ? { ...addOn, status: allocate ? 'refunded' : 'cancelled' } : addOn)),
        updatedAt: now(),
      });
    });
    tx.update(orderRef, patch);
    audit(tx, logRef, {
      action: allocate ? 'refund-allocated' : 'tickets-cancelled', actor, now, orderId, ticketIds: ids, reason,
      details: { ...(allocate ? { refundId, preserveAdmission: preserve } : {}), ...(addOnPicks.length ? { addOns: addOnPicks } : {}) },
    });
  });
  return readOrderDetail({ db, provider, orderId });
}

/**
 * Give back the seats an unpaid order under review still holds (operator
 * only). An order whose checkout outcome is unknown stays in 'exception'
 * with its seats held, and nothing else releases it: it kept the seats, its
 * promo code uses, and the buyer's lock on new orders. This is the release
 * an expired checkout gets, done by hand with a reason. If the buyer did pay
 * after all, reconciliation flags 'payment-after-capacity-release' for review.
 */
// A comp ticket of this type for this email, from any issue path: by hand, by
// this CSV import or by an earlier one with other order keys. An admitting
// ticket wins over a cancelled or refunded one. One email holds few tickets,
// so the lookup reads all of them.
async function heldComp({ db, provider, email, ticketTypeId }) {
  const snap = await db.collection(TICKETS).where('email', '==', email).get();
  let ended = null;
  for (const doc of snap.docs) {
    const ticket = doc.data();
    if (ticket.ticketTypeId !== ticketTypeId || !safeDocId(ticket.orderId)) continue;
    const order = await db.collection(ORDERS).doc(ticket.orderId).get();
    if (!order.exists || order.data().source !== 'comp' || !scopeMatches(order.data(), provider)) continue;
    if (ADMITTING.includes(ticket.status)) return { orderId: ticket.orderId, admits: true };
    ended ||= { orderId: ticket.orderId, admits: false };
  }
  return ended;
}

// Each CSV row is its own comp order (createCompOrder keys it by email and
// ticket type), so a failed row never blocks the others and a rerun reports
// the rows already issued instead of issuing them again.
async function issueCompCsv({ actor, body, log, ...deps }) {
  confirm(body);
  const reason = reasonOf(body);
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!rows.length || rows.length > COMP_CSV_BATCH || rows.some((entry) => !Number.isSafeInteger(entry?.row) || entry.row < 1)) {
    fail(400, 'bad-request', `Send between 1 and ${COMP_CSV_BATCH} numbered CSV rows.`);
  }
  const { createCompOrder } = require('./stripeCheckout.cjs');
  const results = [];
  for (const { row, ticketTypeId, attendee } of rows) {
    try {
      const email = normalizeEmail(attendee?.email);
      const held = email && typeof ticketTypeId === 'string' ? await heldComp({ ...deps, email, ticketTypeId }) : null;
      // A cancelled or refunded comp is reported, not replaced: a CSV replacement
      // would need a second order key per email and ticket type. Staff issue the
      // replacement by hand (coordinator ruling on review, Nov. 30, 2026).
      if (held) {
        results.push(held.admits ? { row, status: 'existing', orderId: held.orderId } : {
          row, status: 'failed', orderId: held.orderId,
          message: 'This email’s complimentary ticket of this type was cancelled or refunded. Issue a replacement by hand if it is still needed.',
        });
        continue;
      }
      const created = await createCompOrder({
        ...deps, actorUid: actor.uid, ticketTypeId, attendees: [attendee], reason, csvUpload: true, expectedRevision: body.expectedRevision,
      });
      results.push({ row, status: created.created ? 'issued' : 'existing', orderId: created.orderId });
    } catch (error) {
      const known = ORGANIZER_ERRORS.has(error) || (Number.isInteger(error.status) && error.status >= 400 && error.status < 500);
      if (!known) log.error('complimentary CSV row failed', { code: error?.code || 'internal' });
      // An unrecognized error can follow a commit that landed, so its outcome is unknown.
      results.push(known ? { row, status: 'failed', message: error.message }
        : { row, status: 'unknown', message: 'Ticketing could not confirm this row. Upload the same file again to learn its outcome.' });
    }
  }
  return { results };
}

/** The checks a release passes, read in `tx`: before Stripe is touched, and again when it commits. */
async function requireReleasable({ db, tx, order, body }) {
  await confirmOrder({ db, tx, order, body });
  if (order.inventoryState !== 'held') fail(409, 'conflict', 'This order holds no seats.');
  if (order.paymentStatus === 'succeeded') fail(409, 'conflict', 'This order is paid. Reconcile it instead.');
  if (order.status !== 'exception') fail(409, 'conflict', 'Only an order that needs review is released by hand. Checkout releases other holds when they expire.');
}

/**
 * Close the order's Stripe checkout page before its seats are released
 * (#1790). Without this the buyer could pay the old page after starting a
 * new order, and that payment was only flagged. An order with no stored
 * session id has a page nobody holds: its address reaches the buyer only
 * through the stored order (stripeCheckout.cjs recoverCheckoutAttempt).
 * Resolves to the session id, or null when the order has none.
 */
async function closeCheckoutPage({ provider, sessionId }) {
  if (!sessionId) return null;
  try {
    await provider.expireCheckoutSession(sessionId);
  } catch {
    // Stripe refuses to expire a page that already ended; the read decides.
  }
  let session = null;
  try {
    session = await provider.retrieveCheckoutSession(sessionId);
  } catch {
    session = null;
  }
  if (session?.status === 'complete' || session?.payment_status === 'paid') {
    fail(409, 'conflict', 'The buyer paid through this order\'s checkout page. Reconcile the order instead.');
  }
  if (session?.status !== 'expired') {
    fail(503, 'stripe-unavailable', 'Stripe did not confirm that this order\'s checkout page is closed, so the seats stay held. Try again.');
  }
  return sessionId;
}

async function releaseHold({ db, provider, actor, body, now }) {
  if (body.confirmed !== true) fail(400, 'confirmation-required', 'Confirm that the buyer has not paid for this order.');
  const orderId = idOf(body.orderId, 'Order');
  const reason = reasonOf(body);
  const logRef = auditRef(db);
  const orderRef = db.collection(ORDERS).doc(orderId);
  // A release that would be refused never closes the buyer's page.
  const sessionId = await db.runTransaction(async (tx) => {
    await requireWrites(db, tx);
    const order = requireOrder(await tx.get(orderRef), provider);
    await requireReleasable({ db, tx, order, body });
    return order.stripeSessionId || null;
  });
  const closedSessionId = await closeCheckoutPage({ provider, sessionId });
  await db.runTransaction(async (tx) => {
    await requireWrites(db, tx);
    const order = requireOrder(await tx.get(orderRef), provider);
    await requireReleasable({ db, tx, order, body });
    if ((order.stripeSessionId || null) !== closedSessionId) fail(409, 'conflict', 'This order changed. Reload it and try again.');
    const inventoryRef = db.collection(INVENTORY).doc('current');
    const inventorySnap = await tx.get(inventoryRef);
    const promoSnap = order.promo?.code ? await tx.get(promoRef(db, order.promo.code)) : null;
    const transition = inventoryTransitionPatch({ order, inventory: inventorySnap.data(), to: 'released' });
    const at = now();
    const promoUse = releasedPromoUse(promoSnap, order, at);
    tx.set(inventoryRef, transition.inventory);
    if (promoUse) tx.set(promoRef(db, order.promo.code), promoUse, { merge: true });
    tx.update(orderRef, { ...transition.orderPatch, holdReleased: { at, byUid: actor.uid, reason }, updatedAt: at });
    audit(tx, logRef, { action: 'hold-released', actor, now, orderId, reason });
  });
  return readOrderDetail({ db, provider, orderId });
}

/** Send the failed email of one audit row again, and answer with the order as it is now. */
async function resendNotice({ db, provider, actor, body, now, getConfig, env, sendEmail }) {
  const orderId = idOf(body.orderId, 'Order');
  const noticeId = idOf(body.noticeId, 'Email');
  if (!Number.isSafeInteger(body.seenRound) || body.seenRound < 0) fail(400, 'bad-request', 'Reload the order, then send the email again.');
  const { order, tickets } = await db.runTransaction(async (tx) => {
    const current = requireOrder(await tx.get(db.collection(ORDERS).doc(orderId)), provider);
    // The view that staff pressed from: its address is where the email goes.
    return confirmOrder({ db, tx, order: current, body });
  });
  const outcome = await require('./commerceEmail.cjs').resendOrderNotice({
    db, order, tickets, noticeId, seenRound: body.seenRound, confirmed: body.confirmed === true, actorUid: actor.uid, getConfig, sendEmail, env, now,
  });
  if (outcome === 'nothing') fail(409, 'resend-nothing', 'Nothing was sent now. The order changed, or this email was sent again, since you opened the order. Refresh the order.');
  if (outcome === 'confirm') fail(409, 'resend-confirm', 'This email may have arrived. Confirm that you want to send it again.');
  return { ...await readOrderDetail({ db, provider, orderId }), outcome };
}

/** How many valid tickets name one event day: what a move of that day changes. */
async function countDayTickets({ db, body }) {
  if (typeof body.dayId !== 'string' || !body.dayId) fail(400, 'bad-request', 'Choose an event day.');
  const tickets = await db.collection('tickets').where('dayIds', 'array-contains', body.dayId).select('status').get();
  return { count: tickets.docs.filter((doc) => doc.data().status === 'valid').length };
}

function createTicketingCommerceAdminHandler({ db, provider, auth, getConfig, now = () => new Date(), sendConfirmations, sendEmail, env = process.env, log = console, fetchImpl, consoleOrigin }) {
  return async function ticketingCommerceAdmin(req, res) {
    res.set('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') { res.set('Allow', 'POST'); return sendError(res, 405, 'method-not-allowed', 'Use POST.'); }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = body.action || 'catalog';
    const actor = await requireAdmin({ db, auth, getConfig }, req, { tier: OPERATOR_ACTIONS.has(action) ? 'operator' : 'staff', view: READ_ACTIONS.has(action) });
    if (!actor.ok) return sendError(res, actor.status, actor.code, actor.message);
    const first = provider?.name === 'manual' && FIRST_STRIPE_ACTIONS.has(action);
    if (provider?.name !== 'stripe' && !first) return sendError(res, 409, 'provider-unavailable', 'Native ticket sales are not configured for this event.');
    if (!ACTIONS.has(action)) return sendError(res, 400, 'bad-request', 'Choose a supported ticketing action.');
    try {
      if (!READ_ACTIONS.has(action)) {
        const policy = await checkDemoWrites({ db });
        if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);
      }
      const deps = { db, provider, actor, body, now, getConfig, env };
      const consoleDeps = { fetchImpl, consoleOrigin, log };
      let result;
      if (action === 'catalog') result = await readCatalog(deps);
      else if (action === 'saveCatalog') result = await saveCatalog(deps);
      else if (action === 'pauseSales') result = await pauseSales(deps);
      else if (action === 'stripeStart') result = await readStripeStart({ ...deps, consoleDeps });
      else if (action === 'startStripe') {
        result = await startReconnect({ ...deps, allowedOrigins: eventAllowedOrigins(env), consoleDeps });
      } else if (action === 'finishStripe') {
        const logRef = auditRef(db);
        const connected = await finishReconnect({
          ...deps, consoleDeps, audit: (tx) => audit(tx, logRef, { action: first ? 'stripe-connected' : 'stripe-connected-again', actor, now }),
        });
        result = { ...await (first ? readStripeStart({ ...deps, consoleDeps }) : readCatalog(deps)), connected };
      } else if (action === 'dayTickets') result = await countDayTickets(deps);
      else if (action === 'promoCodes') result = await listPromoCodes(deps);
      else if (action === 'promoRedemptions') result = await listPromoRedemptions(deps);
      else if (action === 'savePromoCode') result = await savePromoCode(deps);
      else if (action === 'deletePromoCode') result = await deletePromoCode(deps);
      else if (action === 'orders' || action === 'tickets') result = await listCommerce({ ...deps, kind: action });
      else if (action === 'order') result = await readOrderDetail({ ...deps, orderId: body.orderId });
      else if (action === 'importedTicket') result = await readImportedTicket({ db, ticketId: body.ticketId });
      else if (action === 'cancelImportedTicket') result = await cancelImportedTicket(deps);
      else if (action === 'updateAttendee') result = await correctAttendee(deps);
      else if (action === 'releaseHold') result = await releaseHold(deps);
      else if (action === 'cancelTickets' || action === 'allocateRefund') result = await changeAdmission({ ...deps, allocate: action === 'allocateRefund' });
      else if (action === 'issueCompCsv') result = await issueCompCsv({ ...deps, log });
      else if (action === 'issueComp') {
        confirm(body);
        const { createCompOrder } = require('./stripeCheckout.cjs');
        const created = await createCompOrder({
          ...deps, actorUid: actor.uid, ticketTypeId: body.ticketTypeId, attendees: body.attendees,
          requestId: body.requestId, reason: reasonOf(body), expectedRevision: body.expectedRevision,
        });
        const orderId = created.orderId || created.id || created.order?.id;
        result = await readOrderDetail({ ...deps, orderId });
      } else if (action === 'reconcile') {
        const orderId = idOf(body.orderId, 'Order');
        const logRef = auditRef(db);
        await db.runTransaction(async (tx) => {
          await requireWrites(db, tx);
          requireOrder(await tx.get(db.collection(ORDERS).doc(orderId)), provider);
          audit(tx, logRef, { action: 'reconciliation-requested', actor, now, orderId });
        });
        const reconciliation = await provider.reconcileOrder(orderId);
        if (reconciliation.complete !== true) {
          fail(409, 'order-refresh-incomplete', 'The payment check did not finish. Refresh the order again.');
        }
        result = await readOrderDetail({ ...deps, orderId });
      } else if (action === 'resend') {
        const orderId = idOf(body.orderId, 'Order');
        // The resend count the caller saw (#1790). Every press made from that
        // view, in any tab and by any staff member, is the same resend round
        // and shares its send-once keys; the next round needs a view that
        // shows this one.
        const seen = body.resendsSeen;
        if (!Number.isSafeInteger(seen) || seen < 0) fail(400, 'bad-request', 'Reload the order, then resend.');
        const orderRef = db.collection(ORDERS).doc(orderId);
        const { confirmedOrder, round } = await db.runTransaction(async (tx) => {
          const order = requireOrder(await tx.get(orderRef), provider);
          if (order.namesDeletedAt) fail(409, 'names-deleted', 'The names on this order were deleted, so there is nobody to email.');
          if (order.inventoryState !== 'sold') fail(409, 'conflict', 'Confirm payment before sending ticket information.');
          const rounds = confirmationResends(order);
          if (seen > rounds) fail(409, 'stale-confirmation', 'Reload the order, then resend.');
          const confirmed = await confirmOrder({ db, tx, order, body });
          if (rounds < seen + 1) tx.update(orderRef, { confirmationResends: seen + 1 });
          return { confirmedOrder: confirmed, round: seen + 1 };
        });
        const send = sendConfirmations || require('./commerceEmail.cjs').sendOrderConfirmations;
        result = await send({ db, getConfig, orderId, resendKey: `resend-${round}`, actorUid: actor.uid, now, env, confirmedOrder });
      } else if (action === 'resendNotice') result = await resendNotice({ ...deps, sendEmail });
      return res.status(200).json(result);
    } catch (error) {
      if (ORGANIZER_ERRORS.has(error) || (Number.isInteger(error.status) && error.status >= 400 && error.status < 500)) {
        return sendError(res, error.status, error.code || 'bad-request', error.message, error.details);
      }
      log.error('ticketing organizer operation failed', { action, code: error?.code || 'internal' });
      return sendError(res, 503, 'unavailable', 'Ticketing could not complete this action. Reload its current status before trying again.');
    }
  };
}

/**
 * Another ticket this person can use today, for the door to offer (#2454).
 * One buyer can use one address for several people, so the name must match
 * too. It is only a hint: its own check-in checks it in full.
 */
async function ticketForDay(db, tx, ticket, today, arrived) {
  if (!ticket.email) return null;
  const nameOf = (row) => [row.firstName, row.lastName].filter(Boolean).join(' ').toLowerCase();
  const rows = await tx.get(db.collection(TICKETS).where('email', '==', ticket.email).limit(MAX_PAGE));
  const other = rows.docs.map((snap) => ({ ...snap.data(), id: snap.id })).find((row) => row.id !== ticket.externalId
    && (isImported(row) || (row.provider === 'stripe' && row.eventId === ticket.eventId)) && row.status === 'valid' && nameOf(row) === nameOf(ticket)
    && (!row.dayIds || row.dayIds.includes(today)) && !arrived(row));
  return other ? { id: other.id, ticketClass: other.ticketClass || '' } : null;
}

const DOOR_PAGE = 500;
const DOOR_SHOWN = 20;

/**
 * People whose name, email or code holds the typed words, for staff at the
 * door. Every ticket is read, so an empty answer means nobody has that name.
 * The door sees the first letters of an address, enough to tell two people
 * with one name apart.
 */
async function findAtDoor({ db, provider, search, volunteer, now }) {
  if (!foldName(textOf(search, 150))) fail(400, 'bad-request', 'ticketId: Enter a name or a ticket code.');
  const event = (await db.collection('config').doc('event').get()).data();
  const at = now();
  const today = eventDayId(at, event);
  // A match on a part of an address or an order number tells a volunteer what the answer
  // hides, so only the whole address finds a person for them.
  const typed = normalizeEmail(textOf(search, 150));
  const searched = (row) => (volunteer
    ? { ...row, orderId: null, purchaserEmail: null, email: normalizeEmail(row.email) === typed ? row.email : null } : row);
  // One transaction reads one moment, so a ticket sold between two pages cannot slip past the search.
  const found = await db.runTransaction(async (tx) => {
    const rows = [];
    let last = null;
    do {
      let query = db.collection(TICKETS).where('provider', 'in', ['stripe', 'manual']).orderBy('externalId');
      if (last) query = query.startAfter(last);
      const { docs } = await tx.get(query.limit(DOOR_PAGE));
      for (const doc of docs) {
        const row = { ...doc.data(), id: doc.id };
        if ((isImported(row) || row.eventId === provider.externalEventId) && matchesFilters(searched(row), { search }, 'tickets')) rows.push(row);
      }
      last = docs.length === DOOR_PAGE ? docs.at(-1).data().externalId : null;
    } while (last);
    // The order says whose sale it is: a test sale or another Stripe account's ticket cannot be admitted here.
    const orderIds = [...new Set(rows.filter((row) => !isImported(row) && safeDocId(row.orderId)).map((row) => row.orderId))];
    const parents = orderIds.length ? await tx.getAll(...orderIds.map((id) => db.collection(ORDERS).doc(id))) : [];
    const ours = new Set(parents.filter((parent) => parent.exists && scopeMatches(parent.data(), provider)).map((parent) => parent.id));
    return rows.filter((row) => isImported(row) || ours.has(row.orderId));
  }, { readOnly: true });
  const nameOf = (row) => `${row.lastName || ''} ${row.firstName || ''}`;
  found.sort((a, b) => (a.status !== 'valid') - (b.status !== 'valid') || nameOf(a).localeCompare(nameOf(b)));
  return {
    today, more: found.length > DOOR_SHOWN,
    people: found.slice(0, DOOR_SHOWN).map((row) => {
      const mailbox = String(row.email || '').split('@')[0];
      return {
        id: row.id, firstName: row.firstName || '', lastName: row.lastName || '', ticketClass: row.ticketClass || '', status: row.status,
        emailStart: mailbox.slice(0, Math.max(1, Math.min(3, mailbox.length - 1))),
        arrivedAt: arrivalOnDay(row, at, event) ? iso(row.checkedInAt) : null,
        validToday: !row.dayIds || row.dayIds.includes(today),
      };
    }),
  };
}

/**
 * Who may take back the latest arrival: the person who recorded it, while the
 * ticket is valid and nobody checked it in again since, or an operator, who
 * gives a reason.
 */
function undoRight(actor, ticket) {
  const latest = arrivalsOf(ticket).at(-1);
  if (!latest) return null;
  if (latest.byUid === actor.uid && ticket.status === 'valid') return 'own';
  return actor.tier === 'operator' ? 'operator' : null;
}

// A phone without a network keeps its check-ins and sends them later (issue #2687).
const SCAN_ID = /^[0-9a-f]{32}$/;
const MAX_SCAN_AGE_S = 7 * 24 * 60 * 60;

/**
 * The phone's id for this check-in and the moment of the scan. The phone sends
 * an age, not a time, so a phone with a wrong clock still records the right moment.
 */
function scanOf(body, now) {
  const { scanId = null, secondsAgo = 0 } = body;
  if (scanId !== null && !(typeof scanId === 'string' && SCAN_ID.test(scanId))) fail(400, 'bad-request', 'This check-in could not be read. Check the ticket again.');
  if (!Number.isInteger(secondsAgo) || secondsAgo < 0 || secondsAgo > MAX_SCAN_AGE_S || (secondsAgo && !scanId)) {
    fail(400, 'bad-request', 'This check-in is too old to record. Check the ticket again.');
  }
  return { scanId, at: new Date(now().getTime() - secondsAgo * 1000), late: secondsAgo > 0 };
}

const DOOR_READ_ACTIONS = new Set(['today', 'findAtDoor']);

function createTicketingCheckInHandler({ db, provider, auth, getConfig, now = () => new Date(), log = console }) {
  return async function ticketingCheckIn(req, res) {
    res.set('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') { res.set('Allow', 'POST'); return sendError(res, 405, 'method-not-allowed', 'Use POST.'); }
    const body = req.body || {};
    const undo = body.action === 'undo';
    const actor = await requireAdmin({ db, auth, getConfig }, req, { tier: 'staff', door: true, view: DOOR_READ_ACTIONS.has(body.action) });
    if (!actor.ok) return sendError(res, actor.status, actor.code, actor.message);
    if (provider?.name !== 'stripe') return sendError(res, 409, 'provider-unavailable', 'Native check-in is not configured for this event.');
    const policy = await checkDemoWrites({ db });
    if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);
    try {
      if (body.action === 'today') {
        return res.status(200).json({ today: eventDayId(now(), (await db.collection('config').doc('event').get()).data()) });
      }
      if (body.action === 'findAtDoor') return res.status(200).json(await findAtDoor({ db, provider, search: body.search, volunteer: actor.tier === 'door', now }));
      if (body.action !== 'checkIn' && !undo) fail(400, 'bad-request', 'Choose check-in or correction.');
      const ticketId = safeDocId(body.ticketId);
      if (!ticketId) fail(400, 'bad-request', 'ticketId: This is not a ticket code. Scan or enter the code again.');
      if (undo) confirm(body);
      const { scanId, at, late } = undo ? {} : scanOf(body, now);
      // The history entry carries the phone's id, so a repeat finds what the first one did.
      const logRef = scanId ? db.collection(AUDIT).doc(`scan-${scanId}`) : auditRef(db);
      const result = await db.runTransaction(async (tx) => {
        await requireWrites(db, tx);
        const ref = db.collection(TICKETS).doc(ticketId);
        const snap = await tx.get(ref);
        const ticket = snap.exists ? snap.data() : null;
        if (!ticket) return { result: 'invalid', ticket: null };
        const imported = isImported(ticket);
        let paid = imported;
        if (!imported) {
          if (ticket.provider !== 'stripe' || !safeDocId(ticket.orderId)) return { result: 'invalid', ticket: null };
          const parent = await tx.get(db.collection(ORDERS).doc(ticket.orderId));
          const order = parent.exists ? parent.data() : null;
          if (!scopeMatches(order, provider) || !order.ticketIds?.includes(ticketId)) return { result: 'invalid', ticket: null };
          paid = isOrderFulfilled(order);
        }
        const subject = { ticketIds: [ticketId], ...(imported ? { docPath: ref.path } : { orderId: ticket.orderId }) };
        const account = ticket.claimedByUid ? await tx.get(db.collection('users').doc(ticket.claimedByUid)) : null;
        const reviewedTicket = (value) => ({
          ...(actor.tier === 'door' ? doorTicket : staffTicket)(value, ticketId), confirmationVersion: confirmationVersion(ref.path, value), undo: undoRight(actor, value),
        });
        const dto = reviewedTicket(ticket);
        if (undo) {
          if (ticket.checkedInAt && !dto.undo) fail(403, 'forbidden', 'Someone else checked in this ticket. Ask an operator to undo it.');
          const reason = dto.undo === 'operator' ? reasonOf(body) : textOf(body.reason, 500) || null;
          requireConfirmation(body.expectedVersion, ref.path, ticket);
          if (!ticket.checkedInAt) return { result: 'corrected', unchanged: true, ticket: dto };
          // Only the latest arrival: an earlier day's arrival is a separate fact.
          const patch = { ...arrivalPatch(arrivalsOf(ticket).slice(0, -1)), updatedAt: now() };
          tx.update(ref, patch);
          audit(tx, logRef, { action: 'check-in-corrected', actor, now, ...subject, reason, details: { arrival: iso(ticket.checkedInAt) } });
          return { result: 'corrected', ticket: reviewedTicket({ ...ticket, ...patch }) };
        }
        if (scanId) {
          const first = await tx.get(logRef);
          if (first.exists) {
            if (first.data().actorUid !== actor.uid || first.data().ticketIds?.[0] !== ticketId) fail(400, 'bad-request', 'This check-in could not be read. Check the ticket again.');
            // Counted once. An undo after it stays an undo.
            return { result: arrivalsOf(ticket).some((arrival) => arrival.scanId === scanId) ? 'checked_in' : 'corrected', ticket: dto };
          }
        }
        const why = ticket.status !== 'valid' ? ticket.status || 'unknown' : !paid ? 'unpaid'
          : account?.exists && account.data().registrationStatus === 'revoked' ? 'revoked' : null;
        if (why) return { result: 'invalid', why, ticket: dto };
        const event = (await tx.get(db.collection('config').doc('event'))).data();
        const today = eventDayId(at, event);
        // First, so a repeat of any check-in, also one on the wrong day, adds no arrival.
        const met = arrivalOnDay(ticket, at, event);
        if (met) return { result: 'already_checked_in', ticket: dto, today, arrivedAt: iso(met.at), arrivedScanId: met.scanId ?? null };
        const wrongDay = Boolean(ticket.dayIds) && !ticket.dayIds.includes(today);
        if (wrongDay && body.reason === undefined) {
          return { result: 'wrong_day', ticket: dto, today, otherTicket: await ticketForDay(db, tx, ticket, today, (row) => arrivalOnDay(row, at, event)) };
        }
        if (wrongDay && actor.tier === 'door') fail(403, 'forbidden', 'Ask a member of staff to admit this person on the wrong day.');
        if (wrongDay) requireConfirmation(body.expectedVersion, ref.path, ticket);
        const wrongDayReason = wrongDay ? reasonOf(body) : null;
        const arrival = { at, byUid: actor.uid, ...(scanId ? { scanId } : {}), ...(wrongDay ? { wrongDay: { day: today, reason: wrongDayReason } } : {}) };
        // A check-in from a phone that was offline can be older than the latest one.
        const arrivals = [...arrivalsOf(ticket), arrival].sort((a, b) => dateOf(a.at) - dateOf(b.at));
        const patch = { ...arrivalPatch(arrivals), updatedAt: now() };
        tx.update(ref, patch);
        audit(tx, logRef, {
          action: wrongDay ? 'admitted-wrong-day' : 'checked-in', actor, now, ...subject,
          reason: wrongDayReason, details: { ...(wrongDay ? { dayIds: ticket.dayIds, day: today } : {}), ...(late ? { arrival: iso(at), savedOnPhone: true } : {}) },
        });
        return { result: 'checked_in', today, ticket: reviewedTicket({ ...ticket, ...patch }) };
      });
      return res.status(200).json(result);
    } catch (error) {
      if (ORGANIZER_ERRORS.has(error) || error instanceof ConfirmationConflict) return sendError(res, error.status, error.code, error.message);
      log.error('ticket check-in failed', { code: error?.code || 'internal' });
      return sendError(res, 503, 'unavailable', 'Check-in could not be confirmed. Check the ticket again.');
    }
  };
}

function createTicketingMyTicketsHandler({ db, provider, auth }) {
  return async function ticketingMyTickets(req, res) {
    res.set('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') { res.set('Allow', 'POST'); return sendError(res, 405, 'method-not-allowed', 'Use POST.'); }
    const user = await verifyAuthToken({ auth }, req);
    if (!user) return sendError(res, 401, 'unauthorized', 'Sign in to see your tickets.');
    if (user.email_verified !== true || !user.email) return sendError(res, 403, 'forbidden', 'Verify your email before viewing tickets.');
    if (!provider?.name || provider.name === 'none') return res.status(200).json({ tickets: [], nextCursor: null });
    let query = db.collection(TICKETS).where('claimedByUid', '==', user.uid).orderBy('externalId');
    const cursor = req.body?.cursor;
    if (cursor) {
      const id = safeDocId(cursor);
      if (!id) return sendError(res, 400, 'bad-request', 'The page reference is invalid.');
      query = query.startAfter(id);
    }
    const snap = await query.limit(MAX_PAGE + 1).get();
    const page = snap.docs.slice(0, MAX_PAGE);
    const candidates = page.map((row) => ({ id: row.id, ticket: row.data() }))
      .filter(({ ticket }) => ticket.provider === provider.name || (provider.name === 'stripe' && isImported(ticket)));
    const scopedOrders = new Set();
    if (provider.name === 'stripe') {
      const orderIds = [...new Set(candidates.filter(({ ticket }) => !isImported(ticket)).map(({ ticket }) => ticket.orderId).filter(safeDocId))];
      if (orderIds.length) {
        const orders = db.collection(ORDERS);
        const parents = await db.getAll(...orderIds.map((id) => orders.doc(id)));
        for (const parent of parents) {
          if (parent.exists && scopeMatches(parent.data(), provider)) scopedOrders.add(parent.id);
        }
      }
    }
    const tickets = [];
    for (const { id, ticket } of candidates) {
      if (ticket.provider === 'stripe' && !scopedOrders.has(ticket.orderId)) continue;
      const dto = publicTicket(ticket, id);
      delete dto.claimedByUid;
      tickets.push({ ...dto, claimedByMe: true });
    }
    return res.status(200).json({ tickets, nextCursor: snap.size > MAX_PAGE ? page.at(-1).id : null });
  };
}

function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const { ticketingSecretNames } = require('./providers/index.cjs');
  const { applyCors, eventAllowedOrigins } = require('../core/http.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const options = { region, secrets: ticketingSecretNames(process.env).map(defineSecret) };
  const { internals: { SEND_SECRETS_BY_PROVIDER } } = require('../email/send.cjs');
  const emailSecrets = SEND_SECRETS_BY_PROVIDER[(process.env.EVENT_EMAIL_PROVIDER || '').trim()] || [];
  const wrap = (factory, sendsEmail = false) => onRequest({ ...options, secrets: sendsEmail ? [...options.secrets, ...emailSecrets.map(defineSecret)] : options.secrets }, async (req, res) => {
    if (applyCors(req, res, { allowedOrigins: eventAllowedOrigins(process.env), methods: ['POST'] })) return;
    const { invokeCommerceHandler } = require('./commerceHttp.cjs');
    await invokeCommerceHandler(factory, req, res);
  });
  return {
    ticketingCommerceAdmin: wrap(createTicketingCommerceAdminHandler, true),
    ticketingCheckIn: wrap(createTicketingCheckInHandler),
    ticketingMyTickets: wrap(createTicketingMyTicketsHandler),
  };
}

module.exports = {
  createTicketingCommerceAdminHandler, createTicketingCheckInHandler, createTicketingMyTicketsHandler,
  get handlers() { return buildHandlers(); },
  internals: { READ_ACTIONS, dashboardUrl, saveCatalog, changeAdmission, listCommerce, MAX_SCAN },
};

'use strict';

/** Durable commerce records. None is a work queue; ticket_sync_queue remains the only queue. */
const crypto = require('node:crypto');
const { MAX_AMOUNT, MAX_STRIPE_TEXT, CURRENCY_MINIMUMS, isSalesWindowOpen } = require('shared/ticketCommerce');
const { applyPromoCode } = require('shared/promoCodes');
const { registrationClosed } = require('shared/config/lifecycle');
const { parseEventPublicBase } = require('shared/config/publicBase');
const { joinEventPath } = require('shared/config/publicPath');
const { hasDayLeft } = require('./ticketArrivals.cjs');
const { PAYMENT_METHOD_TYPES, PAYMENT_METHOD_OPTIONS } = require('./providers/stripe.cjs');

const CATALOG = 'ticket_catalog';
// Written when Stripe refuses the site's key. Functions only, like the catalog.
const CONNECTION = 'connection';
const INVENTORY = 'ticket_inventory';
const ORDERS = 'ticket_orders';
const ATTEMPTS = 'ticket_payment_attempts';
const CURRENT = 'current';
const HOLD_MS = 60 * 60 * 1000;
// Stripe can evict idempotency results after 24 hours. Never send a possibly
// executed creation request near/after that boundary, even with the same key.
const SAFE_RETRY_MS = 23 * 60 * 60 * 1000;

class CommerceError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = 'CommerceError';
    this.code = code;
    this.status = status;
  }
}

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function orderIdFor(uid, requestId) {
  return `ord_${digest(JSON.stringify([uid, requestId])).slice(0, 40)}`;
}

function attemptIdFor(orderId) {
  return `att_${digest(orderId).slice(0, 40)}`;
}

function requestFingerprint(request, source = 'checkout', reason = '') {
  // The code joins only when present, so fingerprints without one do not change.
  return digest(JSON.stringify({
    lines: request.lines, source, reason, catalogRevision: request.catalogRevision,
    ...(request.promoCode ? { promoCode: request.promoCode } : {}),
  }));
}

function providerScope(provider) {
  if (provider?.name !== 'stripe' || typeof provider.externalEventId !== 'string'
      || !provider.externalEventId.trim() || typeof provider.stripeAccountId !== 'string'
      || !/^acct_[a-zA-Z0-9]+$/.test(provider.stripeAccountId)
      || typeof provider.livemode !== 'boolean') {
    throw new CommerceError('ticketing-unavailable', 'Ticket sales are not configured.', 503);
  }
  return {
    eventId: provider.externalEventId,
    stripeAccountId: provider.stripeAccountId,
    livemode: provider.livemode,
  };
}

function assertOrderScope(order, provider) {
  const scope = providerScope(provider);
  if (order.provider !== 'stripe' || order.eventId !== scope.eventId
      || order.stripeAccountId !== scope.stripeAccountId || order.livemode !== scope.livemode) {
    throw new CommerceError('order-scope-mismatch', 'This order is unavailable in this event.', 409);
  }
}

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new CommerceError('inventory-invalid', 'Ticket inventory needs organizer review.', 503);
  }
  return value;
}

function counters(input) {
  const result = {};
  for (const [id, value] of Object.entries(input || {})) {
    if (!value || typeof value !== 'object' || ['constructor', 'prototype', '__proto__'].includes(id)) {
      throw new CommerceError('inventory-invalid', 'Ticket inventory needs organizer review.', 503);
    }
    result[id] = { held: count(value.held), sold: count(value.sold) };
  }
  return result;
}

/** Add-on counters live under `addOns`, apart from event and ticket type seats. */
function normalizeInventory(input, eventId) {
  if (!input) return { eventId, held: 0, sold: 0, types: {} };
  if (input.eventId && input.eventId !== eventId) {
    throw new CommerceError('inventory-event-mismatch', 'Ticket inventory needs organizer review.', 503);
  }
  const addOns = counters(input.addOns);
  return {
    eventId, held: count(input.held), sold: count(input.sold), types: counters(input.types),
    ...(Object.keys(addOns).length ? { addOns } : {}),
  };
}

/** Reservations and completed sales share one event counter, so types cannot oversell it. */
function reserveInventory({ inventory, catalog, lines, addOnLines = [], eventId, state = 'held' }) {
  const next = normalizeInventory(inventory, eventId);
  const quantity = lines.reduce((sum, line) => sum + line.quantity, 0);
  if (next.held + next.sold + quantity > catalog.capacity) {
    throw new CommerceError('sold-out', 'There are not enough tickets remaining for this order.');
  }
  for (const line of lines) {
    const type = catalog.ticketTypes.find((entry) => entry.id === line.ticketTypeId);
    const current = Object.hasOwn(next.types, type.id) ? next.types[type.id] : { held: 0, sold: 0 };
    if (current.held + current.sold + line.quantity > type.capacity) {
      throw new CommerceError('sold-out', `There are not enough ${type.name} tickets remaining.`);
    }
    next.types[type.id] = { ...current, [state]: current[state] + line.quantity };
  }
  for (const line of addOnLines) {
    const addOn = catalog.addOns.find((entry) => entry.id === line.addOnId);
    next.addOns ||= {};
    const current = Object.hasOwn(next.addOns, addOn.id) ? next.addOns[addOn.id] : { held: 0, sold: 0 };
    if (addOn.capacity !== null && current.held + current.sold + line.quantity > addOn.capacity) {
      throw new CommerceError('sold-out', `There are not enough ${addOn.name} places remaining.`);
    }
    next.addOns[addOn.id] = { ...current, [state]: current[state] + line.quantity };
  }
  next[state] += quantity;
  return next;
}

/**
 * Pure counter transition, usable inside the reconciliation transaction that
 * also writes tickets. Paid/refunded/cancelled sales keep their capacity in the
 * MVP; only a provider-confirmed unpaid hold may be released.
 */
function inventoryTransitionPatch({ order, inventory, to }) {
  const next = normalizeInventory(inventory, order.eventId);
  if (!['sold', 'released'].includes(to)) throw new TypeError('Unsupported inventory transition.');
  if (order.inventoryState === to) return { orderPatch: {}, inventory: next };
  if (order.inventoryState !== 'held') {
    throw new CommerceError('inventory-released', 'This order’s inventory requires organizer review.');
  }
  const quantity = order.lines.reduce((sum, line) => sum + line.quantity, 0);
  next.held = count(next.held - quantity);
  if (to === 'sold') next.sold += quantity;
  for (const line of order.lines) {
    const type = next.types[line.ticketTypeId];
    if (!type) throw new CommerceError('inventory-invalid', 'Ticket inventory needs organizer review.', 503);
    type.held = count(type.held - line.quantity);
    if (to === 'sold') type.sold += line.quantity;
  }
  for (const line of order.addOnLines || []) {
    const addOn = next.addOns?.[line.addOnId];
    if (!addOn) throw new CommerceError('inventory-invalid', 'Ticket inventory needs organizer review.', 503);
    addOn.held = count(addOn.held - line.quantity);
    if (to === 'sold') addOn.sold += line.quantity;
  }
  return { orderPatch: { inventoryState: to }, inventory: next };
}

async function transitionOrderInventory({ db, orderId, to, patch = {}, now = () => new Date() }) {
  return db.runTransaction(async (tx) => {
    const orderRef = db.collection(ORDERS).doc(orderId);
    const inventoryRef = db.collection(INVENTORY).doc(CURRENT);
    const [orderSnap, inventorySnap] = await tx.getAll(orderRef, inventoryRef);
    if (!orderSnap.exists) throw new CommerceError('not-found', 'Order not found.', 404);
    const order = orderSnap.data();
    const transition = inventoryTransitionPatch({ order, inventory: inventorySnap.data(), to });
    const at = now();
    const updated = { ...order, ...patch, ...transition.orderPatch, updatedAt: at };
    tx.set(orderRef, updated);
    tx.set(inventoryRef, { ...transition.inventory, updatedAt: at });
    return updated;
  });
}

/**
 * Server prices for a cart. With a requested code, `promo` is its stored
 * record (null when none exists); the code is applied before the amount
 * limits, so a discounted total must still meet the card minimum. `event` is
 * config/event, which closes sales with registration, and a type whose days are over.
 */
function priceSelections({ catalog, request, at, event, comp = false, promo = null }) {
  if (!comp && (!catalog.published || catalog.salesPaused || !catalog.commercialTermsConfirmed
      || !isSalesWindowOpen(catalog, at) || registrationClosed(event, at))) {
    throw new CommerceError('sales-closed', 'Ticket sales are currently closed.');
  }
  let lines = request.lines.map((selection) => {
    const type = catalog.ticketTypes.find((entry) => entry.id === selection.ticketTypeId);
    if (!type || !type.active || (!comp && (type.visibility !== 'public' || !isSalesWindowOpen(type, at) || !hasDayLeft(type.dayIds, at, event)))) {
      throw new CommerceError('ticket-unavailable', 'A selected ticket type is unavailable.');
    }
    if (!comp && (selection.quantity < type.minPerOrder || selection.quantity > type.maxPerOrder)) {
      throw new CommerceError('quantity-out-of-range', `Choose between ${type.minPerOrder} and ${type.maxPerOrder} ${type.name} tickets.`, 400);
    }
    const unitAmount = comp ? 0 : type.unitAmount;
    return {
      ticketTypeId: type.id,
      ticketClass: type.name,
      name: type.name,
      quantity: selection.quantity,
      unitAmount,
      lineAmount: unitAmount * selection.quantity,
      ...(comp ? { originalUnitAmount: type.unitAmount } : {}),
    };
  });
  let addOnLines = priceAddOns({ catalog, request, comp });
  let promoSummary = null;
  if (!comp && request.promoCode) {
    const applied = applyPromoCode({ promo, lines, addOnLines, at });
    if (!applied.ok) throw new CommerceError(applied.code, applied.message, applied.status);
    lines = applied.lines;
    addOnLines = applied.addOnLines;
    promoSummary = {
      code: request.promoCode, kind: promo.kind, value: promo.value,
      discountedSeats: applied.discountedSeats, discountAmount: applied.discountAmount,
    };
  }
  const seats = lines.reduce((sum, line) => sum + line.quantity, 0);
  if (seats > catalog.maxPerOrder) throw new CommerceError('quantity-out-of-range', 'This order exceeds the ticket quantity limit.', 400);
  const totalAmount = [...lines, ...addOnLines].reduce((sum, line) => sum + line.lineAmount, 0);
  if (!Number.isSafeInteger(totalAmount) || totalAmount > MAX_AMOUNT) {
    throw new CommerceError('amount-out-of-range', 'This order exceeds the payment amount limit.', 400);
  }
  if (totalAmount > 0 && totalAmount < CURRENCY_MINIMUMS[catalog.currency]) {
    throw new CommerceError('amount-too-small', 'This order is below the minimum card payment amount.', 400);
  }
  return {
    lines, ...(addOnLines.length ? { addOnLines } : {}),
    subtotalAmount: totalAmount, totalAmount, ...(promoSummary ? { promo: promoSummary } : {}),
  };
}

/**
 * One line per chosen add-on, in catalog order, priced from the catalog.
 * Each choice must be offered for its seat's ticket type, and an add-on with
 * acknowledgement text needs the buyer's acknowledgement for every seat.
 */
function priceAddOns({ catalog, request, comp }) {
  const quantities = new Map();
  for (const selection of request.lines) {
    for (const person of selection.attendees || []) {
      for (const choice of person.addOns || []) {
        const addOn = catalog.addOns.find((entry) => entry.id === choice.id);
        if (!addOn || !addOn.active || !addOn.ticketTypeIds.includes(selection.ticketTypeId)) {
          throw new CommerceError('add-on-unavailable', 'A selected add-on is unavailable for its ticket.');
        }
        if (addOn.acknowledgement && choice.acknowledged !== true) {
          throw new CommerceError('add-on-acknowledgement-required', `Confirm the ${addOn.name} terms for each attendee who adds it.`, 400);
        }
        quantities.set(addOn.id, (quantities.get(addOn.id) || 0) + 1);
      }
    }
  }
  return catalog.addOns.filter((addOn) => quantities.has(addOn.id)).map((addOn) => {
    const unitAmount = comp ? 0 : addOn.unitAmount;
    const quantity = quantities.get(addOn.id);
    return { addOnId: addOn.id, name: addOn.name, quantity, unitAmount, lineAmount: unitAmount * quantity };
  });
}

/** The add-ons a seat carries, as sold: name, price and the acknowledgement the buyer accepted. */
function seatAddOns(choices, priced, catalog) {
  return choices.map(({ id }) => {
    const addOn = catalog.addOns.find((entry) => entry.id === id);
    const line = priced.addOnLines.find((entry) => entry.addOnId === id);
    return {
      id, name: addOn.name, unitAmount: line.unitAmount,
      ...(addOn.acknowledgement ? { acknowledgement: addOn.acknowledgement } : {}),
    };
  });
}

/**
 * A ticket's add-ons as readers show them. An add-on is usable only while its
 * ticket is: a cancelled or refunded ticket carries its add-ons with it.
 */
function addOnViews(ticket) {
  return (ticket.addOns || []).map(({ id, name, status }) => ({
    id, name, status: ticket.status === 'valid' ? status : ticket.status,
  }));
}

// The admission price decides: a paid add-on on a free admission does not
// make the seat paid, so it does not approve without staff (#1779 ruling).
function isPaidSeat(order, externalId) {
  const seat = order?.seats?.find((entry) => entry?.externalId === externalId);
  return order?.lines?.[seat?.lineIndex]?.unitAmount > 0;
}

/** A ticket's add-ons, keeping a status an organizer already changed. */
function ticketAddOns(seat, existing) {
  return (seat.addOns || []).map(({ id, name }) => ({
    id, name, status: existing?.addOns?.find((entry) => entry.id === id)?.status || 'valid',
  }));
}

/**
 * The days a seat or its ticket admits on. A seat takes them from its type
 * when it is reserved and the ticket takes them from the seat, so a later
 * change of the type never reaches a sold ticket (#2454).
 */
function ticketDays(source) {
  return source?.dayIds ? { dayIds: source.dayIds } : {};
}

function makeSeats(orderId, lines, request, { catalog, priced } = {}) {
  return lines.flatMap((line, lineIndex) => request.lines[lineIndex].attendees.map(({ addOns, ...person }, seatIndex) => ({
    externalId: `${orderId}_${lineIndex}_${seatIndex}`,
    ticketTypeId: line.ticketTypeId,
    ticketClass: line.name,
    lineIndex,
    seatIndex,
    ...person,
    ...(addOns?.length ? { addOns: seatAddOns(addOns, priced, catalog) } : {}),
    ...ticketDays(catalog?.ticketTypes.find((type) => type.id === line.ticketTypeId)),
  })));
}

function ticketsForFreeOrder(order, at = new Date()) {
  return order.seats.map((seat) => ({
    externalId: seat.externalId,
    orderId: order.id,
    provider: 'stripe',
    eventId: order.eventId,
    ticketTypeId: seat.ticketTypeId,
    ticketClass: seat.ticketClass,
    email: seat.email,
    firstName: seat.firstName,
    lastName: seat.lastName || null,
    quantity: 1,
    purchasedAt: order.createdAt instanceof Date ? order.createdAt.toISOString() : order.createdAt,
    status: 'valid',
    source: order.source,
    claimedByUid: null,
    claimedAt: null,
    claimPromptSentAt: null,
    ...(seat.addOns?.length ? { addOns: ticketAddOns(seat) } : {}),
    ...ticketDays(seat),
    createdAt: at,
    updatedAt: at,
  }));
}

function configuredPublicBase(config, env = process.env) {
  const candidate = env.EVENT_PUBLIC_URL || config?.tierA?.publicUrl;
  try {
    const { publicBase } = parseEventPublicBase(candidate);
    if (!publicBase) throw new Error('A public URL is required');
    return publicBase;
  } catch {
    throw new CommerceError('ticketing-unavailable', 'Ticket sales are not configured.', 503);
  }
}

function lineItem(order, line, metadata, description) {
  return {
    price_data: {
      currency: order.currency,
      product_data: { name: line.name, ...(description ? { description } : {}), metadata },
      unit_amount: line.unitAmount,
      ...(order.taxTreatment === 'inclusive' ? { tax_behavior: 'inclusive' } : {}),
    },
    quantity: line.quantity,
  };
}

const stripeText = (value) => (typeof value === 'string' ? value.trim().slice(0, MAX_STRIPE_TEXT) : '');

/**
 * The Checkout Session for a paid order. Metadata carries only event and order
 * facts the organizer can filter on in Stripe, never attendee details (#1516).
 * `bankPayment: false` leaves out the method that settles days later.
 */
function checkoutRequestFor(order, publicBase, { stripeDescription = '', eventName = '', siteId = '', bankPayment = true } = {}) {
  const description = stripeText(stripeDescription) || stripeText(eventName);
  const ticketTypes = [...new Set(order.lines.map((line) => line.name))].join(', ');
  const metadata = {
    eventRunnerOrderId: order.id,
    eventRunnerEventId: order.eventId,
    eventRunnerAttemptId: order.attemptId,
    ...(stripeText(eventName) ? { eventName: stripeText(eventName) } : {}),
    ...(stripeText(siteId) ? { siteId: stripeText(siteId) } : {}),
    ...(ticketTypes ? { ticketTypes: stripeText(ticketTypes) } : {}),
  };
  const returnUrl = joinEventPath(publicBase, `/tickets/status?orderId=${encodeURIComponent(order.id)}`);
  return {
    mode: 'payment',
    ui_mode: 'hosted_page',
    allowed_payment_method_types: PAYMENT_METHOD_TYPES.filter((type) => bankPayment || type !== 'us_bank_account'),
    // Instant bank verification only. Microdeposit verification would leave a
    // completed Session waiting days on the buyer before the debit starts.
    ...(bankPayment ? { payment_method_options: PAYMENT_METHOD_OPTIONS } : {}),
    adaptive_pricing: { enabled: false },
    automatic_tax: { enabled: false },
    allow_promotion_codes: false,
    client_reference_id: order.id,
    customer_email: order.purchaserEmail,
    line_items: [
      ...order.lines.map((line) => lineItem(order, line, { eventRunnerTicketTypeId: line.ticketTypeId }, description)),
      ...(order.addOnLines || []).map((line) => lineItem(order, line, { eventRunnerAddOnId: line.addOnId }, description)),
    ],
    metadata,
    payment_intent_data: { ...(description ? { description } : {}), metadata: { ...metadata } },
    expires_at: Math.floor(Date.parse(order.expiresAt) / 1000),
    // Stripe sends the buyer here only after a finished checkout. The order
    // page reads the flag for its words only, never as proof of payment.
    success_url: `${returnUrl}&completed=1`,
    cancel_url: `${returnUrl}&cancelled=1`,
  };
}

function millis(value) {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  return typeof value === 'number' ? value : Date.parse(value);
}

function iso(value) {
  const ms = millis(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

module.exports = {
  isPaidSeat,
  CATALOG, CONNECTION, INVENTORY, ORDERS, ATTEMPTS, CURRENT, HOLD_MS, SAFE_RETRY_MS,
  CommerceError, orderIdFor, attemptIdFor, requestFingerprint, providerScope, assertOrderScope,
  normalizeInventory, reserveInventory, inventoryTransitionPatch, transitionOrderInventory,
  priceSelections, makeSeats, ticketDays, ticketAddOns, addOnViews, ticketsForFreeOrder, configuredPublicBase, checkoutRequestFor, millis, iso,
};

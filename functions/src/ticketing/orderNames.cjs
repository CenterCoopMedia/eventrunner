'use strict';

/**
 * An order without the people in it (issue #675): what is left of a
 * `ticket_orders` record a year after the event. The amounts, the refunds,
 * the disputes and the Stripe ids stay for the organizer's accounts. The
 * purchaser, the attendees, their answers and what staff wrote go.
 *
 * KEPT names every field that stays, so a new field goes unless it is added
 * here. orderNames.test.cjs fails when an order holds a field that is in
 * neither list.
 *
 * `namesDeletedAt` marks such an order. Stripe can still send a refund or a
 * dispute for it, and stripeReconcile.cjs then updates the money and makes
 * no ticket.
 */

const KEPT = Object.freeze([
  'id', 'orderId', 'provider', 'eventId', 'stripeAccountId', 'livemode', 'attemptId', 'source', 'catalogRevision',
  'currency', 'currencyExponent', 'lines', 'addOnLines', 'promo', 'subtotalAmount', 'totalAmount', 'discountAmount', 'taxAmount', 'feeAmount',
  'taxTreatment', 'refundPolicy', 'ticketIds', 'status', 'paymentStatus', 'checkoutStatus', 'checkoutRefused', 'inventoryState',
  'stripeSessionId', 'stripePaymentIntentId', 'stripeChargeId', 'refunds', 'disputes', 'refundStatus', 'refundedAmount', 'refundAllocations',
  'reconciliationException', 'reconciledAt', 'paidAt', 'expiresAt', 'createdAt', 'updatedAt', 'compCsv', 'confirmationResends', 'namesDeletedAt',
]);

/** Fields that name a person, hold what a person wrote, or have no use without them. */
const REMOVED = Object.freeze([
  'purchaserUid', 'purchaserEmail', 'registrationLanguage', 'registrationFormRevision', 'registrationQuestions', 'requestFingerprint',
  'compReason', 'compedByUid', 'holdReleased', 'refundAllocationDecisions', 'checkoutUrl', 'reconciliationLease', 'statusRefreshAfter',
]);

const KEPT_ON_SEAT = Object.freeze(['externalId', 'ticketTypeId', 'ticketClass', 'lineIndex', 'seatIndex', 'addOns', 'dayIds']);

const pick = (record, fields) => Object.fromEntries(fields.filter((field) => record[field] !== undefined).map((field) => [field, record[field]]));

/** @param {object} order @param {Date} at @returns {object} the whole record to store in its place */
function orderWithoutNames(order, at) {
  return { ...pick(order, KEPT), seats: (order.seats || []).map((seat) => pick(seat, KEPT_ON_SEAT)), namesDeletedAt: at };
}

const REFUND_WAITS = new Set(['pending', 'requires_action']);
const DISPUTE_ENDED = new Set(['won', 'lost', 'warning_closed', 'prevented']);

/** The fields isOrderSettled reads. */
const SETTLED_BY = Object.freeze(['status', 'inventoryState', 'refunds', 'disputes']);

/**
 * Whether the money of an order is final, so nobody needs its names to settle
 * it. A failed refund and a lost dispute are final. A dispute status this
 * list does not know is open.
 */
function isOrderSettled(order) {
  return !['pending', 'exception'].includes(order.status) && order.inventoryState !== 'held'
    && !(order.refunds || []).some((refund) => REFUND_WAITS.has(refund.status))
    && (order.disputes || []).every((dispute) => DISPUTE_ENDED.has(dispute.status));
}

module.exports = { orderWithoutNames, isOrderSettled, SETTLED_BY, internals: { KEPT, REMOVED, KEPT_ON_SEAT } };

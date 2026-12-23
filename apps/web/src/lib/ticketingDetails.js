import { ticketDaysText } from 'shared/ticketDays';
import { eventStorageKey } from './eventBrowserState.js';
import { TICKETING_ID_RE } from './ticketingCommerce.js';

/** What stands in place of a buyer whose name the site deleted a year after the event (issue 675). */
export function namesDeletedText(at, timezone = 'UTC') {
  return `Deleted on ${new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: timezone }).format(new Date(at))}`;
}

export function formatTicketTime(value, timezone = 'UTC', language = 'en') {
  if (!value) return 'No deadline';
  const parsed = new Date(typeof value === 'object' && value.seconds ? value.seconds * 1000 : value);
  if (!Number.isFinite(parsed.getTime())) return 'Not available';
  try {
    return new Intl.DateTimeFormat(language === 'es' ? 'es-US' : undefined, {
      dateStyle: 'medium', timeStyle: 'long', timeZone: timezone,
    }).format(parsed);
  } catch { return parsed.toISOString(); }
}

/** When a sale opens or closes: "Jan 15, 11:59 PM EST", with the year only when it is not the event's year. */
export function formatSaleTime(value, timezone = 'UTC', eventYear, language = 'en') {
  const parsed = new Date(value);
  try {
    const year = new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: timezone }).format(parsed);
    return new Intl.DateTimeFormat(language === 'es' ? 'es-US' : undefined, {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone: timezone,
      ...(year === String(eventYear) ? {} : { year: 'numeric' }),
    }).format(parsed);
  } catch { return parsed.toISOString(); }
}

/** Every recorded arrival, oldest first. */
export function ticketArrivals(ticket) {
  if (ticket.arrivals?.length) return ticket.arrivals;
  return ticket.checkedInAt ? [ticket.checkedInAt] : [];
}

/** What staff read under "Valid on": the ticket's event days, or the whole event. */
export function validOnText(dayIds, days) {
  if (!dayIds) return 'Whole event';
  return ticketDaysText(dayIds, days) || 'Not available';
}

/** The days of every arrival, "May 13, May 14 (wrong day)", or "Not checked in". Only staff get `wrongDays`. */
export function checkInText(ticket, timezone = 'UTC') {
  const days = ticketArrivals(ticket).map((at) => {
    const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: timezone }).format(new Date(at));
    return ticket.wrongDays?.some((wrong) => wrong.at === at) ? `${day} (wrong day)` : day;
  });
  return days.join(', ') || 'Not checked in';
}

/**
 * This value comes only from the verified server Checkout response. Stripe
 * may return the merchant's custom domain; the browser validates transport,
 * while the server establishes that the URL belongs to the saved Session.
 */
export function safeCheckoutUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('https://')) return null;
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.port
      ? url.href : null;
  } catch { return null; }
}

export function safeStripeDashboardUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('https://')) return null;
  try {
    const url = new URL(value);
    return url.hostname === 'dashboard.stripe.com' && !url.username && !url.password && !url.port
      ? url.href : null;
  } catch { return null; }
}

export function newTicketingRequestId() {
  return globalThis.crypto.randomUUID();
}

function attemptKey(uid) { return eventStorageKey(`eventrunner.ticket-checkout.${uid}`); }

/** Store identifiers only: never attendee details, a Checkout URL, or a payment secret. */
export function readCheckoutAttempt(uid) {
  if (!uid) return null;
  try {
    const value = JSON.parse(sessionStorage.getItem(attemptKey(uid)));
    return value && (TICKETING_ID_RE.test(value.requestId || '') || TICKETING_ID_RE.test(value.orderId || ''))
      ? { requestId: TICKETING_ID_RE.test(value.requestId || '') ? value.requestId : null, orderId: TICKETING_ID_RE.test(value.orderId || '') ? value.orderId : null }
      : null;
  } catch { return null; }
}

export function rememberCheckoutAttempt(uid, attempt) {
  if (!uid) return;
  try {
    sessionStorage.setItem(attemptKey(uid), JSON.stringify({ requestId: attempt.requestId || null, orderId: attempt.orderId || null }));
  } catch { /* A storage refusal must not prevent the in-memory idempotent request. */ }
}

export function forgetCheckoutAttempt(uid) {
  try { sessionStorage.removeItem(attemptKey(uid)); } catch { /* Private browsing can refuse storage. */ }
}

// Each stored field has its own words. One shared map made a pending refund
// read "Confirming payment" and a succeeded refund read "Paid". The keys follow
// the lists in shared/ticketCommerce; the test checks every value has words.
const TICKET_LABELS = Object.freeze({
  valid: 'Valid', cancelled: 'Cancelled', refunded: 'Refunded', pending_info: 'Awaiting attendee details',
});
const ORDER_LABELS = Object.freeze({
  pending: 'Confirming payment', paid: 'Paid', free: 'Free order', expired: 'Expired', failed: 'Payment failed',
  refunded: 'Refunded', exception: 'Needs organizer attention',
});
const PAYMENT_LABELS = Object.freeze({
  unpaid: 'Unpaid', pending: 'Confirming payment', succeeded: 'Paid', failed: 'Payment failed', expired: 'Expired',
});
/** The order's summary of its refunds (`order.refundStatus`). */
const REFUND_STATE_LABELS = Object.freeze({
  none: 'No refund', pending: 'Refund pending', partial: 'Partly refunded', full: 'Fully refunded',
  failed: 'Refund failed', requires_action: 'Needs organizer attention',
});
/** One Stripe refund object (`order.refunds[].status`). */
const REFUND_LABELS = Object.freeze({
  pending: 'Pending', requires_action: 'Needs organizer attention', succeeded: 'Succeeded',
  failed: 'Failed', canceled: 'Cancelled',
});
/** One Stripe dispute (`order.disputes[].status`). */
const DISPUTE_LABELS = Object.freeze({
  warning_needs_response: 'Inquiry needs a response', warning_under_review: 'Inquiry under review',
  warning_closed: 'Inquiry closed', needs_response: 'Needs a response', under_review: 'Under review',
  won: 'Won', lost: 'Lost', prevented: 'Prevented',
});

function label(words, status) {
  return (Object.hasOwn(words, status) && words[status]) || String(status || 'Not available').replaceAll('_', ' ');
}

export const ticketStatusLabel = (status) => label(TICKET_LABELS, status);
export const orderStatusLabel = (status) => label(ORDER_LABELS, status);
export const paymentStatusLabel = (status) => label(PAYMENT_LABELS, status);
export const refundStateLabel = (status) => label(REFUND_STATE_LABELS, status);
export const refundLabel = (status) => label(REFUND_LABELS, status);
export const disputeStatusLabel = (status) => label(DISPUTE_LABELS, status);

/** "Evening reception", or "Evening reception (Refunded)" when it is no longer usable. */
export function addOnLabel(addOn, statusLabel = ticketStatusLabel) {
  return addOn.status === 'valid' ? addOn.name : `${addOn.name} (${statusLabel(addOn.status)})`;
}

/** A ticket's add-ons as one line of text, or an empty string. */
export function addOnsText(addOns, statusLabel = ticketStatusLabel) {
  return (addOns || []).map((addOn) => addOnLabel(addOn, statusLabel)).join(', ');
}

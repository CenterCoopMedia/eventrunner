'use strict';

/**
 * Stripe notifications are wake-ups. Read current financial state, then
 * commit order, inventory, and stable admission records together. A lease
 * fences concurrent provider reads; its token is checked again on commit.
 */
const { randomUUID } = require('node:crypto');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { TICKET_PAYMENT_METHOD_TYPES, internals: { scopeMatches, metadataMatches, objectId, safeId } } = require('./providers/stripe.cjs');
const { promoRef, releasedPromoUse } = require('./promoCodes.cjs');
const { ORDERS, INVENTORY, CURRENT, inventoryTransitionPatch, ticketAddOns, ticketDays, millis } = require('./stripeCommerce.cjs');
const { internals: { TICKETS } } = require('./index.cjs');

const LEASE_MS = 5 * 60_000;
const REFUND_STATES = new Set(['pending', 'requires_action', 'succeeded', 'failed', 'canceled']);
const TERMINAL_TICKET_STATES = new Set(require('shared/ticketCommerce').TICKET_TERMINAL_STATUSES);

// Stripe refused the stored key, so the order's payment cannot be read. A
// buyer who was already at Stripe Checkout when the connection ended may have
// paid. Staff resolve the order in Stripe; nothing is refunded, released or
// issued automatically, and a reconcile after a key replacement clears this.
const CONNECTION_ENDED = Object.freeze({
  code: 'stripe-connection-ended',
  message: 'Stripe refused the site\'s key, so this payment cannot be checked. The buyer may have paid. Check the order in Stripe before changing admission or capacity.',
});

class ReconciliationMismatch extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function requireMatch(condition, code = 'stripe-order-mismatch', message = 'Payment details do not match the saved order.') {
  if (!condition) throw new ReconciliationMismatch(code, message);
}

async function writesAllowed(db, transaction) {
  const policy = await checkDemoWrites({ db, transaction });
  throwIfDemoPolicyUnavailable(policy);
  return policy.ok;
}

function validateFinancialState(order, state, provider) {
  const { session, lineItems, paymentIntent, refunds, disputes } = state;
  requireMatch(scopeMatches(order, provider) && session?.id === order.stripeSessionId &&
    session.livemode === provider.livemode && session.mode === 'payment' &&
    session.ui_mode === 'hosted_page' && metadataMatches(session.metadata, order));
  requireMatch(session.currency === order.currency && Number.isSafeInteger(order.totalAmount) &&
    order.totalAmount >= 0 && session.amount_total === order.totalAmount &&
    session.amount_subtotal === order.subtotalAmount &&
    (session.total_details?.amount_discount || 0) === (order.discountAmount || 0) &&
    (session.total_details?.amount_tax || 0) === (order.taxAmount || 0) &&
    (session.total_details?.amount_shipping || 0) === 0);
  requireMatch(Array.isArray(session.payment_method_types) && session.payment_method_types.length > 0 &&
    session.payment_method_types.every((type) => TICKET_PAYMENT_METHOD_TYPES.includes(type)), 'unsupported-payment-method',
  'This order used a payment method the site does not offer.');
  const addOnLines = order.addOnLines || [];
  requireMatch(Array.isArray(order.lines) && order.lines.length > 0 && Array.isArray(addOnLines) &&
    Array.isArray(lineItems) && lineItems.length === order.lines.length + addOnLines.length);
  const remaining = [...order.lines, ...addOnLines];
  for (const item of lineItems) {
    const metadata = item.price?.product?.metadata || {};
    const index = remaining.findIndex((line) => (line.addOnId
      ? line.addOnId === metadata.eventRunnerAddOnId && metadata.eventRunnerTicketTypeId === undefined
      : line.ticketTypeId === metadata.eventRunnerTicketTypeId && metadata.eventRunnerAddOnId === undefined) &&
      line.quantity === item.quantity && line.unitAmount === item.price?.unit_amount &&
      line.lineAmount === item.amount_subtotal && line.lineAmount === item.amount_total &&
      item.currency === order.currency && item.price?.currency === order.currency && !item.price?.recurring &&
      (item.amount_discount || 0) === 0 && (item.amount_tax || 0) === 0);
    requireMatch(index >= 0);
    remaining.splice(index, 1);
  }
  requireMatch(Array.isArray(order.seats) && Array.isArray(order.ticketIds) &&
    order.seats.length === order.lines.reduce((sum, line) => sum + line.quantity, 0) &&
    order.seats.length === order.ticketIds.length && new Set(order.ticketIds).size === order.ticketIds.length &&
    order.seats.every((seat) => safeId(seat.externalId) && order.ticketIds.includes(seat.externalId)));
  const paymentIntentId = objectId(session.payment_intent);
  requireMatch(!order.stripePaymentIntentId || order.stripePaymentIntentId === paymentIntentId,
    'stripe-payment-identity-mismatch', 'The saved payment identity changed. Capacity and financial history remain unchanged for organizer review.');
  if (paymentIntentId) {
    requireMatch(paymentIntent?.id === paymentIntentId && metadataMatches(paymentIntent.metadata, order) &&
      paymentIntent.livemode === provider.livemode && paymentIntent.currency === order.currency &&
      paymentIntent.amount === order.totalAmount &&
      (!order.stripePaymentIntentId || order.stripePaymentIntentId === paymentIntentId) &&
      !paymentIntent.transfer_data && !paymentIntent.on_behalf_of && !paymentIntent.application_fee_amount);
  }
  if (session.payment_status === 'paid') {
    requireMatch(order.totalAmount > 0 && session.status === 'complete' &&
      paymentIntent?.status === 'succeeded' && paymentIntent.amount_received === order.totalAmount);
  } else if (session.payment_status === 'no_payment_required') {
    requireMatch(order.totalAmount === 0 && session.status === 'complete');
  } else {
    requireMatch(session.payment_status === 'unpaid');
  }
  requireMatch(['open', 'complete', 'expired'].includes(session.status));
  if (session.status === 'expired') {
    requireMatch(!paymentIntent || (['canceled', 'requires_payment_method'].includes(paymentIntent.status) &&
      paymentIntent.amount_received === 0), 'expiration-payment-conflict',
    'The expired Checkout Session still has an unresolved payment. Capacity remains reserved for organizer review.');
  }
  for (const refund of refunds || []) {
    requireMatch(safeId(refund.id) && REFUND_STATES.has(refund.status) &&
      refund.currency === order.currency && objectId(refund.payment_intent) === paymentIntentId &&
      Number.isSafeInteger(refund.amount) && refund.amount > 0 && refund.amount <= order.totalAmount);
  }
  for (const dispute of disputes || []) {
    requireMatch(safeId(dispute.id) && dispute.currency === order.currency &&
      objectId(dispute.payment_intent) === paymentIntentId && dispute.livemode === provider.livemode);
  }
  requireMatch(new Set((refunds || []).map((refund) => refund.id)).size === (refunds || []).length);
  return state;
}

function financialPatch(order, state, at) {
  const refunds = (state.refunds || []).map((refund) => ({
    id: refund.id, amount: refund.amount, currency: refund.currency, status: refund.status,
    createdAt: Number.isFinite(refund.created) ? new Date(refund.created * 1000).toISOString() : null,
    failureReason: typeof refund.failure_reason === 'string' ? refund.failure_reason.slice(0, 100) : null,
  }));
  const disputes = (state.disputes || []).map((dispute) => ({
    id: dispute.id, amount: dispute.amount, currency: dispute.currency, status: String(dispute.status || 'unknown').slice(0, 80),
  }));
  const refundedAmount = refunds.filter((refund) => refund.status === 'succeeded').reduce((sum, refund) => sum + refund.amount, 0);
  requireMatch(refundedAmount <= order.totalAmount);
  let refundStatus = 'none';
  if (refundedAmount > 0) refundStatus = refundedAmount === order.totalAmount ? 'full' : 'partial';
  let reconciliationException = null;
  const fullRefund = order.totalAmount > 0 && refundedAmount === order.totalAmount;
  if (!fullRefund) {
    if (refunds.some((refund) => refund.status === 'pending')) refundStatus = 'pending';
    if (refunds.some((refund) => refund.status === 'requires_action')) refundStatus = 'requires_action';
    if (refunds.some((refund) => refund.status === 'failed')) refundStatus = 'failed';
  }
  // An order without names has no tickets left to choose from (orderNames.cjs).
  if (!fullRefund && !order.namesDeletedAt && refunds.some((refund) => refund.status === 'succeeded' &&
      (!Array.isArray(order.refundAllocations?.[refund.id]) ||
       !order.refundAllocations[refund.id].every((id) => order.ticketIds.includes(id)) ||
       (order.refundAllocations[refund.id].length === 0 &&
        order.refundAllocationDecisions?.[refund.id]?.preserveAdmission !== true)))) {
    reconciliationException = { code: 'refund-allocation-required', message: 'A partial refund needs ticket allocation.' };
  }
  if (!fullRefund && refunds.some((refund) => refund.status === 'failed' || refund.status === 'requires_action')) {
    reconciliationException = { code: 'refund-needs-attention', message: 'A refund needs an organizer to review its current Stripe status.' };
  }
  if (disputes.some((dispute) => !['won', 'warning_closed'].includes(dispute.status))) {
    reconciliationException = { code: 'payment-disputed', message: 'A payment dispute needs an organizer decision; admission has not changed automatically.' };
  }
  const session = state.session;
  const paid = session.payment_status === 'paid' || (order.totalAmount === 0 && session.payment_status === 'no_payment_required');
  let status = paid ? (order.totalAmount === 0 ? 'free' : 'paid') : 'pending';
  let paymentStatus = paid ? 'succeeded' : 'unpaid';
  // A new PaymentIntent also starts in requires_payment_method, before the
  // buyer's first attempt. Only last_payment_error says that an attempt failed.
  const paymentFailed = state.paymentIntent?.status === 'canceled' ||
    (state.paymentIntent?.status === 'requires_payment_method' && Boolean(state.paymentIntent.last_payment_error));
  if (!paid && state.paymentIntent?.status === 'processing') paymentStatus = 'pending';
  if (!paid && paymentFailed) paymentStatus = 'failed';
  // A completed but unpaid Session is a bank debit (ACH) that settles days
  // later; its PaymentIntent is processing and its seats stay held. If the
  // bank refuses it, the PaymentIntent returns to requires_payment_method with
  // an error; that Session can take no second attempt, so the order fails and its seats
  // are released.
  if (!paid && session.status === 'complete' && paymentFailed) status = 'failed';
  if (!paid && session.status === 'expired') { status = 'expired'; paymentStatus = 'expired'; }
  if (fullRefund || order.status === 'refunded') status = 'refunded';
  // A failed refund does not silently restore a credential invalidated by
  // a previous successful refund; that correction is an organizer action.
  return {
    stripeSessionId: session.id, stripePaymentIntentId: objectId(session.payment_intent),
    stripeChargeId: objectId(state.paymentIntent?.latest_charge),
    ...(session.status !== 'open' ? { checkoutUrl: null } : {}),
    checkoutStatus: session.status, status, paymentStatus, refunds, disputes, refundedAmount, refundStatus, reconciliationException,
    ...(paid && !order.paidAt ? { paidAt: at } : {}),
    reconciledAt: at, updatedAt: at,
  };
}

function admissionStatus(order, patch, ticketId, existing) {
  if (TERMINAL_TICKET_STATES.has(existing?.status)) return existing.status;
  if (patch.refundedAmount === order.totalAmount && order.totalAmount > 0) return 'refunded';
  const allocated = patch.refunds.some((refund) => refund.status === 'succeeded' &&
    order.refundAllocations?.[refund.id]?.includes(ticketId));
  return allocated ? 'refunded' : 'valid';
}

async function readTickets(db, order) {
  const refs = (order.ticketIds || []).map((id) => db.collection(TICKETS).doc(id));
  // getAll refuses an empty list.
  if (refs.length === 0) return [];
  const snaps = await db.getAll(...refs);
  return snaps.filter((snap) => snap.exists).map((snap) => snap.data());
}

function ownsReconciliation(current, order, provider, leaseId) {
  return scopeMatches(current, provider) && current.reconciliationLease?.id === leaseId &&
    current.stripeSessionId === order.stripeSessionId && current.attemptId === order.attemptId;
}

async function finishException({ db, ref, order, provider, leaseId, exception, now }) {
  return db.runTransaction(async (tx) => {
    if (!await writesAllowed(db, tx)) return false;
    const current = (await tx.get(ref)).data();
    if (!ownsReconciliation(current, order, provider, leaseId)) return false;
    tx.set(ref, {
      reconciliationException: exception, reconciliationLease: null,
      ...(exception && current.paymentStatus !== 'succeeded' ? { status: 'exception' } : {}),
      updatedAt: now(),
    }, { merge: true });
    return true;
  });
}

async function reconcileStripeOrder({ db, provider, orderId, now = () => new Date(), log = console }) {
  if (!db || !safeId(orderId)) throw new Error('An internal order identifier and database are required.');
  const ref = db.collection(ORDERS).doc(orderId);
  const leaseId = randomUUID();
  const retry = { orderId, externalEventId: provider.externalEventId, complete: false,
    retryWithoutAttempt: true, tickets: [] };
  const blocked = { ...retry, writeBlocked: true };
  const acquired = await db.runTransaction(async (tx) => {
    if (!await writesAllowed(db, tx)) return { blocked: true };
    const snap = await tx.get(ref);
    if (!snap.exists || !scopeMatches(snap.data(), provider)) return { missing: true };
    const order = snap.data();
    if (millis(order.reconciliationLease?.expiresAt) > now().getTime()) return { busy: true };
    tx.set(ref, { reconciliationLease: { id: leaseId, expiresAt: new Date(now().getTime() + LEASE_MS) } }, { merge: true });
    return { order };
  });
  if (acquired.blocked) return blocked;
  if (acquired.missing) return { orderId, externalEventId: provider.externalEventId, complete: true, tickets: [] };
  if (acquired.busy) return retry;
  let order = acquired.order;
  try {
    // Zero-payment orders are fulfilled atomically by commerce itself.
    if (order.totalAmount === 0 && order.paymentStatus === 'succeeded' && order.inventoryState === 'sold') {
      const tickets = await readTickets(db, order);
      const finished = await finishException({ db, ref, order, provider, leaseId, exception: order.reconciliationException || null, now });
      if (!finished) return retry;
      return { orderId, externalEventId: provider.externalEventId, complete: true, tickets, status: order.status };
    }
    if (!order.stripeSessionId) {
      const { recoverCheckoutAttempt } = require('./stripeCheckout.cjs');
      await recoverCheckoutAttempt({ db, provider, orderId, now });
      order = (await ref.get()).data();
      if (!order.stripeSessionId) {
        const exception = order.status === 'exception'
          ? { code: 'checkout-outcome-unknown', message: 'Checkout creation is unresolved. Capacity remains reserved until an organizer confirms the outcome.' }
          : null;
        const finished = await finishException({ db, ref, order, provider, leaseId, exception, now });
        if (!finished) return retry;
        // Stripe refused the payment page, so the seats are back and nothing is left to do.
        const complete = Boolean(exception) || order.checkoutRefused === true;
        return { orderId, externalEventId: provider.externalEventId, complete, tickets: [], exception };
      }
    }
    if (!await writesAllowed(db)) return blocked;
    const state = validateFinancialState(order, await provider.readFinancialState(order), provider);
    const at = now();
    const result = await db.runTransaction(async (tx) => {
      if (!await writesAllowed(db, tx)) return blocked;
      const snap = await tx.get(ref);
      const current = snap.data();
      if (!ownsReconciliation(current, order, provider, leaseId)) return retry;
      // Re-read refund allocations after the API calls; they are human
      // decisions, not provider-owned fields. Ticket cancellations are read
      // with the tickets below.
      validateFinancialState(current, state, provider);
      const patch = financialPatch(current, state, at);
      const inventoryRef = db.collection(INVENTORY).doc(CURRENT);
      const inventorySnap = await tx.get(inventoryRef);
      // Read before any write: an expired hold gives its promo code uses back.
      // Only that case reads the code, so a busy code does not slow other passes.
      const releasing = current.inventoryState === 'held' && (state.session.status === 'expired' || patch.status === 'failed');
      const promoSnap = releasing && current.promo?.code ? await tx.get(promoRef(db, current.promo.code)) : null;
      const ticketRefs = current.seats.map((seat) => db.collection(TICKETS).doc(seat.externalId));
      const ticketSnapshots = ticketRefs.length ? await tx.getAll(...ticketRefs) : [];
      let inventory = inventorySnap.data();
      let inventoryPatch = {};
      const paid = patch.paymentStatus === 'succeeded';
      let promoUse = null;
      if ((paid && current.inventoryState === 'held') || releasing) {
        const transition = inventoryTransitionPatch({ order: current, inventory, to: paid ? 'sold' : 'released' });
        inventory = transition.inventory;
        inventoryPatch = transition.orderPatch;
        if (!paid) promoUse = releasedPromoUse(promoSnap, current, at);
      }
      if (paid && current.inventoryState === 'released') {
        patch.status = 'exception';
        patch.reconciliationException = { code: 'payment-after-capacity-release', message: 'Payment completed after capacity was released. An organizer must resolve the order.' };
      }
      const tickets = [];
      for (let i = 0; i < current.seats.length; i += 1) {
        const seat = current.seats[i];
        const existing = ticketSnapshots[i].exists ? ticketSnapshots[i].data() : null;
        requireMatch(!existing || (existing.orderId === orderId && existing.provider === 'stripe'),
          'ticket-identity-conflict', 'An admission identifier conflicts with another ticket. An organizer must review this order.');
        // A refund after the names were deleted must not bring the tickets back (orderNames.cjs).
        if (!paid || current.namesDeletedAt || patch.reconciliationException?.code === 'payment-after-capacity-release') {
          if (existing) tickets.push(existing);
          continue;
        }
        const ticket = {
          ...(existing || {}), externalId: seat.externalId, orderId, provider: 'stripe', eventId: current.eventId,
          source: current.source || 'checkout',
          ticketTypeId: seat.ticketTypeId, ticketClass: seat.ticketClass, quantity: 1,
          email: existing?.email ?? seat.email, firstName: existing?.firstName ?? seat.firstName ?? null,
          lastName: existing?.lastName ?? seat.lastName ?? null,
          status: admissionStatus(current, patch, seat.externalId, existing),
          claimedByUid: existing?.claimedByUid ?? null, claimedAt: existing?.claimedAt ?? null,
          claimPromptSentAt: existing?.claimPromptSentAt ?? null,
          ...(seat.addOns?.length ? { addOns: ticketAddOns(seat, existing) } : {}),
          ...ticketDays(seat),
          purchasedAt: existing?.purchasedAt || new Date(millis(current.createdAt) || at.getTime()).toISOString(),
          createdAt: existing?.createdAt || at, updatedAt: at,
        };
        tx.set(ticketRefs[i], ticket);
        tickets.push(ticket);
      }
      if (Object.keys(inventoryPatch).length) tx.set(inventoryRef, inventory);
      if (promoUse) tx.set(promoRef(db, current.promo.code), promoUse, { merge: true });
      tx.set(ref, { ...patch, ...inventoryPatch, reconciliationLease: null }, { merge: true });
      return { complete: true, tickets, status: patch.status,
        ...(patch.reconciliationException ? { exception: patch.reconciliationException } : {}),
        // Only an open Session is polled. A settling bank debit takes days;
        // its async_payment_succeeded or _failed webhook wakes the order.
        paymentPending: !paid && state.session.status === 'open',
        nextReconciliationAt: !paid && state.session.status === 'open'
          ? new Date(Math.max(at.getTime() + 60_000, state.session.expires_at * 1000))
          : new Date(at.getTime() + 15 * 60_000),
      };
    });
    return { orderId, externalEventId: provider.externalEventId, ...result };
  } catch (err) {
    let keyRefused = err?.statusCode === 401;
    if (keyRefused) {
      // A refused key ends the connection (stripeConnection.cjs), as checkout
      // does; the marker closes paid sales. If it cannot be written, the work
      // stays retryable below so a later pass writes it.
      const { endStripeConnection } = require('./stripeConnection.cjs');
      keyRefused = await endStripeConnection(db, now).then(() => true, () => false);
    }
    if (err instanceof ReconciliationMismatch || keyRefused) {
      const exception = keyRefused ? CONNECTION_ENDED : { code: err.code, message: err.message };
      const finished = await finishException({ db, ref, order, provider, leaseId, exception, now });
      if (!finished) return retry;
      return { orderId, externalEventId: provider.externalEventId, complete: true,
        tickets: await readTickets(db, order), exception };
    }
    log.error('Stripe reconciliation failed', require('./stripeErrors.cjs').stripeErrorDetails(err));
    await db.runTransaction(async (tx) => {
      if (!await writesAllowed(db, tx)) return;
      const snap = await tx.get(ref);
      if (snap.data()?.reconciliationLease?.id === leaseId) tx.set(ref, { reconciliationLease: null }, { merge: true });
    });
    throw new Error('Stripe reconciliation is temporarily unavailable.');
  }
}

module.exports = {
  reconcileStripeOrder,
  internals: { validateFinancialState, financialPatch, admissionStatus, LEASE_MS, ReconciliationMismatch },
};

'use strict';

const { registrationLanguage, requestLanguage } = require('../email/attendeeLanguage.cjs');

/** Server-authoritative catalog, reservations, Checkout, and purchaser recovery. */
const {
  CURRENCY_EXPONENTS, validateTicketCatalog, publishedTicketCatalog, validateCheckoutRequest, isCommerceRequestId, isCommerceOrderId, isSalesWindowOpen,
  isSettlingPayment, emailMatchesEndings, emailEndingsText,
} = require('shared/ticketCommerce');
const { answeredQuestions, checkAnswers, formForOthers, readRegistrationForm } = require('shared/registrationForm');
const { verifyAuthToken } = require('../core/auth.cjs');
const { promoRef, releasedPromoUse, takePromoCheck } = require('./promoCodes.cjs');
const { requireSeen } = require('../core/confirmation.cjs');
const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { bankPaymentClears, hasDayLeft } = require('./ticketArrivals.cjs');
const { accountsDeletedOn, registrationClosed } = require('shared/config/lifecycle');
const { stripeErrorDetails, isRefusal } = require('./stripeErrors.cjs');
const { holderAnswers } = require('./ticketAnswers.cjs');
const { sendError, methodNotAllowed } = require('../core/errors.cjs');
const {
  CATALOG, CONNECTION, INVENTORY, ORDERS, ATTEMPTS, CURRENT, HOLD_MS, SAFE_RETRY_MS,
  CommerceError, orderIdFor, attemptIdFor, requestFingerprint, providerScope, assertOrderScope,
  normalizeInventory, reserveInventory, priceSelections, makeSeats, ticketsForFreeOrder,
  configuredPublicBase, checkoutRequestFor, addOnViews, millis, iso, inventoryTransitionPatch,
} = require('./stripeCommerce.cjs');

const ATTEMPT_LEASE_MS = 30 * 1000;
const RETRY_BACKOFF_MS = 5 * 1000;
const PURCHASER_WINDOW_MS = 60 * 60 * 1000;
const MAX_PURCHASER_ORDERS = 5;
const MAX_PUBLIC_FREE_SEATS = 20;
/** Ticket statuses that admit their holder (commerceAdmin.cjs ADMITTING). */
const ADMITTING = ['valid', 'pending_info'];

function assertWritableEvent(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)
      || (event.historicalDemo !== undefined && typeof event.historicalDemo !== 'boolean')) {
    throw new CommerceError('config-unavailable', 'Event configuration is unavailable. Try again later.', 503);
  }
  if (event.historicalDemo === true) throw new CommerceError('read-only-demo', 'Ticket purchases are disabled in this historical demo.', 403);
  if (accountsDeletedOn(event)) throw new CommerceError('accounts-deleted', 'This event is over. Ticket sales are closed.', 403);
}

function catalogValue(snap) {
  const result = validateTicketCatalog(snap?.exists ? snap.data() : null);
  if (!result.ok) throw new CommerceError('ticketing-unavailable', 'Ticket sales are not configured.', 503);
  return result.value;
}

/**
 * One person's free admission with this seat added, or null when they already
 * have a free ticket for one of its days. A claim without `dayIds` covers the
 * whole event, so it never joins another free ticket (#2454).
 */
function addFreeClaim(held, { dayIds }) {
  if (!held) return dayIds ? { dayIds } : {};
  if (!held.dayIds || !dayIds || dayIds.some((id) => held.dayIds.includes(id))) return null;
  return { dayIds: [...held.dayIds, ...dayIds] };
}

/** What a purchaser (`budget`) or an attendee (`recipient`) has of the free tickets. */
const freeRef = (db, kind, eventId, email) => db.collection(INVENTORY).doc(`free_${kind}_${orderIdFor(eventId, email.trim().toLowerCase()).slice(4)}`);

/** The writes that give back what a refused order's free tickets took. Reads first. */
async function freeSeatsBack({ db, tx, order, at }) {
  const seats = order.seats.filter((seat) => order.lines[seat.lineIndex].unitAmount === 0);
  if (!seats.length) return [];
  const budgetRef = freeRef(db, 'budget', order.eventId, order.purchaserEmail);
  const days = new Map();
  for (const seat of seats) {
    const recipient = seat.email.trim().toLowerCase();
    days.set(recipient, [...(days.get(recipient) || []), ...(seat.dayIds || [])]);
  }
  const taken = [...days].map(([recipient, dayIds]) => ({ ref: freeRef(db, 'recipient', order.eventId, recipient), dayIds }));
  const [budget, ...claims] = await tx.getAll(budgetRef, ...taken.map(({ ref }) => ref));
  return [
    ...(budget.exists ? [() => tx.set(budgetRef, { allocated: Math.max(0, budget.data().allocated - seats.length), updatedAt: at })] : []),
    ...taken.map(({ ref, dayIds }, index) => () => {
      const left = claims[index].data()?.dayIds?.filter((id) => !dayIds.includes(id));
      if (left?.length) tx.set(ref, { ...claims[index].data(), dayIds: left });
      else tx.delete(ref);
    }),
  ];
}

/** The ticket type a comp asks for, as the catalog has it now. */
function compTypeNow(catalog, request) {
  const type = catalog.ticketTypes.find((candidate) => candidate.id === request.lines[0].ticketTypeId);
  const state = !type ? 'That ticket type is no longer offered.'
    : !type.active ? `“${type.name}” is turned off now.`
      : `“${type.name}” has ${type.capacity} places in all now.`;
  return `${state} Go back and review the tickets, then try again.`;
}

/**
 * Answers given at checkout (ADR 0008 §5), checked against the live form.
 * Returns the checked answers per seat (null when a seat has none to keep).
 * Each holder answers the photo and directory questions after the claim, so
 * checkout never requires them and drops an answer that a page still sends.
 */
function checkSeatAnswers(request, form) {
  if (request.formRevision !== form.revision) {
    throw new CommerceError('form-changed', 'The registration questions changed. Reload the page to see the current questions.', 409);
  }
  const asked = formForOthers(form);
  const errors = [];
  const perSeat = request.lines.map((line, lineIndex) => line.attendees.map((person, seatIndex) => {
    if (person.answers === undefined) return null;
    const checked = checkAnswers(holderAnswers(person.answers), asked);
    if (!checked.ok) {
      for (const [id, message] of Object.entries(checked.errors)) errors.push(`lines.${lineIndex}.attendees.${seatIndex}.answers.${id}: ${message}`);
      return null;
    }
    // All blank: nothing to hold, so the attendee answers later at /registration.
    return Object.keys(checked.answers).length ? checked.answers : null;
  }));
  if (errors.length) throw new CommerceError('invalid-checkout', errors.join('; '), 400);
  return perSeat;
}

function requirePaymentCredentials(provider, ended = false) {
  if (provider.hasPaymentCredentials !== true || ended) {
    throw new CommerceError('ticketing-unavailable', 'Paid ticket sales are not configured. Try again later.', 503);
  }
}

async function verifiedPurchaser(auth, req) {
  const decoded = await verifyAuthToken({ auth }, req);
  if (!decoded?.uid) throw new CommerceError('unauthorized', 'Sign in to buy or view your tickets.', 401);
  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  if (decoded.email_verified !== true || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new CommerceError('email-unverified', 'Verify your email before buying or viewing tickets.', 403);
  }
  return { uid: decoded.uid, email };
}

/**
 * Marks a refusal after which the request has no order that holds seats or can
 * take a payment. The ticket page then keeps the typed details and lets the
 * buyer send a new request.
 */
function nothingHeld(err) {
  return Object.assign(err, { nothingHeld: true });
}

function handleError(res, err, log = console) {
  if (err instanceof CommerceError) {
    const held = err.nothingHeld ? { nothingHeld: true } : {};
    if (err.status === 429 && Number.isInteger(err.retryAfterSeconds)) {
      res.set('Retry-After', String(err.retryAfterSeconds));
      res.status(429).json({ error: { ...held, code: err.code, message: err.message, retryAfterSeconds: err.retryAfterSeconds } });
      return;
    }
    if (err.code === 'purchase-in-progress' && isCommerceOrderId(err.existingOrderId)) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, existingOrderId: err.existingOrderId } });
      return;
    }
    sendError(res, err.status, err.code, err.message, held);
    return;
  }
  // Never serialize Stripe payloads, attendee assignments, or provider error text.
  log.error('Ticket commerce request failed.', { name: err?.name || 'Error' });
  sendError(res, 503, 'ticketing-unavailable', 'Ticketing is temporarily unavailable. Retry your existing order.');
}

function purchaserWindow(pointer, at) {
  let windowStart = millis(pointer?.windowStart);
  let ordersInWindow = pointer?.ordersInWindow;
  // A pointer from before the rate ceiling has no window fields. Start its
  // first window once; malformed partial counters do not reset the budget.
  if (pointer?.windowStart === undefined && ordersInWindow === undefined) {
    windowStart = at.getTime();
    ordersInWindow = 0;
  } else if (!Number.isFinite(windowStart) || !Number.isSafeInteger(ordersInWindow) || ordersInWindow < 0) {
    throw new CommerceError('inventory-invalid', 'This checkout needs organizer review.', 503);
  }
  if (at.getTime() - windowStart >= PURCHASER_WINDOW_MS) {
    windowStart = at.getTime();
    ordersInWindow = 0;
  }
  if (ordersInWindow >= MAX_PURCHASER_ORDERS) {
    const retryAfterSeconds = Math.max(1, Math.ceil((windowStart + PURCHASER_WINDOW_MS - at.getTime()) / 1000));
    const minutes = Math.ceil(retryAfterSeconds / 60);
    const error = new CommerceError('rate-limited', `You have reached the ticket order limit. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`, 429);
    error.retryAfterSeconds = retryAfterSeconds;
    throw error;
  }
  return { windowStart: new Date(windowStart), ordersInWindow: ordersInWindow + 1 };
}

async function readTicketingCatalog({ db, provider, getConfig, now = () => new Date() }) {
  const config = typeof getConfig === 'function' ? await getConfig() : {};
  const closed = {
    provider: provider?.name || 'none', mode: provider?.livemode === true ? 'live' : 'test',
    salesEnabled: false, catalogRevision: null, currency: null, currencyExponent: 2,
    eventName: typeof config?.event?.name === 'string' ? config.event.name : '',
    refundPolicy: '', taxTreatment: null, taxAmount: 0, feeAmount: 0,
    salesStartAt: null, salesEndAt: null,
    maxPerOrder: 0, ticketTypes: [], addOns: [], showBeforeSignIn: false, showHomePrice: false, closedReason: 'Tickets are not on sale yet.',
  };
  let scope;
  try { scope = providerScope(provider); } catch { return closed; }
  const [catalogSnap, inventorySnap, eventSnap, connectionSnap] = await db.getAll(
    db.collection(CATALOG).doc(CURRENT), db.collection(INVENTORY).doc(CURRENT), db.collection('config').doc('event'),
    db.collection(CATALOG).doc(CONNECTION),
  );
  const catalog = publishedTicketCatalog(catalogSnap.exists ? catalogSnap.data() : null);
  if (!catalog) return closed;
  const event = eventSnap.exists ? eventSnap.data() : null;
  try { assertWritableEvent(event); } catch (err) { return { ...closed, closedReason: err.message }; }
  const inventory = normalizeInventory(inventorySnap.data(), scope.eventId);
  const eventRemaining = Math.max(0, catalog.capacity - inventory.held - inventory.sold);
  const at = now();
  const windowOpen = isSalesWindowOpen(catalog, at) && !registrationClosed(event, at);
  const salesEnabled = !catalog.salesPaused && catalog.commercialTermsConfirmed && windowOpen && eventRemaining > 0;
  const paidConfigured = provider.hasPaymentCredentials === true && connectionSnap.data()?.ended !== true;
  const ticketTypes = catalog.ticketTypes.filter((type) => type.visibility === 'public' && type.active).map((type) => {
    const counts = inventory.types[type.id] || { held: 0, sold: 0 };
    const remaining = Math.min(eventRemaining, Math.max(0, type.capacity - counts.held - counts.sold));
    return {
      id: type.id, name: type.name, group: type.group, description: type.description, unitAmount: type.unitAmount, regularAmount: type.regularAmount,
      remaining, available: salesEnabled && (type.unitAmount === 0 || paidConfigured) &&
        isSalesWindowOpen(type, at) && hasDayLeft(type.dayIds, at, event) && remaining >= type.minPerOrder,
      minPerOrder: type.minPerOrder, maxPerOrder: type.maxPerOrder,
      salesStartAt: type.salesStartAt, salesEndAt: type.salesEndAt, emailEndings: type.emailEndings ?? [], dayIds: type.dayIds,
    };
  });
  const offered = new Set(ticketTypes.map((type) => type.id));
  const addOns = catalog.addOns.filter((addOn) => addOn.active).map((addOn) => {
    const counts = inventory.addOns?.[addOn.id] || { held: 0, sold: 0 };
    const remaining = addOn.capacity === null ? null : Math.max(0, addOn.capacity - counts.held - counts.sold);
    return {
      id: addOn.id, name: addOn.name, description: addOn.description, unitAmount: addOn.unitAmount,
      acknowledgement: addOn.acknowledgement, ticketTypeIds: addOn.ticketTypeIds.filter((typeId) => offered.has(typeId)),
      remaining, available: salesEnabled && (addOn.unitAmount === 0 || paidConfigured) && remaining !== 0,
    };
  }).filter((addOn) => addOn.ticketTypeIds.length);
  const anyAvailable = salesEnabled && ticketTypes.some((type) => type.available);
  return {
    ...closed, salesEnabled: anyAvailable, catalogRevision: catalog.revision, currency: catalog.currency,
    currencyExponent: CURRENCY_EXPONENTS[catalog.currency],
    eventName: typeof event.name === 'string' ? event.name : closed.eventName,
    refundPolicy: catalog.refundPolicy, taxTreatment: catalog.taxTreatment,
    salesStartAt: catalog.salesStartAt, salesEndAt: catalog.salesEndAt,
    maxPerOrder: catalog.maxPerOrder, ticketTypes, addOns, showBeforeSignIn: catalog.showBeforeSignIn, showHomePrice: catalog.showHomePrice,
    closedReason: anyAvailable ? null : (catalog.salesPaused ? 'Ticket sales are paused.' : eventRemaining === 0 ? 'This event is sold out.' : 'Ticket sales are currently closed.'),
  };
}

/**
 * Reserve first. The original prices, assignments, exact provider request and
 * idempotency key commit together before any network call. A retry never builds
 * another payment request from newer catalog data or a different cart.
 */
async function reserveCommerceOrder({
  db, provider, getConfig, actor, request, source = 'checkout', reason = '', now = () => new Date(), env = process.env,
  expectedRevision,
}) {
  const scope = providerScope(provider);
  const comp = source === 'comp';
  const compCsv = comp && request.compCsv === true;
  const id = request.orderId || orderIdFor(actor.uid, request.requestId);
  const attemptId = attemptIdFor(id);
  // A CSV comp order is keyed by ticket type and email, so a rerun with a
  // changed name or reason reopens it instead of conflicting.
  const fingerprint = request.resume ? null : compCsv
    ? requestFingerprint({ lines: request.lines.map((line) => ({ ticketTypeId: line.ticketTypeId, emails: line.attendees.map((person) => person.email) })) }, source)
    : requestFingerprint(request, source, reason);
  const config = typeof getConfig === 'function' ? await getConfig() : {};
  // Free and comp orders have no external redirect; paid configuration is
  // checked before their reservation below, once the catalog establishes price.
  return db.runTransaction(async (tx) => {
    const orderRef = db.collection(ORDERS).doc(id);
    const attemptRef = db.collection(ATTEMPTS).doc(attemptId);
    const eventRef = db.collection('config').doc('event');
    // Reading the profile in this transaction makes account deletion conflict
    // with a new reservation. First sign-in can retry after profile creation.
    const [existing, eventSnap, accountSnap] = await tx.getAll(
      orderRef, eventRef, ...(comp ? [] : [db.collection('users').doc(actor.uid)]),
    );
    assertWritableEvent(eventSnap.exists ? eventSnap.data() : null);
    if (!comp && !accountSnap.exists) {
      throw new CommerceError('account-not-ready', 'Your account is still being set up. Wait a moment and try again.', 503);
    }
    if (existing.exists) {
      const order = existing.data();
      if (order.source !== source || (compCsv ? order.compCsv !== true : order.purchaserUid !== actor.uid)) {
        throw new CommerceError('not-found', 'Order not found.', 404);
      }
      assertOrderScope(order, provider);
      if (fingerprint && order.requestFingerprint !== fingerprint) {
        throw new CommerceError('idempotency-conflict', 'This request ID already belongs to a different order. Resume the original order.');
      }
      return { order, created: false };
    }
    if (request.resume) throw new CommerceError('not-found', 'Order not found.', 404);
    // A new order needs every attendee's last name. A retry of an order made
    // before last names were required resolves above, before this check.
    if (request.lines.some((line) => line.attendees.some((person) => !person.lastName))) {
      throw new CommerceError('invalid-checkout', 'Enter each attendee’s last name.', 400);
    }
    if (!comp && (!Number.isSafeInteger(request.catalogRevision) || request.catalogRevision < 0)) {
      throw new CommerceError('invalid-checkout', 'Review the current ticket prices and terms before starting this order.', 400);
    }
    const inventoryRef = db.collection(INVENTORY).doc(CURRENT);
    // One private pointer per purchaser is a transaction lock, not pending
    // work: nobody drains it. Reading the referenced order means a completed
    // or released checkout does not need a second cleanup write to unlock it.
    const purchaserRef = db.collection(INVENTORY).doc(`purchaser_${orderIdFor(actor.uid, 'inventory').slice(4)}`);
    const hasAnswers = request.lines.some((line) => line.attendees.some((person) => person.answers !== undefined));
    const promoCode = comp ? null : request.promoCode || null;
    // The form joins the read set only when answers came, so a question edit
    // racing this reservation retries it against the new form. The code joins
    // when one came, so two checkouts racing its last use cannot both take it.
    const [catalogSnap, inventorySnap, connectionSnap, purchaserSnap, formSnap, promoSnap] = await Promise.all([
      tx.get(db.collection(CATALOG).doc(CURRENT)),
      tx.get(inventoryRef),
      tx.get(db.collection(CATALOG).doc(CONNECTION)),
      comp ? Promise.resolve(null) : tx.get(purchaserRef),
      hasAnswers ? tx.get(db.collection('config').doc('registration_form')) : Promise.resolve(null),
      promoCode ? tx.get(promoRef(db, promoCode)) : Promise.resolve(null),
    ]);
    const catalog = catalogValue(catalogSnap);
    // The catalog is in this transaction's read set. A concurrent price or
    // policy save retries here before capacity, quota, or payment is written.
    // Existing orders returned above retain their original accepted terms.
    if (comp) requireSeen({ seen: expectedRevision, current: catalog.revision, now: () => compTypeNow(catalog, request) });
    else if (request.catalogRevision !== catalog.revision) {
      throw new CommerceError('catalog-changed', 'Ticket prices or terms have changed. Review the updated catalog before continuing.');
    }
    const form = hasAnswers ? readRegistrationForm(formSnap.exists ? formSnap.data() : null) : null;
    const seatAnswers = hasAnswers ? checkSeatAnswers(request, form) : null;
    if (purchaserSnap?.exists) {
      const previousId = purchaserSnap.data()?.orderId;
      if (!isCommerceOrderId(previousId)) throw new CommerceError('inventory-invalid', 'This checkout needs organizer review.', 503);
      const previous = await tx.get(db.collection(ORDERS).doc(previousId));
      if (previous.exists) {
        const order = previous.data();
        if (order.purchaserUid !== actor.uid) throw new CommerceError('inventory-invalid', 'This checkout needs organizer review.', 503);
        assertOrderScope(order, provider);
        if (order.inventoryState === 'held') {
          const error = new CommerceError('purchase-in-progress', 'Resume your current checkout before starting another order.');
          error.existingOrderId = previousId;
          throw error;
        }
      }
    }
    const at = now();
    const rate = comp ? null : purchaserWindow(purchaserSnap?.data(), at);
    const promo = promoSnap?.exists ? promoSnap.data() : null;
    const priced = priceSelections({ catalog, request, at, event: eventSnap.data(), comp, promo });
    // Staff comp orders choose their own recipients. Every other seat of a
    // type limited to email endings needs an attendee email at one of them.
    for (const line of comp ? [] : request.lines) {
      const type = catalog.ticketTypes.find((entry) => entry.id === line.ticketTypeId);
      if (line.attendees.some((person) => !emailMatchesEndings(person.email, type?.emailEndings))) {
        throw new CommerceError('email-ending-required', `${type.name} tickets are only for email addresses ending in ${emailEndingsText(type.emailEndings)}.`, 400);
      }
    }
    const paid = priced.totalAmount > 0;
    if (paid) requirePaymentCredentials(provider, connectionSnap.data()?.ended === true);
    const publicBase = paid ? configuredPublicBase(config, env) : null;
    // makeSeats copies each attendee as given; keep only the checked answers.
    const seats = makeSeats(id, priced.lines, request, { catalog, priced }).map(({ answers: _given, ...seat }) => {
      const answers = seatAnswers?.[seat.lineIndex]?.[seat.seatIndex];
      return answers ? { ...seat, answers } : seat;
    });
    // These private, durable allocation records deliberately outlive the hourly
    // order window and user profiles. A new request ID or recreated account
    // with the same verified email must not replenish permanent free inventory.
    // Only an order that Stripe refused gives them back: it never had a payment page.
    const freeSeats = comp ? [] : seats.filter((seat) => priced.lines[seat.lineIndex].unitAmount === 0);
    let freeBudgetRef;
    let freeBudget;
    let freeClaims = [];
    if (freeSeats.length) {
      freeBudgetRef = freeRef(db, 'budget', scope.eventId, actor.email);
      const claimed = new Map();
      for (const seat of freeSeats) {
        const recipient = seat.email.trim().toLowerCase();
        const claim = addFreeClaim(claimed.get(recipient), seat);
        if (!claim) throw new CommerceError('duplicate-free-recipient', 'Each free ticket needs a different attendee email.', 400);
        claimed.set(recipient, claim);
      }
      const recipientRefs = [...claimed.keys()].map((recipient) => freeRef(db, 'recipient', scope.eventId, recipient));
      const [budgetSnap, ...recipientSnaps] = await tx.getAll(freeBudgetRef, ...recipientRefs);
      const allocated = budgetSnap.exists ? budgetSnap.data().allocated : 0;
      if (!Number.isSafeInteger(allocated) || allocated < 0) {
        throw new CommerceError('inventory-invalid', 'This checkout needs organizer review.', 503);
      }
      if (allocated + freeSeats.length > Math.min(MAX_PUBLIC_FREE_SEATS, catalog.maxPerOrder)) {
        throw new CommerceError('free-seat-limit', 'You have reached the free ticket limit for this event. Contact the organizer for help.', 403);
      }
      freeClaims = [...claimed.values()].map((claim, index) => ({
        ref: recipientRefs[index], claim: addFreeClaim(recipientSnaps[index].exists ? recipientSnaps[index].data() : undefined, claim),
      }));
      if (freeClaims.some(({ claim }) => !claim)) {
        throw new CommerceError('duplicate-free-recipient', 'An attendee already has a free ticket allocation. Contact the organizer for help.');
      }
      freeBudget = { allocated: allocated + freeSeats.length, updatedAt: at };
    }
    // One complimentary ticket of a type per email, whoever issues it and
    // however often (#1790): a claim per type and email, written with the
    // tickets. A second tab, a reload or a second staff member gets a refusal
    // while the first ticket admits; a cancelled or refunded one, or one an
    // attendee correction moved to another address, gives way to a
    // replacement.
    const compClaims = new Map();
    if (comp) {
      for (const seat of seats) {
        const email = seat.email.trim().toLowerCase();
        const key = orderIdFor(scope.eventId, JSON.stringify(['comp', seat.ticketTypeId, email])).slice(4);
        if (!compClaims.has(key)) {
          compClaims.set(key, { ref: db.collection(INVENTORY).doc(`comp_claim_${key}`), ticketId: seat.externalId, email, ticketTypeId: seat.ticketTypeId });
        }
      }
      const claims = [...compClaims.values()];
      const claimSnaps = await tx.getAll(...claims.map((claim) => claim.ref));
      const heldBy = claimSnaps.map((snap, index) => ({ claim: claims[index], ticketId: snap.exists ? snap.data().ticketId : null }))
        .filter(({ ticketId }) => typeof ticketId === 'string');
      const held = heldBy.length ? await tx.getAll(...heldBy.map(({ ticketId }) => db.collection('tickets').doc(ticketId))) : [];
      const stillHolds = (snap, { claim }) => {
        const ticket = snap.exists ? snap.data() : null;
        return Boolean(ticket) && ADMITTING.includes(ticket.status)
          && String(ticket.email ?? '').trim().toLowerCase() === claim.email && ticket.ticketTypeId === claim.ticketTypeId;
      };
      if (held.some((snap, index) => stillHolds(snap, heldBy[index]))) {
        throw new CommerceError('comp-exists', 'An attendee already has a complimentary ticket of this type. Open that order to resend it instead.', 409);
      }
    }
    const accountLanguage = accountSnap?.data()?.registrationLanguage;
    const savedLanguage = accountLanguage === 'en' || accountLanguage === 'es'
      ? accountLanguage : registrationLanguage(eventSnap.data(), request.lang);
    const order = {
      id, orderId: id, provider: 'stripe', ...scope,
      attemptId, source, purchaserUid: actor.uid, purchaserEmail: actor.email,
      ...(!comp && savedLanguage ? { registrationLanguage: savedLanguage } : {}),
      requestFingerprint: fingerprint, catalogRevision: catalog.revision,
      currency: catalog.currency, currencyExponent: CURRENCY_EXPONENTS[catalog.currency],
      ...priced, taxAmount: 0, discountAmount: 0, feeAmount: 0,
      taxTreatment: catalog.taxTreatment, refundPolicy: catalog.refundPolicy,
      seats, ticketIds: seats.map((seat) => seat.externalId),
      status: paid ? 'pending' : 'free', paymentStatus: paid ? 'pending' : 'succeeded',
      inventoryState: paid ? 'held' : 'sold',
      stripeSessionId: null, stripePaymentIntentId: null, checkoutUrl: null,
      expiresAt: paid ? new Date(at.getTime() + HOLD_MS).toISOString() : null,
      refundStatus: 'none', refundedAmount: 0,
      createdAt: at, updatedAt: at,
      ...(comp ? { compReason: reason, compedByUid: actor.uid } : {}),
      ...(compCsv ? { compCsv: true } : {}),
      // The questions as the purchaser saw them, copied with each seat's
      // answers to ticket_answers when that attendee claims the ticket.
      ...(hasAnswers ? {
        registrationFormRevision: form.revision,
        registrationQuestions: answeredQuestions(form, Object.assign({}, ...seats.map((seat) => seat.answers || {})), requestLanguage(eventSnap.data(), request.lang)),
      } : {}),
    };
    const inventory = reserveInventory({
      inventory: inventorySnap.data(), catalog, lines: order.lines, addOnLines: order.addOnLines,
      eventId: scope.eventId, state: order.inventoryState,
    });
    const attempt = {
      id: attemptId, orderId: id, purchaserUid: actor.uid, ...scope,
      state: paid ? 'prepared' : 'succeeded', idempotencyKey: `eventrunner:${attemptId}`,
      stripeRequest: paid ? checkoutRequestFor(order, publicBase, {
        stripeDescription: catalog.stripeDescription,
        eventName: config?.event?.name,
        siteId: env.EVENT_FIREBASE_PROJECT_ID || env.GCLOUD_PROJECT,
        bankPayment: bankPaymentClears(seats, at, new Date(order.expiresAt), eventSnap.data()),
      }) : null,
      stripeSessionId: null, requestFingerprint: fingerprint,
      createdAt: at, updatedAt: at, lastTriedAt: null, leaseUntil: null, retryNotBefore: null,
    };
    if (freeBudgetRef) {
      tx.set(freeBudgetRef, freeBudget);
      for (const { ref, claim } of freeClaims) tx.set(ref, { ...claim, orderId: id, createdAt: at });
    }
    if (priced.promo) {
      tx.set(promoRef(db, promoCode), { used: (promo.used || 0) + priced.promo.discountedSeats, updatedAt: at }, { merge: true });
    }
    tx.create(orderRef, order);
    tx.create(attemptRef, attempt);
    for (const claim of compClaims.values()) tx.set(claim.ref, { orderId: id, ticketId: claim.ticketId, updatedAt: at });
    tx.set(inventoryRef, { ...inventory, updatedAt: at });
    if (!comp) tx.set(purchaserRef, { orderId: id, ...rate, updatedAt: at });
    if (paid) {
      // This uses the existing provider-consistency queue. If the function
      // dies after Stripe receives creation, the frozen attempt is recoverable.
      tx.create(db.collection('ticket_sync_queue').doc(id), {
        orderId: id, provider: 'stripe', status: 'pending', attempts: 0,
        // Recover a crash before Stripe creation while the frozen Session
        // still meets Stripe's minimum of 30 minutes until expiry.
        readyAt: new Date(at.getTime() + ATTEMPT_LEASE_MS + 5000), createdAt: at, updatedAt: at,
        lastEventType: 'checkout.reserved',
      });
    } else {
      for (const ticket of ticketsForFreeOrder(order, at)) tx.create(db.collection('tickets').doc(ticket.externalId), ticket);
    }
    tx.create(db.collection('admin_logs').doc(`ticketing_order_${id}`), {
      action: comp ? 'ticketing.comp' : paid ? 'ticketing.order_reserved' : 'ticketing.free_order',
      actorUid: actor.uid, uid: actor.uid, orderId: id, ticketIds: order.ticketIds,
      docPath: `${ORDERS}/${id}`, at, ...(comp ? { reason } : {}),
    });
    return { order, created: true };
  });
}

function safeCheckoutUrl(value) {
  try {
    const url = new URL(value);
    // This value comes only from an account-verified Stripe Session. Stripe
    // may return the merchant's custom Checkout domain.
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function verifyCreatedSession(session, order) {
  return typeof session?.id === 'string' && /^cs_[a-zA-Z0-9_]+$/.test(session.id)
    && session.livemode === order.livemode
    && session.mode === 'payment'
    && session.metadata?.eventRunnerOrderId === order.id
    && session.metadata?.eventRunnerEventId === order.eventId
    && session.metadata?.eventRunnerAttemptId === order.attemptId
    && session.currency === order.currency
    && session.amount_total === order.totalAmount
    && session.amount_subtotal === order.subtotalAmount;
}

/**
 * Resume only the exact persisted creation call, within Stripe's retention
 * window. No reconciliation calls here: provider reconciliation can call this
 * recovery without a recursive dependency or trusting a redirect.
 */
async function recoverCheckoutAttempt({ db, provider, orderId, now = () => new Date(), log = console }) {
  const orderRef = db.collection(ORDERS).doc(orderId);
  const lease = await db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new CommerceError('not-found', 'Order not found.', 404);
    const order = orderSnap.data();
    assertOrderScope(order, provider);
    if (order.status !== 'pending' || order.stripeSessionId || order.totalAmount === 0) return { order };
    const attemptRef = db.collection(ATTEMPTS).doc(order.attemptId);
    const [attemptSnap, eventSnap] = await tx.getAll(attemptRef, db.collection('config').doc('event'));
    assertWritableEvent(eventSnap.data());
    const attempt = attemptSnap.data();
    if (!attempt || attempt.orderId !== order.id || !attempt.stripeRequest || !attempt.idempotencyKey) {
      throw new CommerceError('attempt-unavailable', 'This order needs organizer review.', 503);
    }
    const at = now();
    const age = at.getTime() - millis(attempt.createdAt);
    if (!Number.isFinite(age) || age < 0 || age >= SAFE_RETRY_MS) {
      const patch = {
        status: 'exception', paymentStatus: 'pending', updatedAt: at,
        reconciliationException: {
          code: 'checkout-outcome-unknown',
          message: 'Checkout creation is unresolved. Capacity remains reserved until an organizer confirms the outcome.',
        },
      };
      tx.set(orderRef, patch, { merge: true });
      tx.set(attemptRef, { state: 'exception', leaseUntil: null, updatedAt: at }, { merge: true });
      return { order: { ...order, ...patch } };
    }
    requirePaymentCredentials(provider);
    if (millis(attempt.leaseUntil) > at.getTime() || millis(attempt.retryNotBefore) > at.getTime()) return { order };
    const leaseToken = `${at.getTime()}:${require('node:crypto').randomBytes(12).toString('hex')}`;
    tx.set(attemptRef, {
      state: 'creating', leaseToken, leaseUntil: new Date(at.getTime() + ATTEMPT_LEASE_MS),
      lastTriedAt: at, updatedAt: at,
    }, { merge: true });
    return { order, attempt, leaseToken };
  });
  if (!lease.attempt) return lease.order;
  const policy = await checkDemoWrites({ db });
  if (!policy.ok) throw new CommerceError(policy.code, policy.message, policy.status);
  let session = null;
  let refused = false;
  let unsent = false;
  try {
    session = await provider.createCheckoutSession(lease.attempt.stripeRequest, { idempotencyKey: lease.attempt.idempotencyKey });
  } catch (err) {
    log.error('Stripe checkout creation failed', stripeErrorDetails(err));
    // A lost/failed response cannot establish that Stripe did not create the
    // session. Keep inventory held and keep the same key and request forever.
    // A refusal of the first try is different: this key was never sent before,
    // so no payment page exists and the seats go back on sale below.
    const neverSent = lease.attempt.state === 'prepared';
    refused = neverSent && !(err?.sends > 1) && isRefusal(err);
    unsent = neverSent && err?.sends === 0;
    // Stripe refusing the key says the client ended the connection, so paid
    // tickets close for the next buyer. docs/DEPLOY_RUNBOOK.md §12.5 reopens them.
    // Any other refusal can mean that the account takes no payments.
    const connection = require('./stripeConnection.cjs');
    if (err?.statusCode === 401) await connection.endStripeConnection(db, now).catch(() => {});
    else if (isRefusal(err)) await connection.closeWithoutPayments({ db, provider, now }).catch(() => {});
  }
  return db.runTransaction(async (tx) => {
    const attemptRef = db.collection(ATTEMPTS).doc(lease.order.attemptId);
    const [orderSnap, attemptSnap, eventSnap] = await tx.getAll(orderRef, attemptRef, db.collection('config').doc('event'));
    assertWritableEvent(eventSnap.data());
    const order = orderSnap.data();
    if (!order) throw new CommerceError('not-found', 'Order not found.', 404);
    const at = now();
    const attempt = attemptSnap.data();
    // A webhook may have completed this order while the API response was in
    // flight. Never regress it or allow a stale lease to erase a newer result.
    if (order.status !== 'pending' || order.stripeSessionId || attempt?.leaseToken !== lease.leaseToken) return order;
    if (refused) {
      const inventoryRef = db.collection(INVENTORY).doc(CURRENT);
      const inventorySnap = await tx.get(inventoryRef);
      const promoSnap = order.promo?.code ? await tx.get(promoRef(db, order.promo.code)) : null;
      const transition = inventoryTransitionPatch({ order, inventory: inventorySnap.data(), to: 'released' });
      const promoUse = releasedPromoUse(promoSnap, order, at);
      const giveBack = await freeSeatsBack({ db, tx, order, at });
      const patch = { ...transition.orderPatch, status: 'expired', paymentStatus: 'expired', checkoutRefused: true, updatedAt: at };
      tx.set(inventoryRef, { ...transition.inventory, updatedAt: at });
      if (promoUse) tx.set(promoRef(db, order.promo.code), promoUse, { merge: true });
      for (const write of giveBack) write();
      tx.set(orderRef, patch, { merge: true });
      tx.set(attemptRef, { state: 'refused', leaseUntil: null, updatedAt: at }, { merge: true });
      tx.create(db.collection('admin_logs').doc(`ticketing_refused_${order.id}`), {
        action: 'ticketing.checkout-refused', actorUid: null, uid: null, orderId: order.id, ticketIds: order.ticketIds,
        docPath: `${ORDERS}/${order.id}`, at,
      });
      return { ...order, ...patch };
    }
    if (!session) {
      tx.set(attemptRef, {
        state: unsent ? 'prepared' : 'unknown', leaseUntil: null, retryNotBefore: new Date(at.getTime() + RETRY_BACKOFF_MS), updatedAt: at,
      }, { merge: true });
      return order;
    }
    if (!verifyCreatedSession(session, order)) {
      const patch = {
        status: 'exception', updatedAt: at,
        reconciliationException: { code: 'payment-snapshot-mismatch', message: 'Payment details do not match the saved order. An organizer must review it.' },
      };
      tx.set(orderRef, patch, { merge: true });
      tx.set(attemptRef, { state: 'exception', leaseUntil: null, updatedAt: at }, { merge: true });
      return { ...order, ...patch };
    }
    const patch = {
      stripeSessionId: session.id,
      stripePaymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id || null,
      checkoutUrl: session.status === 'open' ? safeCheckoutUrl(session.url) : null,
      updatedAt: at,
    };
    tx.set(orderRef, patch, { merge: true });
    tx.set(attemptRef, { state: 'created', stripeSessionId: session.id, leaseUntil: null, updatedAt: at }, { merge: true });
    return { ...order, ...patch };
  });
}

function checkoutResponse(order) {
  return {
    orderId: order.id, status: order.status, paymentStatus: order.paymentStatus,
    checkoutUrl: order.status === 'pending' ? safeCheckoutUrl(order.checkoutUrl) : null,
    expiresAt: iso(order.expiresAt), ticketIds: order.status === 'free' || order.status === 'paid' ? order.ticketIds : [],
  };
}

async function createCompOrder({ db, provider, getConfig, actorUid, ticketTypeId, attendees, requestId, reason, formRevision, csvUpload = false, expectedRevision, now, env }) {
  if (typeof actorUid !== 'string' || !actorUid || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500) {
    throw new CommerceError('invalid-comp', 'An organizer and a reason of at most 500 characters are required.', 400);
  }
  const parsed = validateCheckoutRequest({
    requestId: csvUpload ? 'comp-csv-upload-v1' : requestId,
    lines: [{ ticketTypeId, quantity: attendees?.length, attendees }],
    ...(formRevision === undefined ? {} : { formRevision }),
  });
  if (!parsed.ok) throw new CommerceError('invalid-comp', parsed.issues[0].message, 400);
  const request = parsed.value;
  if (csvUpload) {
    const [person, ...rest] = request.lines[0].attendees;
    if (rest.length || person.answers !== undefined) {
      throw new CommerceError('invalid-comp', 'Use one attendee per complimentary CSV row.', 400);
    }
    // One order per attendee email and ticket type, claimed in the order
    // transaction across operators, so any rerun reopens the rows it issued.
    request.orderId = orderIdFor('comp-csv', JSON.stringify([providerScope(provider), ticketTypeId, person.email]));
    request.compCsv = true;
  }
  const result = await reserveCommerceOrder({
    db, provider, getConfig, actor: { uid: actorUid, email: null }, request,
    source: 'comp', reason: reason.trim(), now, env, expectedRevision,
  });
  return { ...checkoutResponse(result.order), order: result.order, created: result.created };
}

/**
 * The registration questions for the ticket page (#2678), so its form does not
 * wait for a second connection. `config/registration_form` is publicly
 * readable (firestore.rules), so this shows nothing new. A failed read leaves
 * them out: the page has its own live read, and tickets must still show.
 */
async function readCatalogQuestions({ db, log = console }) {
  try {
    const snap = await db.collection('config').doc('registration_form').get();
    if (!snap.exists) return { registrationForm: null };
    const { updatedAt: _updatedAt, ...form } = snap.data();
    return { registrationForm: form };
  } catch (err) {
    log.error('The registration questions could not be read for the catalog.', { name: err?.name || 'Error' });
    return {};
  }
}

function createTicketingCatalogHandler(deps) {
  return async function ticketingCatalog(req, res) {
    if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);
    res.set('Cache-Control', 'no-store');
    try {
      // Only the ticket page asks. The header reads the catalog on every page.
      const [catalog, questions] = await Promise.all([
        readTicketingCatalog(deps), req.query?.questions === '1' ? readCatalogQuestions(deps) : {},
      ]);
      res.status(200).json({ ...catalog, ...questions });
    } catch (err) { handleError(res, err, deps.log); }
  };
}

function createTicketingCheckoutHandler(deps) {
  return async function ticketingCheckout(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    res.set('Cache-Control', 'no-store');
    let actor;
    try {
      actor = await verifiedPurchaser(deps.auth, req);
      const parsed = validateCheckoutRequest(req.body);
      if (!parsed.ok) throw new CommerceError('invalid-checkout', parsed.issues[0].message, 400);
      if (parsed.value.promoCode) {
        await takePromoCheck({ db: deps.db, uid: actor.uid, at: (deps.now || (() => new Date()))() });
      }
      const reserved = await reserveCommerceOrder({ ...deps, actor, request: parsed.value });
      let order = reserved.order;
      if (order.totalAmount > 0 && order.status === 'pending') {
        order = await recoverCheckoutAttempt({ ...deps, orderId: order.id });
      }
      if (order.checkoutRefused) {
        throw nothingHeld(new CommerceError('checkout-refused', 'Stripe did not accept this order. You were not charged, and no tickets are reserved for you. Try again later, or contact the organizers.'));
      }
      res.status(order.status === 'pending' && !order.checkoutUrl ? 202 : 200).json(checkoutResponse(order));
    } catch (err) {
      // Validation and promo throttling can refuse a retry before it reads the
      // order. Confirm that this buyer has no order for this exact request.
      const { requestId, resume } = req.body ?? {};
      if (actor && resume !== true && isCommerceRequestId(requestId)
          && err instanceof CommerceError && !err.nothingHeld && err.code !== 'purchase-in-progress') {
        const id = orderIdFor(actor.uid, requestId);
        const order = await deps.db.collection(ORDERS).doc(id).get().catch(() => null);
        if (order?.exists === false) nothingHeld(err);
      }
      handleError(res, err, deps.log);
    }
  };
}

async function readPurchaserOrder({ db, provider, actor, orderId, requestId, now = () => new Date() }) {
  const id = orderId || (isCommerceRequestId(requestId) ? orderIdFor(actor.uid, requestId) : null);
  if (!isCommerceOrderId(id)) throw new CommerceError('not-found', 'Order not found.', 404);
  const ref = db.collection(ORDERS).doc(id);
  let snap = await ref.get();
  if (!snap.exists || snap.data()?.purchaserUid !== actor.uid) throw new CommerceError('not-found', 'Order not found.', 404);
  assertOrderScope(snap.data(), provider);
  // Read only after owner authorization; otherwise a guessed order ID could
  // provoke Stripe traffic or expose somebody else's payment state.
  const before = snap.data();
  if (before.stripeSessionId && typeof provider.reconcileOrder === 'function') {
    const policy = await checkDemoWrites({ db });
    if (policy.ok) {
      // Reserve before provider contact. Failed/ambiguous calls keep their
      // cooldown; the durable queue and webhooks retain independent budgets.
      try {
        const refresh = await db.runTransaction(async (tx) => {
          const current = await tx.get(ref);
          const order = current.data();
          if (!current.exists || order.purchaserUid !== actor.uid) return false;
          const at = now().getTime();
          if (millis(order.statusRefreshAfter) > at || millis(order.reconciledAt) > at - 60_000) return false;
          tx.set(ref, { statusRefreshAfter: new Date(at + 60_000) }, { merge: true });
          return true;
        });
        if (refresh) {
          const { acquireLookupBudget } = require('./lookupBudget.cjs');
          const budget = await acquireLookupBudget({ db, uid: actor.uid, now });
          if (budget.allowed) await provider.reconcileOrder(id);
        }
      } catch { /* Current durable state is still safe to show. */ }
      snap = await ref.get();
    }
  }
  const order = snap.data();
  const ticketSnaps = await db.getAll(...order.ticketIds.map((ticketId) => db.collection('tickets').doc(ticketId)));
  const tickets = ticketSnaps.filter((ticket) => ticket.exists).map((ticket) => {
    const data = ticket.data();
    return {
      externalId: data.externalId, ticketClass: data.ticketClass,
      email: data.email, firstName: data.firstName, lastName: data.lastName,
      status: data.status, claimedByMe: data.claimedByUid === actor.uid,
      dayIds: data.dayIds || null,
      ...(data.addOns?.length ? { addOns: addOnViews(data) } : {}),
    };
  });
  return {
    ...checkoutResponse(order), currency: order.currency, currencyExponent: order.currencyExponent,
    canRecoverCheckout: order.status === 'pending' && !order.stripeSessionId,
    paymentSettling: isSettlingPayment(order),
    subtotalAmount: order.subtotalAmount, totalAmount: order.totalAmount,
    taxAmount: order.taxAmount, feeAmount: order.feeAmount, taxTreatment: order.taxTreatment,
    refundStatus: order.refundStatus, refundedAmount: order.refundedAmount,
    lines: order.lines.map(({ ticketTypeId, name, quantity, unitAmount, lineAmount, listUnitAmount }) => ({
      ticketTypeId, name, quantity, unitAmount, lineAmount, ...(listUnitAmount !== undefined ? { listUnitAmount } : {}),
    })),
    ...(order.addOnLines ? {
      addOnLines: order.addOnLines.map(({ addOnId, name, quantity, unitAmount, lineAmount, listUnitAmount }) => ({
        addOnId, name, quantity, unitAmount, lineAmount, ...(listUnitAmount !== undefined ? { listUnitAmount } : {}),
      })),
    } : {}),
    ...(order.promo ? { promo: { code: order.promo.code, discountAmount: order.promo.discountAmount } } : {}),
    tickets, updatedAt: iso(order.updatedAt), checkedAt: now().toISOString(),
  };
}

function createTicketingOrderStatusHandler(deps) {
  return async function ticketingOrderStatus(req, res) {
    if (!['GET', 'POST'].includes(req.method)) return methodNotAllowed(res, ['GET', 'POST']);
    res.set('Cache-Control', 'no-store');
    try {
      const actor = await verifiedPurchaser(deps.auth, req);
      const input = req.method === 'GET' ? req.query || {} : req.body || {};
      res.status(200).json(await readPurchaserOrder({ ...deps, actor, orderId: input.orderId, requestId: input.requestId }));
    } catch (err) { handleError(res, err, deps.log); }
  };
}

module.exports = {
  readTicketingCatalog, reserveCommerceOrder, recoverCheckoutAttempt, readPurchaserOrder, createCompOrder,
  createTicketingCatalogHandler, createTicketingCheckoutHandler, createTicketingOrderStatusHandler,
  internals: { verifiedPurchaser, handleError, catalogValue, assertWritableEvent, checkoutResponse, safeCheckoutUrl, verifyCreatedSession, purchaserWindow,
    ATTEMPT_LEASE_MS, RETRY_BACKOFF_MS, PURCHASER_WINDOW_MS, MAX_PURCHASER_ORDERS },
};

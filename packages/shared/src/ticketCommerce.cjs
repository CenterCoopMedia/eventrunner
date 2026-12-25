'use strict';

/** Ticket commerce values shared by the catalog editor and server pricing. */

const { isEmailAddress, normalizeEmail } = require('./email.cjs');
const { LANGUAGES } = require('./languageUrls.cjs');
const { homeTicketPrice } = require('./registration.cjs');

const MAX_TICKET_TYPES = 20;
const MAX_ADD_ONS = 10;
const MAX_ORDER_SEATS = 20;
const MAX_CAPACITY = 1000000;
const MAX_AMOUNT = 99999999;
// The first release deliberately supports currencies with two minor-unit digits.
// Adding a zero-decimal currency requires an explicit display and payment test.
const CURRENCY_EXPONENTS = Object.freeze({ usd: 2, cad: 2, eur: 2, gbp: 2, aud: 2, nzd: 2 });
const CURRENCY_MINIMUMS = Object.freeze({ usd: 50, cad: 50, eur: 50, gbp: 30, aud: 50, nzd: 50 });
const TAX_TREATMENTS = Object.freeze(['inclusive', 'not_collected']);
const TYPE_ID = /^[a-z][a-z0-9_-]{0,47}$/;
const REQUEST_ID = /^[a-zA-Z0-9_-]{16,100}$/;
const ORDER_ID = /^ord_[a-f0-9]{40}$/;
const PROMO_CODE = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;
const RESERVED_IDS = new Set(['constructor', 'prototype', '__proto__']);
// Registration answers ride on the order until the attendee claims the
// ticket; a cap keeps one seat from bloating the order document.
const MAX_ANSWERS_BYTES = 16 * 1024;

function isTicketTypeId(value) {
  return typeof value === 'string' && TYPE_ID.test(value) && !RESERVED_IDS.has(value);
}

function isCommerceRequestId(value) {
  return typeof value === 'string' && REQUEST_ID.test(value);
}

function isCommerceOrderId(value) {
  return typeof value === 'string' && ORDER_ID.test(value);
}

/** A promo code as stored (its document ID, in capitals), or null when it cannot be one. */
function normalizePromoCode(value) {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return PROMO_CODE.test(code) ? code : null;
}

function integer(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

// Stripe caps metadata values at 500 characters; descriptions use the same cap.
const MAX_STRIPE_TEXT = 500;

function text(value, max, required = false) {
  if (typeof value !== 'string') return required ? null : '';
  const clean = value.trim();
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(clean)) return null;
  return clean.length <= max && (!required || clean.length > 0) ? clean : null;
}

function isoTime(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

const MAX_EMAIL_ENDINGS = 10;
const DOMAIN_ENDING_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * A ticket type's email endings as stored: lowercase domain labels with no
 * leading dot or @, so ".EDU" and "edu" are the same ending. Empty means
 * any email. Returns null for a value that is not a list of domain endings.
 */
function normalizeEmailEndings(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) return null;
  const endings = [];
  for (const entry of input) {
    if (typeof entry !== 'string') return null;
    const ending = entry.trim().toLowerCase().replace(/^[@.]+/, '');
    if (!ending) continue;
    if (!DOMAIN_ENDING_RE.test(ending)) return null;
    if (!endings.includes(ending)) endings.push(ending);
  }
  return endings.length > MAX_EMAIL_ENDINGS ? null : endings;
}

/**
 * The event days a ticket type admits on, as ids of config/event.days, or
 * null for the whole event (#2454). An empty list is refused, never read as
 * the whole event. Returns undefined for a value that is not a list of ids.
 * The server checks that each id is a day of the event (commerceAdmin.cjs).
 */
function normalizeDayIds(input) {
  if (input === undefined || input === null) return null;
  if (!Array.isArray(input) || !input.length || input.some((id) => typeof id !== 'string' || !id || id.length > 200)) return undefined;
  return [...new Set(input)];
}

/**
 * Whether an email's domain ends in one of the endings, on whole labels:
 * "edu" admits "x.edu" and "dept.school.edu" but not "edu.fake.com" or
 * "fakeedu". No endings admits every email.
 */
function emailMatchesEndings(email, endings) {
  if (!Array.isArray(endings) || endings.length === 0) return true;
  const domain = typeof email === 'string' ? email.trim().toLowerCase().split('@').pop() : '';
  return endings.some((ending) => domain === ending || domain.endsWith(`.${ending}`));
}

/** ".edu", ".edu or .org", or ".a, .b or .c", for the buyer and the organizer. */
function emailEndingsText(endings, or = 'or') {
  const shown = endings.map((ending) => `.${ending}`);
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} ${or} ${shown[shown.length - 1]}`;
}

/**
 * The catalog the public site sells from: a valid catalog that staff have
 * published, or null. The public catalog read (functions
 * ticketing/stripeCheckout.cjs) and the site generator, which tells the
 * header whether to hold the ticket action's place, share this rule.
 *
 * @param {unknown} input the stored ticket_catalog/current document
 */
function publishedTicketCatalog(input) {
  const result = validateTicketCatalog(input);
  return result.ok && result.value.published ? result.value : null;
}

function validateTicketCatalog(input) {
  const issues = [];
  const problem = (path, message) => issues.push({ path, message });
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, value: null, issues: [{ path: 'catalog', message: 'A ticket catalog is required.' }] };
  }
  const value = {
    schemaVersion: 1,
    revision: input.revision ?? 0,
    published: input.published ?? false,
    salesPaused: input.salesPaused ?? false,
    commercialTermsConfirmed: input.commercialTermsConfirmed ?? false,
    // Lets signed-out visitors see the public ticket types (#2016). A new event's
    // form starts with it on (#2759). A saved catalog without the field stays hidden.
    showBeforeSignIn: input.showBeforeSignIn ?? false,
    // Puts the price on sale beside the home page's ticket button (#1739).
    showHomePrice: input.showHomePrice ?? false,
    currency: typeof input.currency === 'string' ? input.currency.toLowerCase().trim() : '',
    capacity: input.capacity,
    maxPerOrder: input.maxPerOrder ?? MAX_ORDER_SEATS,
    refundPolicy: text(input.refundPolicy, 2000),
    // Organizer text for the Stripe payment; empty means the event name.
    stripeDescription: text(input.stripeDescription, MAX_STRIPE_TEXT),
    taxTreatment: input.taxTreatment,
    salesStartAt: isoTime(input.salesStartAt),
    salesEndAt: isoTime(input.salesEndAt),
    ticketTypes: [],
    addOns: [],
  };
  if (input.schemaVersion !== undefined && input.schemaVersion !== 1) problem('schemaVersion', 'Unsupported catalog version.');
  if (!integer(value.revision, 0, Number.MAX_SAFE_INTEGER)) problem('revision', 'Revision must be a nonnegative integer.');
  for (const field of ['published', 'salesPaused', 'commercialTermsConfirmed', 'showBeforeSignIn', 'showHomePrice']) {
    if (typeof value[field] !== 'boolean') problem(field, 'Use true or false.');
  }
  if (!Object.hasOwn(CURRENCY_EXPONENTS, value.currency)) problem('currency', 'Choose USD, CAD, EUR, GBP, AUD, or NZD.');
  if (!integer(value.capacity, 1, MAX_CAPACITY)) problem('capacity', `Event capacity must be between 1 and ${MAX_CAPACITY}.`);
  if (!integer(value.maxPerOrder, 1, MAX_ORDER_SEATS)) problem('maxPerOrder', `Allow between 1 and ${MAX_ORDER_SEATS} seats per order.`);
  if (value.refundPolicy === null) problem('refundPolicy', 'Refund policy must be text of at most 2,000 characters.');
  if (value.stripeDescription === null) problem('stripeDescription', `Stripe description must be text of at most ${MAX_STRIPE_TEXT} characters.`);
  if (!TAX_TREATMENTS.includes(value.taxTreatment)) problem('taxTreatment', 'Choose inclusive or not_collected.');
  if (value.published && !value.commercialTermsConfirmed) problem('commercialTermsConfirmed', 'Tick “Commercial terms are approved for this event” before you publish tickets.');
  if (value.published && !value.refundPolicy) problem('refundPolicy', 'State a refund policy before publishing.');
  function windowCheck(object, path) {
    for (const field of ['salesStartAt', 'salesEndAt']) {
      if (object[field] === undefined) problem(`${path}${field}`, 'Use an ISO date and time with a timezone.');
    }
    if (object.salesStartAt && object.salesEndAt && object.salesStartAt >= object.salesEndAt) {
      problem(`${path}salesEndAt`, 'Sales must end after they start.');
    }
  }
  windowCheck(value, '');
  if (!Array.isArray(input.ticketTypes) || input.ticketTypes.length < 1 || input.ticketTypes.length > MAX_TICKET_TYPES) {
    problem('ticketTypes', `Provide between 1 and ${MAX_TICKET_TYPES} ticket types.`);
  } else {
    const seen = new Set();
    for (const [i, source] of input.ticketTypes.entries()) {
      const path = `ticketTypes.${i}.`;
      if (!source || typeof source !== 'object' || Array.isArray(source)) {
        problem(`ticketTypes.${i}`, 'A ticket type must be an object.');
        continue;
      }
      const type = {
        id: source.id,
        name: text(source.name, 120, true),
        // The heading this type is listed under on the ticket page. Empty means no heading.
        group: text(source.group, 80),
        description: text(source.description, 1000),
        unitAmount: source.unitAmount,
        // Shown struck out beside the price. Nothing that charges reads it.
        regularAmount: source.regularAmount ?? null,
        capacity: source.capacity,
        active: source.active ?? true,
        visibility: source.visibility ?? 'public',
        minPerOrder: source.minPerOrder ?? 1,
        maxPerOrder: source.maxPerOrder ?? value.maxPerOrder,
        salesStartAt: isoTime(source.salesStartAt),
        salesEndAt: isoTime(source.salesEndAt),
        emailEndings: normalizeEmailEndings(source.emailEndings),
        dayIds: normalizeDayIds(source.dayIds),
      };
      if (!isTicketTypeId(type.id) || seen.has(type.id)) problem(`${path}id`, 'Use a unique lowercase ID with letters, numbers, hyphens, or underscores.');
      seen.add(type.id);
      if (!type.name) problem(`${path}name`, 'A ticket name of at most 120 characters is required.');
      if (type.group === null) problem(`${path}group`, 'Use text of at most 80 characters.');
      if (type.description === null) problem(`${path}description`, 'Use text of at most 1,000 characters.');
      if (!integer(type.unitAmount, 0, MAX_AMOUNT)) problem(`${path}unitAmount`, 'Use an integer price in minor currency units. Zero is free.');
      if (type.regularAmount !== null && !integer(type.regularAmount, type.unitAmount + 1, MAX_AMOUNT)) problem(`${path}regularAmount`, 'The regular price must be higher than the price. Leave it empty for none.');
      if (!integer(type.capacity, 1, MAX_CAPACITY)) problem(`${path}capacity`, 'Use a positive ticket capacity.');
      if (typeof type.active !== 'boolean') problem(`${path}active`, 'Use true or false.');
      if (!['public', 'hidden'].includes(type.visibility)) problem(`${path}visibility`, 'Choose public or hidden.');
      if (!integer(type.minPerOrder, 1, MAX_ORDER_SEATS)) problem(`${path}minPerOrder`, 'Use a positive minimum quantity.');
      if (!integer(type.maxPerOrder, type.minPerOrder, value.maxPerOrder)) problem(`${path}maxPerOrder`, 'The maximum must fit the minimum and the event’s per-order limit.');
      if (type.emailEndings === null) problem(`${path}emailEndings`, `List up to ${MAX_EMAIL_ENDINGS} domain endings, such as .edu, separated by commas.`);
      if (type.dayIds === undefined) problem(`${path}dayIds`, 'Choose at least one event day, or the whole event.');
      windowCheck(type, path);
      value.ticketTypes.push(type);
    }
  }
  validateAddOns(input.addOns, value, problem);
  return { ok: issues.length === 0, value: issues.length ? null : value, issues };
}

/**
 * Optional extras a buyer adds to one ticket, such as a reception. An add-on
 * is not admission: it rides on a seat of a ticket type that offers it, has
 * its own price and optional capacity, and does not use event capacity.
 */
function validateAddOns(input, value, problem) {
  if (input === undefined || input === null) return;
  if (!Array.isArray(input) || input.length > MAX_ADD_ONS) {
    problem('addOns', `Provide at most ${MAX_ADD_ONS} add-ons.`);
    return;
  }
  const typeIds = new Set(value.ticketTypes.map((type) => type.id));
  const seen = new Set();
  for (const [i, source] of input.entries()) {
    const path = `addOns.${i}.`;
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      problem(`addOns.${i}`, 'An add-on must be an object.');
      continue;
    }
    const addOn = {
      id: source.id,
      name: text(source.name, 120, true),
      description: text(source.description, 1000),
      unitAmount: source.unitAmount,
      capacity: source.capacity ?? null,
      active: source.active ?? true,
      acknowledgement: text(source.acknowledgement, 300),
      ticketTypeIds: Array.isArray(source.ticketTypeIds) ? [...new Set(source.ticketTypeIds)] : null,
    };
    if (!isTicketTypeId(addOn.id) || seen.has(addOn.id)) problem(`${path}id`, 'Use a unique lowercase ID with letters, numbers, hyphens, or underscores.');
    seen.add(addOn.id);
    if (!addOn.name) problem(`${path}name`, 'An add-on name of at most 120 characters is required.');
    if (addOn.description === null) problem(`${path}description`, 'Use text of at most 1,000 characters.');
    if (!integer(addOn.unitAmount, 0, MAX_AMOUNT)) problem(`${path}unitAmount`, 'Use an integer price in minor currency units. Zero is free.');
    if (addOn.capacity !== null && !integer(addOn.capacity, 1, MAX_CAPACITY)) problem(`${path}capacity`, 'Use a positive capacity, or none for no limit.');
    if (typeof addOn.active !== 'boolean') problem(`${path}active`, 'Use true or false.');
    if (addOn.acknowledgement === null) problem(`${path}acknowledgement`, 'Use text of at most 300 characters.');
    if (!addOn.ticketTypeIds || addOn.ticketTypeIds.length < 1 || addOn.ticketTypeIds.some((id) => !typeIds.has(id))) {
      problem(`${path}ticketTypeIds`, 'Choose at least one ticket type from this catalog.');
    }
    value.addOns.push(addOn);
  }
}

/** A buyer's add-on choices for one seat: `[{ id, acknowledged }]`, or null when malformed. */
function normalizeAddOnChoices(input) {
  if (!Array.isArray(input) || input.length > MAX_ADD_ONS) return null;
  const choices = [];
  for (const choice of input) {
    if (!choice || typeof choice !== 'object' || Array.isArray(choice)
        || Object.keys(choice).some((key) => !['id', 'acknowledged'].includes(key))
        || !isTicketTypeId(choice.id) || choices.some((seen) => seen.id === choice.id)
        || (choice.acknowledged !== undefined && typeof choice.acknowledged !== 'boolean')) return null;
    choices.push({ id: choice.id, acknowledged: choice.acknowledged === true });
  }
  return choices.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * One attendee's name and email, or null. A last name is required unless
 * `lastNameOptional`: the checkout request parser reads requests made before
 * last names were required, so a retry can still find its order; the server
 * requires the last name when it creates a new order.
 */
function normalizeAttendee(input, { lastNameOptional = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (Object.keys(input).some((key) => !['firstName', 'lastName', 'email'].includes(key))) return null;
  const firstName = text(input.firstName, 100, true);
  const lastName = text(input.lastName, 100, !lastNameOptional);
  const email = normalizeEmail(input.email);
  if (!firstName || lastName === null || email.length > 254 || !isEmailAddress(email)) return null;
  return { firstName, lastName, email };
}

/** Client input contains catalog acceptance, intent, and assignments. Prices and grants are rejected. */
function validateCheckoutRequest(input) {
  const issue = (message) => ({ ok: false, value: null, issues: [{ path: 'checkout', message }] });
  if (!input || typeof input !== 'object' || Array.isArray(input)) return issue('A checkout request is required.');
  if (Object.keys(input).some((key) => !['requestId', 'orderId', 'lines', 'resume', 'catalogRevision', 'formRevision', 'promoCode', 'lang'].includes(key))) return issue('Checkout accepts catalog acceptance, ticket selections, and attendee assignments only.');
  if (input.resume === true) {
    if (input.lines !== undefined || ['catalogRevision', 'formRevision', 'promoCode', 'lang'].some((key) => Object.hasOwn(input, key))) return issue('Resume uses the saved ticket selections and accepted terms.');
    if (!Object.hasOwn(input, 'requestId') && isCommerceOrderId(input.orderId)) {
      return { ok: true, value: { orderId: input.orderId, resume: true }, issues: [] };
    }
    if (!Object.hasOwn(input, 'orderId') && isCommerceRequestId(input.requestId)) {
      return { ok: true, value: { requestId: input.requestId, resume: true }, issues: [] };
    }
    return issue('Resume requires one valid order ID or request ID.');
  }
  if (input.resume !== undefined && input.resume !== false) return issue('Invalid resume value.');
  if (Object.hasOwn(input, 'orderId')) return issue('An order ID can only resume a saved order.');
  if (!isCommerceRequestId(input.requestId)) return issue('A valid request ID is required.');
  if (input.lang !== undefined && !LANGUAGES.includes(input.lang)) return issue('Choose a supported registration language.');
  // Trusted comp creation and old durable requests have no accepted revision.
  // The reservation transaction requires it only for a new public order.
  const hasRevision = Object.hasOwn(input, 'catalogRevision');
  if (hasRevision && !integer(input.catalogRevision, 0, Number.MAX_SAFE_INTEGER)) return issue('Review the current ticket prices and terms before starting this order.');
  // The registration form revision the answers were given against; the
  // reservation compares it with the live form.
  const hasFormRevision = Object.hasOwn(input, 'formRevision');
  if (hasFormRevision && !integer(input.formRevision, 0, Number.MAX_SAFE_INTEGER)) return issue('Reload the page to see the current registration questions.');
  // A blank code is no code. The server prices the code; this only checks its shape.
  const promoCode = typeof input.promoCode === 'string' && !input.promoCode.trim() ? undefined : input.promoCode;
  if (promoCode !== undefined && !normalizePromoCode(promoCode)) {
    return { ok: false, value: null, issues: [{ path: 'promoCode', message: 'This code is not valid.' }] };
  }
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > MAX_TICKET_TYPES) return issue('Choose at least one ticket type.');
  const seen = new Set();
  const lines = [];
  let seatCount = 0;
  for (const [lineIndex, line] of input.lines.entries()) {
    if (!line || typeof line !== 'object' || Array.isArray(line)
        || Object.keys(line).some((key) => !['ticketTypeId', 'quantity', 'attendees'].includes(key))) return issue('A ticket selection contains unsupported fields.');
    if (!isTicketTypeId(line.ticketTypeId) || seen.has(line.ticketTypeId)) return issue('Select each ticket type only once.');
    if (!integer(line.quantity, 1, MAX_ORDER_SEATS)) return issue('Choose a whole-number ticket quantity.');
    if (!Array.isArray(line.attendees) || line.attendees.length !== line.quantity) return issue('Assign a name and email to every ticket.');
    const attendees = [];
    for (const [seatIndex, source] of line.attendees.entries()) {
      const hasAnswers = source && typeof source === 'object' && Object.hasOwn(source, 'answers');
      const answers = hasAnswers ? source.answers : undefined;
      const hasAddOns = source && typeof source === 'object' && Object.hasOwn(source, 'addOns');
      const addOns = hasAddOns ? normalizeAddOnChoices(source.addOns) : null;
      if (hasAddOns && !addOns) return issue('Choose each add-on once from the listed add-ons.');
      if (hasAnswers) {
        const path = `lines.${lineIndex}.attendees.${seatIndex}.answers`;
        if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
          return { ok: false, value: null, issues: [{ path, message: 'Answers must be an object of question answers.' }] };
        }
        // Bytes, not characters: TextEncoder exists in browsers and Node alike.
        if (new TextEncoder().encode(JSON.stringify(answers)).length > MAX_ANSWERS_BYTES) {
          return { ok: false, value: null, issues: [{ path, message: 'These answers are too long.' }] };
        }
      }
      let identity = source;
      if (hasAnswers || hasAddOns) {
        identity = { ...source };
        delete identity.answers;
        delete identity.addOns;
      }
      const person = normalizeAttendee(identity, { lastNameOptional: true });
      if (!person) return issue('Every ticket needs a valid attendee name and email.');
      // Answers are kept as given; the server checks them against the form.
      // No key without answers or add-ons, so existing request fingerprints do not change.
      attendees.push({
        ...person,
        ...(hasAnswers ? { answers } : {}),
        ...(addOns?.length ? { addOns } : {}),
      });
    }
    seatCount += line.quantity;
    seen.add(line.ticketTypeId);
    lines.push({ ticketTypeId: line.ticketTypeId, quantity: line.quantity, attendees });
  }
  if (seatCount > MAX_ORDER_SEATS) return issue(`An order can contain at most ${MAX_ORDER_SEATS} tickets.`);
  lines.sort((a, b) => a.ticketTypeId.localeCompare(b.ticketTypeId));
  return {
    ok: true,
    value: {
      requestId: input.requestId, lines,
      ...(hasRevision ? { catalogRevision: input.catalogRevision } : {}),
      ...(hasFormRevision ? { formRevision: input.formRevision } : {}),
      ...(promoCode !== undefined ? { promoCode: normalizePromoCode(promoCode) } : {}),
      ...(input.lang !== undefined ? { lang: input.lang } : {}),
    },
    issues: [],
  };
}

function isSalesWindowOpen(object, at = new Date()) {
  const ms = at instanceof Date ? at.getTime() : Date.parse(at);
  if (!Number.isFinite(ms)) return false;
  return (!object.salesStartAt || Date.parse(object.salesStartAt) <= ms)
    && (!object.salesEndAt || Date.parse(object.salesEndAt) > ms);
}

/**
 * What the ticket button needs before the live catalog answers: whether the
 * site sells tickets, and the price that stands beside the home button now, if
 * the organizer shows it. The build writes it into the site, and the server
 * writes the present one into each page (functions public/oldCopy.cjs).
 *
 * @param {unknown} input the stored ticket_catalog/current document
 */
function ticketButtonCopy(input, at = new Date()) {
  const catalog = publishedTicketCatalog(input);
  const price = catalog?.showHomePrice && !catalog.salesPaused && isSalesWindowOpen(catalog, at)
    ? homeTicketPrice(catalog.ticketTypes.filter((type) => type.visibility === 'public' && type.active && isSalesWindowOpen(type, at))) : null;
  return { catalogPublished: Boolean(catalog), homePrice: price && { ...price, currency: catalog.currency } };
}

/**
 * Published, not paused, and a public type whose sales are open or scheduled
 * that charges: a paid type, or a free type with an active paid add-on.
 */
function hasOpenPaidSales(catalog, at = new Date()) {
  const ms = at instanceof Date ? at.getTime() : Date.parse(at);
  const ended = (sales) => Boolean(sales.salesEndAt) && Date.parse(sales.salesEndAt) <= ms;
  if (!catalog?.published || catalog.salesPaused || ended(catalog)) return false;
  const selling = (catalog.ticketTypes || []).filter((type) => type.active && type.visibility === 'public' && !ended(type));
  const paidAddOn = (type) => (catalog.addOns || []).some((addOn) => addOn.active && addOn.unitAmount > 0 && addOn.ticketTypeIds?.includes(type.id));
  return selling.some((type) => type.unitAmount > 0 || paidAddOn(type));
}

/*
 * Stripe ticketing statuses (ADR 0004; state machine map, 01-ticketing).
 * Each list is in the order the admin filters show it. The functions,
 * the admin and the purchaser pages read these instead of typing their own.
 */

/** `tickets.status`. Anything else normalizes to pending_info. */
const TICKET_STATUSES = Object.freeze(['valid', 'refunded', 'cancelled', 'pending_info']);
/** Ticket statuses no provider write may leave. */
const TICKET_TERMINAL_STATUSES = Object.freeze(['cancelled', 'refunded']);
/** `ticket_orders.status`. */
const ORDER_STATUSES = Object.freeze(['exception', 'pending', 'paid', 'free', 'expired', 'failed', 'refunded']);
/** Order statuses the purchaser sees as done. */
const ORDER_COMPLETE_STATUSES = Object.freeze(['paid', 'free']);
/** `ticket_orders.paymentStatus`. */
/**
 * A completed Checkout whose bank payment (ACH Direct Debit) has not settled.
 * Its seats stay held and no ticket is issued until it settles.
 */
function isSettlingPayment(order) {
  return order?.status === 'pending' && order.paymentStatus === 'pending' && order.checkoutStatus === 'complete';
}
const PAYMENT_STATUSES = Object.freeze(['unpaid', 'pending', 'succeeded', 'failed', 'expired']);
/** `ticket_orders.inventoryState`. */
const INVENTORY_STATES = Object.freeze(['held', 'sold', 'released']);
/** `ticket_orders.refundStatus`. */
const REFUND_STATUSES = Object.freeze(['none', 'pending', 'partial', 'full', 'failed', 'requires_action']);

/**
 * Whether an order's seats are sold and paid for: the test check-in and the
 * confirmation email make before they admit or confirm anyone.
 */
function isOrderFulfilled(order) {
  return order?.inventoryState === 'sold' && order?.paymentStatus === 'succeeded';
}

module.exports = {
  TICKET_STATUSES, TICKET_TERMINAL_STATUSES, ORDER_STATUSES, ORDER_COMPLETE_STATUSES,
  PAYMENT_STATUSES, INVENTORY_STATES, REFUND_STATUSES, isOrderFulfilled, isSettlingPayment,
  MAX_TICKET_TYPES, MAX_ADD_ONS, MAX_ORDER_SEATS, MAX_CAPACITY, MAX_AMOUNT, MAX_ANSWERS_BYTES, MAX_STRIPE_TEXT,
  CURRENCY_EXPONENTS, CURRENCY_MINIMUMS, TAX_TREATMENTS,
  isTicketTypeId, isCommerceRequestId, isCommerceOrderId, normalizeAttendee, normalizePromoCode,
  normalizeAddOnChoices, validateTicketCatalog, publishedTicketCatalog, ticketButtonCopy, validateCheckoutRequest, isSalesWindowOpen, hasOpenPaidSales,
  MAX_EMAIL_ENDINGS, normalizeEmailEndings, emailMatchesEndings, emailEndingsText,
};

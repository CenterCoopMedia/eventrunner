'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateTicketCatalog, validateCheckoutRequest, isSalesWindowOpen, normalizePromoCode, hasOpenPaidSales, normalizeAttendee } = require('./ticketCommerce.cjs');

const catalog = (patch = {}) => ({
  currency: 'usd', capacity: 100, taxTreatment: 'not_collected',
  ticketTypes: [{ id: 'general', name: 'Full event pass', unitAmount: 2500, capacity: 100 }], ...patch,
});
const attendee = { firstName: 'Ada', lastName: 'Example', email: 'ada@example.com' };
const request = (patch = {}) => ({
  requestId: 'request-0123456789', lines: [{ ticketTypeId: 'general', quantity: 1, attendees: [attendee] }], ...patch,
});

test('catalog normalizes one server currency and explicit commercial terms', () => {
  const checked = validateTicketCatalog(catalog({ currency: 'USD' }));
  assert.equal(checked.ok, true);
  assert.equal(checked.value.currency, 'usd');
  assert.equal(checked.value.published, false);
  assert.equal(checked.value.salesPaused, false);
  assert.equal(checked.value.ticketTypes[0].visibility, 'public');
  assert.equal(checked.value.ticketTypes[0].maxPerOrder, 20);
  assert.equal(validateTicketCatalog(catalog({ published: true })).ok, false);
  assert.equal(validateTicketCatalog(catalog({ published: true, commercialTermsConfirmed: true, refundPolicy: 'Refunds until sales close.' })).ok, true);
});

test('a regular price is optional and must be higher than the price', () => {
  const check = (patch) => validateTicketCatalog(catalog({ ticketTypes: [{ ...catalog().ticketTypes[0], ...patch }] }));
  assert.equal(check({}).value.ticketTypes[0].regularAmount, null);
  assert.equal(check({ regularAmount: 3000 }).value.ticketTypes[0].regularAmount, 3000);
  for (const regularAmount of [2500, 2000, 0, -1, 30.5, '3000', Number.MAX_SAFE_INTEGER]) {
    assert.equal(check({ regularAmount }).ok, false, String(regularAmount));
  }
  assert.equal(validateTicketCatalog(catalog()).value.showHomePrice, false);
  assert.equal(validateTicketCatalog(catalog({ showHomePrice: 'yes' })).ok, false);
});

test('a ticket group is optional trimmed text of at most 80 characters', () => {
  const check = (group) => validateTicketCatalog(catalog({ ticketTypes: [{ ...catalog().ticketTypes[0], group }] }));
  assert.equal(check(undefined).value.ticketTypes[0].group, '');
  assert.equal(check(' Friday ').value.ticketTypes[0].group, 'Friday');
  assert.deepEqual(check('x'.repeat(81)).issues.map((issue) => issue.path), ['ticketTypes.0.group']);
});

test('prices, capacities, supported minor units, and quantity bounds fail closed', () => {
  for (const patch of [
    { currency: 'jpy' }, { currency: 'constructor' }, { capacity: 1.5 }, { capacity: 0 },
    { maxPerOrder: 21 }, { taxTreatment: 'exempt' }, { salesPaused: 'false' }, { revision: -1 },
  ]) assert.equal(validateTicketCatalog(catalog(patch)).ok, false, JSON.stringify(patch));
  for (const patch of [
    { unitAmount: 9.99 }, { unitAmount: -1 }, { unitAmount: Number.MAX_SAFE_INTEGER },
    { capacity: 0 }, { id: 'constructor' }, { id: '../users' }, { visibility: 'private' },
    { minPerOrder: 3, maxPerOrder: 2 }, { maxPerOrder: 21 },
  ]) {
    assert.equal(validateTicketCatalog(catalog({ ticketTypes: [{ ...catalog().ticketTypes[0], ...patch }] })).ok, false, JSON.stringify(patch));
  }
});

test('catalog sale windows require timezone and increasing dates', () => {
  assert.equal(validateTicketCatalog(catalog({ salesStartAt: '2026-10-12T09:00:00' })).ok, false);
  assert.equal(validateTicketCatalog(catalog({ salesStartAt: '2026-10-12T09:00:00Z', salesEndAt: '2026-10-12T08:00:00Z' })).ok, false);
  const type = { ...catalog().ticketTypes[0], salesStartAt: '2026-10-12T09:00:00-04:00', salesEndAt: '2026-10-12T14:00:00Z' };
  const result = validateTicketCatalog(catalog({ ticketTypes: [type] }));
  assert.equal(result.ok, true);
  assert.equal(result.value.ticketTypes[0].salesStartAt, '2026-10-12T13:00:00.000Z');
  assert.equal(isSalesWindowOpen(result.value.ticketTypes[0], new Date('2026-10-12T13:00:00Z')), true);
  assert.equal(isSalesWindowOpen(result.value.ticketTypes[0], new Date('2026-10-12T14:00:00Z')), false);
});

test('catalog refuses duplicate types and bounded ticket collections', () => {
  const type = catalog().ticketTypes[0];
  assert.equal(validateTicketCatalog(catalog({ ticketTypes: [type, type] })).ok, false);
  assert.equal(validateTicketCatalog(catalog({ ticketTypes: [] })).ok, false);
  assert.equal(validateTicketCatalog(catalog({ ticketTypes: Array(21).fill(type) })).ok, false);
});

test('checkout accepts selections and normalized per-seat assignments only', () => {
  const result = validateCheckoutRequest(request({ lines: [
    { ticketTypeId: 'student', quantity: 1, attendees: [{ ...attendee, email: ' ADA@EXAMPLE.COM ' }] },
    { ticketTypeId: 'general', quantity: 1, attendees: [attendee] },
  ] }));
  assert.equal(result.ok, true);
  assert.equal(result.value.lines[0].ticketTypeId, 'general');
  assert.equal(result.value.lines[1].attendees[0].email, 'ada@example.com');
  for (const bad of [
    request({ unitAmount: 1 }), request({ purchaserUid: 'admin' }), request({ requestId: '../bad' }),
    request({ lines: [{ ...request().lines[0], price: 1 }] }),
    request({ lines: [{ ...request().lines[0], attendees: [{ ...attendee, claimedByUid: 'admin' }] }] }),
    request({ lines: [{ ...request().lines[0], attendees: [{ ...attendee, email: '' }] }] }),
    request({ lines: [{ ...request().lines[0], attendees: [{ ...attendee, email: 'ada@example' }] }] }),
    request({ lines: [{ ...request().lines[0], attendees: [{ ...attendee, email: 'ada@@example.com' }] }] }),
    request({ lines: [{ ...request().lines[0], quantity: 1.1 }] }),
    request({ lines: [{ ...request().lines[0], quantity: 2 }] }),
    request({ lines: [request().lines[0], request().lines[0]] }),
  ]) assert.equal(validateCheckoutRequest(bad).ok, false, JSON.stringify(bad));
});

test('checkout normalizes an accepted catalog revision and leaves revision-free internal requests intact', () => {
  for (const revision of [0, 1, Number.MAX_SAFE_INTEGER]) {
    const checked = validateCheckoutRequest(request({ catalogRevision: revision }));
    assert.equal(checked.ok, true);
    assert.equal(checked.value.catalogRevision, revision);
  }
  assert.equal(Object.hasOwn(validateCheckoutRequest(request()).value, 'catalogRevision'), false);
  for (const catalogRevision of [null, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(validateCheckoutRequest(request({ catalogRevision })).ok, false);
  }
  assert.equal(validateCheckoutRequest({ requestId: request().requestId, resume: true, catalogRevision: 1 }).ok, false);
});

test('attendees may carry answers, kept as given, and the request may carry the form revision', () => {
  const answers = { organization: ' Gazette ', q_meal1: ['Fish'] };
  const checked = validateCheckoutRequest(request({ formRevision: 3, lines: [
    { ticketTypeId: 'general', quantity: 2, attendees: [{ ...attendee, answers }, attendee] },
  ] }));
  assert.equal(checked.ok, true);
  assert.equal(checked.value.formRevision, 3);
  // The server checks answers against the form; the validator does not trim them.
  assert.deepEqual(checked.value.lines[0].attendees[0].answers, answers);
  // No answers key on an attendee without answers, so old request fingerprints are unchanged.
  assert.equal(Object.hasOwn(checked.value.lines[0].attendees[1], 'answers'), false);
  assert.equal(Object.hasOwn(validateCheckoutRequest(request()).value, 'formRevision'), false);
  for (const formRevision of [null, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(validateCheckoutRequest(request({ formRevision })).ok, false);
  }
  assert.equal(validateCheckoutRequest({ requestId: request().requestId, resume: true, formRevision: 1 }).ok, false);
});

test('the request may carry a promo code, stored in capitals, never on resume', () => {
  const checked = validateCheckoutRequest(request({ promoCode: '  early-bird ' }));
  assert.equal(checked.ok, true);
  assert.equal(checked.value.promoCode, 'EARLY-BIRD');
  // No key without a code, so old request fingerprints are unchanged.
  assert.equal(Object.hasOwn(validateCheckoutRequest(request()).value, 'promoCode'), false);
  assert.equal(Object.hasOwn(validateCheckoutRequest(request({ promoCode: '  ' })).value, 'promoCode'), false);
  for (const promoCode of ['ab', 'two words', 42, null]) {
    const result = validateCheckoutRequest(request({ promoCode }));
    assert.equal(result.ok, false);
    assert.equal(result.issues[0].path, 'promoCode');
  }
  assert.equal(validateCheckoutRequest({ requestId: request().requestId, resume: true, promoCode: 'EARLY' }).ok, false);
  assert.equal(normalizePromoCode(' save10 '), 'SAVE10');
});

test('attendee answers must be a plain object of at most 16 KB, refused by field', () => {
  const withAnswers = (answers, index = 1) => request({ lines: [
    { ticketTypeId: 'general', quantity: 2, attendees: index === 1 ? [attendee, { ...attendee, answers }] : [{ ...attendee, answers }, attendee] },
  ] });
  for (const answers of [null, [], 'text', 3, true]) {
    const checked = validateCheckoutRequest(withAnswers(answers));
    assert.equal(checked.ok, false, JSON.stringify(answers));
    assert.equal(checked.issues[0].path, 'lines.0.attendees.1.answers');
  }
  const big = validateCheckoutRequest(withAnswers({ accessNeeds: 'x'.repeat(16 * 1024) }, 0));
  assert.equal(big.ok, false);
  assert.equal(big.issues[0].path, 'lines.0.attendees.0.answers');
  assert.equal(validateCheckoutRequest(withAnswers({ accessNeeds: 'x'.repeat(16 * 1024 - 20) })).ok, true);
});

test('group purchases have a global seat ceiling, not one ceiling per type', () => {
  assert.equal(validateCheckoutRequest(request({ lines: [
    { ticketTypeId: 'general', quantity: 11, attendees: Array(11).fill(attendee) },
    { ticketTypeId: 'student', quantity: 10, attendees: Array(10).fill(attendee) },
  ] })).ok, false);
});

test('resume accepts the original request ID without resending private attendee data', () => {
  assert.deepEqual(validateCheckoutRequest({ requestId: 'request-0123456789', resume: true }), {
    ok: true, value: { requestId: 'request-0123456789', resume: true }, issues: [],
  });
  assert.equal(validateCheckoutRequest(request({ resume: true })).ok, false);
});

test('cross-device resume accepts one opaque order ID but never mixes it with a new cart', () => {
  const orderId = `ord_${'a'.repeat(40)}`;
  assert.deepEqual(validateCheckoutRequest({ orderId, resume: true }), {
    ok: true, value: { orderId, resume: true }, issues: [],
  });
  assert.equal(validateCheckoutRequest({ orderId: '../tickets', resume: true }).ok, false);
  assert.equal(validateCheckoutRequest(request({ orderId })).ok, false);
  assert.equal(validateCheckoutRequest({ orderId, requestId: request().requestId, resume: true }).ok, false);
});

test('ES module shim exposes the same commerce validator', async () => {
  const esm = await import('./ticketCommerce.mjs');
  assert.equal(esm.validateTicketCatalog, validateTicketCatalog);
});

test('the ticketing status lists cover each other and are frozen', () => {
  const commerce = require('./ticketCommerce.cjs');
  for (const name of ['TICKET_STATUSES', 'TICKET_TERMINAL_STATUSES', 'ORDER_STATUSES', 'ORDER_COMPLETE_STATUSES', 'PAYMENT_STATUSES', 'INVENTORY_STATES', 'REFUND_STATUSES']) {
    assert.ok(Object.isFrozen(commerce[name]), name);
    assert.equal(new Set(commerce[name]).size, commerce[name].length, `${name} has a duplicate`);
  }
  for (const status of commerce.TICKET_TERMINAL_STATUSES) assert.ok(commerce.TICKET_STATUSES.includes(status), status);
  for (const status of commerce.ORDER_COMPLETE_STATUSES) assert.ok(commerce.ORDER_STATUSES.includes(status), status);
});

test('an order is fulfilled only when its seats are sold and its payment succeeded', () => {
  const { isOrderFulfilled } = require('./ticketCommerce.cjs');
  assert.equal(isOrderFulfilled({ inventoryState: 'sold', paymentStatus: 'succeeded' }), true);
  assert.equal(isOrderFulfilled({ inventoryState: 'held', paymentStatus: 'succeeded' }), false);
  assert.equal(isOrderFulfilled({ inventoryState: 'sold', paymentStatus: 'pending' }), false);
  assert.equal(isOrderFulfilled(null), false);
});

test('paid sales count a paid type or a free type with a paid add-on, while open or scheduled', () => {
  const at = new Date('2026-10-12T12:00:00Z');
  const free = { id: 'free', unitAmount: 0, active: true, visibility: 'public' };
  const reception = { id: 'reception', unitAmount: 1500, active: true, ticketTypeIds: ['free'] };
  const catalog = (patch) => ({ published: true, salesPaused: false, ticketTypes: [free], addOns: [], ...patch });
  assert.equal(hasOpenPaidSales(catalog(), at), false);
  assert.equal(hasOpenPaidSales(catalog({ addOns: [reception] }), at), true);
  assert.equal(hasOpenPaidSales(catalog({ addOns: [{ ...reception, active: false }] }), at), false);
  assert.equal(hasOpenPaidSales(catalog({ ticketTypes: [{ ...free, unitAmount: 2500, salesStartAt: '2026-11-01T00:00:00Z' }] }), at), true);
  assert.equal(hasOpenPaidSales(catalog({ ticketTypes: [{ ...free, unitAmount: 2500, salesEndAt: '2026-10-01T00:00:00Z' }] }), at), false);
  assert.equal(hasOpenPaidSales(catalog({ addOns: [reception], salesPaused: true }), at), false);
});

test('an attendee needs a last name, except when an older checkout request is read', () => {
  const nameless = { firstName: 'Ada', lastName: ' ', email: 'ada@example.com' };
  assert.equal(normalizeAttendee(nameless), null);
  assert.equal(normalizeAttendee({ firstName: 'Ada', email: 'ada@example.com' }), null);
  assert.deepEqual(normalizeAttendee(nameless, { lastNameOptional: true }), { firstName: 'Ada', lastName: '', email: 'ada@example.com' });
  assert.equal(validateCheckoutRequest(request({ lines: [{ ...request().lines[0], attendees: [nameless] }] })).ok, true);
});

test('the Stripe description is optional text within the Stripe value limit (issue 1516)', () => {
  assert.equal(validateTicketCatalog(catalog()).value.stripeDescription, '');
  assert.equal(validateTicketCatalog(catalog({ stripeDescription: ' Summit ' })).value.stripeDescription, 'Summit');
  assert.deepEqual(validateTicketCatalog(catalog({ stripeDescription: 'x'.repeat(501) })).issues.map((issue) => issue.path), ['stripeDescription']);
});

test('email endings are stored as lowercase domain labels and match on whole labels', () => {
  const { normalizeEmailEndings, emailMatchesEndings, emailEndingsText } = require('./ticketCommerce.cjs');
  const checked = validateTicketCatalog(catalog({ ticketTypes: [{ id: 'student', name: 'Student', unitAmount: 0, capacity: 10, emailEndings: ['.EDU', ' @school.org ', '', 'edu'] }] }));
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.value.ticketTypes[0].emailEndings, ['edu', 'school.org']);
  assert.deepEqual(validateTicketCatalog(catalog()).value.ticketTypes[0].emailEndings, []);
  for (const bad of ['edu', ['not a domain'], ['edu..org'], [1], Array.from({ length: 11 }, (_, i) => `d${i}.edu`)]) {
    const refused = validateTicketCatalog(catalog({ ticketTypes: [{ id: 'student', name: 'Student', unitAmount: 0, capacity: 10, emailEndings: bad }] }));
    assert.equal(refused.ok, false);
    assert.equal(refused.issues[0].path, 'ticketTypes.0.emailEndings');
  }
  assert.equal(normalizeEmailEndings(undefined).length, 0);
  assert.equal(emailMatchesEndings('ada@x.edu', ['edu']), true);
  assert.equal(emailMatchesEndings('ada@DEPT.School.edu', ['school.edu']), true);
  assert.equal(emailMatchesEndings('ada@edu.fake.com', ['edu']), false);
  assert.equal(emailMatchesEndings('ada@fakeschool.edu', ['school.edu']), false);
  assert.equal(emailMatchesEndings('ada@example.com', []), true);
  assert.equal(emailEndingsText(['edu']), '.edu');
  assert.equal(emailEndingsText(['edu', 'org', 'ac.uk']), '.edu, .org or .ac.uk');
});

test('a ticket type names its event days, and none means the whole event', () => {
  const typeWith = (dayIds) => validateTicketCatalog(catalog({ ticketTypes: [{ id: 'friday', name: 'Friday pass', unitAmount: 0, capacity: 10, dayIds }] }));
  for (const whole of [undefined, null]) assert.equal(typeWith(whole).value.ticketTypes[0].dayIds, null);
  assert.deepEqual(typeWith(['day-2', 'day-1', 'day-2']).value.ticketTypes[0].dayIds, ['day-2', 'day-1']);
  for (const bad of [[], 'day-1', [1], ['']]) {
    assert.deepEqual(typeWith(bad).issues.map((issue) => issue.path), ['ticketTypes.0.dayIds']);
  }
});

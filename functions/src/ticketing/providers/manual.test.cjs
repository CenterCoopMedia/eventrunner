'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb } = require('../../cms/firestoreFake.cjs');
const { createManualProvider } = require('./manual.cjs');

const T0 = new Date('2026-08-20T10:00:00.000Z');

function manualTicket(id, overrides = {}) {
  return {
    orderId: id,
    email: 'attendee@example.com',
    firstName: 'Ada',
    lastName: 'Lovelace',
    ticketClass: 'General',
    quantity: 1,
    purchasedAt: null,
    status: 'valid',
    provider: 'manual',
    claimedByUid: null,
    claimedAt: null,
    claimPromptSentAt: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

test('reads externalEventId once, from EVENT_TICKETING_EVENT_ID (§3.3), same as none', () => {
  const provider = createManualProvider({ env: { EVENT_TICKETING_EVENT_ID: ' evt-1 ' }, db: makeFakeDb() });
  assert.equal(provider.externalEventId, 'evt-1');
  assert.equal(provider.name, 'manual');
});

test('verifyWebhook always refuses — no webhook, ever (§3.3)', async () => {
  const provider = createManualProvider({ db: makeFakeDb() });
  const verification = await provider.verifyWebhook(Buffer.from('{}'), {});
  assert.deepEqual(verification, {
    valid: false, deliveryId: '', eventType: 'unknown', resourceId: null, reason: 'no webhook',
  });
  // No registerWebhook — the §3.3 capability gate must report false.
  assert.equal(typeof provider.registerWebhook, 'undefined');
});

test('listTickets serves from the imported tickets set (§3.3), scoped to provider === manual', async () => {
  const db = makeFakeDb({
    'tickets/tkt-1': manualTicket('ord-1', { ticketClassId: 'class-7', eventId: 'evt-1' }),
    'tickets/tkt-2': manualTicket('ord-2', { email: 'b@example.com' }),
    'tickets/tkt-3': { ...manualTicket('ord-9'), provider: 'eventbrite' },
  });
  const provider = createManualProvider({ db });
  const { tickets, nextPageToken } = await provider.listTickets();
  assert.equal(tickets.length, 2);
  assert.equal(nextPageToken, null);
  assert.ok(tickets.every((t) => ['tkt-1', 'tkt-2'].includes(t.externalId)));
  const stable = tickets.find((entry) => entry.externalId === 'tkt-1');
  assert.equal(stable.ticketClassId, 'class-7');
  assert.equal(stable.eventId, 'evt-1');
});

test('listTickets returns each ticket of one import once, over all its pages', async () => {
  const ids = Array.from({ length: 450 }, (_, i) => `tkt-${String(i).padStart(3, '0')}`);
  const provider = createManualProvider({ db: makeFakeDb(Object.fromEntries(ids.map((id) => [`tickets/${id}`, manualTicket('ord-1', { externalId: id })]))) });
  const seen = [];
  let pageToken;
  do {
    const page = await provider.listTickets({ pageToken });
    seen.push(...page.tickets.map((ticket) => ticket.externalId));
    pageToken = page.nextPageToken;
  } while (pageToken);
  assert.deepEqual(seen, ids);
});

test('lookupByOrderNumber is an exact match on imported rows', async () => {
  const db = makeFakeDb({ 'tickets/tkt-1': manualTicket('ord-42') });
  const provider = createManualProvider({ db });
  const found = await provider.lookupByOrderNumber('ord-42', 'attendee@example.com');
  assert.equal(found.length, 1);
  assert.equal(found[0].externalId, 'tkt-1');
  assert.equal(found[0].orderId, 'ord-42');

  assert.equal(await provider.lookupByOrderNumber('nope', ''), null);
  assert.equal(await provider.lookupByOrderNumber('', ''), null);
});

test('lookupByOrderNumber returns only a valid ticket', async () => {
  const db = makeFakeDb({
    'tickets/tkt-ok': manualTicket('ord-42'),
    'tickets/tkt-refunded': manualTicket('ord-42', { status: 'refunded' }),
    'tickets/tkt-cancelled': manualTicket('ord-9', { status: 'cancelled' }),
    'tickets/tkt-pending': manualTicket('ord-8', { status: 'pending_info' }),
  });
  const provider = createManualProvider({ db });

  const found = await provider.lookupByOrderNumber('ord-42');
  assert.deepEqual(found.map((ticket) => ticket.externalId), ['tkt-ok']);
  assert.equal(await provider.lookupByOrderNumber('ord-9'), null);
  assert.equal(await provider.lookupByOrderNumber('ord-8'), null);

  // fetchOrder still returns the refunded row. A sync has to record that status.
  const order = await provider.fetchOrder('ord-42');
  assert.deepEqual(order.tickets.map((ticket) => ticket.externalId).sort(), ['tkt-ok', 'tkt-refunded']);
});

test('fetchOrder returns complete: true — a CSV row has no eventually-consistent state to wait out', async () => {
  const db = makeFakeDb({ 'tickets/tkt-1': manualTicket('ord-7') });
  const provider = createManualProvider({ db });
  const order = await provider.fetchOrder('ord-7');
  assert.equal(order.complete, true);
  assert.equal(order.tickets.length, 1);

  const empty = await provider.fetchOrder('missing');
  assert.deepEqual(empty, { orderId: 'missing', externalEventId: null, tickets: [], complete: true });
});

test('getRegistrationPrompt suppresses for a speaker or an already-claimed ticket, every trigger', async () => {
  const provider = createManualProvider({ db: makeFakeDb() });
  for (const ctx of [{ isSpeaker: true }, { hasClaimedTicket: true }]) {
    const prompt = await provider.getRegistrationPrompt({ ...ctx, trigger: 'account_created' });
    assert.equal(prompt.send, false);
  }
});

test('getRegistrationPrompt: unclaimed ticket → claim prompt pointed at /ticket/claim (§3.5, issue #33)', async () => {
  const provider = createManualProvider({
    db: makeFakeDb(),
    getConfig: async () => ({ tierA: { publicUrl: 'https://summit.example.org/events/conference/' } }),
  });
  const prompt = await provider.getRegistrationPrompt({ trigger: 'ticket_unclaimed' });
  assert.equal(prompt.send, true);
  assert.equal(prompt.action, 'claim');
  assert.equal(prompt.templateId, 'ticket.claim_prompt');
  assert.equal(prompt.ctaUrl, 'https://summit.example.org/events/conference/ticket/claim');
});

test('getRegistrationPrompt: unclaimed ticket with no configured public URL degrades to no CTA', async () => {
  const provider = createManualProvider({ db: makeFakeDb(), getConfig: async () => ({}) });
  const prompt = await provider.getRegistrationPrompt({ trigger: 'ticket_unclaimed' });
  assert.equal(prompt.send, true);
  assert.equal(prompt.ctaUrl, null);
});

test('getRegistrationPrompt: account_created with an external registration URL configured', async () => {
  const provider = createManualProvider({
    db: makeFakeDb(),
    getConfig: async () => ({ event: { registration: { externalUrl: 'https://register.example/' } } }),
  });
  const prompt = await provider.getRegistrationPrompt({ trigger: 'account_created' });
  assert.equal(prompt.send, true);
  assert.equal(prompt.action, 'purchase');
  assert.equal(prompt.ctaUrl, 'https://register.example/');
});

// M7 issue 8: this email and the site's own register control read one
// field, through one reader (shared/registration). A config/event written
// before the https rule existed still validates nowhere and reaches here
// unvalidated, so a destination this email would put in front of a reader
// is refused here exactly as it is refused on the page.
test('getRegistrationPrompt: a non-https destination is refused, the same as on the page', async () => {
  for (const externalUrl of [
    'http://register.example.org',
    'javascript:alert(1)',
    'register.example.org',
    '   ',
    42,
    // Codex review (P2): a scheme with no authority reads as https to a
    // protocol test. In an email it is worse than on the page — nobody sees
    // the address before they click.
    'https:register.example.org',
    'https:/register.example.org',
  ]) {
    const provider = createManualProvider({
      db: makeFakeDb(),
      getConfig: async () => ({ event: { registration: { externalUrl } } }),
    });
    const prompt = await provider.getRegistrationPrompt({ trigger: 'account_created' });
    assert.equal(prompt.ctaUrl, null, `expected ${JSON.stringify(externalUrl)} to be refused`);
    assert.equal(prompt.action, 'await_approval');
  }
});

test('getRegistrationPrompt: the button says what the client called the action', async () => {
  const provider = createManualProvider({
    db: makeFakeDb(),
    getConfig: async () => ({
      event: {
        registration: { externalUrl: 'https://register.example/', actionLabel: 'Get a ticket' },
      },
    }),
  });
  const prompt = await provider.getRegistrationPrompt({ trigger: 'account_created' });
  assert.equal(prompt.ctaLabel, 'Get a ticket');
  assert.equal(prompt.ctaUrl, 'https://register.example/');
});

test('getRegistrationPrompt: the button carries the canonical href, not the stored string', async () => {
  const provider = createManualProvider({
    db: makeFakeDb(),
    getConfig: async () => ({
      event: { registration: { externalUrl: '  HTTPS://Register.Example.ORG  ' } },
    }),
  });
  const prompt = await provider.getRegistrationPrompt({ trigger: 'account_created' });
  assert.equal(prompt.ctaUrl, 'https://register.example.org/');
});

test('getRegistrationPrompt: an unset label leaves this provider stating its own', async () => {
  for (const registration of [
    { externalUrl: 'https://register.example/' },
    { externalUrl: 'https://register.example/', actionLabel: '   ' },
  ]) {
    const provider = createManualProvider({
      db: makeFakeDb(),
      getConfig: async () => ({ event: { registration } }),
    });
    const prompt = await provider.getRegistrationPrompt({ trigger: 'account_created' });
    assert.equal(prompt.ctaLabel.en, 'Register for the event');
  }
});

test('getRegistrationPrompt: account_created with no external URL → await_approval, no CTA (§3.5)', async () => {
  const provider = createManualProvider({ db: makeFakeDb(), getConfig: async () => ({}) });
  const prompt = await provider.getRegistrationPrompt({ trigger: 'account_created' });
  assert.equal(prompt.send, true);
  assert.equal(prompt.action, 'await_approval');
  assert.equal(prompt.ctaUrl, null);
  assert.ok(prompt.bodyNote);
});

test('constructing without a db throws loudly rather than TypeError-ing three calls deep', async () => {
  const provider = createManualProvider({});
  await assert.rejects(() => provider.listTickets(), /without a db handle/);
});

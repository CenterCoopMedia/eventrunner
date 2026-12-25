'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb: makeStoreDb } = require('../cms/firestoreFake.cjs');
const makeFakeDb = (seed = {}) => makeStoreDb({ 'config/event': {}, ...seed });
const { createEventbriteProvider } = require('./providers/eventbrite.cjs');
const { createManualProvider } = require('./providers/manual.cjs');
const { createNoneProvider } = require('./providers/none.cjs');
const { createStripeProvider } = require('./providers/stripe.cjs');
const {
  sendRegistrationPrompt,
  createOnUserRegistrationPromptCreated,
  internals: { buildContext, hasClaimedTicket, siteLink },
} = require('./registrationPrompt.cjs');

const QUIET = { warn() {}, error() {}, info() {} };
const T0 = new Date('2026-08-20T10:00:00.000Z');

test('registration prompt binds send-only email secrets and only eager provider credentials', () => {
  const keys = ['EVENT_EMAIL_PROVIDER', 'EVENT_TICKETING_PROVIDER'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const secrets = () => Object.getOwnPropertyDescriptor(
    require('./registrationPrompt.cjs').handlers.onUserRegistrationPromptCreated, '__endpoint',
  ).value.secretEnvironmentVariables.map((entry) => entry.key).sort();
  try {
    process.env.EVENT_EMAIL_PROVIDER = 'postmark';
    process.env.EVENT_TICKETING_PROVIDER = 'stripe';
    assert.deepEqual(secrets(), ['EMAIL_PROVIDER_API_KEY']);
    process.env.EVENT_TICKETING_PROVIDER = 'eventbrite';
    assert.deepEqual(secrets(), ['EMAIL_PROVIDER_API_KEY', 'TICKETING_API_TOKEN', 'TICKETING_WEBHOOK_SECRET']);
    process.env.EVENT_EMAIL_PROVIDER = 'webhook';
    process.env.EVENT_TICKETING_PROVIDER = 'none';
    assert.deepEqual(secrets(), ['EMAIL_WEBHOOK_SECRET', 'EMAIL_WEBHOOK_URL']);
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

function user(overrides = {}) {
  return {
    uid: 'uid-ada',
    email: 'ada@example.com',
    displayName: 'Ada Lovelace',
    registrationStatus: 'pending',
    speakerId: null,
    ...overrides,
  };
}

function baseConfig(overrides = {}) {
  return {
    event: {
      name: 'Example Summit',
      registration: { externalUrl: null, closesAt: null },
      legal: { supportEmail: 'help@example.org' },
      sender: { email: 'summit@example.org', name: 'Example Summit' },
      ...overrides.event,
    },
    theme: { colors: {} },
    tierA: { publicUrl: 'https://summit.example.org', ...overrides.tierA },
  };
}

/** Records every send() call; always reports success. */
function makeSendEmail(calls) {
  return async (message) => {
    calls.push(message);
    return { status: 'sent', providerMessageId: 'msg-1', retries: 0 };
  };
}

/** A minimal send() honoring onceKey the way email/send.cjs does (in-memory claims). */
function makeOnceKeyedSendEmail(calls, claims = new Set()) {
  return async (message) => {
    if (message.onceKey) {
      if (claims.has(message.onceKey)) {
        return { status: 'sent', providerMessageId: null, skipped: true, retries: 0 };
      }
      claims.add(message.onceKey);
    }
    calls.push(message);
    return { status: 'sent', providerMessageId: 'msg-1', retries: 0 };
  };
}

function eventbrite(getConfig) {
  return createEventbriteProvider({
    env: { TICKETING_API_TOKEN: 'tok', TICKETING_WEBHOOK_SECRET: 'fixture-url-secret-0123456789abcdef0123' },
    getConfig,
  });
}

function manual(db, getConfig) {
  return createManualProvider({ db, getConfig });
}

function none() {
  return createNoneProvider({});
}

function stripe(db, getConfig, publicUrl = 'https://summit.example.org') {
  return createStripeProvider({
    db, getConfig,
    env: {
      EVENT_TICKETING_EVENT_ID: 'conference-1', EVENT_STRIPE_ACCOUNT_ID: 'acct_fixture',
      EVENT_STRIPE_MODE: 'test', EVENT_PUBLIC_URL: publicUrl,
    },
  });
}

// ---------------------------------------------------------------------------
// buildContext / hasClaimedTicket
// ---------------------------------------------------------------------------

test('buildContext maps a user doc into RegistrationPromptContext (§3.5)', () => {
  const ctx = buildContext({
    uid: 'uid-1', userDoc: user({ speakerId: 'spk-1' }), hasClaimedTicket: true, trigger: 'account_created',
  });
  assert.deepEqual(ctx, {
    user: { uid: 'uid-1', email: 'ada@example.com', displayName: 'Ada Lovelace' },
    registrationStatus: 'pending',
    isSpeaker: true,
    hasClaimedTicket: true,
    trigger: 'account_created',
  });
});

test('hasClaimedTicket is true only when a ticket names this uid as claimedByUid', async () => {
  const db = makeFakeDb({ 'tickets/tkt-1': { claimedByUid: 'uid-ada', status: 'valid' } });
  assert.equal(await hasClaimedTicket({ db, uid: 'uid-ada' }), true);
  assert.equal(await hasClaimedTicket({ db, uid: 'uid-other' }), false);
});

// ---------------------------------------------------------------------------
// The §3.5 decision matrix: eventbrite / manual / none × new-user / claimed /
// speaker(entitled), trigger 'account_created'.
// ---------------------------------------------------------------------------

test('eventbrite: a brand-new signup gets ticket.get_ticket pointed at the configured checkout URL', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user() });
  const getConfig = async () => baseConfig({
    event: { registration: { externalUrl: 'https://eventbrite.example/e/1' } },
    tierA: { publicUrl: 'https://summit.example.org/conference' },
  });
  const calls = [];
  const result = await sendRegistrationPrompt({
    db, provider: eventbrite(getConfig), sendEmail: makeSendEmail(calls), getConfig,
    uid: 'uid-ada', now: () => T0, log: QUIET,
  });
  assert.equal(result.sent, true);
  assert.equal(result.templateId, 'ticket.get_ticket');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].onceKey, 'get-ticket:uid-ada');
  const cta = calls[0].html.match(/<a href="([^"]+)"[^>]*>Get your ticket<\/a>/);
  assert.ok(cta, 'the provider CTA is rendered');
  assert.equal(cta[1], 'https://eventbrite.example/e/1');
});

test('manual: a brand-new signup with a client external URL gets ticket.get_ticket, action purchase', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user() });
  const getConfig = async () => baseConfig({
    event: { registration: { externalUrl: 'https://client.example/register' } },
    tierA: { publicUrl: 'https://summit.example.org/conference' },
  });
  const calls = [];
  const result = await sendRegistrationPrompt({
    db, provider: manual(db, getConfig), sendEmail: makeSendEmail(calls), getConfig,
    uid: 'uid-ada', now: () => T0, log: QUIET,
  });
  assert.equal(result.sent, true);
  const cta = calls[0].html.match(/<a href="([^"]+)"[^>]*>Register for the event<\/a>/);
  assert.ok(cta, 'the provider CTA is rendered');
  assert.equal(cta[1], 'https://client.example/register');
});

test('manual: a brand-new signup with NO external URL gets the await_approval copy, no CTA button', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user() });
  const getConfig = async () => baseConfig();
  const calls = [];
  const result = await sendRegistrationPrompt({
    db, provider: manual(db, getConfig), sendEmail: makeSendEmail(calls), getConfig,
    uid: 'uid-ada', now: () => T0, log: QUIET,
  });
  assert.equal(result.sent, true);
  assert.ok(calls[0].html.includes('An organizer will confirm your registration.'));
  // §6.2: the CTA button is OMITTED, not rendered with an empty href.
  assert.ok(!calls[0].html.includes('display:inline-block'));
});

test('none: a brand-new signup gets nothing at all — send: false suppresses the message', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user() });
  const getConfig = async () => baseConfig();
  const calls = [];
  const result = await sendRegistrationPrompt({
    db, provider: none(), sendEmail: makeSendEmail(calls), getConfig,
    uid: 'uid-ada', now: () => T0, log: QUIET,
  });
  assert.equal(result.sent, false);
  assert.equal(result.reason, 'suppressed');
  assert.equal(calls.length, 0);
});

test('stripe: a signup without admission gets the catalog prompt without payment credentials', async () => {
  for (const publicUrl of ['https://summit.example.org', 'https://summit.example.org/events/conference']) {
    const db = makeFakeDb({ 'users/uid-ada': user() });
    const getConfig = async () => baseConfig({ tierA: { publicUrl } });
    const calls = [];
    const result = await sendRegistrationPrompt({
      db, provider: stripe(db, getConfig, publicUrl), sendEmail: makeSendEmail(calls), getConfig,
      uid: 'uid-ada', now: () => T0, log: QUIET,
    });
    assert.equal(result.sent, true);
    assert.equal(result.templateId, 'ticket.get_ticket');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].onceKey, 'get-ticket:uid-ada');
    const catalogAnchor = calls[0].html.match(/<a href="([^"]+)"[^>]*>Choose tickets<\/a>/);
    assert.ok(catalogAnchor, 'the catalog CTA is rendered');
    assert.equal(catalogAnchor[1], `${publicUrl}/tickets`);
    assert.ok(calls[0].html.includes(`href="${publicUrl}/travel"`));
    assert.ok(calls[0].text.includes(`Travel and venue details: ${publicUrl}/travel`));
  }
});

for (const [label, makeProvider] of [
  ['eventbrite', (db, getConfig) => eventbrite(getConfig)],
  ['manual', (db, getConfig) => manual(db, getConfig)],
  ['stripe', (db, getConfig) => stripe(db, getConfig)],
  ['none', () => none()],
]) {
  test(`${label}: a speaker never gets a registration prompt, whatever the provider (§3.5 universal skip)`, async () => {
    const db = makeFakeDb({ 'users/uid-ada': user({ speakerId: 'spk-1' }) });
    const getConfig = async () => baseConfig({ event: { registration: { externalUrl: 'https://example.org/x' } } });
    const calls = [];
    const result = await sendRegistrationPrompt({
      db, provider: makeProvider(db, getConfig), sendEmail: makeSendEmail(calls), getConfig,
      uid: 'uid-ada', now: () => T0, log: QUIET,
    });
    assert.equal(result.sent, false);
    assert.equal(result.reason, 'suppressed');
    assert.equal(calls.length, 0);
  });

  test(`${label}: an account that already claimed a ticket never gets a registration prompt (§3.5 universal skip)`, async () => {
    const db = makeFakeDb({
      'users/uid-ada': user(),
      'tickets/tkt-1': { claimedByUid: 'uid-ada', status: 'valid' },
    });
    const getConfig = async () => baseConfig({ event: { registration: { externalUrl: 'https://example.org/x' } } });
    const calls = [];
    const result = await sendRegistrationPrompt({
      db, provider: makeProvider(db, getConfig), sendEmail: makeSendEmail(calls), getConfig,
      uid: 'uid-ada', now: () => T0, log: QUIET,
    });
    assert.equal(result.sent, false);
    assert.equal(result.reason, 'suppressed');
    assert.equal(calls.length, 0);
  });
}

// ---------------------------------------------------------------------------
// The closing date and the end of the event.
// ---------------------------------------------------------------------------

const SELLERS = [
  ['eventbrite', (db, getConfig) => eventbrite(getConfig)],
  ['manual', (db, getConfig) => manual(db, getConfig)],
  ['stripe', (db, getConfig) => stripe(db, getConfig)],
];

async function promptAt(makeProvider, at, { event = {}, language = 'en' } = {}) {
  const db = makeFakeDb({ 'users/uid-ada': user({ registrationLanguage: language }) });
  const getConfig = async () => baseConfig({
    event: {
      timezone: 'America/New_York',
      announcedAt: '2026-01-01T00:00',
      days: [{ id: 'd1', date: '2026-10-27', startTime: '09:00', endTime: '17:00' }],
      contentLanguages: { default: 'en', available: ['en', 'es'] },
      registration: { externalUrl: 'https://example.org/x', closesAt: '2026-10-20T17:00' },
      ...event,
    },
  });
  const calls = [];
  const result = await sendRegistrationPrompt({
    db, provider: makeProvider(db, getConfig), sendEmail: makeSendEmail(calls), getConfig,
    uid: 'uid-ada', now: () => new Date(at), log: QUIET,
  });
  return { result, message: calls[0] };
}

for (const [label, makeProvider] of SELLERS) {
  test(`${label}: the prompt states the closing date in words, on the event's clock, in the reader's language`, async () => {
    const before = '2026-10-20T20:59:00Z';
    const english = (await promptAt(makeProvider, before)).message;
    for (const body of [english.html, english.text]) {
      assert.ok(body.includes('Registration closes Tuesday, October 20, 2026 at 5:00 PM EDT.'), body);
    }
    const spanish = (await promptAt(makeProvider, before, { language: 'es' })).message;
    for (const body of [spanish.html, spanish.text]) {
      assert.ok(body.includes('El registro cierra el martes, 20 de octubre de 2026, 5:00 p.m. EDT.'), body);
    }
  });

  test(`${label}: no prompt goes after the event ended or was archived`, async () => {
    const open = { registration: { externalUrl: 'https://example.org/x', closesAt: null } };
    for (const event of [{}, open, { ...open, announcedAt: null }]) {
      const { result, message } = await promptAt(makeProvider, '2026-10-27T21:01:00Z', { event });
      assert.deepEqual(result, { sent: false, reason: 'event-over' });
      assert.equal(message, undefined);
    }
    const archived = await promptAt(makeProvider, '2026-10-01T12:00:00Z', { event: { archivedAt: '2026-09-30T00:00' } });
    assert.equal(archived.result.reason, 'event-over');
  });
}

for (const [label, makeProvider] of SELLERS) {
  test(`${label}: no prompt goes from the moment registration closes, also while the event runs`, async () => {
    for (const at of ['2026-10-20T21:00:00Z', '2026-10-27T15:00:00Z']) {
      const { result, message } = await promptAt(makeProvider, at);
      assert.deepEqual(result, { sent: false, reason: 'registration-closed' });
      assert.equal(message, undefined);
    }
  });
}

// ---------------------------------------------------------------------------
// onceKey: exactly one send per uid, even across repeat trigger deliveries.
// ---------------------------------------------------------------------------

for (const list of ['adminEmails', 'staffEmails']) {
  test(`someone on ${list} gets no prompt on their first sign-in, whichever case the address uses`, async () => {
    const db = makeFakeDb({
      'users/uid-ada': user(),
      'config/bootstrap': { [list]: [user().email.toUpperCase()] },
    });
    const getConfig = async () => baseConfig({ event: { registration: { externalUrl: 'https://example.org/x' } } });
    const calls = [];
    const result = await sendRegistrationPrompt({
      db, provider: manual(db, getConfig), sendEmail: makeSendEmail(calls), getConfig,
      uid: 'uid-ada', now: () => T0, log: QUIET,
    });
    assert.equal(result.reason, 'site-team');
    assert.equal(calls.length, 0);
  });
}

test('a repeat delivery of the same trigger sends at most once (onceKey get-ticket:{uid})', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user() });
  const getConfig = async () => baseConfig({ event: { registration: { externalUrl: 'https://example.org/x' } } });
  const calls = [];
  const sendEmail = makeOnceKeyedSendEmail(calls);

  const first = await sendRegistrationPrompt({
    db, provider: manual(db, getConfig), sendEmail, getConfig, uid: 'uid-ada', now: () => T0, log: QUIET,
  });
  const second = await sendRegistrationPrompt({
    db, provider: manual(db, getConfig), sendEmail, getConfig, uid: 'uid-ada', now: () => T0, log: QUIET,
  });

  assert.equal(first.sent, true);
  assert.equal(first.reason, 'sent');
  assert.equal(second.sent, true);
  assert.equal(second.reason, 'already-sent');
  assert.equal(calls.length, 1);
});

// ---------------------------------------------------------------------------
// Edge cases the trigger itself must survive without throwing.
// ---------------------------------------------------------------------------

test('no user document (deleted before the trigger ran) is a no-op, not a throw', async () => {
  const db = makeFakeDb({});
  const getConfig = async () => baseConfig();
  const calls = [];
  const result = await sendRegistrationPrompt({
    db, provider: none(), sendEmail: makeSendEmail(calls), getConfig, uid: 'uid-ghost', now: () => T0, log: QUIET,
  });
  assert.equal(result.sent, false);
  assert.equal(result.reason, 'no-user');
});

test('a user document with no email address is a no-op, not a throw', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user({ email: null }) });
  const getConfig = async () => baseConfig({ event: { registration: { externalUrl: 'https://example.org/x' } } });
  const calls = [];
  const result = await sendRegistrationPrompt({
    db, provider: manual(db, getConfig), sendEmail: makeSendEmail(calls), getConfig,
    uid: 'uid-ada', now: () => T0, log: QUIET,
  });
  assert.equal(result.sent, false);
  assert.equal(result.reason, 'no-email');
});

test('a send failure is reported, not swallowed', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user() });
  const getConfig = async () => baseConfig({ event: { registration: { externalUrl: 'https://example.org/x' } } });
  const failingSend = async () => ({ status: 'failed', providerMessageId: null, error: 'boom', retries: 2 });
  const result = await sendRegistrationPrompt({
    db, provider: manual(db, getConfig), sendEmail: failingSend, getConfig, uid: 'uid-ada', now: () => T0, log: QUIET,
  });
  assert.equal(result.sent, false);
  assert.equal(result.reason, 'send-failed');
});

// ---------------------------------------------------------------------------
// createOnUserRegistrationPromptCreated: the trigger core.
// ---------------------------------------------------------------------------

test('createOnUserRegistrationPromptCreated wires the account_created trigger through to a send', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user() });
  const getConfig = async () => baseConfig({ event: { registration: { externalUrl: 'https://example.org/x' } } });
  const calls = [];
  const handler = createOnUserRegistrationPromptCreated({
    db, provider: manual(db, getConfig), sendEmail: makeSendEmail(calls), getConfig, now: () => T0, log: QUIET,
  });
  const result = await handler({ uid: 'uid-ada' });
  assert.equal(result.sent, true);
  assert.equal(calls.length, 1);
});

test('a new account first takes the ticket waiting for its verified address, then gets no ticket offer', async () => {
  const db = makeFakeDb({
    'users/uid-ada': user(),
    'tickets/tkt-1': { externalId: 'tkt-1', orderId: 'ord-1', status: 'valid', email: 'ada@example.com' },
  });
  const getConfig = async () => baseConfig({ event: { registration: { externalUrl: 'https://example.org/x' } } });
  const calls = [];
  const auth = { async getUserByEmail(email) { return { uid: 'uid-ada', email, emailVerified: true }; } };
  const handler = createOnUserRegistrationPromptCreated({
    db, auth, provider: manual(db, getConfig), sendEmail: makeSendEmail(calls), getConfig, now: () => T0, log: QUIET,
  });
  await handler({ uid: 'uid-ada' });
  assert.equal(db.read('tickets', 'tkt-1').claimedByUid, 'uid-ada');
  assert.ok(calls.every((message) => message.tag !== 'ticket.get_ticket'));
});

test('historical demos suppress delayed registration prompts before provider, template, or mail work', async () => {
  const db = makeFakeDb({ 'config/event': { historicalDemo: true }, 'users/uid-ada': user() });
  const handler = createOnUserRegistrationPromptCreated({
    db,
    provider: { getRegistrationPrompt() { assert.fail('provider must not be called'); } },
    sendEmail() { assert.fail('mail must not be called'); },
    getConfig() { assert.fail('render config must not be loaded'); },
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assert.deepEqual(await handler({ uid: 'uid-ada' }), { sent: false, reason: 'read-only-demo' });
  }
});

test('registration prompt retries unavailable policy without contacting the provider or sending mail', async () => {
  const db = makeFakeDb({ 'config/event': null, 'users/uid-ada': user() });
  const handler = createOnUserRegistrationPromptCreated({
    db,
    provider: { getRegistrationPrompt() { assert.fail('provider must not be called'); } },
    sendEmail() { assert.fail('mail must not be called'); },
  });
  await assert.rejects(handler({ uid: 'uid-ada' }), { code: 'config-unavailable' });
});

test('registration trigger retries when policy becomes unavailable at the final mail boundary', async () => {
  const { createEmailCore } = require('../email/send.cjs');
  const store = makeFakeDb({ 'users/uid-ada': user() });
  let policyReads = 0;
  let unavailable = true;
  let sent = 0;
  const db = {
    collection(name) {
      if (name === 'sent_emails') return { async add(row) {
        const ref = store.collection(name).doc('mail-1');
        await ref.create(row);
        return ref;
      } };
      if (name !== 'config') return store.collection(name);
      return { doc(id) {
        if (id === 'bootstrap') return { async get() { return { exists: false }; } };
        assert.equal(id, 'event');
        return { async get() {
          policyReads += 1;
          if (unavailable && policyReads > 1) throw new Error('temporary read failure');
          return { exists: true, data: () => ({}) };
        } };
      } };
    },
  };
  const getConfig = async () => baseConfig();
  const emailCore = createEmailCore({
    db, getConfig,
    provider: { async send() { sent += 1; return { status: 'sent', providerMessageId: 'msg-1' }; } },
  });
  const handler = createOnUserRegistrationPromptCreated({
    db, getConfig, provider: manual(db, getConfig), sendEmail: emailCore.send,
  });
  await assert.rejects(handler({ uid: 'uid-ada' }), { code: 'config-unavailable' });
  assert.equal(policyReads, 2);
  assert.equal(sent, 0);
  assert.deepEqual(store.writes, []);
  unavailable = false;
  assert.equal((await handler({ uid: 'uid-ada' })).sent, true);
  assert.equal(sent, 1);
  assert.equal(store.ids('email_claims').length, 1);
  assert.equal(store.ids('sent_emails').length, 1);
});

test('a historical-demo refusal at the final mail boundary is an intentional non-retrying skip', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user() });
  const getConfig = async () => baseConfig();
  const handler = createOnUserRegistrationPromptCreated({
    db, getConfig, provider: manual(db, getConfig),
    sendEmail: async () => ({ status: 'failed', error: 'read-only-demo', retries: 0 }),
    log: { error() { assert.fail('an intentional demo skip is not a provider failure'); } },
  });
  assert.deepEqual(await handler({ uid: 'uid-ada' }), { sent: false, reason: 'read-only-demo' });
  assert.deepEqual(db.writes, []);
});

test('a coming-soon site sends no ticket prompt on a first sign-in', async () => {
  const db = makeFakeDb({ 'users/uid-ada': user(), 'config/launch': { comingSoon: true } });
  const getConfig = async () => baseConfig({ event: { registration: { externalUrl: 'https://example.org/x' } } });
  const calls = [];
  const result = await sendRegistrationPrompt({
    db, provider: manual(db, getConfig), sendEmail: makeSendEmail(calls), getConfig,
    uid: 'uid-ada', now: () => T0, log: QUIET,
  });
  assert.equal(result.reason, 'coming-soon');
  assert.equal(calls.length, 0);
});

test('a nameless account is greeted "Hi there," in English and "Hola:" in Spanish', () => {
  const { greetingName } = require('../email/attendeeTemplates.cjs');
  assert.equal(greetingName('', 'en'), 'there');
  assert.equal(greetingName('', 'es'), '');
  assert.equal(greetingName('  Ada Lovelace ', 'es'), 'Ada');
});

test('lang=es is added only to links under this event\'s public address', () => {
  const config = { tierA: { publicUrl: 'https://eventrunner.org/summit' } };
  assert.equal(siteLink('https://eventrunner.org/summit/tickets', config, 'es'), 'https://eventrunner.org/summit/tickets?lang=es');
  assert.equal(siteLink('https://eventrunner.org/summit', config, 'es'), 'https://eventrunner.org/summit?lang=es');
  assert.equal(siteLink('https://eventrunner.org/summit2/tickets', config, 'es'), 'https://eventrunner.org/summit2/tickets');
  assert.equal(siteLink('https://eventrunner.org/demo', config, 'es'), 'https://eventrunner.org/demo');
});

test('a Spanish account on a bilingual site gets the prompt in Spanish and the outside checkout link unchanged', async () => {
  const db = makeFakeDb({ 'users/uid-ada': { ...user(), registrationLanguage: 'es' } });
  const getConfig = async () => baseConfig({
    event: { registration: { externalUrl: 'https://eventbrite.example/e/1' }, contentLanguages: { default: 'en', available: ['en', 'es'] } },
  });
  const calls = [];
  await sendRegistrationPrompt({
    db, provider: eventbrite(getConfig), sendEmail: makeSendEmail(calls), getConfig,
    uid: 'uid-ada', now: () => T0, log: QUIET,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].subject, 'Completa tu registro para Example Summit');
  const cta = calls[0].html.match(/<a href="([^"]+)">Consigue tu entrada<\/a>/);
  assert.ok(cta, 'the Spanish button words are rendered');
  assert.equal(cta[1], 'https://eventbrite.example/e/1');
});

test('a Spanish prompt translates shipped provider wording, keeps staff labels, and adds lang=es only to our own links', async () => {
  const spanishSite = { contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const send = async (event, provider) => {
    const db = makeFakeDb({ 'users/uid-ada': { ...user(), registrationLanguage: 'es' } });
    const getConfig = async () => baseConfig({ event: { ...spanishSite, ...event } });
    const calls = [];
    await sendRegistrationPrompt({ db, provider: provider(db, getConfig), sendEmail: makeSendEmail(calls), getConfig, uid: 'uid-ada', now: () => T0, log: QUIET });
    assert.equal(calls.length, 1);
    return calls[0];
  };
  const waiting = await send({}, manual);
  assert.match(waiting.text, /Un organizador confirmará tu registro\./);
  assert.doesNotMatch(waiting.text, /An organizer/);
  const staff = await send({ registration: { externalUrl: 'https://forms.example/r', actionLabel: 'Get your ticket' } }, manual);
  assert.match(staff.text, /Get your ticket:\nhttps:\/\/forms\.example\/r\n/);
  const own = await send({}, (db, getConfig) => stripe(db, getConfig));
  assert.match(own.text, /Elige tus entradas:\nhttps:\/\/summit\.example\.org\/tickets\?lang=es/);
});

test('a Spanish account gets English provider wording inside a saved English body', async () => {
  const { getDefaultTemplate, resetTemplateCacheForTest } = require('../email/templates.cjs');
  resetTemplateCacheForTest();
  const english = getDefaultTemplate('ticket.get_ticket');
  const db = makeFakeDb({
    'users/uid-ada': { ...user(), registrationLanguage: 'es' },
    'email_templates/ticket.get_ticket': { html: english.html, text: english.text },
  });
  const getConfig = async () => baseConfig({ event: { contentLanguages: { default: 'en', available: ['en', 'es'] } } });
  const calls = [];
  await sendRegistrationPrompt({ db, provider: manual(db, getConfig), sendEmail: makeSendEmail(calls), getConfig, uid: 'uid-ada', now: () => T0, log: QUIET });
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /An organizer will confirm your registration\./);
  assert.doesNotMatch(calls[0].text, /Un organizador/);
  resetTemplateCacheForTest();
});

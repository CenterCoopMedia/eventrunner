'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { pauseFromRun } = require('../reminders/scheduleCore.cjs');
const { createOnTicketWritten } = require('../ticketing/entitlement.cjs');
const { confirmStripeConnection } = require('../ticketing/stripeConnection.cjs');
const { drainTicketSyncQueue } = require('../ticketing/sync.cjs');
const { runRequestNotice } = require('../users/requestNotice.cjs');
const { createOperatorNotifier, createSubmissionNotifier, internals } = require('./operator.cjs');

// --- Fakes -----------------------------------------------------------------

const WEBHOOK_ENV = {
  EVENT_OPERATOR_NOTIFIER: 'webhook',
  EVENT_SLUG: 'ex27',
  EVENT_FIREBASE_PROJECT_ID: 'proj-1',
  OPERATOR_WEBHOOK_URL: 'https://ops.example/notify',
  OPERATOR_WEBHOOK_SECRET: 'op-secret',
};

const EMAIL_ENV = {
  EVENT_OPERATOR_NOTIFIER: 'email',
  EVENT_SLUG: 'ex27',
  EVENT_FIREBASE_PROJECT_ID: 'proj-1',
};

const CONFIG = {
  event: { shortName: 'EX27' },
  providers: { notifier: { operatorEmail: 'ops@example.com' } },
};

function fakeGetConfig(config = CONFIG) {
  return async () => config;
}

/** fetch fake capturing calls and returning 200s. */
function fakeFetch({ status = 200 } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return { status, text: async () => '' };
  };
  impl.calls = calls;
  return impl;
}

function fakeSendEmail(result = { providerMessageId: 'pm-1', status: 'sent', retries: 0 }) {
  const calls = [];
  const impl = async (message) => {
    calls.push(message);
    return result;
  };
  impl.calls = calls;
  return impl;
}

test('a submission uses the existing email sink and links to the mounted staff record once', async () => {
  const sendEmail = fakeSendEmail();
  const notify = createSubmissionNotifier({
    env: EMAIL_ENV,
    sendEmail,
    getConfig: fakeGetConfig({
      ...CONFIG,
      tierA: { projectId: 'proj-1', publicUrl: 'https://conference.example.org/summit' },
    }),
  });
  const alert = { kind: 'change-request', id: 'alert-record-123', page: '/travel', screenshotCount: 1 };
  await notify(alert);
  await notify(alert);
  assert.equal(sendEmail.calls.length, 1);
  const [sent] = sendEmail.calls;
  assert.equal(sent.to, CONFIG.providers.notifier.operatorEmail);
  assert.match(sent.text, /site: proj-1\nrecord: alert-record-123\npage: \/travel\nscreenshots: 1/);
  assert.match(sent.text, /https:\/\/conference\.example\.org\/summit\/admin\/change-requests\?request=alert-record-123/);
  assert.match(sent.html, /Event Runner operator alert/);
});

/** log.warn capture. */
function fakeLog() {
  const warns = [];
  return { warn: (...args) => warns.push(args), warns };
}

test('pause email reaches the Owners with the webhook or with operator alerts disabled', async () => {
  const config = {
    ...CONFIG,
    bootstrap: {
      adminEmails: ['owner@example.test', 'support@example.test'],
      supportAdminEmails: ['support@example.test'],
    },
  };
  for (const env of [WEBHOOK_ENV, {}]) {
    const fetchImpl = fakeFetch();
    const sendEmail = fakeSendEmail();
    const { notify } = createOperatorNotifier({ env, getConfig: fakeGetConfig(config), fetchImpl, sendEmail });
    const event = { kind: 'reminders-paused', title: 'Paused', summary: 'Preview again.' };
    const result = await notify({ ...event, told: [] });
    assert.equal(result.delivered, true);
    assert.deepEqual(sendEmail.calls.map(({ to }) => to), ['owner@example.test']);
    assert.equal(fetchImpl.calls.length, env === WEBHOOK_ENV ? 1 : 0);
    await notify({ ...event, told: result.told });
    assert.equal(sendEmail.calls.length, 1);
    assert.equal(fetchImpl.calls.length, env === WEBHOOK_ENV ? 1 : 0);
  }
});

test('a failed submission alert logs its record and sink without the provider response', async () => {
  const log = fakeLog();
  const notify = createSubmissionNotifier({
    env: WEBHOOK_ENV,
    fetchImpl: async () => ({ status: 503, text: async () => 'private provider response' }),
    getConfig: fakeGetConfig({
      ...CONFIG,
      tierA: { projectId: 'proj-1', publicUrl: 'https://conference.example.org/summit' },
    }),
    log,
  });
  const alert = { kind: 'feedback', id: 'failed-alert-123', screenshotCount: 1 };
  await notify(alert);
  await notify(alert);
  assert.deepEqual(log.warns, [[
    'The submission alert could not be delivered.',
    { kind: 'feedback', id: 'failed-alert-123', sink: 'webhook' },
  ]]);
});

const EVENT = { kind: 'error', title: 'db down', summary: 'primary unreachable' };

test.beforeEach(() => internals.resetDedupeForTest());

// --- Sink dispatch -----------------------------------------------------------

test('dispatches to the webhook sink with the enriched payload', async () => {
  const fetchImpl = fakeFetch();
  const notifier = createOperatorNotifier({
    env: WEBHOOK_ENV,
    getConfig: fakeGetConfig(),
    fetchImpl,
    now: () => Date.parse('2026-08-19T12:00:00.000Z'),
  });

  assert.equal(notifier.name, 'webhook');
  const result = await notifier.notify(EVENT);

  assert.deepEqual(result, { delivered: true, sink: 'webhook' });
  assert.equal(fetchImpl.calls.length, 1);
  const payload = JSON.parse(fetchImpl.calls[0].init.body);
  assert.equal(payload.title, '[EX27] db down');
  assert.equal(payload.kind, 'error');
  assert.equal(payload.summary, 'primary unreachable');
  assert.equal(payload.deployment, 'ex27');
  assert.equal(payload.projectId, 'proj-1');
  assert.equal(payload.timestamp, '2026-08-19T12:00:00.000Z');
});

test('dispatches to the email sink with operatorEmail from config/providers', async () => {
  const sendEmail = fakeSendEmail();
  const notifier = createOperatorNotifier({
    env: EMAIL_ENV,
    getConfig: fakeGetConfig(),
    sendEmail,
  });

  assert.equal(notifier.name, 'email');
  const result = await notifier.notify(EVENT);

  assert.deepEqual(result, { delivered: true, sink: 'email' });
  assert.equal(sendEmail.calls.length, 1);
  assert.equal(sendEmail.calls[0].to, 'ops@example.com');
  assert.equal(sendEmail.calls[0].subject, '[ex27] ERROR: [EX27] db down');
});

test('client-actionable alerts reach owners and platform; platform faults stay with the operator', async () => {
  const sendEmail = fakeSendEmail();
  const notifier = createOperatorNotifier({ env: EMAIL_ENV, sendEmail,
    getConfig: fakeGetConfig({ bootstrap: {
      adminEmails: ['owner@example.com', 'OPS@example.com', 'support@example.com', 'agent@example.com'],
      supportAdminEmails: ['Ops@Example.com', 'Support@Example.com', 'agent@example.com'],
    }, providers: { notifier: {
      operatorEmail: 'ops@example.com',
    } } }),
  });
  for (const kind of ['ticket-order', 'approval-required', 'reminders-paused']) {
    sendEmail.calls.length = 0;
    assert.equal((await notifier.notify({ ...EVENT, kind })).delivered, true);
    assert.deepEqual(sendEmail.calls.map((message) => message.to).sort(), ['ops@example.com', 'owner@example.com']);
  }
  sendEmail.calls.length = 0;
  await notifier.notify(EVENT);
  assert.deepEqual(sendEmail.calls.map((message) => message.to), ['ops@example.com']);
});

/** Every sender of a kind that the Owners get, run through the real notifier. */
async function ownerKindMail() {
  const NOW = Date.parse('2026-08-20T10:00:00.000Z');
  const now = () => new Date(NOW);
  const log = { warn() {}, error() {} };
  const config = {
    event: {
      name: 'Riverside Summit', legal: { postalAddressHtml: '100 Example Street<br>Example City, NJ 00000' }, shortName: 'RS26', timezone: 'America/New_York',
      registration: { registerAt: 'site', requestEmails: true }, days: [{ date: '2026-10-01', startTime: '09:00', endTime: '17:00' }],
    },
    features: {},
    tierA: { publicUrl: 'https://summit.example.test' },
    providers: { notifier: { operatorEmail: 'ops@example.test' } },
    bootstrap: { adminEmails: ['owner@example.test', 'ops@example.test'] },
  };
  const getConfig = async () => config;
  const db = makeFakeDb({
    'config/event': { historicalDemo: false },
    'users/uid-ada': { uid: 'uid-ada', registrationStatus: 'ticketed' },
    'tickets/tkt-1': { externalId: 'tkt-1', status: 'valid', claimedByUid: 'uid-ada' },
    'users/uid-new': { registrationStatus: 'pending', speakerId: null, role: 'attendee', createdAt: new Date(NOW - 30 * 60_000) },
    'ticket_sync_queue/ord-1': { orderId: 'ord-1', status: 'pending', attempts: 0, readyAt: new Date(NOW - 1000) },
    'ticket_catalog/connection': { ended: true, reconnect: { state: 'ready' } },
    'reminder_schedules/attendees': { enabled: true, pausedReason: null },
  });
  const sendEmail = fakeSendEmail();
  const { notify } = createOperatorNotifier({ env: EMAIL_ENV, getConfig, sendEmail, now: () => NOW, log });
  const kinds = [];
  const notifyOperator = (event) => { kinds.push(event.kind); return notify(event); };

  await createOnTicketWritten({ db, notifyOperator })({ before: null, after: db.read('tickets', 'tkt-1') });
  await runRequestNotice({ db, getConfig, notifyOperator, env: {}, now: () => NOW, log });
  await drainTicketSyncQueue({
    db, notifyOperator, now, log,
    provider: { name: 'stripe', ownsTicketPersistence: true, fetchOrder: async () => ({ complete: true, tickets: [], exception: { code: 'payment-disputed', message: 'A payment dispute.' } }) },
  });
  for (const chargesEnabled of [false, true]) {
    await confirmStripeConnection({ db, notifyOperator, now, log, provider: { name: 'stripe', checkAccount: async () => ({ chargesEnabled, missing: ['bank'] }) } });
  }
  await pauseFromRun({
    db, id: 'attendees', normalize: (data) => ({ ...data, pausedAt: data.pausedAt?.toISOString?.() ?? null, pauseNotice: data.pauseNotice ?? null }), config, reason: 'facts-changed', now: () => NOW, log, notifyOperator,
    title: 'Scheduled attendee reminders paused', summary: 'The event start changed.',
  });
  return { kinds, mail: sendEmail.calls };
}

test('the Owners get plain words and one link; the operator keeps the machine fields', async () => {
  const { kinds, mail } = await ownerKindMail();
  assert.deepEqual([...new Set(kinds)].sort(), [...internals.CLIENT_KINDS].sort());
  const [owner, operator] = ['owner@example.test', 'ops@example.test'].map((to) => mail.filter((message) => message.to === to));
  assert.deepEqual([owner.length, operator.length], [kinds.length, kinds.length], 'one copy each, and the operator who is an Owner gets no second one');
  kinds.forEach((kind, i) => {
    const { subject, text, html } = owner[i];
    const words = `${subject}\n${text}\n${html.replace(/<[^>]+>/g, ' ')}`;
    assert.doesNotMatch(words, new RegExp(`${kind}|ex27|proj-1|uid|facts-changed|payment-disputed|schedule:|timestamp|\\d{4}-\\d\\d-\\d\\dT|undefined`, 'i'), kind);
    assert.match(subject, /^RS26: [A-Z0-9]/);
    assert.equal(html.match(/<a /g).length, 1);
    assert.ok(html.includes('100 Example Street') && owner[i].hasLegalFooterHtml);
    assert.equal(text.match(/https:\/\/summit\.example\.test\/admin\//g).length, 1);
    assert.ok(operator[i].subject.startsWith(`[ex27] ${kind.toUpperCase()}: [RS26] `));
    assert.match(operator[i].text, /^timestamp: 2026-08-20T10:00:00\.000Z$/m);
  });
  assert.match(operator[kinds.indexOf('reminders-paused')].text, /^schedule: attendees\nreason: facts-changed$/m);
  assert.match(operator[kinds.indexOf('ticket-order')].text, /^orderId: ord-1\ncode: payment-disputed$/m);
});

test('owner routing follows the current access list instead of an old seed copy', async () => {
  let owners = ['old@example.com'];
  const sendEmail = fakeSendEmail();
  const notifier = createOperatorNotifier({ env: EMAIL_ENV, sendEmail,
    getConfig: async () => ({ ...CONFIG, bootstrap: { adminEmails: owners } }),
  });
  await notifier.notify({ ...EVENT, kind: 'ticket-order' });
  assert.ok(sendEmail.calls.some((message) => message.to === 'old@example.com'));
  owners = ['new@example.com'];
  sendEmail.calls.length = 0;
  await notifier.notify({ ...EVENT, kind: 'ticket-order' });
  assert.deepEqual(sendEmail.calls.map((message) => message.to).sort(), ['new@example.com', 'ops@example.com']);
});

test("'none' (and unset) short-circuits without loading config", async () => {
  let configLoads = 0;
  const getConfig = async () => {
    configLoads += 1;
    return CONFIG;
  };
  for (const env of [{ EVENT_OPERATOR_NOTIFIER: 'none' }, {}]) {
    const notifier = createOperatorNotifier({ env, getConfig });
    assert.equal(notifier.name, 'none');
    assert.deepEqual(await notifier.notify(EVENT), { delivered: false, sink: 'none' });
  }
  assert.equal(configLoads, 0);
});

// --- Title prefixing ---------------------------------------------------------

test('title is not prefixed when config/event.shortName is absent', async () => {
  const fetchImpl = fakeFetch();
  const notifier = createOperatorNotifier({
    env: WEBHOOK_ENV,
    getConfig: fakeGetConfig({ event: null }),
    fetchImpl,
  });
  await notifier.notify(EVENT);
  const payload = JSON.parse(fetchImpl.calls[0].init.body);
  assert.equal(payload.title, 'db down');
});

// --- Dedupe window -----------------------------------------------------------

test('a repeat within 5 minutes is suppressed without calling the sink', async () => {
  let nowMs = 1_000_000;
  const fetchImpl = fakeFetch();
  const notifier = createOperatorNotifier({
    env: WEBHOOK_ENV,
    getConfig: fakeGetConfig(),
    fetchImpl,
    now: () => nowMs,
  });

  const event = { ...EVENT, dedupeKey: 'db-down' };
  assert.equal((await notifier.notify(event)).delivered, true);

  nowMs += internals.DEDUPE_WINDOW_MS - 1;
  assert.deepEqual(await notifier.notify(event), {
    delivered: false, sink: 'webhook', error: 'suppressed-duplicate',
  });
  assert.equal(fetchImpl.calls.length, 1);

  // After the window the key is pruned and the event delivers again.
  nowMs += 2;
  assert.equal((await notifier.notify(event)).delivered, true);
  assert.equal(fetchImpl.calls.length, 2);
});

test('distinct dedupeKeys (and no key) are never suppressed', async () => {
  const fetchImpl = fakeFetch();
  const notifier = createOperatorNotifier({
    env: WEBHOOK_ENV, getConfig: fakeGetConfig(), fetchImpl, now: () => 5,
  });
  assert.equal((await notifier.notify({ ...EVENT, dedupeKey: 'a' })).delivered, true);
  assert.equal((await notifier.notify({ ...EVENT, dedupeKey: 'b' })).delivered, true);
  assert.equal((await notifier.notify(EVENT)).delivered, true);
  assert.equal((await notifier.notify(EVENT)).delivered, true);
  assert.equal(fetchImpl.calls.length, 4);
});

// --- Never throws ------------------------------------------------------------

test('a rejecting getConfig is logged and returned, never thrown', async () => {
  const log = fakeLog();
  const notifier = createOperatorNotifier({
    env: WEBHOOK_ENV,
    getConfig: async () => { throw new Error('firestore unavailable'); },
    fetchImpl: fakeFetch(),
    log,
  });
  const result = await notifier.notify(EVENT);
  assert.deepEqual(result, {
    delivered: false, sink: 'webhook', error: 'firestore unavailable',
  });
  assert.equal(log.warns.length, 1);
});

test('a sink construction failure (missing env) is caught and returned', async () => {
  const log = fakeLog();
  const notifier = createOperatorNotifier({
    env: { EVENT_OPERATOR_NOTIFIER: 'webhook' }, // no URL/secret
    getConfig: fakeGetConfig(),
    fetchImpl: fakeFetch(),
    log,
  });
  const result = await notifier.notify(EVENT);
  assert.equal(result.delivered, false);
  assert.equal(result.sink, 'webhook');
  assert.match(result.error, /OPERATOR_WEBHOOK_URL/);
  assert.equal(log.warns.length, 1);
});

test('a synchronously-throwing fetch never escapes notify', async () => {
  const notifier = createOperatorNotifier({
    env: WEBHOOK_ENV,
    getConfig: fakeGetConfig(),
    fetchImpl: () => { throw new Error('sync boom'); },
    log: fakeLog(),
  });
  const result = await notifier.notify(EVENT);
  assert.equal(result.delivered, false);
  assert.equal(result.error, 'sync boom');
});

test('email sink without operatorEmail configured returns cleanly', async () => {
  const sendEmail = fakeSendEmail();
  const notifier = createOperatorNotifier({
    env: EMAIL_ENV,
    getConfig: fakeGetConfig({ event: { shortName: 'EX27' }, providers: null }),
    sendEmail,
  });
  const result = await notifier.notify(EVENT);
  assert.deepEqual(result, {
    delivered: false, sink: 'email', error: 'no operatorEmail configured',
  });
  assert.equal(sendEmail.calls.length, 0);
});

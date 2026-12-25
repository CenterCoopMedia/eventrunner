'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { findUnconfirmedOrders, orderEmailCheckHandler, resendOrderNotice, sendCancellationNotice, sendOrderConfirmations, sendPaymentNotice } = require('./commerceEmail.cjs');
const { orderWithoutNames } = require('./orderNames.cjs');
const { createEmailCore } = require('../email/send.cjs');
const { resetTemplateCacheForTest } = require('../email/templates.cjs');
const { createOnTicketWritten } = require('./entitlement.cjs');

const env = { EVENT_TICKETING_PROVIDER: 'stripe', EVENT_PUBLIC_URL: 'https://event.example.org', EVENT_TICKETING_EVENT_ID: 'synthetic-event', EVENT_STRIPE_ACCOUNT_ID: 'acct_synthetic', EVENT_STRIPE_MODE: 'test' };
const config = { event: { name: 'Synthetic conference', historicalDemo: false, sender: { email: 'organizer@example.org', name: 'Synthetic organizer' }, legal: { operatorName: 'Synthetic organizer', supportEmail: 'help@example.org', postalAddressHtml: 'Synthetic test address' } }, tierA: { publicUrl: env.EVENT_PUBLIC_URL } };
const getConfig = async () => config;
const order = { id: 'order-1', provider: 'stripe', eventId: env.EVENT_TICKETING_EVENT_ID, stripeAccountId: env.EVENT_STRIPE_ACCOUNT_ID, livemode: false, inventoryState: 'sold', paymentStatus: 'succeeded', purchaserEmail: 'buyer@example.org', totalAmount: 10000, currency: 'usd', ticketIds: ['ticket-1', 'ticket-2'] };
function fixture(extra = {}) {
  return makeFakeDb({
    'config/event': config.event, 'ticket_orders/order-1': order,
    'tickets/ticket-1': { externalId: 'ticket-1', orderId: 'order-1', status: 'valid', email: 'attendee@example.org', firstName: 'Synthetic' },
    'tickets/ticket-2': { externalId: 'ticket-2', orderId: 'order-1', status: 'valid', email: 'attendee@example.org', firstName: 'Synthetic' },
    ...extra,
  });
}
test.beforeEach(resetTemplateCacheForTest);

test('confirmation replay sends one purchaser confirmation and one distinct attendee invitation through the existing email core', async () => {
  const db = fixture();
  const sent = [];
  const provider = { name: 'test', async send(message) { sent.push(message); return { status: 'sent', providerMessageId: `synthetic-${sent.length}` }; } };
  const sendEmail = createEmailCore({ db, provider, getConfig }).send;
  const run = () => sendOrderConfirmations({ db, getConfig, orderId: 'order-1', env, sendEmail });
  assert.equal((await run()).sent, 2);
  assert.equal((await run()).alreadySent, true);
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /\$100\.00/);
  assert.match(sent[0].text, /View your order and ticket information: https:\/\/event\.example\.org\/tickets\/status\?orderId=order-1/);
  assert.doesNotMatch(sent[1].text, /100\.00|buyer@example/);
  assert.match(sent[1].text, /ticket\/claim\?order=order-1/);
  assert.match(sent[0].text, /each attendee can set up a profile[^]*Set up your attendee profile: https:\/\/event\.example\.org\/profile/);
  assert.ok(sent[1].html.includes('<a href="https://event.example.org/profile">Set up your attendee profile</a>'));
  assert.ok(sent[1].text.indexOf('Set up your attendee profile') > sent[1].text.indexOf('Sign in and claim your ticket'));
  const logs = await db.collection('sent_emails').get();
  assert.equal(logs.size, 2);
  assert.ok(logs.docs.every((snap) => snap.data().bodyStored === false));
});

test('checkout completion links the verified purchaser before offering claim links and keeps the staff alert', async () => {
  const orderId = `ord_${'a'.repeat(40)}`;
  const own = `${orderId}_0_0`;
  const guest = `${orderId}_0_1`;
  const uid = 'uid-buyer';
  const paid = { ...order, id: orderId, source: 'checkout', purchaserUid: uid, ticketIds: [own, guest] };
  const ticket = { provider: 'stripe', orderId, status: 'valid', email: paid.purchaserEmail };
  const db = fixture({
    [`ticket_orders/${orderId}`]: paid,
    [`tickets/${own}`]: { ...ticket, externalId: own },
    [`tickets/${guest}`]: { ...ticket, externalId: guest, email: 'guest@example.org' },
    [`users/${uid}`]: { email: paid.purchaserEmail, registrationStatus: 'pending' },
  });
  const sent = [];
  const sendEmail = createEmailCore({
    db, getConfig, provider: { name: 'test', async send(message) {
      sent.push(message);
      return { status: 'sent', providerMessageId: `synthetic-${sent.length}` };
    } },
  }).send;
  const auth = { async getUserByEmail(email) {
    assert.equal(email, paid.purchaserEmail);
    return { uid, email: paid.purchaserEmail, emailVerified: true };
  } };
  const run = () => sendOrderConfirmations({ db, getConfig, orderId, env, sendEmail, auth });
  await run();
  await run();
  assert.deepEqual(sent.map(({ to, tag }) => [to, tag]), [
    ['buyer@example.org', 'ticket.order_confirmation'],
    ['guest@example.org', 'ticket.attendee_confirmation'],
  ]);
  const claimed = db.read('tickets', own);
  assert.equal(claimed.claimedByUid, uid);
  assert.ok(!db.read('tickets', guest).claimedByUid);
  const alerts = [];
  const onTicketWritten = createOnTicketWritten({ db, notifyOperator: async (alert) => alerts.push(alert) });
  await onTicketWritten({ before: ticket, after: claimed });
  assert.deepEqual(alerts.map(({ kind }) => kind), ['approval-required']);
});

test('a purchaser linked while confirmation is preparing receives only the order receipt', async () => {
  const uid = 'uid-buyer';
  const email = order.purchaserEmail;
  const db = fixture({
    'tickets/ticket-1': { externalId: 'ticket-1', orderId: order.id, status: 'valid', email },
    [`users/${uid}`]: { email, registrationStatus: 'ticketed' },
  });
  const sent = [];
  await sendOrderConfirmations({
    db, getConfig, orderId: order.id, env,
    auth: { async getUserByEmail() {
      await db.collection('tickets').doc('ticket-1').update({ claimedByUid: uid });
      return { uid, email, emailVerified: true };
    } },
    sendEmail: async (message) => { sent.push(message); return { status: 'sent' }; },
  });
  assert.deepEqual(sent.map(({ to, tag }) => [to, tag]), [
    [email, 'ticket.order_confirmation'],
    ['attendee@example.org', 'ticket.attendee_confirmation'],
  ]);
});

test('an unavailable purchaser lookup preserves the receipt and manual claim invitation', async () => {
  const db = fixture({
    'ticket_orders/order-1': { ...order, source: 'checkout', purchaserUid: 'uid-buyer' },
    'tickets/ticket-1': {
      externalId: 'ticket-1', orderId: 'order-1', status: 'valid', email: order.purchaserEmail,
    },
  });
  const sent = [];
  await sendOrderConfirmations({
    db, getConfig, orderId: order.id, env,
    auth: { async getUserByEmail() { throw new Error('Auth unavailable'); } },
    log: { warn() {} },
    sendEmail: async (message) => { sent.push(message); return { status: 'sent' }; },
  });
  assert.deepEqual(sent.map(({ to, tag }) => [to, tag]), [
    ['buyer@example.org', 'ticket.order_confirmation'],
    ['buyer@example.org', 'ticket.attendee_confirmation'],
    ['attendee@example.org', 'ticket.attendee_confirmation'],
  ]);
});

test('both ticket emails say the days of each day ticket, in the language of the reader', async () => {
  const days = [{ id: 'fri', date: '2027-05-14' }, { id: 'sat', date: '2027-05-15' }];
  const dayConfig = { ...config, event: { ...config.event, days } };
  const texts = async ({ language, dayIds }) => {
    const sent = [];
    const db = fixture({
      'ticket_orders/order-1': { ...order, registrationLanguage: language },
      'users/recipient': { email: 'attendee@example.org', registrationLanguage: language },
      'tickets/ticket-1': { externalId: 'ticket-1', orderId: 'order-1', status: 'valid', email: 'attendee@example.org', ticketClass: 'Friday pass', ...(dayIds ? { dayIds } : {}) },
      'tickets/ticket-2': { externalId: 'ticket-2', orderId: 'order-1', status: 'valid', email: 'attendee@example.org', ticketClass: 'Full pass' },
    });
    await sendOrderConfirmations({ db, getConfig: async () => dayConfig, orderId: 'order-1', env, sendEmail: async (message) => { sent.push(message); return { status: 'sent' }; } });
    assert.equal(sent.length, 2);
    return sent.flatMap(({ text, html }) => [text, html]);
  };
  for (const body of await texts({ language: 'en', dayIds: ['fri'] })) assert.match(body, /Friday pass: valid only on Friday, May 14\. Full pass: valid on all event days\./);
  for (const body of await texts({ language: 'es', dayIds: ['fri'] })) assert.match(body, /Friday pass: acceso solo el viernes 14 de mayo\. Full pass: acceso todos los días del evento\./);
  for (const body of await texts({ language: 'en' })) assert.doesNotMatch(body, /valid on|Full pass/);
});

test('ticket confirmations use the purchaser and assigned attendee languages separately', async () => {
  const db = fixture({
    'ticket_orders/order-1': { ...order, registrationLanguage: 'es' },
    'users/recipient': { email: 'attendee@example.org', registrationLanguage: 'en' },
  });
  const sent = [];
  const mountedEnv = { ...env, EVENT_PUBLIC_URL: 'https://event.example.org/events/conference' };
  await sendOrderConfirmations({ db, getConfig, orderId: 'order-1', env: mountedEnv, sendEmail: async (message) => {
    sent.push(message);
    return { status: 'sent' };
  } });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].subject, 'Tu pedido de entradas para Synthetic conference');
  assert.ok(sent[0].html.includes(`href="${mountedEnv.EVENT_PUBLIC_URL}/tickets/status?orderId=order-1&amp;lang=es"`));
  assert.ok(sent[0].text.includes(`${mountedEnv.EVENT_PUBLIC_URL}/tickets/status?orderId=order-1&lang=es`));
  assert.equal(sent[1].subject, 'A ticket is ready for you at Synthetic conference');
  assert.ok(sent[1].html.includes(`href="${mountedEnv.EVENT_PUBLIC_URL}/ticket/claim?order=order-1"`));
  assert.ok(sent[1].text.includes(`${mountedEnv.EVENT_PUBLIC_URL}/ticket/claim?order=order-1`));
  assert.ok(sent[0].html.includes(`href="${mountedEnv.EVENT_PUBLIC_URL}/profile?lang=es"`));
  assert.ok(sent[1].text.includes(`Set up your attendee profile: ${mountedEnv.EVENT_PUBLIC_URL}/profile\n`));
  assert.doesNotMatch(sent[1].text, /lang=es/);
});

test('an explicit resend keeps the purchaser receipt but excludes tickets already claimed by an attendee', async () => {
  const db = fixture();
  const sent = [];
  const provider = { name: 'test', async send(message) { sent.push(message); return { status: 'sent', providerMessageId: `synthetic-${sent.length}` }; } };
  const sendEmail = createEmailCore({ db, provider, getConfig }).send;
  const run = (resendKey = null) => sendOrderConfirmations({ db, getConfig, orderId: 'order-1', env, sendEmail, resendKey });
  assert.equal((await run()).sent, 2);
  for (const id of order.ticketIds) await db.collection('tickets').doc(id).update({ claimedByUid: 'uid-attendee' });
  sent.length = 0;
  assert.equal((await run('organizer-resend')).sent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'buyer@example.org');
  assert.match(sent[0].text, /\$100\.00/);
  assert.doesNotMatch(sent[0].text, /ticket\/claim\?/);
  assert.equal((await run('organizer-resend')).alreadySent, true);
  assert.equal(sent.length, 1);
});

test('the first invitation counts every assigned seat, linked or not, and never exposes payment details', async () => {
  const db = fixture({
    'tickets/ticket-1': { externalId: 'ticket-1', orderId: 'order-1', status: 'valid',
      email: 'attendee@example.org', firstName: 'Synthetic', claimedByUid: 'uid-attendee' },
  });
  const sent = [];
  const result = await sendOrderConfirmations({
    db, getConfig, orderId: 'order-1', env,
    sendEmail: async (message) => { sent.push(message); return { status: 'sent' }; },
  });
  assert.equal(result.sent, 2);
  const attendee = sent.find((message) => message.to === 'attendee@example.org');
  // An automatic link tells the attendee nothing, so a seat already in
  // their account is still announced once (#1775).
  assert.match(attendee.text, /^2 ticket\(s\) for Synthetic conference are assigned to this email address\.$/m);
  assert.doesNotMatch(attendee.text, /100\.00|buyer@example/m);
  assert.match(attendee.text, /ticket\/claim\?order=order-1/);
});

test('confirmation scope uses the same normalized event, account, and mode as the Stripe provider', async () => {
  for (const changes of [
    { EVENT_TICKETING_EVENT_ID: ` ${env.EVENT_TICKETING_EVENT_ID} ` },
    { EVENT_STRIPE_ACCOUNT_ID: ` ${env.EVENT_STRIPE_ACCOUNT_ID} ` },
    { EVENT_STRIPE_MODE: ' test ' },
    { EVENT_TICKETING_EVENT_ID: ` ${env.EVENT_TICKETING_EVENT_ID} `,
      EVENT_STRIPE_ACCOUNT_ID: ` ${env.EVENT_STRIPE_ACCOUNT_ID} `, EVENT_STRIPE_MODE: ' live ' },
  ]) {
    const selectedEnv = { ...env, ...changes };
    const db = fixture({ 'ticket_orders/order-1': { ...order, livemode: selectedEnv.EVENT_STRIPE_MODE.trim() === 'live' } });
    const sent = [];
    const result = await sendOrderConfirmations({
      db, getConfig, orderId: 'order-1', env: selectedEnv,
      sendEmail: async (message) => { sent.push(message); return { status: 'sent' }; },
    });
    assert.equal(result.sent, 2);
    assert.deepEqual(sent.map((message) => message.to), ['buyer@example.org', 'attendee@example.org']);
  }
});

test('unpaid, wrong-scope, refunded-only, and demo orders send no messages', async () => {
  for (const changes of [
    { 'ticket_orders/order-1': { ...order, paymentStatus: 'unpaid' } },
    { 'ticket_orders/order-1': { ...order, livemode: true } },
    { 'ticket_orders/order-1': { ...order, stripeAccountId: 'acct_other' } },
    { 'config/event': { historicalDemo: true } },
    { 'tickets/ticket-1': { orderId: 'order-1', status: 'refunded' }, 'tickets/ticket-2': { orderId: 'order-1', status: 'cancelled' } },
  ]) {
    let sends = 0;
    const result = await sendOrderConfirmations({ db: fixture(changes), getConfig, orderId: 'order-1', env, sendEmail: async () => { sends += 1; } });
    assert.equal(sends, 0);
    assert.equal(result.sent, 0);
  }
});

test('a retry keeps recorded failures visible without resending the same request', async () => {
  const db = fixture();
  let sends = 0;
  const provider = { name: 'test', async send() { sends += 1; return { status: 'failed', providerMessageId: null, error: 'synthetic failure' }; } };
  const sendEmail = createEmailCore({ db, provider, getConfig }).send;
  const first = await sendOrderConfirmations({ db, getConfig, orderId: 'order-1', env, sendEmail });
  assert.equal(first.failed, 2);
  assert.equal((await db.collection('admin_logs').get()).docs[0].data().action, 'ticketing.confirmation-needs-attention');
  const retry = await sendOrderConfirmations({ db, getConfig, orderId: 'order-1', env, sendEmail });
  assert.deepEqual(retry, { sent: 0, failed: 2, pending: 0, alreadySent: false });
  assert.equal(sends, 2);
  await sendOrderConfirmations({ db, getConfig, orderId: 'order-1', env, sendEmail, resendKey: 'explicit-request' });
  assert.equal(sends, 4);
  const replay = await sendOrderConfirmations({ db, getConfig, orderId: 'order-1', env, sendEmail, resendKey: 'explicit-request' });
  assert.deepEqual(replay, { sent: 0, failed: 2, pending: 0, alreadySent: false });
  assert.equal(sends, 4);
});

test('a second request on one resend round reports messages the first is still sending as pending, not sent', async () => {
  const db = fixture();
  const releases = [];
  const provider = { name: 'test', async send() {
    await new Promise((resolve) => { releases.push(resolve); });
    return { status: 'sent', providerMessageId: `m-${releases.length}` };
  } };
  const sendEmail = createEmailCore({ db, provider, getConfig }).send;
  const run = () => sendOrderConfirmations({ db, getConfig, orderId: 'order-1', env, sendEmail, resendKey: 'resend-1' });
  const first = run();
  while (releases.length < 1) await new Promise((resolve) => setImmediate(resolve));
  // The first holds the purchaser's claim and waits on the provider.
  const second = run();
  while (releases.length < 2) await new Promise((resolve) => setImmediate(resolve));
  releases[1]();
  const answer = await second;
  assert.equal(answer.pending, 1);
  assert.equal(answer.sent, 1);
  releases[0]();
  const done = await first;
  assert.equal(done.pending, 0);
});

test('a partial run can finish later recipients and still report the first failed delivery', async () => {
  const db = fixture();
  const attempted = [];
  const provider = {
    name: 'test',
    async send(message) {
      attempted.push(message.to);
      if (message.to === order.purchaserEmail) throw new Error('synthetic provider timeout');
      return { status: 'sent', providerMessageId: 'synthetic-attendee' };
    },
  };
  const send = createEmailCore({ db, provider, getConfig }).send;
  const run = (sendEmail = send) => sendOrderConfirmations({
    db, getConfig, orderId: 'order-1', env, sendEmail, resendKey: 'explicit-request',
  });
  await assert.rejects(run((message, options) => {
    if (message.to !== order.purchaserEmail) throw new Error('synthetic read failure before claiming attendee mail');
    return send(message, options);
  }), /synthetic read failure/);
  assert.equal((await db.collection('admin_logs').get()).size, 0);

  assert.deepEqual(await run(), { sent: 1, failed: 1, pending: 0, alreadySent: false });
  assert.deepEqual(await run(), { sent: 0, failed: 1, pending: 0, alreadySent: false });
  assert.deepEqual(attempted, ['buyer@example.org', 'attendee@example.org']);
  const audit = (await db.collection('admin_logs').get()).docs[0].data();
  assert.equal(audit.action, 'ticketing.confirmation-needs-attention');
  assert.deepEqual(audit.details, { sent: 1, failed: 1, explicitResend: true });
  const claims = (await db.collection('email_claims').get()).docs.map((snap) => snap.data());
  assert.deepEqual(claims.find((claim) => claim.failure).failure, { uncertain: true });
});

test('an explicit resend retry keeps a failure recorded in the order audit alone', async () => {
  const db = fixture();
  let sends = 0;
  const provider = {
    name: 'test',
    async send() { sends += 1; return { status: 'failed' }; },
  };
  const send = createEmailCore({ db, provider, getConfig }).send;
  const run = (sendEmail) => sendOrderConfirmations({
    db, getConfig, orderId: 'order-1', env, sendEmail, resendKey: 'explicit-request',
  });
  // Existing claims can have an order-level audit without recipient outcomes.
  const original = await run((message) => send(message));
  assert.equal(original.failed, 2);
  // Those claims hold no outcome, so they are not known to be delivered.
  assert.deepEqual(await run(send), { sent: 0, failed: 2, pending: 2, alreadySent: false });
  assert.equal(sends, 2);
});

const NOW = Date.parse('2026-12-01T12:00:00Z');
const MIN = 60 * 1000;
const stripeEnv = { ...env, EVENT_TICKETING_PROVIDER: 'stripe' };

test('the order email check lists paid orders older than 10 minutes whose purchaser confirmation was not accepted', async () => {
  const paid = (minutesAgo, extra = {}) => ({ ...order, paidAt: new Date(NOW - minutesAgo * MIN), ...extra });
  const claim = (orderId, extra = {}) => ({ onceKey: `ticket-confirmation:${orderId}:ticket.order_confirmation:abc:initial`, ...extra });
  const db = makeFakeDb({
    'config/event': config.event,
    'email_checks/order_confirmations': { since: new Date(NOW - 2 * 24 * 60 * MIN) },
    'ticket_orders/sent': paid(30),
    'email_claims/c1': claim('sent', { acceptedAt: new Date(NOW), providerMessageId: 'pm-1' }),
    'ticket_orders/resent': paid(30),
    'email_claims/c2': claim('resent', { failure: { uncertain: true } }),
    'email_claims/c3': { onceKey: 'ticket-confirmation:resent:ticket.order_confirmation:abc:staff-1', acceptedAt: new Date(NOW) },
    'ticket_orders/stuck': paid(30),
    'email_claims/c4': claim('stuck'),
    'email_claims/c5': { onceKey: 'ticket-confirmation:stuck:ticket.attendee_confirmation:def:initial', acceptedAt: new Date(NOW) },
    'ticket_orders/never': paid(30),
    'ticket_orders/recent': paid(5),
    'ticket_orders/old': paid(3 * 24 * 60),
    'ticket_orders/refunding': paid(30, { paymentStatus: 'refunded' }),
    'ticket_orders/other-account': paid(30, { stripeAccountId: 'acct_other' }),
  });
  assert.deepEqual(await findUnconfirmedOrders({ db, env: stripeEnv, now: () => NOW }), {
    misses: [{ orderId: 'stuck', state: 'claimed, not accepted' }, { orderId: 'never', state: 'never attempted' }],
  });
  assert.deepEqual(await findUnconfirmedOrders({ db, env: { ...stripeEnv, EVENT_TICKETING_PROVIDER: 'eventbrite' }, now: () => NOW }), { misses: [] });
});

test('the order email check starts at its first run and never counts older orders', async () => {
  const db = makeFakeDb({
    'config/event': config.event,
    'ticket_orders/before': { ...order, paidAt: new Date(NOW - 60 * MIN) },
  });
  assert.deepEqual(await findUnconfirmedOrders({ db, env: stripeEnv, now: () => NOW }), { misses: [] });
  await db.collection('ticket_orders').doc('after').set({ ...order, paidAt: new Date(NOW + 5 * MIN) });
  assert.deepEqual(await findUnconfirmedOrders({ db, env: stripeEnv, now: () => NOW + 30 * MIN }), {
    misses: [{ orderId: 'after', state: 'never attempted' }],
  });
});

test('the order scan resumes from its watermark after an outage and holds it at the oldest unconfirmed order', async () => {
  const DAY = 24 * 60 * MIN;
  const paid = (ago) => ({ ...order, paidAt: new Date(NOW - ago) });
  const claim = (orderId, extra = {}) => ({ onceKey: `ticket-confirmation:${orderId}:ticket.order_confirmation:abc:initial`, ...extra });
  const db = makeFakeDb({
    'config/event': config.event,
    'email_checks/order_confirmations': { since: new Date(NOW - 30 * DAY), checkedThrough: new Date(NOW - 6 * DAY) },
    'ticket_orders/long-ago': paid(10 * DAY),
    'ticket_orders/during-outage': paid(5 * DAY),
    'ticket_orders/ok': paid(4 * DAY),
    'email_claims/ok': claim('ok', { acceptedAt: new Date(NOW - 4 * DAY) }),
    'ticket_orders/audit-only': paid(3 * DAY),
    'email_claims/audit-only': claim('audit-only'),
    'sent_emails/r1': { onceKey: claim('audit-only').onceKey, status: 'sent', providerMessageId: 'pm-9' },
  });
  const run = (at = NOW) => findUnconfirmedOrders({ db, env: stripeEnv, now: () => at });
  assert.deepEqual(await run(), { misses: [{ orderId: 'during-outage', state: 'never attempted' }] }, 'the outage is caught up; audit rows count as acceptance');
  assert.equal(db.read('email_checks', 'order_confirmations').checkedThrough.getTime(), NOW - 5 * DAY);
  await db.collection('email_claims').doc('late').set(claim('during-outage', { acceptedAt: new Date(NOW) }));
  assert.deepEqual(await run(NOW + MIN), { misses: [] });
  assert.equal(db.read('email_checks', 'order_confirmations').checkedThrough.getTime(), NOW + MIN - 10 * MIN);
});

test('the first scan starts the check, and orders paid before it are not counted', async () => {
  const db = makeFakeDb({
    'config/event': config.event,
    'ticket_orders/before-check': { ...order, paidAt: new Date(NOW - 20 * MIN) },
  });
  assert.deepEqual(await findUnconfirmedOrders({ db, env: stripeEnv, now: () => NOW }), { misses: [] });
  assert.equal(db.read('email_checks', 'order_confirmations').since.getTime(), NOW);
  await db.collection('ticket_orders').doc('after-check').set({ ...order, paidAt: new Date(NOW + MIN) });
  assert.deepEqual(await findUnconfirmedOrders({ db, env: stripeEnv, now: () => NOW + 20 * MIN }), {
    misses: [{ orderId: 'after-check', state: 'never attempted' }],
  });
});

test('a sent confirmation stores its provider message ID on its claim', async () => {
  const db = fixture();
  let n = 0;
  const provider = { name: 'test', async send() { n += 1; return { status: 'sent', providerMessageId: `pm-${n}` }; } };
  await sendOrderConfirmations({ db, getConfig, orderId: 'order-1', env, sendEmail: createEmailCore({ db, provider, getConfig }).send });
  const claims = (await db.collection('email_claims').get()).docs.map((snap) => snap.data());
  assert.deepEqual(claims.map((c) => c.providerMessageId).sort(), ['pm-1', 'pm-2']);
  assert.ok(claims.every((c) => c.acceptedAt instanceof Date));

  // A provider that accepts without an ID still marks the claim accepted.
  const quiet = fixture();
  const noId = { name: 'test', async send() { return { status: 'sent' }; } };
  await sendOrderConfirmations({ db: quiet, getConfig, orderId: 'order-1', env, sendEmail: createEmailCore({ db: quiet, provider: noId, getConfig }).send });
  const quietClaims = (await quiet.collection('email_claims').get()).docs.map((snap) => snap.data());
  assert.ok(quietClaims.length === 2 && quietClaims.every((c) => c.acceptedAt instanceof Date && c.providerMessageId === undefined));
});

test('the order email check answers only the email-reconcile workflow token', async () => {
  const crypto = require('node:crypto');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] };
  const repo = 'CenterCoopMedia/eventrunner';
  const claims = {
    iss: 'https://token.actions.githubusercontent.com', aud: 'eventrunner-order-email-check', repository: repo,
    event_name: 'schedule', ref: 'refs/heads/main', workflow_ref: `${repo}/.github/workflows/email-reconcile.yml@refs/heads/main`,
    nbf: NOW / 1000 - 10, exp: NOW / 1000 + 300,
  };
  const sign = (c) => {
    const part = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const body = `${part({ alg: 'RS256', kid: 'k1' })}.${part(c)}`;
    return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
  };
  const db = makeFakeDb({
    'config/event': config.event, 'email_checks/order_confirmations': { since: new Date(NOW - 60 * MIN) },
    'ticket_orders/never': { ...order, paidAt: new Date(NOW - 30 * MIN) },
  });
  const call = async (token, { method = 'POST', repository = repo } = {}) => {
    const res = { statusCode: 0, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await orderEmailCheckHandler({
      db: () => db, env: { ...stripeEnv, EVENT_GITHUB_REPOSITORY: repository }, now: () => NOW, log: { warn() {}, error() {} },
      fetch: async () => ({ ok: true, json: async () => jwks }),
    })({ method, headers: { authorization: `Bearer ${token}` } }, res);
    return res;
  };
  assert.equal((await call(sign(claims), { method: 'OPTIONS' })).statusCode, 405);
  assert.equal((await call(sign({ ...claims, aud: 'eventrunner-email-reconcile' }))).statusCode, 401);
  assert.equal((await call(sign({ ...claims, workflow_ref: `${repo}/.github/workflows/deploy.yml@refs/heads/main` }))).statusCode, 401);
  assert.equal((await call(sign(claims), { repository: '' })).statusCode, 503);
  const res = await call(sign(claims));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { misses: [{ orderId: 'never', state: 'never attempted' }] });
});

test('a settling bank payment sends one processing notice, then one failure notice, whatever the triggers repeat', async () => {
  const settling = { ...order, status: 'pending', paymentStatus: 'pending', checkoutStatus: 'complete', inventoryState: 'held', stripeSessionId: 'cs_test_bank' };
  const db = fixture({ 'ticket_orders/order-1': settling });
  const sent = [];
  const provider = { name: 'test', async send(message) { sent.push(message); return { status: 'sent', providerMessageId: `synthetic-${sent.length}` }; } };
  const sendEmail = createEmailCore({ db, provider, getConfig }).send;
  const run = () => sendPaymentNotice({ db, getConfig, orderId: 'order-1', env, sendEmail });
  assert.deepEqual(await run(), { sent: true, notice: 'processing', failed: false, unknown: false });
  await run();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'buyer@example.org');
  assert.match(sent[0].subject, /bank payment for Synthetic conference is processing/);
  assert.match(sent[0].text, /\$100\.00/);
  assert.match(sent[0].text, /View your order: https:\/\/event\.example\.org\/tickets\/status\?orderId=order-1/);
  // No ticket confirmation while the payment settles.
  assert.equal((await sendOrderConfirmations({ db, getConfig, orderId: 'order-1', env, sendEmail })).skipped, 'not-confirmed');

  await db.collection('ticket_orders').doc('order-1').set({ status: 'failed', paymentStatus: 'failed', inventoryState: 'released' }, { merge: true });
  assert.deepEqual(await run(), { sent: true, notice: 'failed', failed: false, unknown: false });
  await run();
  assert.equal(sent.length, 2);
  assert.match(sent[1].subject, /did not go through/);
  assert.match(sent[1].text, /Choose tickets: https:\/\/event\.example\.org\/tickets\n/);
});

test('a payment notice is sent only for its current state', async () => {
  const sent = [];
  const provider = { name: 'test', async send(message) { sent.push(message); return { status: 'sent' }; } };
  for (const state of [
    { status: 'paid', paymentStatus: 'succeeded', checkoutStatus: 'complete' },
    // A card payment processing inside an open Session is not a bank debit.
    { status: 'pending', paymentStatus: 'pending', checkoutStatus: 'open' },
    { status: 'expired', paymentStatus: 'expired', checkoutStatus: 'expired' },
  ]) {
    const db = fixture({ 'ticket_orders/order-1': { ...order, ...state, stripeSessionId: 'cs_test_bank' } });
    const sendEmail = createEmailCore({ db, provider, getConfig }).send;
    assert.equal((await sendPaymentNotice({ db, getConfig, orderId: 'order-1', env, sendEmail })).skipped, 'no-notice', state.status);
  }
  assert.equal(sent.length, 0);
});

test('an admitting ticket that ends gets one cancellation email in the holder language, and a repeat sends nothing', async () => {
  const bilingual = { ...config, event: { ...config.event, contentLanguages: { default: 'en', available: ['en', 'es'] } } };
  const db = fixture({
    'tickets/ticket-1': { externalId: 'ticket-1', orderId: 'order-1', status: 'cancelled', email: 'attendee@example.org', firstName: 'Luz', claimedByUid: 'uid-luz' },
    'tickets/ticket-2': { externalId: 'ticket-2', orderId: 'order-1', status: 'refunded', email: 'buyer@example.org', firstName: 'Ada' },
    'users/uid-luz': { email: 'attendee@example.org', registrationLanguage: 'es' },
  });
  const sent = [];
  const provider = { name: 'test', async send(message) { sent.push(message); return { status: 'sent', providerMessageId: `synthetic-${sent.length}` }; } };
  const sendEmail = createEmailCore({ db, provider, getConfig: async () => bilingual }).send;
  const run = (ticketId) => sendCancellationNotice({ db, getConfig: async () => bilingual, ticketId, before: { status: 'valid' }, env, sendEmail });
  assert.equal((await run('ticket-1')).sent, true);
  assert.equal((await run('ticket-1')).sent, false);
  assert.equal((await run('ticket-2')).sent, true);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].to, 'attendee@example.org');
  assert.equal(sent[0].subject, 'Se canceló tu entrada para Synthetic conference');
  assert.match(sent[0].text, /Consulta tus entradas: https:\/\/event\.example\.org\/tickets\/mine\?lang=es/);
  assert.doesNotMatch(sent[0].text, /reembolsó/);
  assert.equal(sent[1].subject, 'Your ticket for Synthetic conference was canceled');
  assert.match(sent[1].text, /The payment for this ticket was refunded/);
  const audit = (await db.collection('admin_logs').get()).docs.map((snap) => snap.data());
  assert.deepEqual(audit.map((row) => row.action).sort(), ['ticketing.cancellation-notice-sent', 'ticketing.cancellation-notice-sent']);
});

test('no cancellation email without the move from admitting to ended, or for another provider', async () => {
  const db = fixture({
    'tickets/ticket-1': { externalId: 'ticket-1', orderId: 'order-1', status: 'refunded', email: 'attendee@example.org' },
    'tickets/ticket-2': { externalId: 'ticket-2', orderId: 'order-1', status: 'valid', email: 'attendee@example.org' },
    'ticket_orders/order-2': { ...order, id: 'order-2', provider: 'eventbrite' },
    'tickets/ticket-3': { externalId: 'ticket-3', orderId: 'order-2', status: 'cancelled', email: 'attendee@example.org' },
  });
  // An imported ticket whose own order number is also the id of an order here.
  await db.collection('tickets').doc('ticket-4').set({ externalId: 'ticket-4', provider: 'manual', orderId: 'order-1', status: 'cancelled', email: 'attendee@example.org' });
  const sent = [];
  const sendEmail = async (message) => { sent.push(message); return { status: 'sent' }; };
  const run = (ticketId, before) => sendCancellationNotice({ db, getConfig, ticketId, before, env, sendEmail });
  assert.equal((await run('ticket-1', { status: 'cancelled' })).skipped, 'no-change');
  assert.equal((await run('ticket-1', null)).skipped, 'no-change');
  assert.equal((await run('ticket-2', { status: 'valid' })).skipped, 'no-change');
  assert.equal((await run('ticket-3', { status: 'valid' })).skipped, 'not-ours');
  assert.equal((await run('ticket-4', { status: 'valid' })).skipped, 'not-ours');
  const manualSite = await sendCancellationNotice({ db, getConfig, ticketId: 'ticket-1', before: { status: 'valid' }, env: { ...env, EVENT_TICKETING_PROVIDER: 'manual' }, sendEmail });
  assert.equal(manualSite.skipped, 'not-ours');
  assert.equal(sent.length, 0);
});

test('a failed cancellation email leaves an attention row in the order audit list', async () => {
  const db = fixture({ 'tickets/ticket-1': { externalId: 'ticket-1', orderId: 'order-1', status: 'cancelled', email: 'attendee@example.org' } });
  const provider = { name: 'test', async send() { return { status: 'failed', error: 'synthetic outage', retryable: false }; } };
  const sendEmail = createEmailCore({ db, provider, getConfig }).send;
  const result = await sendCancellationNotice({ db, getConfig, ticketId: 'ticket-1', before: { status: 'pending_info' }, env, sendEmail });
  assert.equal(result.failed, true);
  const [row] = (await db.collection('admin_logs').get()).docs.map((snap) => snap.data());
  assert.equal(row.action, 'ticketing.cancellation-notice-needs-attention');
  assert.equal(row.orderId, 'order-1');
  assert.deepEqual(row.ticketIds, ['ticket-1']);
});

test('an unclaimed holder gets the language of the one account with that address', async () => {
  const bilingual = { ...config, event: { ...config.event, contentLanguages: { default: 'en', available: ['en', 'es'] } } };
  const db = fixture({
    'tickets/ticket-1': { externalId: 'ticket-1', orderId: 'order-1', status: 'refunded', email: 'Holder@Example.org', firstName: 'Luz' },
    'users/uid-luz': { email: 'holder@example.org', registrationLanguage: 'es' },
  });
  const sent = [];
  const sendEmail = async (message) => { sent.push(message); return { status: 'sent' }; };
  await sendCancellationNotice({ db, getConfig: async () => bilingual, ticketId: 'ticket-1', before: { status: 'valid' }, env, sendEmail });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].subject, 'Se canceló tu entrada para Synthetic conference');
});

test('a replay after a lost audit write restores the sent row without a second email', async () => {
  const db = fixture({ 'tickets/ticket-1': { externalId: 'ticket-1', orderId: 'order-1', status: 'cancelled', email: 'attendee@example.org' } });
  const sent = [];
  const provider = { name: 'test', async send(message) { sent.push(message); return { status: 'sent', providerMessageId: 'synthetic-1' }; } };
  const sendEmail = createEmailCore({ db, provider, getConfig }).send;
  const run = () => sendCancellationNotice({ db, getConfig, ticketId: 'ticket-1', before: { status: 'valid' }, env, sendEmail });
  await run();
  const rows = async () => (await db.collection('admin_logs').get()).docs;
  for (const snap of await rows()) await snap.ref.delete();
  assert.equal((await rows()).length, 0);
  await run();
  assert.equal(sent.length, 1);
  const restored = (await rows()).map((snap) => snap.data().action);
  assert.deepEqual(restored, ['ticketing.cancellation-notice-sent']);
});

test('a replay of a send the provider has not accepted yet leaves the audit row alone', async () => {
  const db = fixture({ 'tickets/ticket-1': { externalId: 'ticket-1', orderId: 'order-1', status: 'cancelled', email: 'attendee@example.org' } });
  const attention = { action: 'ticketing.cancellation-notice-needs-attention', details: { failed: 1 } };
  const sendEmail = async () => ({ status: 'sent', skipped: true, accepted: false });
  const { createHash } = require('node:crypto');
  const id = createHash('sha256').update('ticket-cancelled:ticket-1').digest('hex');
  await db.collection('admin_logs').doc(id).set(attention);
  const result = await sendCancellationNotice({ db, getConfig, ticketId: 'ticket-1', before: { status: 'valid' }, env, sendEmail });
  assert.deepEqual(result, { sent: false, failed: false, unknown: false });
  assert.deepEqual((await db.collection('admin_logs').doc(id).get()).data(), attention);
});

/** A bank payment that failed, whose email the provider refuses while `answer` says so. */
function noticeSite(extra) {
  const db = fixture(extra);
  const site = { db, sent: [], answer: { status: 'failed', error: 'refused', providerStatus: 422 } };
  const provider = { name: 'test', async send(message) {
    site.sent.push(message);
    if (site.answer instanceof Error) throw site.answer;
    return site.answer;
  } };
  site.sendEmail = createEmailCore({ db, provider, getConfig, log: { error() {}, warn() {} } }).send;
  site.rows = async () => (await db.collection('admin_logs').get()).docs.map((snap) => ({ id: snap.id, ...snap.data() }));
  site.resend = async (round, confirmed = false, afterRead = async () => {}) => {
    const [row] = await site.rows();
    const read = async (name, id) => ({ id, ...(await db.collection(name).doc(id).get()).data() });
    const seen = { order: await read('ticket_orders', 'order-1'), tickets: [await read('tickets', 'ticket-1')] };
    await afterRead();
    return resendOrderNotice({
      db, getConfig, env, sendEmail: site.sendEmail, ...seen,
      noticeId: row.id, seenRound: round, confirmed, actorUid: 'staff',
    });
  };
  return site;
}
const BANK_FAILED = { ...order, status: 'failed', paymentStatus: 'failed', checkoutStatus: 'complete', inventoryState: 'released', stripeSessionId: 'cs_test_bank' };

test('a refused bank payment email is on the order, and staff send it again once', async () => {
  const site = noticeSite({ 'ticket_orders/order-1': BANK_FAILED });
  const trigger = () => sendPaymentNotice({ db: site.db, getConfig, orderId: 'order-1', env, sendEmail: site.sendEmail });
  assert.equal((await trigger()).failed, true);
  const [row] = await site.rows();
  assert.equal(row.action, 'ticketing.payment-notice-needs-attention');
  assert.deepEqual([row.orderId, row.details], ['order-1', { failed: 1, round: 0, unknown: false }]);

  assert.equal(await site.resend(0), 'refused');
  site.answer = { status: 'sent', providerMessageId: 'm' };
  assert.deepEqual((await Promise.all([site.resend(1), site.resend(1)])).sort(), ['nothing', 'sent']);
  assert.equal(site.sent.length, 3);
  // The trigger runs again on every write of the order: it neither sends nor
  // brings back the result of its own first try.
  await trigger();
  assert.equal(site.sent.length, 3);
  const after = await site.rows();
  assert.deepEqual(after.map(({ action, actorUid }) => [action, actorUid]), [['ticketing.payment-notice-sent', 'staff']]);
  assert.equal(await site.resend(2), 'nothing');
});

test('a refused email cannot be sent again once the names on the order were deleted', async () => {
  const site = noticeSite({ 'ticket_orders/order-1': BANK_FAILED });
  await sendPaymentNotice({ db: site.db, getConfig, orderId: 'order-1', env, sendEmail: site.sendEmail });
  await site.db.collection('ticket_orders').doc('order-1').set(orderWithoutNames(BANK_FAILED, new Date()));
  const before = await site.rows();
  assert.equal(await site.resend(0), 'nothing');
  assert.equal(site.sent.length, 1);
  assert.deepEqual(await site.rows(), before);
});

test('after registration closes, a refused bank payment does not send the buyer back to order again', async () => {
  const event = { ...config.event, timezone: 'UTC', registration: { closesAt: '2026-10-12T00:00' }, contentLanguages: { default: 'en', available: ['en', 'es'] } };
  for (const [language, closed, order, again, query] of [
    ['en', 'Registration has closed, so you cannot place a new order. To ask about a ticket, write to help@example.org.', 'View your order', /place a new order and pay|Choose tickets/, ''],
    ['es', 'La inscripción cerró, así que no puedes hacer un pedido nuevo. Para preguntar por una entrada, escribe a help@example.org.', 'Consulta tu pedido', /haz un pedido nuevo|Elige tus entradas/, '&lang=es'],
  ]) {
    const site = noticeSite({ 'ticket_orders/order-1': { ...BANK_FAILED, registrationLanguage: language } });
    await sendPaymentNotice({ db: site.db, getConfig: async () => ({ ...config, event }), orderId: 'order-1', env, sendEmail: site.sendEmail, now: () => new Date('2026-10-12T00:00:00Z') });
    const [{ html, text }] = site.sent;
    assert.match(text, new RegExp(`${order}: https://event\\.example\\.org/tickets/status\\?orderId=order-1${query}\\n`));
    for (const body of [html, text]) {
      assert.ok(body.includes(closed), body);
      assert.doesNotMatch(body, again);
    }
  }
});

test('a bank payment email that no longer says what is true is not sent again', async () => {
  const site = noticeSite({ 'ticket_orders/order-1': BANK_FAILED });
  await sendPaymentNotice({ db: site.db, getConfig, orderId: 'order-1', env, sendEmail: site.sendEmail });
  await site.db.collection('ticket_orders').doc('order-1').update({ status: 'paid', paymentStatus: 'succeeded', inventoryState: 'sold' });
  assert.equal(await site.resend(0), 'nothing');
  assert.equal(site.sent.length, 1);
});

test('a payment that fails during a send again gets one failure email, from its own trigger', async () => {
  const site = noticeSite({ 'ticket_orders/order-1': { ...BANK_FAILED, status: 'pending', paymentStatus: 'pending', inventoryState: 'held' } });
  const trigger = () => sendPaymentNotice({ db: site.db, getConfig, orderId: 'order-1', env, sendEmail: site.sendEmail });
  assert.equal((await trigger()).notice, 'processing');
  site.answer = { status: 'sent', providerMessageId: 'm' };
  // The bank refuses the payment after staff pressed and before the email is written.
  const [row] = await site.rows();
  const order1 = site.db.collection('ticket_orders').doc('order-1');
  const seen = { id: 'order-1', ...(await order1.get()).data() };
  await order1.update({ status: 'failed', paymentStatus: 'failed', inventoryState: 'released' });
  const outcome = await resendOrderNotice({
    db: site.db, getConfig, env, sendEmail: site.sendEmail, order: seen, tickets: [], noticeId: row.id, seenRound: 0, confirmed: false, actorUid: 'staff',
  });
  assert.equal(outcome, 'nothing');
  assert.equal((await trigger()).sent, true);
  assert.deepEqual(site.sent.map(({ tag }) => tag), ['ticket.payment_processing', 'ticket.payment_failed']);
});

test('an address that changes during a send again gets no email until staff have seen it', async () => {
  const cancelled = noticeSite({ 'tickets/ticket-1': { externalId: 'ticket-1', orderId: 'order-1', status: 'cancelled', email: 'old@example.org' } });
  await sendCancellationNotice({ db: cancelled.db, getConfig, ticketId: 'ticket-1', before: { status: 'valid' }, env, sendEmail: cancelled.sendEmail });
  const unpaid = noticeSite({ 'ticket_orders/order-1': { ...BANK_FAILED, purchaserEmail: 'old@example.org' } });
  await sendPaymentNotice({ db: unpaid.db, getConfig, orderId: 'order-1', env, sendEmail: unpaid.sendEmail });
  for (const [site, path, field] of [[cancelled, 'tickets/ticket-1', 'email'], [unpaid, 'ticket_orders/order-1', 'purchaserEmail']]) {
    const [name, id] = path.split('/');
    site.answer = { status: 'sent', providerMessageId: 'm' };
    // Another person corrects the address after staff pressed.
    const change = () => site.db.collection(name).doc(id).update({ [field]: 'new@example.org' });
    assert.equal(await site.resend(0, false, change), 'nothing');
    assert.equal(site.sent.length, 1);
    const [row] = await site.rows();
    assert.deepEqual(row.details, { failed: 1, round: 1, unknown: false }, 'it does not say that the email may have arrived');
    assert.equal(await site.resend(1), 'sent');
    assert.equal(site.sent[1].to, 'new@example.org');
  }
});

test('a cancellation email that may have arrived is sent again only when staff confirm', async () => {
  const site = noticeSite({ 'tickets/ticket-1': { externalId: 'ticket-1', orderId: 'order-1', status: 'cancelled', email: 'attendee@example.org' } });
  site.answer = new Error('timeout');
  await sendCancellationNotice({ db: site.db, getConfig, ticketId: 'ticket-1', before: { status: 'valid' }, env, sendEmail: site.sendEmail });
  assert.equal(await site.resend(0), 'confirm');
  assert.equal(site.sent.length, 1);
  assert.equal(await site.resend(0, true), 'unknown');
  site.answer = { status: 'sent', providerMessageId: 'm' };
  assert.equal(await site.resend(1, true), 'sent');
  assert.equal(site.sent.length, 3);
  assert.deepEqual((await site.rows()).map(({ action }) => action), ['ticketing.cancellation-notice-sent']);
});

test('a refusal does not take back that an earlier email may have arrived', async () => {
  for (const [extra, send] of [
    [{ 'tickets/ticket-1': { externalId: 'ticket-1', orderId: 'order-1', status: 'cancelled', email: 'attendee@example.org' } },
      (site) => sendCancellationNotice({ db: site.db, getConfig, ticketId: 'ticket-1', before: { status: 'valid' }, env, sendEmail: site.sendEmail })],
    [{ 'ticket_orders/order-1': BANK_FAILED }, (site) => sendPaymentNotice({ db: site.db, getConfig, orderId: 'order-1', env, sendEmail: site.sendEmail })],
  ]) {
    const site = noticeSite(extra);
    const refused = site.answer;
    site.answer = new Error('timeout');
    await send(site);
    site.answer = refused;
    assert.equal(await site.resend(0, true), 'refused');
    assert.deepEqual((await site.rows())[0].details, { failed: 1, round: 1, unknown: true });
    assert.equal(await site.resend(1), 'confirm');
    site.answer = { status: 'sent', providerMessageId: 'm' };
    assert.equal(await site.resend(1, true), 'sent');
    assert.equal((await site.rows())[0].details.unknown, false);
  }
});

test('a send that stops half way keeps the row, with the warning that the email may have arrived', async () => {
  const site = noticeSite({ 'ticket_orders/order-1': BANK_FAILED });
  await sendPaymentNotice({ db: site.db, getConfig, orderId: 'order-1', env, sendEmail: site.sendEmail });
  const working = site.sendEmail;
  site.sendEmail = async () => { throw new Error('the server stopped'); };
  await assert.rejects(site.resend(0), /the server stopped/);
  const [row] = await site.rows();
  assert.deepEqual([row.action, row.details], ['ticketing.payment-notice-needs-attention', { failed: 1, round: 1, unknown: true }]);
  site.sendEmail = working;
  site.answer = { status: 'sent', providerMessageId: 'm' };
  assert.equal(await site.resend(0, true), 'nothing', 'the old view does not send');
  assert.equal(await site.resend(1), 'confirm');
  assert.equal(await site.resend(1, true), 'sent');
});

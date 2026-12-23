// Admin actions that delete, change money records or cancel admission,
// pressed twice, by two people at once and again afterwards (#1790), against
// real Firestore transactions. Authentication and the file store are the only
// fakes; no provider, email or live project.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const require = createRequire(import.meta.url);
const { createInvoiceAdminHandler } = require('../functions/src/admin/invoices.cjs');
const { createAnnouncementMessagesHandler } = require('../functions/src/announcements/messages.cjs');
const {
  createPreviewAnnouncementEmailHandler, createSendAnnouncementEmailHandler,
} = require('../functions/src/announcements/sends.cjs');
const { createEmailCore } = require('../functions/src/email/send.cjs');
const { createDeleteEventEmailPersonHandler } = require('../functions/src/events/subscribers.cjs');
const { createSpeakerPhotoDeleteHandler } = require('../functions/src/media/upload.cjs');
const { createSpeakerMailTemplatesHandler } = require('../functions/src/speakers/mailTemplates.cjs');
const { createCreateSpeakerHandler } = require('../functions/src/speakers/profile.cjs');
const { defaultSpeakerWordingFields } = require('../functions/src/email/templates/speakerWordingFields.cjs');
const { createTicketingCommerceAdminHandler } = require('../functions/src/ticketing/commerceAdmin.cjs');

const PROJECT = 'demo-repeat-actions';
const NOW = new Date('2026-10-20T12:00:00Z');
const INVOICE = 'inv_0123456789abcdef0123';
const QUIET = { error() {}, warn() {}, info() {} };
const provider = { name: 'stripe', externalEventId: 'synthetic-event', stripeAccountId: 'acct_synthetic', livemode: false };
const auth = { async verifyIdToken(token) { return { uid: token, email: `${token}@example.test`, email_verified: true }; } };

let testEnv;
let app;
let db;
let deps;

async function press(handler, body, token = 'operator') {
  const res = {
    statusCode: 0, body: null,
    set() { return res; }, status(code) { res.statusCode = code; return res; }, json(value) { res.body = value; return res; },
  };
  await handler({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body }, res);
  return res;
}
const read = async (path) => (await db.doc(path).get()).data();
const logs = async (action) => (await db.collection('admin_logs').where('action', '==', action).get()).size;

/**
 * Two people press at the same time and the first presses again. One press
 * answers 200; the others answer `refused` with a plain sentence.
 */
async function expectOneRuns(run, refused) {
  const both = await Promise.all([run('operator'), run('second')]);
  const again = await run('operator');
  const answers = [...both, again];
  expect(both.map((res) => res.statusCode).sort(), JSON.stringify(answers.map((res) => res.body))).toEqual([200, refused]);
  expect(again.statusCode).toBe(refused);
  for (const res of answers) if (res.statusCode !== 200) expect(res.body.error.message).toMatch(/\.$/);
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
  app = initializeApp({ projectId: PROJECT }, `repeat-actions-${process.pid}`);
  db = getFirestore(app);
});
beforeEach(async () => {
  await testEnv.clearFirestore();
  await db.doc('config/bootstrap').set({ adminEmails: ['operator@example.test', 'second@example.test'], staffEmails: [] });
  await db.doc('config/event').set({ historicalDemo: false });
  deps = {
    db, auth, provider, log: QUIET, now: () => NOW,
    getConfig: async () => ({ bootstrap: await read('config/bootstrap'), event: { historicalDemo: false } }),
  };
});
afterAll(async () => {
  await testEnv?.cleanup();
  if (app) await deleteApp(app);
});

describe('an invoice', () => {
  const invoice = (body, token) => press(createInvoiceAdminHandler(deps), { invoiceId: INVOICE, ...body }, token);
  const PAID = { paidOn: '2026-10-19', method: 'check' };
  beforeEach(async () => {
    await db.doc(`invoices/${INVOICE}`).set({ status: 'issued', number: 'INV-0001', revision: 2, currency: 'usd', lines: [] });
  });

  it('draft is deleted once', async () => {
    await db.doc(`invoices/${INVOICE}`).update({ status: 'draft', number: null });
    await expectOneRuns((token) => invoice({ action: 'deleteDraft', expectedRevision: 2 }, token), 404);
    expect(await read(`invoices/${INVOICE}`)).toBeUndefined();
    expect(await logs('invoices.draft-deleted')).toBe(1);
  });

  it('is marked paid once', async () => {
    await expectOneRuns((token) => invoice({ action: 'markPaid', expectedRevision: 2, payment: PAID }, token), 409);
    expect(await read(`invoices/${INVOICE}`)).toMatchObject({ status: 'paid', revision: 3 });
    expect(await logs('invoices.paid')).toBe(1);
  });

  it('is voided once', async () => {
    await expectOneRuns((token) => invoice({ action: 'void', expectedRevision: 2, reason: 'Wrong amount' }, token), 409);
    expect(await read(`invoices/${INVOICE}`)).toMatchObject({ status: 'void', revision: 3, voided: { from: 'issued' } });
    expect(await logs('invoices.voided')).toBe(1);
  });

  it('is reopened once and keeps one record of the payment', async () => {
    await db.doc(`invoices/${INVOICE}`).update({ status: 'paid', payment: PAID });
    await expectOneRuns((token) => invoice({ action: 'reopen', expectedRevision: 2, reason: 'Check bounced' }, token), 409);
    expect((await read(`invoices/${INVOICE}`)).paymentHistory).toHaveLength(1);
    expect(await logs('invoices.reopened')).toBe(1);
  });

  it('is either paid or void when one person records a payment while another voids it', async () => {
    const both = await Promise.all([
      invoice({ action: 'markPaid', expectedRevision: 2, payment: PAID }),
      invoice({ action: 'void', expectedRevision: 2, reason: 'Wrong amount' }, 'second'),
    ]);
    expect(both.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect((await read(`invoices/${INVOICE}`)).revision).toBe(3);
    expect(await logs('invoices.paid') + await logs('invoices.voided')).toBe(1);
  });
});

describe('tickets', () => {
  const commerce = (body, token) => press(createTicketingCommerceAdminHandler(deps), body, token);
  const seen = async () => (await commerce({ action: 'order', orderId: 'order-1' })).body.confirmationVersion;
  beforeEach(async () => {
    await db.doc('ticket_catalog/current').set({ ticketTypes: [{ id: 'general', name: 'Pass' }] });
    await db.doc('ticket_orders/order-1').set({
      id: 'order-1', provider: 'stripe', eventId: provider.externalEventId, stripeAccountId: provider.stripeAccountId, livemode: false,
      purchaserUid: 'buyer', purchaserEmail: 'buyer@example.test', currency: 'usd', totalAmount: 5000, subtotalAmount: 5000,
      paymentStatus: 'succeeded', status: 'paid', inventoryState: 'sold', refundStatus: 'partial', ticketIds: ['ticket-1'],
      refunds: [{ id: 're_synthetic', amount: 1000, currency: 'usd', status: 'succeeded' }],
      lines: [{ ticketTypeId: 'general', quantity: 1, unitAmount: 5000 }], createdAt: NOW, updatedAt: NOW,
    });
    await db.doc('tickets/ticket-1').set({
      externalId: 'ticket-1', provider: 'stripe', orderId: 'order-1', ticketTypeId: 'general', email: 'guest@example.test', status: 'valid', createdAt: NOW,
    });
  });

  it('are cancelled once', async () => {
    const body = { action: 'cancelTickets', orderId: 'order-1', ticketIds: ['ticket-1'], reason: 'Asked to cancel.', confirmed: true, expectedVersion: await seen() };
    await expectOneRuns((token) => commerce(body, token), 409);
    expect((await read('tickets/ticket-1')).status).toBe('cancelled');
    expect(await logs('ticketing.tickets-cancelled')).toBe(1);
  });

  it('are removed for one refund once', async () => {
    const body = {
      action: 'allocateRefund', orderId: 'order-1', refundId: 're_synthetic', ticketIds: ['ticket-1'], preserveAdmission: false,
      reason: 'Refunded.', confirmed: true, expectedVersion: await seen(),
    };
    await expectOneRuns((token) => commerce(body, token), 409);
    expect((await read('tickets/ticket-1')).status).toBe('refunded');
    expect(await logs('ticketing.refund-allocated')).toBe(1);
  });

  it('get one promo code when two people add the same one, and lose it once', async () => {
    const promo = { code: 'EARLY', kind: 'percent', value: 20, ticketTypeIds: ['general'], active: true };
    await expectOneRuns((token) => commerce({ action: 'savePromoCode', create: true, promo }, token), 409);
    expect(await logs('ticketing.promo-saved')).toBe(1);
    const { codes } = (await commerce({ action: 'promoCodes' })).body;
    await expectOneRuns((token) => commerce({ action: 'deletePromoCode', code: 'EARLY', expectedVersion: codes[0].confirmationVersion }, token), 404);
    expect(await logs('ticketing.promo-deleted')).toBe(1);
  });
});

describe('saved email text', () => {
  it('message is removed once', async () => {
    const messages = createAnnouncementMessagesHandler({ ...deps, now: () => NOW.getTime() });
    const draft = { subject: 'Doors open at nine', message: 'Bring your badge.', linkUrl: '', linkLabel: '' };
    const { message } = (await press(messages, { action: 'save', name: 'Note', draft })).body;
    await expectOneRuns((token) => press(messages, { action: 'remove', id: message.id, expectedVersion: message.confirmationVersion }, token), 404);
    expect((await db.collection('announcement_messages').get()).empty).toBe(true);
    expect(await logs('removeAnnouncementMessage')).toBe(1);
  });

  it('wording goes back to the shipped text once', async () => {
    const templates = createSpeakerMailTemplatesHandler({ ...deps, now: () => NOW.getTime() });
    const fields = { ...defaultSpeakerWordingFields('speaker.invite'), subject: 'Please join us' };
    expect((await press(templates, { action: 'saveTemplate', templateId: 'speaker.invite', fields })).statusCode).toBe(200);
    const row = (await press(templates, { action: 'templates' })).body.templates.find((template) => template.id === 'speaker.invite');
    const body = { action: 'resetTemplate', templateId: 'speaker.invite', expectedVersion: row.confirmationVersion };
    await expectOneRuns((token) => press(templates, body, token), 409);
    expect(await read('email_templates/speaker.invite')).toBeUndefined();
    expect(await logs('resetEmailTemplate')).toBe(1);
  });
});

it('a person is taken off the event email list once, and a repeat is still a success', async () => {
  const id = 'b'.repeat(64);
  await db.doc(`event_email_subscribers/${id}`).set({ email: 'reader@example.test' });
  const remove = createDeleteEventEmailPersonHandler({ ...deps, now: () => NOW.getTime() });
  const both = await Promise.all([press(remove, { subscriberId: id }), press(remove, { subscriberId: id }, 'second')]);
  const again = await press(remove, { subscriberId: id });
  expect([...both, again].map((res) => res.statusCode)).toEqual([200, 200, 200]);
  expect(await read(`event_email_subscribers/${id}`)).toBeUndefined();
  expect(await logs('delete-event-email-person')).toBe(1);
});

it('an unused speaker photo is deleted for a double press, and one on the profile stays', async () => {
  const files = new Set(['speaker-photos/s1/old.jpg', 'speaker-photos/s1/live.jpg']);
  const bucket = { file: (path) => ({ delete: async () => { files.delete(path); } }) };
  await db.doc('speakers/s1').set({ firstName: 'Rae', headshotPath: 'speaker-photos/s1/live.jpg' });
  const remove = (name) => press(createSpeakerPhotoDeleteHandler({ ...deps, bucket }), { speakerId: 's1', path: `speaker-photos/s1/${name}.jpg` });
  const answers = await Promise.all([remove('old'), remove('old'), remove('live')]);
  expect([...answers, await remove('old')].map((res) => res.statusCode)).toEqual([200, 200, 409, 200]);
  expect([...files]).toEqual(['speaker-photos/s1/live.jpg']);
  expect((await read('speakers/s1')).headshotDeleteClaims).toEqual(['speaker-photos/s1/old.jpg']);
});

it('one speaker is published when two people add the same person', async () => {
  const create = createCreateSpeakerHandler({ ...deps, now: () => NOW.getTime() });
  const add = (token) => press(create, { speaker: { firstName: 'Rae', lastName: 'Example', status: 'approved' } }, token);
  const answers = [...await Promise.all([add('operator'), add('second')]), await add('operator')];
  expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409, 409]);
  expect((await db.collection('speakers').get()).docs.map((doc) => doc.data().slug)).toEqual(['rae-example']);
  expect(await logs('createSpeaker')).toBe(1);
});

it('an announcement email reaches each person once when two people send it to two lists, and again only by choice', async () => {
  const mail = [];
  const email = {
    name: 'console',
    capabilities: {},
    async send(message) { mail.push(message.to); return { providerMessageId: `m-${mail.length}`, status: 'sent', providerStatus: 200 }; },
    sendBatch: (messages) => Promise.all(messages.map(email.send)),
  };
  for (const [id, status] of [['a', 'approved'], ['b', 'pending']]) {
    await db.doc(`users/${id}`).set({ email: `${id}@example.test`, registrationStatus: status });
  }
  const getConfig = async () => ({
    bootstrap: await read('config/bootstrap'), features: {},
    event: {
      name: 'Example Event', historicalDemo: false, legal: { postalAddressHtml: '1 Example Street' },
      sender: { email: 'events@example.test', name: 'Example Event' },
    },
    tierA: { publicUrl: 'https://site.example.test' },
    providers: { email: { provider: 'console', messageStream: null, announcementStream: 'announcements' } },
  });
  const mailDeps = { ...deps, getConfig, now: () => NOW.getTime(), provider: email };
  mailDeps.emailCore = createEmailCore({ db, provider: email, getConfig, log: QUIET });
  const preview = createPreviewAnnouncementEmailHandler(mailDeps);
  const send = createSendAnnouncementEmailHandler(mailDeps);
  const draft = { subject: 'Doors open at nine', message: 'Bring your badge.' };
  const lists = ['registered', 'approved'];
  const seen = await Promise.all(lists.map((audience) => press(preview, { draft, audience })));
  const start = (audience, shown, more = {}, token = 'operator') => press(send, {
    draft, audience, sendId: shown.body.sendId, receipt: shown.body.receipt, ...more,
  }, token);

  const both = await Promise.all([start(lists[0], seen[0]), start(lists[1], seen[1], {}, 'second')]);
  expect(both.map((res) => res.statusCode).sort(), JSON.stringify(both.map((res) => res.body))).toEqual([200, 409]);
  expect(both.find((res) => res.statusCode === 409).body.error.message).toMatch(/^This message was already sent to 1 person on this list\. Nothing was sent now\./);
  expect(new Set(mail).size).toBe(mail.length);

  // A reload, a new preview, and two people who both choose a second copy.
  const shown = await press(preview, { draft, audience: 'approved' });
  expect(shown.body.alreadySent.count).toBe(1);
  expect((await start('approved', shown)).body.error.code).toBe('already-sent');
  const before = mail.length;
  const again = { sendAgain: shown.body.alreadySent.key };
  await Promise.all([start('approved', shown, again), start('approved', shown, again, 'second')]);
  expect(mail.slice(before)).toEqual(['a@example.test']);
});

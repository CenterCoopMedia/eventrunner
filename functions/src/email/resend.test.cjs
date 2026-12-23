'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { STALE_MS, RESENDABLE } = require('./resend.cjs');
const { createListSentEmailsHandler, createResendFailedEmailHandler } = require('./log.cjs');
const { createEmailCore } = require('./send.cjs');
const { getDefaultTemplate } = require('./templates.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const QUIET = { error() {}, warn() {}, info() {} };
const REFUSED = { status: 'failed', providerStatus: 422, error: 'refused' };
const ACCEPTED = { status: 'sent', providerStatus: 200, providerMessageId: 'm' };
const WELCOME = { to: 'ada@example.test', subject: 'Welcome', html: '<p>Hello Ada.</p>', text: 'Hello Ada.', tag: 'account.welcome', source: 'account-welcome' };

/** A site whose welcome email to Ada went as `first` says, with the staff calls on its log. */
async function logSite(first = REFUSED, message = {}) {
  const site = { db: makeFakeDb({ 'config/bootstrap': { adminEmails: [], staffEmails: ['staff@example.test'] }, 'config/event': { name: 'Example site', historicalDemo: false } }), sent: [], answer: first, clock: Date.now(), providers: {} };
  const provider = { name: 'test', async send(mail) {
    site.sent.push(mail);
    if (site.answer instanceof Error) throw site.answer;
    return site.answer;
  } };
  const getConfig = async () => ({ event: { name: 'Example site', sender: { email: 'desk@example.test' }, legal: { operatorName: 'Example', postalAddressHtml: '1 Example Street' } }, providers: site.providers });
  const { send } = createEmailCore({ db: site.db, provider, getConfig, log: QUIET, sleep: async () => {} });
  site.sendEmail = send;
  const call = async (create, body, email = 'staff@example.test') => {
    const res = { set() { return res; }, status(code) { res.statusCode = code; return res; }, json(value) { res.body = value; return res; } };
    await create({ db: site.db, getConfig, sendEmail: (...args) => site.sendEmail(...args), now: () => site.clock, log: QUIET, auth: { verifyIdToken: async () => ({ uid: 'u', email, email_verified: true }) } })({ method: 'POST', headers: { authorization: 'Bearer x' }, body }, res);
    return res;
  };
  site.rows = async () => (await call(createListSentEmailsHandler, {})).body.rows;
  site.resend = async (row, { seenRound = 0, confirmed, as } = {}) => {
    const { body } = await call(createResendFailedEmailHandler, { id: row.id, seenRound, confirmed }, as);
    return body.outcome ?? body.error.code;
  };
  await send({ ...WELCOME, onceKey: 'welcome:ada', ...message });
  site.sent.length = 0;
  return site;
}

test('a refused email is sent again once from the log, as it was', async () => {
  const site = await logSite();
  const [failed] = await site.rows();
  assert.deepEqual([failed.resend, failed.triedAgain], [{ round: 0, mayHaveArrived: false }, false]);
  site.answer = ACCEPTED;
  assert.deepEqual((await Promise.all([site.resend(failed), site.resend(failed)])).sort(), ['resend-nothing', 'sent']);
  assert.equal(site.sent.length, 1);
  const [mail] = site.sent;
  assert.deepEqual([mail.to, mail.subject, mail.tag], ['ada@example.test', 'Welcome', 'account.welcome']);
  assert.equal(mail.html.split('1 Example Street').length, 2, 'the legal footer is there once');
  const old = (await site.rows()).find(({ id }) => id === failed.id);
  assert.deepEqual([old.resend, old.triedAgain], [null, true]);
  assert.equal(await site.resend(failed), 'resend-nothing');
});

test('a second refusal has a row of its own, which can be sent again', async () => {
  const site = await logSite();
  const [first] = await site.rows();
  assert.equal(await site.resend(first), 'refused');
  const open = (await site.rows()).filter(({ resend }) => resend);
  assert.equal(open.length, 1);
  assert.notEqual(open[0].id, first.id);
  site.answer = ACCEPTED;
  assert.equal(await site.resend(open[0]), 'sent');
  assert.equal(site.sent.length, 2);
});

test('an email that may have arrived is sent again only when staff confirm', async () => {
  const site = await logSite(new Error('the connection broke'));
  const [row] = await site.rows();
  assert.deepEqual(row.resend, { round: 0, mayHaveArrived: true });
  site.answer = ACCEPTED;
  assert.equal(await site.resend(row), 'resend-confirm');
  assert.equal(site.sent.length, 0);
  assert.equal(await site.resend(row, { confirmed: true }), 'sent');
});

test('a try that stops half way can be made again later, after the question', async () => {
  const site = await logSite();
  const [row] = await site.rows();
  const working = site.sendEmail;
  site.sendEmail = async () => { throw new Error('the server stopped'); };
  assert.equal(await site.resend(row), 'internal');
  const [running] = await site.rows();
  assert.deepEqual([running.resend, running.triedAgain, running.tryStarted], [null, false, true], 'it may still be running');
  site.clock += STALE_MS;
  assert.deepEqual((await site.rows())[0].resend, { round: 1, mayHaveArrived: true });
  site.sendEmail = working;
  site.answer = ACCEPTED;
  assert.equal(await site.resend(row, { seenRound: 1 }), 'resend-confirm');
  assert.equal(await site.resend(row, { seenRound: 1, confirmed: true }), 'sent');
});

test('a refusal does not take back that an earlier email may have arrived', async () => {
  const site = await logSite(new Error('the connection broke'));
  const [first] = await site.rows();
  site.answer = REFUSED;
  assert.equal(await site.resend(first, { confirmed: true }), 'refused');
  const [second] = (await site.rows()).filter(({ resend }) => resend);
  assert.notEqual(second.id, first.id);
  assert.deepEqual(second.resend, { round: 0, mayHaveArrived: true });
  assert.equal(await site.resend(second), 'resend-confirm');
  assert.equal(site.sent.length, 1);
});

test('a new try that failed without a row of its own leaves the button on the old one', async () => {
  const site = await logSite();
  const [row] = await site.rows();
  const working = site.sendEmail;
  // The email core sends even when it cannot write its row.
  const loseRow = async (...args) => {
    const known = new Set((await site.rows()).map(({ id }) => id));
    const outcome = await working(...args);
    for (const { id } of await site.rows()) if (!known.has(id)) await site.db.collection('sent_emails').doc(id).delete();
    return outcome;
  };
  site.sendEmail = loseRow;
  assert.equal(await site.resend(row), 'refused');
  const [kept] = await site.rows();
  assert.deepEqual([kept.id, kept.resend, kept.triedAgain], [row.id, { round: 1, mayHaveArrived: false }, false]);
  site.answer = new Error('the connection broke');
  assert.equal(await site.resend(row, { seenRound: 1 }), 'unknown');
  assert.deepEqual((await site.rows())[0].resend, { round: 2, mayHaveArrived: true });
  site.sendEmail = working;
  site.answer = ACCEPTED;
  assert.equal(await site.resend(row, { seenRound: 2, confirmed: true }), 'sent');
});

test('the log offers no second send of an email that another screen sends, or that it does not hold whole', async () => {
  for (const [first, message] of [
    [ACCEPTED, {}], [REFUSED, { tag: 'invoice.issued' }], [REFUSED, { storeRendered: false }], [REFUSED, { html: 'x'.repeat(200_000) }],
  ]) {
    const site = await logSite(first, message);
    const [row] = await site.rows();
    assert.equal(row.resend, null);
    assert.equal(await site.resend(row, { confirmed: true }), 'resend-nothing');
    assert.equal(site.sent.length, 0);
  }
  for (const id of RESENDABLE) assert.notEqual(getDefaultTemplate(id).storeRendered, false, `${id} is stored whole`);
});

test('only staff send an email again, and never on the announcement stream', async () => {
  const site = await logSite();
  const [row] = await site.rows();
  assert.equal(await site.resend(row, { as: 'ada@example.test' }), 'forbidden');
  site.providers = { email: { messageStream: 'news', announcementStream: 'news' } };
  assert.equal(await site.resend(row), 'resend-cannot-send');
  assert.equal(site.sent.length, 0);
  assert.deepEqual((await site.rows())[0].resend, { round: 0, mayHaveArrived: false });
  const audit = (await site.db.collection('admin_logs').get()).docs;
  assert.equal(audit.length, 0);
});

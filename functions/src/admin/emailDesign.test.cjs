'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createEmailDesignSampleHandler, internals } = require('./emailDesign.cjs');
const { createEmailCore } = require('../email/send.cjs');
const { resetTemplateCacheForTest } = require('../email/templates.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const OPERATOR = 'operator@example.org';
const STAFF = 'staff@example.org';
const NOW = Date.parse('2026-12-22T12:10:00Z');
const QUIET = { error() {}, warn() {}, info() {} };
const KEY = 'click-0001';

function setup({ languages, seed = {}, provider } = {}) {
  resetTemplateCacheForTest();
  const event = {
    name: 'Example Press Club', timezone: 'America/New_York', historicalDemo: false,
    sender: { email: 'club@example.org', name: 'Example Press Club' },
    legal: { operatorName: 'Example Press Club', postalAddressHtml: '1 Main St' },
    ...(languages ? { contentLanguages: languages } : {}),
  };
  const db = makeFakeDb({ 'config/bootstrap': { adminEmails: [OPERATOR], staffEmails: [STAFF] }, 'config/event': event, ...seed });
  // The saved design is `ticket`: a sample must show the one that was asked for.
  const getConfig = async () => ({
    event, features: {}, theme: null, email: { design: 'ticket' }, bootstrap: { adminEmails: [OPERATOR], staffEmails: [STAFF] },
    providers: {}, tierA: { publicUrl: 'https://club.example.org' },
  });
  const sent = [];
  const send = provider ?? (async (message) => { sent.push(message); return { providerMessageId: `m${sent.length}`, status: 'sent' }; });
  const core = createEmailCore({ db, getConfig, provider: { name: 'fake', send }, log: QUIET });
  const handler = createEmailDesignSampleHandler({
    db, getConfig, sendEmail: core.send, now: () => NOW, log: QUIET,
    auth: { verifyIdToken: async (token) => ({ uid: token, email: `${token}@example.org`, email_verified: true }) },
  });
  const call = async (body, token = 'staff') => {
    const res = { set() { return this; }, status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
    await handler({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body }, res);
    return res;
  };
  return { db, call, sent };
}

test('every sample renders in every design and in the present look, with nothing left unfilled', async () => {
  const { call } = setup({ languages: { available: ['en', 'es'], default: 'en' } });
  for (const sample of Object.keys(internals.SAMPLES)) {
    for (const language of ['en', 'es']) {
      const seen = new Set();
      for (const design of [null, 'color', 'ticket']) {
        const { code, body } = await call({ action: 'preview', sample, language, design });
        assert.equal(code, 200, `${sample} ${design}`);
        assert.ok(body.subject);
        assert.match(body.html, new RegExp(`<html lang="${language}">`), `${sample} ${language}`);
        assert.doesNotMatch(`${body.subject}${body.html}`, /\{\{|undefined|null|SLOT/);
        seen.add(body.html);
      }
      // A sign-in code has one structure in every design.
      assert.equal(seen.size, sample === 'code' ? 2 : 3, sample);
    }
  }
});

test('a preview is for staff, and sends nothing', async () => {
  const { call, sent } = setup();
  assert.equal((await call({ action: 'preview', sample: 'order', design: 'color' }, 'attendee')).code, 403);
  assert.equal((await call({ action: 'preview', sample: 'order', design: 'color' })).code, 200);
  for (const bad of [{ action: 'send' }, { design: 'other' }, { design: undefined }, { sample: 'toString' }, { action: 'test' }]) {
    assert.equal((await call({ action: 'preview', sample: 'order', design: 'color', ...bad })).code, 400);
  }
  assert.equal(sent.length, 0);
});

test('a preview of saved wording that has no footer is the email that is sent', async () => {
  const { call, sent } = setup({ seed: { 'email_templates/auth.otp': { subject: 'Your code', html: '<p>{{code}}</p>', text: '{{code}}' } } });
  const { body } = await call({ action: 'preview', sample: 'code', design: 'color' });
  assert.match(body.html, /1 Main St/);
  await call({ action: 'test', sample: 'code', design: 'color', submissionKey: KEY });
  assert.equal(sent[0].html, body.html);
});

test('a test goes once to the signed-in organizer, whatever address the request names', async () => {
  const { call, sent, db } = setup();
  const body = { action: 'test', sample: 'signup', design: 'color', submissionKey: KEY, to: 'someone@example.org', email: 'someone@example.org' };
  const answers = await Promise.all([call(body), call(body)]);
  answers.push(await call(body));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, STAFF);
  assert.match(sent[0].subject, /^Test: /);
  assert.ok(answers.some(({ code, body: answer }) => code === 200 && answer.sentTo === STAFF));
  assert.equal(answers[2].code, 200);
  assert.equal((await db.collection('admin_logs').get()).docs.length, 1);
  await call({ ...body, submissionKey: 'click-0002' });
  assert.equal(sent.length, 2);
});

test('a send that may have arrived is not called a failure, also when the same request comes again', async () => {
  const { call } = setup({ provider: async () => { throw new Error('connection lost'); } });
  const body = { action: 'test', sample: 'code', design: 'color', submissionKey: KEY };
  for (const { code, body: answer } of [await call(body), await call(body)]) {
    assert.equal(code, 409);
    assert.equal(answer.error.code, 'send-uncertain');
  }
});

test('a refused test says so, also when the same request comes again', async () => {
  const { call } = setup({ provider: async () => ({ providerMessageId: null, status: 'failed', error: 'refused' }) });
  const body = { action: 'test', sample: 'code', design: 'color', submissionKey: KEY };
  assert.equal((await call(body)).code, 502);
  assert.equal((await call(body)).code, 502);
});

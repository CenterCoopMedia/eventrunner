'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createEmailDesignSampleHandler, internals } = require('./emailDesign.cjs');
const { createEmailCore } = require('../email/send.cjs');
const { resetTemplateCacheForTest } = require('../email/templates.cjs');
const { rgbToHex } = require('shared/theme');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const OPERATOR = 'operator@example.org';
const STAFF = 'staff@example.org';
const NOW = Date.parse('2026-12-22T12:10:00Z');
const QUIET = { error() {}, warn() {}, info() {} };
const KEY = 'click-0001';
const PLUM = rgbToHex([122, 31, 92]);

function setup({ languages, seed = {}, provider, files = {}, site = {}, accounts = [], getUsers } = {}) {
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
    providers: {}, tierA: { publicUrl: 'https://club.example.org', storageBucket: 'club.appspot.com' },
    ...site,
  });
  const sent = [];
  const send = provider ?? (async (message) => { sent.push(message); return { providerMessageId: `m${sent.length}`, status: 'sent' }; });
  const core = createEmailCore({ db, getConfig, provider: { name: 'fake', send }, log: QUIET });
  const handler = createEmailDesignSampleHandler({
    db, getConfig, sendEmail: core.send, now: () => NOW, log: QUIET,
    getBucket: () => ({ file: (name) => ({ download: async () => [Buffer.from(JSON.stringify(files[name]))] }) }),
    auth: {
      verifyIdToken: async (token) => ({ uid: token, email: `${token}@example.org`, email_verified: true }),
      getUsers: getUsers ?? (async (ids) => ({ users: accounts.filter(({ email }) => ids.some((id) => id.email === email)) })),
    },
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
        const { code, body } = await call({ action: 'preview', sample, language, email: design ? { design } : {} });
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
  assert.equal((await call({ action: 'preview', sample: 'order', email: { design: 'color' } }, 'attendee')).code, 403);
  assert.equal((await call({ action: 'preview', sample: 'order', email: { design: 'color' } })).code, 200);
  for (const bad of [{ action: 'send' }, { email: { design: 'other' } }, { email: undefined }, { email: null }, { email: { signup_en_subject: '{{cancel_url}}' } }, { email: { design: 'color', logo: 'speakers/a.png' } }, { sample: 'toString' }, { action: 'test' }]) {
    assert.equal((await call({ action: 'preview', sample: 'order', email: { design: 'color' }, ...bad })).code, 400);
  }
  assert.equal(sent.length, 0);
});

test('a preview shows the unsaved header picture and colors, and says when no picture is ready', async () => {
  const headerImage = 'cms-images/abc123/room.jpg';
  const files = { 'cms-images/abc123/_sizes/manifest.json': {
    status: 'ready', source: headerImage, sourceGeneration: '1', width: 2000, height: 1000, sizes: [],
    emailPicture: { path: 'cms-images/abc123/_sizes/1/email.jpg', width: 1200, height: 600 },
  } };
  const body = { action: 'preview', sample: 'announcement', email: { design: 'picture', headerImage, alt: 'A full room', buttonColor: PLUM } };
  const ready = (await setup({ files }).call(body)).body;
  assert.match(ready.html, /<img src="[^"]*email\.jpg[^"]*" alt="A full room"/);
  assert.match(ready.html, new RegExp(PLUM));
  assert.equal(ready.look.picture.button.ground, PLUM);
  assert.equal(ready.found.picture, true);
  const missing = (await setup().call(body)).body;
  assert.equal(missing.found.picture, false);
  assert.doesNotMatch(missing.html, /A full room/);
});

test('the organizer\'s words replace the shipped ones in every look, and the facts and links stay', async () => {
  const { call, sent } = setup({ languages: { available: ['en', 'es'], default: 'en' } });
  const facts = { signup: ['cancel-signup', '/events/sample', 'Online'], order: ['SAMPLE', '$90.00', '/tickets'] };
  const token = { signup: '{{event_title}}', order: '{{event_name}}' };
  const name = { signup: 'How to read a city budget', order: 'Example Press Club' };
  for (const sample of ['signup', 'order']) {
    const own = {
      [`${sample}_en_subject`]: `See you at ${token[sample]}`,
      [`${sample}_en_opening`]: `Hi & welcome to ${token[sample]}!\nWe saved your place.`,
      [`${sample}_en_closing`]: 'Bring a <pen>.',
    };
    for (const design of [null, 'color', 'ticket']) {
      const email = { ...(design ? { design } : {}), ...own };
      const { body } = await call({ action: 'preview', sample, language: 'en', email });
      assert.equal(body.subject, `See you at ${name[sample]}`);
      assert.match(body.html, new RegExp(`Hi &amp; welcome to ${name[sample]}!<br>We saved your place\\.`), `${sample} ${design}`);
      assert.match(body.html, /Bring a &lt;pen&gt;\./);
      assert.doesNotMatch(body.html, /You are signed up for|You have a place|is confirmed|Each attendee needs|\{\{/);
      for (const fact of facts[sample]) assert.ok(body.html.includes(fact), `${sample} ${design} ${fact}`);
      await call({ action: 'test', sample, language: 'en', email, submissionKey: `${sample}-${design}-0001` });
      const { text } = sent.at(-1);
      assert.match(text, new RegExp(`Hi & welcome to ${name[sample]}!\nWe saved your place\\.`));
      assert.match(text, /Bring a <pen>\./);
      for (const fact of facts[sample]) assert.ok(text.includes(fact), `${sample} text ${fact}`);
      // Spanish readers keep the shipped words until somebody writes Spanish ones.
      const spanish = (await call({ action: 'preview', sample, language: 'es', email })).body;
      const shipped = (await call({ action: 'preview', sample, language: 'es', email: design ? { design } : {} })).body;
      assert.deepEqual([spanish.subject, spanish.html], [shipped.subject, shipped.html]);
    }
  }
});

test('words that repeat a shipped paragraph stay where they were written, in both languages', async () => {
  const { call } = setup({ languages: { available: ['en', 'es'], default: 'en' } });
  for (const language of ['en', 'es']) {
    const { words } = (await call({ action: 'preview', sample: 'order', language, email: {} })).body;
    const { html } = (await call({ action: 'preview', sample: 'order', language, email: {
      [`order_${language}_opening`]: words[language].closing, [`order_${language}_closing`]: words[language].opening,
    } })).body;
    const [opening, facts, closing] = [words[language].closing, 'SAMPLE', words[language].opening.split('{{')[0]].map((part) => html.lastIndexOf(part));
    assert.ok(opening > -1 && opening < facts && facts < closing, `${language} ${opening} ${facts} ${closing}`);
    const signup = (await call({ action: 'preview', sample: 'signup', language, email: { [`signup_${language}_opening`]: 'Hola.' } })).body.html;
    assert.match(signup, /href="[^"]*\/events\/sample/);
  }
});

test('wording saved earlier for the whole email stays until the same part is written', async () => {
  const earlier = { subject: 'Saved subject', html: '<p>Saved body {{order_reference}} {{ticket_count}} {{total_amount}} {{cta_url}}</p>', text: 'Saved body {{order_reference}} {{ticket_count}} {{total_amount}} {{cta_url}}' };
  const { call } = setup({ seed: { 'email_templates/ticket.order_confirmation': earlier } });
  const show = async (email) => (await call({ action: 'preview', sample: 'order', email })).body;
  const before = await show({});
  assert.equal(before.words.earlier, true);
  // Each blank field shows what it sends, also in Spanish, which this wording is sent to as well.
  for (const language of ['en', 'es']) assert.deepEqual(before.words[language], { subject: 'Saved subject', opening: '', closing: '' });
  assert.equal(before.subject, 'Saved subject');
  const subject = await show({ order_en_subject: 'New subject' });
  assert.equal(subject.subject, 'New subject');
  assert.match(subject.html, /Saved body/);
  const opening = await show({ order_en_opening: 'New opening.' });
  assert.equal(opening.subject, 'Saved subject');
  assert.equal(opening.words.en.subject, 'Saved subject');
  assert.match(opening.words.en.closing, /^Each attendee needs/);
  assert.match(opening.html, /New opening\./);
  assert.match(opening.html, /Each attendee needs/);
  assert.doesNotMatch(opening.html, /Saved body/);
});

test('a preview of saved wording that has no footer is the email that is sent', async () => {
  const { call, sent } = setup({ seed: { 'email_templates/auth.otp': { subject: 'Your code', html: '<p>{{code}}</p>', text: '{{code}}' } } });
  const { body } = await call({ action: 'preview', sample: 'code', email: { design: 'color' } });
  assert.match(body.html, /1 Main St/);
  await call({ action: 'test', sample: 'code', email: { design: 'color' }, submissionKey: KEY });
  // The test has one line more, which says who sent it.
  const note = sent[0].html.slice(0, sent[0].html.indexOf('</p>') + 4);
  assert.match(note, /Test sent by staff@example\.org/);
  assert.equal(sent[0].html, note + body.html);
});

test('a test goes once to the signed-in organizer when the request names nobody else', async () => {
  const { call, sent, db } = setup();
  const body = { action: 'test', sample: 'signup', email: { design: 'color' }, submissionKey: KEY, recipient: 'someone@example.org' };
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

test('a test comes from the sender of the real email', async () => {
  const { call, sent } = setup({ site: { organizer: { name: 'Night Desk' }, features: { events: true } } });
  const names = {};
  for (const sample of Object.keys(internals.SAMPLES)) {
    const { code } = await call({ action: 'test', sample, email: {}, submissionKey: `sender-${sample}` });
    assert.equal(code, 200, sample);
    assert.equal(sent.at(-1).from.email, 'club@example.org');
    names[sample] = sent.at(-1).from.name;
  }
  assert.deepEqual(names, { signup: 'Night Desk', order: 'Example Press Club', code: 'Example Press Club', announcement: 'Night Desk' });
});

test('a send that may have arrived is not called a failure, also when the same request comes again', async () => {
  const { call } = setup({ provider: async () => { throw new Error('connection lost'); } });
  const body = { action: 'test', sample: 'code', email: { design: 'color' }, submissionKey: KEY };
  for (const { code, body: answer } of [await call(body), await call(body)]) {
    assert.equal(code, 409);
    assert.equal(answer.error.code, 'send-uncertain');
  }
});

test('a refused test says so, also when the same request comes again', async () => {
  const { call } = setup({ provider: async () => ({ providerMessageId: null, status: 'failed', error: 'refused' }) });
  const body = { action: 'test', sample: 'code', email: { design: 'color' }, submissionKey: KEY };
  assert.equal((await call(body)).code, 502);
  assert.equal((await call(body)).code, 502);
});

test('a test goes to a person on the team only, and says who sent it', async () => {
  const account = (uid, more = {}) => ({ uid, email: `${uid}@example.org`, emailVerified: true, disabled: false, ...more });
  const accounts = [
    account('operator'), account('staff'), account('dana'), account('new', { emailVerified: false }),
    account('off', { disabled: true }), account('ended'), account('attendee'), account('helper'),
  ];
  const { db, call, sent } = setup({
    accounts, languages: { available: ['en', 'es'], default: 'en' },
    seed: {
      'config/bootstrap': {
        adminEmails: [' Operator@Example.org', 'helper@example.org'], supportAdminEmails: ['Helper@example.org'], staffEmails: ['staff', 'dana', 'new', 'off', 'ended', 'never'].map((name) => `${name}@example.org`),
        staffExpiry: { 'ended@example.org': new Date(NOW - 1) },
      },
      'users/operator': { displayName: 'Olive Reyes' },
      'users/staff': { displayName: 'Sam <b>\nQuill</b>' },
    },
  });
  assert.equal((await call({ action: 'people' }, 'attendee')).code, 403);
  assert.deepEqual((await call({ action: 'people' })).body, {
    people: [{ email: 'dana@example.org', name: '' }, { email: OPERATOR, name: 'Olive Reyes' }],
  });

  const body = { action: 'test', sample: 'order', email: { design: 'color' }, language: 'en' };
  let key = 0;
  const testTo = (to, more) => call({ ...body, submissionKey: `person-${(key += 1)}00`, to, ...more });
  for (const name of ['attendee', 'new', 'off', 'ended', 'never', 'helper']) {
    const refused = await testTo(`${name}@example.org`);
    assert.equal(refused.code, 409, name);
    assert.equal(refused.body.error.code, 'not-on-team');
  }
  assert.equal((await testTo({ email: 'dana@example.org' })).code, 409);
  assert.equal(sent.length, 0);

  assert.deepEqual((await testTo('Dana@example.org')).body, { sentTo: 'dana@example.org' });
  assert.deepEqual((await testTo(undefined, { language: 'es' })).body, { sentTo: STAFF });
  assert.deepEqual(sent.map((mail) => mail.to), ['dana@example.org', STAFF]);
  assert.match(sent[0].subject, /^Test: /);
  assert.match(sent[0].html, /<body[^>]*><p [^>]*>Test sent by Sam &lt;b&gt; Quill&lt;\/b&gt;<\/p>/);
  assert.match(sent[0].text, /^Test sent by Sam <b> Quill<\/b>\n\n/);
  assert.match(sent[1].text, /^Prueba enviada por Sam/);
  assert.deepEqual((await call({ ...body, submissionKey: 'helper-0001' }, 'helper')).body, { sentTo: 'helper@example.org' });
  const logs = (await db.collection('admin_logs').get()).docs.map((doc) => doc.data().details.sentTo);
  assert.deepEqual(logs.sort(), ['dana@example.org', 'helper@example.org', STAFF]);
});

test('a test to the organizer does not need the list of the team', async () => {
  const { call, sent } = setup({ getUsers: async () => { throw new Error('auth is down'); } });
  const body = { action: 'test', sample: 'order', email: { design: 'color' } };
  assert.equal((await call({ action: 'people' })).code, 500);
  assert.equal((await call({ ...body, submissionKey: 'other-0001', to: OPERATOR })).code, 500);
  assert.equal(sent.length, 0);
  assert.deepEqual((await call({ ...body, submissionKey: KEY })).body, { sentTo: STAFF });
});

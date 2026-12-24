'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createSubmitEventSignupHandler, createGetEventSignupStatusHandler, createCancelEventSignupHandler,
  internals: { signupIdFor, NETWORK_LIMIT, ADDRESS_LIMIT, FULL_ANSWER_MS },
} = require('./signup.cjs');
const { createDeleteEventSignupHandler } = require('./signupList.cjs');
const { eventIcs } = require('./eventEmail.cjs');
const { createEmailCore } = require('../email/send.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const NOW = Date.parse('2027-01-10T12:00:00.000Z');
const EVENT = Object.freeze({
  title: 'Records, requests & replies', subtitle: 'Bring a request', visible: true, signup: true, capacity: null, cancelled: false,
  startsAt: '2027-01-14T19:00:00.000Z', endsAt: '2027-01-14T20:00:00.000Z', timezone: 'America/New_York',
  format: 'online', venueName: null, venueAddress: null, linkUrl: null,
});
const JOIN = 'https://meet.example.org/a?pwd=secret';
const config = (event = {}) => ({
  tierA: { publicUrl: 'https://events.example.org' },
  event: { name: 'Example site', sender: { email: 'hello@example.org', name: 'Example' }, ...event },
});

function setup({ event = {}, docs = {}, siteConfig = config(), sendResult = { status: 'sent', providerMessageId: 'm' }, wait = async () => {} } = {}) {
  const db = makeFakeDb({
    'config/event': { name: 'Example site' },
    'config/bootstrap': { staffEmails: ['staff@example.test'] },
    'config/features': { events: true },
    'cmsEvents/webinar': { ...EVENT, ...event },
    'event_private/webinar': { joinUrl: JOIN, joinNotes: 'Passcode 1234', revision: 'a'.repeat(16) },
    ...docs,
  });
  const sent = [];
  const provider = { capabilities: { attachments: true }, async send(message) { sent.push(message); return typeof sendResult === 'function' ? sendResult() : sendResult; } };
  const getConfig = async () => (typeof siteConfig === 'function' ? siteConfig() : siteConfig);
  const log = { error() {}, warn() {}, info() {} };
  const { send } = createEmailCore({ db, provider, getConfig, sleep: async () => {}, log });
  let clock = NOW;
  const deps = { db, getConfig, sendEmail: send, canAttach: true, now: () => clock, wait, log };
  // The staff check of the delete endpoint.
  const auth = { async verifyIdToken() { return { uid: 'staff', email: 'staff@example.test', email_verified: true }; } };
  const call = async (create, req) => {
    const res = { statusCode: null, body: null, headers: {},
      set(name, value) { this.headers[name] = value; return this; },
      status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; return this; },
      send(value) { this.body = value; return this; },
    };
    await create(deps)({ headers: { 'x-forwarded-for': '203.0.113.5' }, ...req }, res);
    return res;
  };
  return {
    db, sent,
    at(ms) { clock = ms; },
    signUp: (body = {}, headers) => call(createSubmitEventSignupHandler, {
      method: 'POST', ...(headers ? { headers } : {}),
      body: { eventId: 'webinar', name: 'Ada', email: 'ada@example.org', submissionKey: 'key-00000001', ...body },
    }),
    status: (eventId = 'webinar') => call(createGetEventSignupStatusHandler, { method: 'GET', query: { eventId } }),
    cancel: (method, query) => call(createCancelEventSignupHandler, { method, query }),
    deleteByStaff: (email = 'ada@example.org') => call((all) => createDeleteEventSignupHandler({ ...all, auth, getConfig: async () => ({ bootstrap: { staffEmails: ['staff@example.test'] } }) }), {
      method: 'POST', headers: { authorization: 'Bearer staff' }, body: { eventId: 'webinar', signupId: signupIdFor('webinar', email) },
    }),
    registered: () => db.read('event_signup_totals', 'webinar')?.registered ?? 0,
    signup: (email = 'ada@example.org') => db.read('event_signups', signupIdFor('webinar', email)),
    link: (email = 'ada@example.org') => ({ s: signupIdFor('webinar', email), t: db.read('event_signups', signupIdFor('webinar', email)).cancelToken }),
  };
}

test('a sign-up takes a place and emails the link, a calendar file and a cancel link', async () => {
  const site = setup();
  const res = await site.signUp({ email: ' Ada@Example.org ' });
  assert.deepEqual([res.statusCode, res.body], [200, { ok: true, emailed: true }]);
  assert.equal(site.registered(), 1);
  assert.equal(site.sent.length, 1);
  const [mail] = site.sent;
  assert.equal(mail.to, 'ada@example.org');
  assert.equal(mail.subject, 'You are signed up: Records, requests & replies');
  assert.match(mail.text, /When: Thursday, January 14, 2027, 2:00 PM to 3:00 PM EST/);
  assert.ok(mail.text.includes(JOIN) && mail.text.includes('Passcode 1234'));
  const { s, t } = site.link();
  assert.ok(mail.text.includes(`https://events.example.org/tickets/cancel-signup?s=${s}&t=${t}`));
  assert.doesNotMatch(mail.text + mail.html, /Ada/, 'the email never repeats what a stranger typed as a name');
  const [file] = mail.attachments;
  assert.deepEqual([file.filename, file.contentType], ['webinar.ics', 'text/calendar']);
  const ics = Buffer.from(file.content, 'base64').toString('utf8');
  assert.match(ics, /UID:event-[0-9a-f]{32}@events\.example\.org\r\n/);
  assert.match(ics, /DTSTART:20270114T190000Z\r\nDTEND:20270114T200000Z\r\n/);
  assert.match(ics, /SUMMARY:Records\\, requests & replies\r\n/);
  assert.ok(ics.replace(/\r\n /g, '').includes(JOIN));
});

test('the email log holds no meeting link, cancel token or address in its key', async () => {
  const site = setup();
  await site.signUp();
  const rows = (await site.db.collection('sent_emails').get()).docs.map((doc) => doc.data());
  assert.equal(rows.length, 1);
  const { to, ...rest } = rows[0];
  assert.equal(to, 'ada@example.org');
  assert.deepEqual([rest.subject, rest.bodyStored], ['Event sign-up: Records, requests & replies', false]);
  const stored = JSON.stringify(rest);
  for (const secret of ['pwd=secret', '1234', site.signup().cancelToken, 'ada@']) assert.ok(!stored.includes(secret), secret);
});

test('the same submission twice, at once or later, takes one place and sends one email', async () => {
  const site = setup({ event: { capacity: 2 } });
  const both = await Promise.all([site.signUp(), site.signUp()]);
  const later = await site.signUp();
  for (const res of [...both, later]) assert.deepEqual([res.statusCode, res.body.ok], [200, true], JSON.stringify(res.body));
  assert.equal(site.registered(), 1);
  assert.equal(site.sent.length, 1);
});

test('an address that is already signed up gets the same answer, another email and no second place', async () => {
  const site = setup();
  const first = await site.signUp();
  const again = await site.signUp({ name: 'Someone else', submissionKey: 'key-00000002' });
  assert.deepEqual([again.statusCode, again.body], [first.statusCode, first.body]);
  assert.equal(site.registered(), 1);
  assert.equal(site.sent.length, 2);
  assert.equal(site.signup().name, 'Ada', 'a stranger cannot rename a sign-up');
});

test('two people cannot take the last place', async () => {
  const site = setup({ event: { capacity: 1 } });
  const results = await Promise.all([site.signUp(), site.signUp({ email: 'bo@example.org', submissionKey: 'key-00000002' })]);
  assert.deepEqual(results.map((res) => res.statusCode).sort(), [200, 409]);
  assert.equal(results.find((res) => res.statusCode === 409).body.error.code, 'event-full');
  assert.equal(site.registered(), 1);
  // A full event gives everybody one answer, and only the person who holds
  // the place gets the email again.
  const [holder, other] = site.signup() ? ['ada@example.org', 'bo@example.org'] : ['bo@example.org', 'ada@example.org'];
  const again = await site.signUp({ submissionKey: 'key-00000003', email: holder });
  const refused = await site.signUp({ submissionKey: 'key-00000004', email: other });
  assert.deepEqual([again.statusCode, again.body], [refused.statusCode, refused.body]);
  assert.equal(again.body.error.code, 'event-full');
  assert.deepEqual(site.sent.map((mail) => mail.to), [holder, holder]);
  assert.equal(site.registered(), 1);
});

test('a person who took the last place and asks again reads "full" and gets the link again, once for each request', async () => {
  const site = setup({ event: { capacity: 1 } });
  await site.signUp();
  for (let i = 0; i < 3; i += 1) assert.equal((await site.signUp()).body.error.code, 'event-full');
  assert.deepEqual([site.sent.length, site.registered()], [2, 1]);
  assert.ok(site.sent[1].text.includes(JOIN));
  await site.signUp({ submissionKey: 'key-00000002' });
  assert.equal(site.sent.length, 3);
  const last = await site.signUp({ submissionKey: 'key-00000003' });
  assert.deepEqual([last.statusCode, last.body.error.code, site.sent.length], [429, 'address-limited', 3], 'the limit stops the email and says so');
});

test('the same requests get the same answers for a stranger and for every kind of past sign-up', async () => {
  const DAY = ADDRESS_LIMIT.windowMs;
  const victim = 'ada@example.org';
  const other = (site, n) => site.signUp({ email: `other${n}@example.org`, submissionKey: `other-00000${n}` });
  const run = async (history) => {
    let accepts = true;
    const waits = [];
    const site = setup({ event: { capacity: 3 }, wait: async (ms) => { waits.push(ms); },
      sendResult: () => (accepts ? { status: 'sent', providerMessageId: 'm' } : { status: 'failed', providerStatus: 422, error: 'refused', providerMessageId: null }) });
    // The past sign-up is days old, so its own request is outside the limits.
    site.at(NOW - 2 * DAY);
    accepts = history !== 'unconfirmed';
    if (history !== 'stranger') await site.signUp({ submissionKey: 'past-0000001' });
    accepts = true;
    if (history === 'cancelled') await site.cancel('POST', site.link());
    if (history === 'deleted') await site.deleteByStaff();
    // The public event is the same in every run: full, whoever is in it.
    for (let n = 0; site.registered() < 3; n += 1) await other(site, n);
    const answers = [];
    const ask = async (submissionKey, times) => {
      for (let i = 0; i < times; i += 1) {
        waits.length = 0;
        const res = await site.signUp({ email: victim, submissionKey });
        answers.push([res.statusCode, JSON.stringify(res.body), [...waits]]);
      }
    };
    const capacity = (value) => site.db.collection('cmsEvents').doc('webinar').update({ capacity: value });
    site.at(NOW);
    await ask('probe-000001', 3);
    await ask('probe-000002', ADDRESS_LIMIT.max);
    if (history === 'cancels' || history === 'deletes') {
      await (history === 'cancels' ? site.cancel('POST', site.link()) : site.deleteByStaff());
      site.at(NOW + 1);
      await other(site, 9);
    }
    await capacity(20);
    await ask('probe-000001', 1);
    site.at(NOW + DAY + 1);
    await ask('probe-000001', 2);
    await ask('probe-000002', 1);
    if (history === 'cancels') await site.cancel('POST', site.link());
    if (history === 'deletes') await site.deleteByStaff();
    await ask('probe-000001', 2);
    await ask('probe-000003', 1);
    return answers;
  };
  const stranger = await run('stranger');
  assert.deepEqual(stranger.map(([status]) => status), [...Array(ADDRESS_LIMIT.max).fill(409), 429, 429, 429, 429, 200, 200, 200, 200, 200, 429]);
  assert.deepEqual(stranger[0][2], [FULL_ANSWER_MS]);
  for (const history of ['signed up', 'cancelled', 'deleted', 'unconfirmed', 'cancels', 'deletes']) assert.deepEqual(await run(history), stranger, history);
});

test('"full" does not wait for the email', async () => {
  const site = setup({ event: { capacity: 1 }, sendResult: new Promise(() => {}) });
  site.signUp();
  while (site.sent.length === 0) await new Promise((resolve) => { setImmediate(resolve); });
  const res = { json(body) { this.body = body; }, status() { return this; }, set() { return this; } };
  createSubmitEventSignupHandler({ db: site.db, getConfig: async () => config(), sendEmail: () => new Promise(() => {}), now: () => NOW, wait: async () => {}, log: { error() {} } })(
    { method: 'POST', headers: {}, body: { eventId: 'webinar', name: 'Ada', email: 'ada@example.org', submissionKey: 'key-00000002' } }, res,
  );
  for (let i = 0; i < 200 && !res.body; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
  assert.equal(res.body.error.code, 'event-full');
});

test('sign-up follows the published event', async () => {
  for (const [event, status, code] of [
    [{ cancelled: true }, 409, 'signup-closed'], [{ endsAt: '2027-01-10T12:00:00.000Z' }, 409, 'signup-closed'],
    [{ visible: false }, 404, 'not-found'], [{ signup: false }, 404, 'not-found'], [{ linkUrl: 'https://example.org/' }, 404, 'not-found'],
  ]) {
    const site = setup({ event });
    const res = await site.signUp();
    assert.deepEqual([res.statusCode, res.body.error.code], [status, code], JSON.stringify(event));
    assert.deepEqual([site.registered(), site.sent.length], [0, 0]);
  }
  assert.equal((await setup().signUp({ eventId: 'gone' })).statusCode, 404);
  const off = setup({ docs: { 'config/features': {} } });
  assert.deepEqual([(await off.signUp()).statusCode, (await off.status()).statusCode, off.registered()], [404, 404, 0]);
});

test('one address and one network have limits, and a +tag does not reset the address limit', async () => {
  const site = setup();
  for (let i = 0; i < ADDRESS_LIMIT.max; i += 1) {
    assert.equal((await site.signUp({ email: `ada+${i}@example.org`, submissionKey: `key-0000000${i}` })).statusCode, 200);
  }
  const limited = await site.signUp({ email: 'ada+x@example.org', submissionKey: 'key-0000000x' });
  assert.deepEqual([limited.statusCode, limited.body.error.code], [429, 'address-limited']);
  // The message, here and in EventSignup.jsx, names the number.
  assert.ok(limited.body.error.message.includes(`limit of ${ADDRESS_LIMIT.max} requests in 24 hours`));
  assert.equal(site.sent.length, ADDRESS_LIMIT.max);
  site.at(NOW + ADDRESS_LIMIT.windowMs);
  assert.equal((await site.signUp({ submissionKey: 'key-0000000y' })).statusCode, 200);

  const busy = setup();
  for (let i = 0; i < NETWORK_LIMIT.max; i += 1) {
    assert.equal((await busy.signUp({ email: `p${i}@example.org`, submissionKey: `key-000000${10 + i}` })).statusCode, 200);
  }
  assert.equal((await busy.signUp({ email: 'late@example.org', submissionKey: 'key-00000099' })).body.error.code, 'rate-limited');
});

test('a filled honeypot gets the normal answer and stores nothing', async () => {
  const site = setup();
  const res = await site.signUp({ honeypot: 'https://spam.example' });
  assert.deepEqual([res.statusCode, res.body], [200, { ok: true, emailed: true }]);
  assert.deepEqual([site.registered(), site.sent.length, site.signup()], [0, 0, undefined]);
});

test('bad input is refused before any write', async () => {
  const site = setup();
  for (const body of [{ name: ' ' }, { name: 'a\nb' }, { name: 'x'.repeat(121) }, { email: 'ada' }, { eventId: 'A/b' }, { submissionKey: 'x' }]) {
    assert.equal((await site.signUp(body)).statusCode, 400, JSON.stringify(body));
  }
  assert.equal(site.registered(), 0);
});

test('a failed email keeps the place and says so, and a new try sends it', async () => {
  const site = setup({ sendResult: { status: 'failed', providerStatus: 422, error: 'refused', providerMessageId: null } });
  const res = await site.signUp();
  assert.deepEqual([res.statusCode, res.body], [200, { ok: true, emailed: false }]);
  assert.equal(site.registered(), 1);
  const attempts = site.sent.length;
  assert.equal((await site.signUp()).body.emailed, false, 'the same key repeats the same outcome');
  assert.equal(site.sent.length, attempts);
  await site.signUp({ submissionKey: 'key-00000002' });
  assert.ok(site.sent.length > attempts);
  assert.equal(site.registered(), 1);
});

test('cancel needs a press, gives the place back once and frees it for another person', async () => {
  const site = setup({ event: { capacity: 1 } });
  await site.signUp();
  const link = site.link();
  const shown = await site.cancel('GET', link);
  assert.equal(shown.statusCode, 200);
  assert.match(shown.body, /<form method="post"/);
  assert.match(shown.body, /Records, requests &amp; replies/);
  assert.equal(site.registered(), 1, 'opening the link changes nothing');
  const [a, b] = await Promise.all([site.cancel('POST', link), site.cancel('POST', link)]);
  for (const res of [a, b, await site.cancel('GET', link)]) {
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /Your sign-up is cancelled/);
  }
  assert.equal(site.registered(), 0);
  assert.equal((await site.status()).body.state, 'open');

  assert.equal((await site.signUp()).statusCode, 200);
  assert.deepEqual([site.registered(), site.signup().status, site.sent.length], [0, 'cancelled', 1], 'a late copy of the first request undoes nothing');

  await site.signUp({ submissionKey: 'key-00000002' });
  assert.equal(site.registered(), 1);
  assert.equal((await site.cancel('POST', link)).statusCode, 400, 'the old link does not cancel the new sign-up');
  assert.equal(site.registered(), 1);
});

test('a late copy of any accepted request does not undo a cancellation', async () => {
  const site = setup();
  await site.signUp();
  await site.signUp({ submissionKey: 'key-00000002' });
  await site.cancel('POST', site.link());
  for (const submissionKey of ['key-00000001', 'key-00000002']) assert.equal((await site.signUp({ submissionKey })).statusCode, 200);
  assert.deepEqual([site.registered(), site.signup().status, site.sent.length], [0, 'cancelled', 2]);
});

test('a late copy of an old request does not bring back a person that staff deleted', async () => {
  const site = setup();
  await site.signUp();
  const link = site.link();
  assert.equal((await site.deleteByStaff()).statusCode, 200);
  const late = await site.signUp();
  assert.deepEqual([late.statusCode, late.body], [200, { ok: true, emailed: true }], 'the usual answer');
  assert.deepEqual([site.registered(), site.signup().email, site.sent.length], [0, undefined, 1]);
  assert.equal((await site.cancel('POST', link)).statusCode, 400);
  assert.equal((await site.cancel('GET', link)).statusCode, 400);

  await site.signUp({ submissionKey: 'key-00000002' });
  assert.deepEqual([site.registered(), site.signup().status, site.signup().deletedAt, site.sent.length], [1, 'registered', undefined, 2], 'the person can sign up again');
  await site.cancel('POST', site.link());
  await site.signUp();
  assert.equal(site.registered(), 0, 'the old key stays used');
});

test('a late copy after a cancellation does not send a confirmation that failed the first time', async () => {
  let ready = false;
  const site = setup({ siteConfig: () => { if (!ready) throw new Error('the settings did not load'); return config(); } });
  assert.deepEqual((await site.signUp()).body, { ok: true, emailed: false });
  ready = true;
  await site.cancel('POST', site.link());
  assert.deepEqual((await site.signUp()).body, { ok: true, emailed: true });
  assert.deepEqual([site.registered(), site.signup().status, site.sent.length], [0, 'cancelled', 0]);
});

test('two sites on one host have their own calendar entries', () => {
  const uid = (publicUrl) => /UID:(\S+)/.exec(eventIcs({ config: { tierA: { publicUrl } }, eventId: 'webinar', event: EVENT, meeting: null, now: new Date(NOW) }))[1];
  assert.notEqual(uid('https://example.org/one/'), uid('https://example.org/two/'));
});

test('the cancel link of a Spanish email opens its page in Spanish, up to the answer', async () => {
  const site = setup({ siteConfig: config({ contentLanguages: { default: 'en', available: ['en', 'es'] } }) });
  await site.signUp({ language: 'es' });
  const link = new URL(/https:\S+cancel-signup\S+/.exec(site.sent[0].text)[0]);
  const query = Object.fromEntries(link.searchParams);
  assert.deepEqual(query, { ...site.link(), lang: 'es' });
  const shown = await site.cancel('GET', query);
  assert.match(shown.body, /<html lang="es">/);
  assert.match(shown.body, /Cancelar mi inscripción/);
  assert.match(shown.body, /action="\?s=[0-9a-f]{64}&amp;t=[0-9a-f]{64}&amp;lang=es"/);
  assert.match((await site.cancel('POST', query)).body, /Tu inscripción está cancelada/);
  assert.equal(site.registered(), 0);
  const wrong = await site.cancel('GET', { ...query, t: 'b'.repeat(64) });
  assert.deepEqual([wrong.statusCode, /Este enlace no es válido/.test(wrong.body)], [400, true]);
});

test('a wrong or missing cancel token changes nothing', async () => {
  const site = setup();
  await site.signUp();
  const { s } = site.link();
  for (const query of [{ s, t: 'b'.repeat(64) }, { s }, { s: 'c'.repeat(64), t: 'b'.repeat(64) }, { s: [s], t: 'x' }, undefined]) {
    assert.equal((await site.cancel('POST', query)).statusCode, 400);
  }
  assert.equal(site.registered(), 1);
});

test('the status names open, full and closed, and no other event detail', async () => {
  const site = setup({ event: { capacity: 1 } });
  assert.deepEqual((await site.status()).body, { state: 'open' });
  await site.signUp();
  assert.deepEqual((await site.status()).body, { state: 'full' });
  site.at(Date.parse(EVENT.endsAt));
  assert.deepEqual((await site.status()).body, { state: 'closed' });
  assert.equal((await site.status('gone')).statusCode, 404);
});

test('a site whose default language is Spanish sends the Spanish email', async () => {
  const site = setup({ siteConfig: config({ contentLanguages: { default: 'es', available: ['en', 'es'] } }) });
  await site.signUp();
  assert.match(site.sent[0].subject, /^Tienes tu lugar: /);
  assert.match(site.sent[0].text, /Cuándo: jueves, 14 de enero de 2027/);
});

test('a Spanish email names the event in Spanish, and keeps an English field that has no Spanish words', async () => {
  const site = setup({
    event: { translations: { es: { title: 'Registros y respuestas' } } },
    siteConfig: config({ contentLanguages: { default: 'en', available: ['en', 'es'] } }),
  });
  await site.signUp({ language: 'es' });
  assert.equal(site.sent[0].subject, 'Tienes tu lugar: Registros y respuestas');
  assert.match(site.sent[0].logSubject, /Records, requests & replies$/);
  const file = Buffer.from(site.sent[0].attachments[0].content, 'base64').toString('utf8');
  assert.match(file, /^URL:https:\/\/events\.example\.org\/events\/webinar\?lang=es\r$/m, 'the calendar entry opens the page in the same language');
  const query = { ...site.link(), lang: 'es' };
  assert.match((await site.cancel('GET', query)).body, /¿Quieres dejar tu lugar en Registros y respuestas\?/);
  assert.match((await site.cancel('POST', query)).body, /Ya no tienes un lugar en Registros y respuestas\./);
  assert.match((await site.cancel('GET', site.link())).body, /Records, requests &amp; replies/);
});

test('every email uses the language of the first sign-up page, and a repeat by anybody does not change it', async () => {
  for (const [first, other, subject] of [['es', 'en', /^Tienes tu lugar: /], ['en', 'es', /^You are signed up: /]]) {
    const site = setup({ event: { capacity: 2 }, siteConfig: config({ contentLanguages: { default: other, available: ['en', 'es'] } }) });
    await site.signUp({ language: first });
    await site.signUp({ language: other, submissionKey: 'key-00000002' });
    await site.signUp({ email: 'bo@example.org', submissionKey: 'key-00000003', language: other });
    await site.signUp({ language: other, submissionKey: 'key-00000004' }); // full now
    assert.equal(site.signup().language, first);
    const mails = site.sent.filter(({ to }) => to === 'ada@example.org');
    assert.equal(mails.length, 3);
    for (const mail of mails) {
      assert.match(mail.subject, subject);
      assert.ok(mail.text.includes(`https://events.example.org/events/webinar?lang=${first}`));
    }
  }
});

test('a language that the site does not offer, or that is no language, gives the default', async () => {
  const site = setup();
  await site.signUp({ language: 'es' });
  await site.signUp({ email: 'bo@example.org', submissionKey: 'key-00000002', language: { es: true } });
  for (const mail of site.sent) {
    assert.match(mail.subject, /^You are signed up: /);
    assert.doesNotMatch(mail.text, /lang=/);
  }
  assert.equal(site.signup('bo@example.org').language, null);
});

test('the email names the event and the organizer, and never the conference of the site', async () => {
  const conference = {
    name: 'Example Summit 2027', days: [{ date: '2027-03-15' }, { date: '2027-03-16' }], venue: { name: 'Riverside Hall' },
    contentLanguages: { default: 'en', available: ['en', 'es'] },
  };
  const site = setup({ siteConfig: {
    ...config(conference), organizer: { name: 'Example newsroom' },
    emailLogo: { path: 'theme/logo.png', width: 400, height: 100 },
  } });
  await site.signUp();
  await site.signUp({ email: 'bo@example.org', submissionKey: 'key-00000002', language: 'es' });
  for (const mail of site.sent) {
    assert.deepEqual(mail.from, { email: 'hello@example.org', name: 'Example newsroom' });
    assert.doesNotMatch(mail.subject + mail.text + mail.html, /Summit|March|marzo|Riverside|<img/);
    assert.match(mail.text, /\n--\nRecords, requests & replies\n(Hosted by|Organiza) Example newsroom\n/);
  }
});

test('an email that is still on its way is not reported as sent', async () => {
  const site = setup({ sendResult: new Promise(() => {}) });
  site.signUp();
  while (site.sent.length === 0) await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual((await site.signUp()).body, { ok: true, emailed: false });
  assert.equal(site.sent.length, 1);
});

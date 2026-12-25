'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createRequestEventEmailsHandler, createConfirmEventEmailsHandler, createGetEventEmailListHandler,
  createExportEventEmailListHandler, createDeleteEventEmailPersonHandler, sweepEventEmailRequests,
  internals: { REQUEST_TTL_MS, NETWORK_LIMIT, ADDRESS_LIMIT },
} = require('./subscribers.cjs');
const {
  SUBSCRIBERS, SUBSCRIBER_REQUESTS, SUPPRESSIONS, createEmailUnsubscribeHandler, recordSuppression, signUnsubscribe, suppressionIdFor,
} = require('../announcements/suppression.cjs');
const { createEmailCore, createDeliveryWebhookHandler } = require('../email/send.cjs');
const { createPostmarkProvider } = require('../email/providers/postmark.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const NOW = Date.parse('2027-01-10T12:00:00.000Z');
const ADA = 'ada@example.org';
const CONSENT = 'Send me emails from Example Press Club about its events. I can unsubscribe at any time.';
const siteConfig = (event = {}) => ({
  tierA: { publicUrl: 'https://events.example.org' },
  event: { name: 'Example Press Club', sender: { email: 'hello@example.org', name: 'Example' }, ...event },
  bootstrap: { staffEmails: ['staff@example.test'] },
  providers: { email: { provider: 'postmark', messageStream: 'outbound', announcementStream: 'news' } },
});

function setup({ lift = async () => ({ outcome: 'none' }), features = { events: true, eventEmails: true }, event = {}, organizer = null, docs = {}, sendResult = { status: 'sent', providerMessageId: 'm' } } = {}) {
  const db = makeFakeDb({
    'config/event': { name: 'Example Press Club' },
    'config/bootstrap': { staffEmails: ['staff@example.test'] },
    'config/features': features,
    ...docs,
  });
  const sent = [];
  const provider = { capabilities: {}, async send(message) { sent.push(message); return typeof sendResult === 'function' ? sendResult() : sendResult; } };
  const getConfig = async () => ({ ...siteConfig(event), organizer });
  const logged = [];
  const log = { error: (...args) => logged.push(args), warn() {}, info() {} };
  const { send } = createEmailCore({ db, provider, getConfig, sleep: async () => {}, log });
  let clock = NOW;
  const auth = { async verifyIdToken(token) { return { uid: token, email: `${token}@example.test`, email_verified: true }; } };
  const lifted = [];
  const getProvider = () => ({ async removeSuppression(...args) { lifted.push(args); return lift(); } });
  const deps = { db, auth, getConfig, getProvider, sendEmail: send, now: () => clock, log };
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
  const site = {
    db, sent, logged, lifted,
    at(ms) { clock = ms; },
    ask: (body = {}, ip = '203.0.113.5') => call(createRequestEventEmailsHandler, {
      method: 'POST', headers: { 'x-forwarded-for': ip }, body: { email: ADA, language: 'en', submissionKey: 'key-00000001', ...body },
    }),
    open: (method, query) => call(createConfirmEventEmailsHandler, { method, query }),
    /** The link as the person finds it in an email. */
    link: (mail = sent.at(-1)) => Object.fromEntries(new URL(mail.text.match(/https:\S+confirm-emails\S+/)[0]).searchParams),
    async join(email = ADA, key = 'key-00000001') { await site.ask({ email, submissionKey: key }); return site.open('POST', site.link()); },
    async unsubscribe(email = ADA) {
      const key = 'ab'.repeat(32);
      const rid = suppressionIdFor(email);
      await db.collection('announcement_sends').doc('send-00000001').set({ unsubscribeKey: key });
      return call(createEmailUnsubscribeHandler, { method: 'POST', query: { s: 'send-00000001', r: rid, t: signUnsubscribe(key, 'send-00000001', rid) } });
    },
    staff: (create, body = {}, who = 'staff') => call(create, { method: 'POST', headers: { authorization: `Bearer ${who}` }, body }),
    person: (email = ADA) => db.read(SUBSCRIBERS, suppressionIdFor(email)),
    request: (email = ADA) => db.read(SUBSCRIBER_REQUESTS, suppressionIdFor(email)),
    suppressed: (email = ADA) => Boolean(db.read(SUPPRESSIONS, suppressionIdFor(email))),
  };
  return site;
}

test('an address joins only after a press on the page behind the link, with the words and the time', async () => {
  const site = setup();
  const asked = await site.ask({ email: ' Ada@Example.org ' });
  assert.deepEqual([asked.statusCode, asked.body], [200, { ok: true, emailed: true }]);
  assert.equal(site.person(), undefined);
  const [mail] = site.sent;
  assert.deepEqual([mail.to, mail.subject], [ADA, 'Confirm your email: events from Example Press Club']);
  assert.ok(mail.text.includes('https://events.example.org/tickets/confirm-emails?r='));

  const page = await site.open('GET', site.link());
  assert.equal(page.statusCode, 200);
  assert.ok(page.body.includes(CONSENT) && page.body.includes('<button type="submit">Get event emails</button>'));
  assert.equal(site.person(), undefined, 'a mail scanner that opens the link adds nobody');

  site.at(NOW + 60_000);
  const joined = await site.open('POST', site.link());
  assert.match(joined.body, /You are on the list/);
  const person = site.person();
  assert.deepEqual([person.email, person.consent, person.language, new Date(person.confirmedAt).getTime()], [ADA, CONSENT, 'en', NOW + 60_000]);
  assert.equal(site.request(), undefined);
  assert.match((await site.open('POST', site.link())).body, /You are on the list/, 'a second press is not an error');
});

test('a person who unsubscribed leaves the list, and comes back only by a new confirmation', async () => {
  const site = setup();
  await site.join();
  const oldLink = site.link();
  await site.ask({ submissionKey: 'key-00000002' });
  const waitingLink = site.link();
  await site.unsubscribe();
  assert.deepEqual([site.person(), site.request(), site.suppressed()], [undefined, undefined, true]);
  for (const link of [oldLink, waitingLink]) assert.equal((await site.open('POST', link)).statusCode, 400);
  assert.deepEqual([site.person(), site.suppressed()], [undefined, true]);

  await site.ask({ submissionKey: 'key-00000003' });
  assert.equal(site.suppressed(), true, 'a request alone lifts nothing');
  await site.open('POST', site.link());
  assert.deepEqual([site.person().email, site.suppressed()], [ADA, false]);
  const rows = (await site.db.collection('admin_logs').get()).docs.map((doc) => doc.data());
  assert.equal(rows.filter(({ action }) => action === 'confirmEventEmails').length, 1);
  assert.ok(!JSON.stringify(rows).includes(ADA));
});

test('an unsubscribe removes a person whose opt-out was already recorded', async () => {
  const site = setup();
  await site.join();
  await site.db.collection(SUPPRESSIONS).doc(suppressionIdFor(ADA)).set({ via: 'link' });
  await site.unsubscribe();
  assert.equal(site.person(), undefined);
});

test('recording an opt-out also ends a link that waits, so a confirmation at that moment cannot remove it', async () => {
  const site = setup();
  await site.ask();
  const link = site.link();
  await recordSuppression({ db: site.db, id: suppressionIdFor(ADA), via: 'provider' });
  assert.equal((await site.open('POST', link)).statusCode, 400);
  assert.deepEqual([site.person(), site.suppressed()], [undefined, true]);
});

test('a provider report of an old opt-out, late or twice, changes nothing the person asked for since', async () => {
  const site = setup();
  await site.join();
  const report = () => recordSuppression({ db: site.db, id: suppressionIdFor(ADA), via: 'provider', at: NOW + 1000 });
  await report();
  assert.deepEqual([site.person(), site.suppressed()], [undefined, true]);
  site.at(NOW + 2000);
  await site.ask({ submissionKey: 'key-00000002' });
  await report();
  assert.equal(site.suppressed(), true);
  assert.equal((await site.open('POST', site.link())).statusCode, 200);
  await report();
  assert.deepEqual([site.person().email, site.suppressed()], [ADA, false]);
});

test('a new address, a person on the list and a person who unsubscribed get the same answer and the same email', async () => {
  const site = setup();
  await site.join('on@example.org', 'key-00000001');
  await site.join('off@example.org', 'key-00000002');
  await site.unsubscribe('off@example.org');
  site.sent.length = 0;
  const answers = [];
  for (const [n, email] of ['new@example.org', 'on@example.org', 'off@example.org'].entries()) {
    answers.push(await site.ask({ email, submissionKey: `key-1000000${n}` }));
  }
  for (const { statusCode, body } of answers) assert.deepEqual([statusCode, body], [200, { ok: true, emailed: true }]);
  assert.deepEqual(site.sent.map(({ to, text, html, ...mail }) => mail.subject), Array(3).fill('Confirm your email: events from Example Press Club'));
});

test('one address gets few emails in a week, whoever asks and whatever +tag they add', async () => {
  const site = setup();
  await site.join();
  await site.unsubscribe();
  site.sent.length = 0;
  // The join above used one of the week's requests.
  for (let n = 1; n < ADDRESS_LIMIT.max; n += 1) assert.equal((await site.ask({ submissionKey: `key-2000000${n}` }, `203.0.113.${n}`)).statusCode, 200);
  assert.equal((await site.ask({ email: 'ada+x@example.org', submissionKey: 'key-30000001' }, '198.51.100.1')).statusCode, 429);
  assert.equal((await site.ask({ submissionKey: 'key-30000002' }, '198.51.100.2')).body.error.code, 'rate-limited');
  assert.equal(site.sent.length, ADDRESS_LIMIT.max - 1);
  site.at(NOW + ADDRESS_LIMIT.windowMs);
  assert.equal((await site.ask({ submissionKey: 'key-30000003' }, '198.51.100.3')).statusCode, 200);
});

test('one network has a limit', async () => {
  const site = setup();
  for (let n = 0; n < NETWORK_LIMIT.max; n += 1) await site.ask({ email: `p${n}@example.org`, submissionKey: `key-000000${n + 10}` });
  assert.equal((await site.ask({ email: 'last@example.org', submissionKey: 'key-99999999' })).statusCode, 429);
});

test('every link sent for one request works, and a link stops after 7 days', async () => {
  const site = setup();
  await site.ask();
  const first = site.link();
  await site.ask({ submissionKey: 'key-00000002' });
  assert.deepEqual(site.link(), first);
  site.at(NOW + REQUEST_TTL_MS);
  assert.equal((await site.open('POST', first)).statusCode, 400);
  assert.equal(site.person(), undefined);
});

test('the same submission again sends one email', async () => {
  const site = setup();
  await Promise.all([site.ask(), site.ask()]);
  assert.equal(site.sent.length, 1);
});

test('either switch off stops requests and confirmations, and unsubscribing still works', async () => {
  for (const features of [{ events: true }, { eventEmails: true }]) {
    const site = setup();
    await site.join('on@example.org');
    await site.ask({ submissionKey: 'key-00000002' });
    await site.db.collection('config').doc('features').set(features);
    assert.equal((await site.ask({ submissionKey: 'key-00000003' })).statusCode, 404);
    assert.equal((await site.open('GET', site.link())).statusCode, 409);
    assert.equal((await site.open('POST', site.link())).statusCode, 409);
    assert.equal(site.person(), undefined);
    await site.unsubscribe('on@example.org');
    assert.equal(site.person('on@example.org'), undefined);
  }
});

test('a historical demo stores nothing', async () => {
  const site = setup({ docs: { 'config/event': { name: 'Example Press Club', historicalDemo: true } } });
  assert.notEqual((await site.ask()).statusCode, 200);
  assert.deepEqual([site.request(), site.sent.length], [undefined, 0]);
});

test('bad input is refused, and a filled honeypot gets the normal answer and stores nothing', async () => {
  const site = setup();
  for (const body of [{ email: 'no' }, { email: 7 }, { submissionKey: 'short' }]) assert.equal((await site.ask(body)).statusCode, 400);
  assert.deepEqual((await site.ask({ honeypot: 'x' })).body, { ok: true, emailed: true });
  assert.deepEqual([site.request(), site.sent.length], [undefined, 0]);
  const r = suppressionIdFor(ADA);
  for (const query of [{}, { r, t: 'x' }, { r, t: 'f'.repeat(64) }, { r: [r], t: 'f'.repeat(64) }]) {
    assert.equal((await site.open('POST', query)).statusCode, 400);
  }
});

test('an email that the provider refuses is reported, and a new try sends it', async () => {
  let refuse = true;
  const site = setup({ sendResult: () => (refuse ? { status: 'failed', error: 'refused' } : { status: 'sent', providerMessageId: 'm' }) });
  assert.deepEqual((await site.ask()).body, { ok: true, emailed: false });
  refuse = false;
  assert.deepEqual((await site.ask({ submissionKey: 'key-00000002' })).body, { ok: true, emailed: true });
});

test('neither the email log nor the error log holds the link', async () => {
  const site = setup();
  await site.ask();
  const { t } = site.link();
  const rows = (await site.db.collection('sent_emails').get()).docs.map((doc) => doc.data());
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify([rows, site.logged]).includes(t));
});

test('the words, the pages and the email name the organizer, not a conference that lent the site its name', async () => {
  const site = setup({
    organizer: { name: 'Example Reporters Guild' },
    event: { name: 'Example Summit', legal: { operatorName: 'Example Summit LLC' }, startDate: '2027-06-01', endDate: '2027-06-02', venue: { name: 'Summit Hall' } },
  });
  await site.ask();
  const [mail] = site.sent;
  assert.equal(mail.subject, 'Confirm your email: events from Example Reporters Guild');
  assert.match(String(mail.from?.name ?? mail.from), /Example Reporters Guild/);
  assert.doesNotMatch(mail.html + mail.text, /Summit/);
  const waiting = await site.open('GET', site.link());
  const joined = await site.open('POST', site.link());
  const consent = 'Send me emails from Example Reporters Guild about its events. I can unsubscribe at any time.';
  assert.ok(waiting.body.includes(consent));
  assert.match(joined.body, /Example Reporters Guild will email you about its events/);
  assert.equal(site.person().consent, consent);
});

test('the email follows the language of the form when the site offers it', async () => {
  const site = setup({ event: { contentLanguages: { default: 'en', available: ['en', 'es'] } } });
  await site.ask({ language: 'es' });
  assert.equal(site.sent[0].subject, 'Confirma tu correo: eventos de Example Press Club');
  await site.open('POST', site.link());
  assert.deepEqual([site.person().language, site.person().consent], ['es', 'Quiero recibir correos de Example Press Club sobre sus eventos. Puedo dejar de recibirlos en cualquier momento.']);
  const english = setup();
  await english.ask({ language: 'es' });
  assert.equal(english.request().language, 'en');
});

test('staff read, export and delete, with no token in any answer', async () => {
  const site = setup({ event: { timezone: 'Pacific/Auckland' } });
  await site.join('zoe@example.org', 'key-00000001');
  site.at(NOW + 1000);
  await site.join(ADA, 'key-00000002');
  await site.ask({ email: 'waiting@example.org', submissionKey: 'key-00000003' });
  const list = await site.staff(createGetEventEmailListHandler);
  assert.deepEqual(list.body.subscribers.map(({ email, ...rest }) => [email, Object.keys(rest)]), [
    ['zoe@example.org', ['id', 'confirmedAt', 'emailBlock']], [ADA, ['id', 'confirmedAt', 'emailBlock']],
  ]);
  const file = await site.staff(createExportEventEmailListHandler);
  assert.equal(file.body.csv, '\uFEFF"Email","Confirmed at (Pacific/Auckland)"\r\n"zoe@example.org","2027-01-11 01:00:00"\r\n"ada@example.org","2027-01-11 01:00:01"\r\n');
  assert.deepEqual([file.body.filename, file.body.rowCount], ['event-email-list-2027-01-10.csv', 2]);

  const subscriberId = suppressionIdFor(ADA);
  for (let n = 0; n < 2; n += 1) assert.equal((await site.staff(createDeleteEventEmailPersonHandler, { subscriberId })).statusCode, 200);
  assert.deepEqual([site.person(), site.suppressed()], [undefined, false]);
  assert.equal((await site.open('POST', site.link(site.sent[1]))).statusCode, 400, 'the old link does not put the person back');
  const rows = (await site.db.collection('admin_logs').get()).docs.map((doc) => doc.data());
  assert.deepEqual(rows.map(({ action }) => action).sort(), ['delete-event-email-person', 'export-event-email-list']);
  assert.ok(!JSON.stringify(rows).includes(ADA));
});

test('nobody below staff can read, export or delete, and a bad id is refused', async () => {
  const site = setup();
  await site.join();
  for (const create of [createGetEventEmailListHandler, createExportEventEmailListHandler, createDeleteEventEmailPersonHandler]) {
    assert.equal((await site.staff(create, { subscriberId: suppressionIdFor(ADA) }, 'attendee')).statusCode, 403);
  }
  assert.ok(site.person());
  assert.equal((await site.staff(createDeleteEventEmailPersonHandler, { subscriberId: '../x' })).statusCode, 400);
});

test('the sweep deletes old requests and limits, and nobody on the list', async () => {
  const site = setup();
  await site.join('on@example.org');
  await site.ask({ submissionKey: 'key-00000002' });
  const limits = async () => (await site.db.collection('event_email_rate_limits').get()).docs.length;
  await sweepEventEmailRequests({ db: site.db, now: () => NOW + REQUEST_TTL_MS });
  assert.ok(site.request() && await limits() > 0);
  await sweepEventEmailRequests({ db: site.db, now: () => NOW + REQUEST_TTL_MS + 1 });
  assert.deepEqual([site.request(), await limits(), site.person('on@example.org').email], [undefined, 0, 'on@example.org']);
});

test('the block that Postmark keeps goes only after the person confirms again', async () => {
  const site = setup({ lift: async () => ({ outcome: 'removed' }) });
  await site.db.collection(SUPPRESSIONS).doc(suppressionIdFor(ADA)).set({ via: 'provider' });
  await site.ask();
  await site.open('GET', site.link());
  assert.deepEqual(site.lifted, [], 'neither the request nor opening the link lifts it');
  assert.match((await site.open('POST', site.link())).body, /<h1>You are on the list<\/h1>/);
  assert.deepEqual(site.lifted, [['news', ADA, { askedAt: NOW }]]);
  assert.equal(site.person().emailBlock, null);
  await site.open('POST', site.link());
  assert.equal(site.lifted.length, 1, 'an old link lifts no later block');
  const rows = (await site.db.collection('admin_logs').get()).docs.map((doc) => doc.data());
  assert.deepEqual(rows.map(({ details }) => details), [{ suppression: 'removed' }, { provider: 'removed' }]);
  assert.ok(!JSON.stringify(rows).includes(ADA));
});

test('a block that stays is said to the person, in their language, and to staff', async () => {
  const site = setup({ lift: async () => ({ outcome: 'refused' }), event: { contentLanguages: { default: 'en', available: ['en', 'es'] } } });
  await site.ask({ language: 'es' });
  const waiting = (await site.open('GET', site.link())).body;
  assert.ok(waiting.includes('<html lang="es">') && waiting.includes('Confirma tu dirección de correo') && waiting.includes('Quiero recibir correos'));
  const page = (await site.open('POST', site.link())).body;
  assert.match(page, /es posible que no recibas nuestros correos/);
  assert.ok(!page.includes('<form'), 'trying again cannot help');
  assert.match((await site.open('GET', site.link())).body, /es posible que no recibas nuestros correos/);
  const list = await site.staff(createGetEventEmailListHandler);
  assert.deepEqual(list.body.subscribers.map(({ email, emailBlock }) => [email, emailBlock]), [[ADA, 'refused']]);
});

test('without an answer from Postmark the person is on the list and can try again', async () => {
  let answer = () => { throw new Error('offline'); };
  const site = setup({ lift: async () => answer() });
  await site.ask();
  const page = (await site.open('POST', site.link())).body;
  assert.match(page, /may not reach you yet/);
  assert.match(page, /<button type="submit">Try again<\/button>/);
  assert.equal(site.person().emailBlock, 'unknown');
  await site.open('GET', site.link());
  assert.equal(site.lifted.length, 1);
  answer = () => ({ outcome: 'removed' });
  assert.match((await site.open('POST', site.link())).body, /<h1>You are on the list<\/h1>/);
  assert.equal(site.person().emailBlock, null);
});

test('an opt-out that Postmark reports takes the person off the list and out of the file', async () => {
  const site = setup();
  await site.join();
  await site.db.collection('sent_emails').doc('row').set({ to: ADA, source: 'announcement', providerMessageId: 'pm-1' });
  const provider = createPostmarkProvider({ env: { EMAIL_PROVIDER_API_KEY: 'token', EMAIL_WEBHOOK_BASIC_AUTH: 'hook:pass' } });
  const body = {
    RecordType: 'SubscriptionChange', MessageID: 'pm-1', Recipient: ADA, SuppressSending: true,
    SuppressionReason: 'ManualSuppression', Origin: 'Recipient', ChangedAt: new Date(NOW + 1000).toISOString(),
  };
  const res = { status(code) { this.statusCode = code; return this; }, set() { return this; }, send() { return this; }, json() { return this; }, end() { return this; } };
  await createDeliveryWebhookHandler({ db: site.db, provider, now: () => NOW + 2000, log: { error() {}, warn() {}, info() {} } })({
    method: 'POST', rawBody: Buffer.from(JSON.stringify(body)), body,
    headers: { authorization: `Basic ${Buffer.from('hook:pass').toString('base64')}` },
  }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual((await site.staff(createGetEventEmailListHandler)).body.subscribers, []);
  assert.equal((await site.staff(createExportEventEmailListHandler)).body.rowCount, 0);
});

test('trying again never undoes an unsubscribe made after the confirmation', async () => {
  let answer;
  const site = setup({ lift: async () => { if (!answer) throw new Error('offline'); return answer; } });
  await site.join();
  const retry = async () => (await site.open('POST', site.link(site.sent[0]))).body;
  site.at(NOW + 5000);
  await site.ask({ submissionKey: 'key-00000002' });
  answer = { outcome: 'newer', at: NOW + 6000 };
  // Nothing says that the person is off the list while they are still on it.
  const { runTransaction } = site.db;
  site.db.runTransaction = async () => { throw new Error('busy'); };
  assert.match(await retry(), /Try again/);
  site.db.runTransaction = runTransaction;
  assert.ok(site.person());

  assert.match(await retry(), /You are not on the list/);
  assert.deepEqual(site.lifted.at(-1)[2], { askedAt: NOW }, 'measured from the confirmation, not from this press');
  assert.deepEqual([site.person(), site.suppressed()], [undefined, true]);
  assert.equal((await site.open('POST', site.link())).statusCode, 400, 'a request from before the unsubscribe is void');

  site.at(NOW + 7000);
  await site.ask({ submissionKey: 'key-00000003' });
  answer = { outcome: 'removed' };
  assert.match((await site.open('POST', site.link())).body, /<h1>You are on the list<\/h1>/, 'a new confirmation still works');
});

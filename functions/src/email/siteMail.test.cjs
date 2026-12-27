'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmailCore } = require('./send.cjs');
const { createPostmarkProvider } = require('./providers/postmark.cjs');
const { CONTACT_HEADER, checkSiteMail, createReceiveSiteMailHandler, internals } = require('./siteMail.cjs');

const HELLO = 'hello@summit.eventrunner.org';
const AUTH = 'project:secret';
const NOW = Date.parse('2027-01-05T12:00:00Z');

/** The real send core and Postmark adapter over a fake Firestore and a fake Postmark. */
function setup({ recipients, owners = ['owner@example.org'], support = ['help@example.net'], event = {}, answers = [] } = {}) {
  const docs = new Map([
    ['config/event', { name: 'Example Summit', sender: { email: HELLO, name: 'Example Summit', replyTo: 'reply@example.org' }, legal: { postalAddressHtml: '1 Main St' }, ...event }],
    ['config/bootstrap', { adminEmails: [...owners, ...support], supportAdminEmails: support }],
    ...(recipients ? [['config/mail', { recipients }]] : []),
  ]);
  let added = 0;
  const db = {
    collection: (name) => ({
      doc: (id) => {
        const key = `${name}/${id}`;
        return {
          get: async () => ({ exists: docs.has(key), data: () => docs.get(key) }),
          create: async (data) => {
            if (docs.has(key)) throw Object.assign(new Error('exists'), { code: 6 });
            docs.set(key, data);
          },
          update: async (data) => { docs.set(key, { ...docs.get(key), ...data }); },
        };
      },
      add: async (data) => { docs.set(`${name}/added${added += 1}`, data); },
    }),
  };
  const sent = [];
  const logged = [];
  const note = (...parts) => logged.push(JSON.stringify(parts));
  const log = { info: note, warn: note, error: note };
  const clock = { now: NOW };
  const provider = createPostmarkProvider({
    env: { EMAIL_PROVIDER_API_KEY: 'token', EMAIL_WEBHOOK_BASIC_AUTH: AUTH },
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      const answer = answers.length ? answers.shift() : 200;
      const { status = answer, code = 0, throws } = typeof answer === 'function' ? answer(body) : { status: answer };
      if (throws) throw new Error('socket closed');
      if (status === 200) sent.push(body);
      return new Response(JSON.stringify({ MessageID: `out-${sent.length}`, ErrorCode: code, Message: 'private words' }), { status });
    },
  });
  const getConfig = async () => ({ event: docs.get('config/event') });
  const { send } = createEmailCore({ db, provider, getConfig, sleep: async () => {}, log });
  const handler = createReceiveSiteMailHandler({ db, provider, getConfig, sendEmail: send, now: () => clock.now, log });
  async function receive(body, auth = AUTH) {
    const res = { headers: {}, set(name, value) { this.headers[name] = value; }, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; } };
    const raw = Buffer.from(JSON.stringify(body));
    await handler({ method: 'POST', body, rawBody: raw, headers: { authorization: `Basic ${Buffer.from(auth).toString('base64')}` } }, res);
    return res;
  }
  return { docs, db, sent, logged, clock, receive, provider };
}

function inbound({ headers = {}, from = { Email: 'jane@reader.example', Name: 'Jane Reader' }, ...fields } = {}) {
  return {
    MessageID: 'in-1', OriginalRecipient: HELLO, FromFull: from, ReplyTo: '', Subject: 'A question about parking',
    TextBody: 'Where do I park?', HtmlBody: '<html><body class="x"><p>Where do I park?</p></body></html>',
    Headers: Object.entries({ 'X-Spam-Status': 'No', 'Received-SPF': 'Pass (sender)', ...headers }).map(([Name, Value]) => ({ Name, Value })),
    Attachments: [], ...fields,
  };
}

const to = (site) => site.sent.map((mail) => mail.To);
const inactive = { status: 422, code: 406 };

test('an email reaches each person on the list as a new email that answers the sender', async () => {
  const site = setup({ recipients: ['ana@example.org', 'ben@example.org'] });
  assert.equal((await site.receive(inbound())).statusCode, 200);
  assert.deepEqual(to(site), ['ana@example.org', 'ben@example.org']);
  const [mail] = site.sent;
  assert.equal(mail.From, `Jane Reader via Example Summit <${HELLO}>`);
  assert.equal(mail.ReplyTo, 'jane@reader.example');
  assert.equal(mail.Subject, 'A question about parking');
  assert.equal(mail.TextBody, `Jane Reader (jane@reader.example) wrote to ${HELLO}. Reply to this email to answer.\n\nWhere do I park?`);
  assert.match(mail.HtmlBody, /^<html><body class="x"><p style="[^"]+">Jane Reader \(jane@reader\.example\) wrote to/);
  assert.ok(mail.HtmlBody.endsWith('<p>Where do I park?</p></body></html>'), 'no postal address goes under a person\'s email');
  assert.deepEqual(mail.Headers, [{ Name: 'X-Event-Runner-Forwarded', Value: '1' }]);
});

test('with no list the Owners get the email, and the support operators do not', async () => {
  const site = setup();
  assert.equal((await site.receive(inbound())).statusCode, 200);
  assert.deepEqual(to(site), ['owner@example.org']);
});

test('when Postmark takes none of the listed addresses, the Owners get the email', async () => {
  const site = setup({ recipients: ['gone@example.org'], answers: [() => inactive] });
  assert.equal((await site.receive(inbound())).statusCode, 200);
  assert.deepEqual(to(site), ['owner@example.org']);
});

test('one dead address does not stop the others, and does not ask for a repeat', async () => {
  const site = setup({ recipients: ['gone@example.org', 'ana@example.org'], answers: [() => inactive] });
  assert.equal((await site.receive(inbound())).statusCode, 200);
  assert.deepEqual(to(site), ['ana@example.org']);
});

test('an address on the site\'s own host is never a destination', async () => {
  const site = setup({ recipients: [HELLO] });
  await site.receive(inbound());
  assert.deepEqual(to(site), ['owner@example.org']);
});

test('a repeat of the same webhook sends nothing again', async () => {
  const site = setup();
  await site.receive(inbound());
  assert.equal((await site.receive(inbound())).statusCode, 200);
  assert.equal(site.sent.length, 1);
});

test('a failed send answers 503, and the repeat reaches only the person who missed it', async () => {
  const site = setup({ recipients: ['ana@example.org', 'ben@example.org'], answers: [200, 500, 500, 500] });
  assert.equal((await site.receive(inbound())).statusCode, 503);
  assert.deepEqual(to(site), ['ana@example.org']);
  assert.equal((await site.receive(inbound())).statusCode, 200);
  assert.deepEqual(to(site), ['ana@example.org', 'ben@example.org']);
});

test('a lost answer is tried again, because a second copy is better than a lost email', async () => {
  const site = setup({ answers: [() => ({ throws: true })] });
  assert.equal((await site.receive(inbound())).statusCode, 503);
  assert.equal((await site.receive(inbound())).statusCode, 200);
  assert.equal(site.sent.length, 1);
});

test('a call that is still sending makes a repeat wait, and one that was cut off does not', async () => {
  const site = setup();
  await site.receive(inbound());
  const [key] = [...site.docs.keys()].filter((name) => name.startsWith('email_claims/'));
  const { acceptedAt, ...claim } = site.docs.get(key);
  site.docs.set(key, { ...claim, createdAt: new Date(NOW) });
  assert.equal((await site.receive(inbound())).statusCode, 503);
  assert.equal(site.sent.length, 1);
  site.clock.now = NOW + (internals.TIMEOUT_SECONDS + 1) * 1000;
  assert.equal((await site.receive(inbound())).statusCode, 200);
  assert.equal(site.sent.length, 2);
});

test('when nobody takes the email, Postmark is asked to send it again', async () => {
  const site = setup({ recipients: ['gone@example.org'], answers: [() => inactive, () => inactive] });
  assert.equal((await site.receive(inbound())).statusCode, 503);
  assert.equal((await setup({ owners: [] }).receive(inbound())).statusCode, 503);
});

test('mail that would start a loop is not forwarded', async () => {
  for (const [reason, message] of [
    ['forwarded before', inbound({ headers: { 'x-event-runner-forwarded': '1' } })],
    ['own mail', inbound({ from: { Email: HELLO, Name: 'Example Summit' }, ReplyTo: 'jane@reader.example' })],
    ['automatic reply', inbound({ headers: { 'Auto-Submitted': 'auto-replied (vacation)' } })],
    ['automatic reply', inbound({ headers: { 'X-Autoreply': 'yes' } })],
    ['bounce', inbound({ from: { Email: 'MAILER-DAEMON@mx.example', Name: '' } })],
    ['bounce', inbound({ headers: { 'Return-Path': '<>' } })],
    ['another address', inbound({ OriginalRecipient: 'info@summit.eventrunner.org' })],
  ]) {
    const site = setup();
    const res = await site.receive(message);
    assert.deepEqual([res.statusCode, res.body.reason, site.sent.length], [200, reason, 0], reason);
  }
});

test('an automatic email that nobody replied with, such as a receipt, is forwarded', async () => {
  const site = setup();
  await site.receive(inbound({ headers: { 'Auto-Submitted': 'auto-generated' } }));
  assert.equal(site.sent.length, 1);
});

test('a contact form message to the site\'s own address reaches a person, who answers the visitor', async () => {
  const site = setup();
  await site.receive(inbound({ from: { Email: HELLO, Name: 'Example Summit' }, ReplyTo: 'visitor@reader.example', headers: { [CONTACT_HEADER]: '1' } }));
  const [mail] = site.sent;
  assert.equal(mail.ReplyTo, 'visitor@reader.example');
  assert.match(mail.TextBody, /^visitor@reader\.example wrote to/);
});

test('an answer goes to the Reply-To address when the sender names one, and the email says so', async () => {
  const site = setup();
  await site.receive(inbound({ ReplyTo: '"Desk" <desk@reader.example>' }));
  assert.equal(site.sent[0].ReplyTo, 'desk@reader.example');
  assert.match(site.sent[0].TextBody, /Reply to this email to answer at desk@reader\.example\./);
});

test('spam and a failed sender check are labelled, not dropped', async () => {
  const site = setup();
  await site.receive(inbound({ headers: { 'X-Spam-Status': 'Yes', 'Received-SPF': 'Softfail (x)' } }));
  assert.match(site.sent[0].TextBody, /looks like spam\.\nWarning: the sender could not be confirmed/);
  assert.match(site.sent[0].HtmlBody, /looks like spam/);
  assert.equal(site.sent[0].Subject, 'A question about parking');
});

test('a sender\'s name cannot add a header or HTML', async () => {
  const site = setup();
  await site.receive(inbound({ from: { Email: 'jane@reader.example', Name: 'Jane\r\nBcc: x@example.org <script>' }, Subject: 'One\r\nTwo' }));
  assert.ok(!/[\r\n]/.test(site.sent[0].From + site.sent[0].Subject));
  assert.ok(!site.sent[0].HtmlBody.includes('<script>'));
});

const file = (Name, bytes, extra = {}) => ({ Name, Content: Buffer.alloc(bytes, 1).toString('base64'), ContentType: 'image/png', ...extra });

test('files of any type go along, and an inline picture keeps its place', async () => {
  const site = setup();
  await site.receive(inbound({ Attachments: [file('Programa año 2027.xlsx', 9, { ContentID: '<pic@reader>' })] }));
  assert.deepEqual(site.sent[0].Attachments.map(({ Name, ContentID }) => [Name, ContentID]), [['Programa año 2027.xlsx', 'cid:pic@reader']]);
});

test('a file over the limit is named in the email, and the rest goes along', async () => {
  const site = setup();
  await site.receive(inbound({ Attachments: [file('big.mov', 8 * 1024 * 1024), file('small.png', 10)] }));
  assert.deepEqual(site.sent[0].Attachments.map(({ Name }) => Name), ['small.png']);
  assert.match(site.sent[0].TextBody, /One file could not be forwarded: big\.mov\./);
  assert.ok(Buffer.byteLength(JSON.stringify(site.sent[0])) < 10 * 1024 * 1024);
});

test('the largest set of files that fits stays under the limits of the send core and Postmark', async () => {
  const site = setup();
  await site.receive(inbound({ Attachments: Array.from({ length: 80 }, (_, n) => file(`${n}.png`, 100_000)) }));
  assert.ok(site.sent[0].Attachments.length > 65);
  assert.ok(Buffer.byteLength(JSON.stringify(site.sent[0])) < 10 * 1024 * 1024);
});

test('a very long email is cut, and says so', async () => {
  const site = setup();
  const long = 'é'.repeat(3 * 1024 * 1024);
  assert.equal((await site.receive(inbound({ TextBody: long, HtmlBody: long }))).statusCode, 200);
  assert.equal(site.sent[0].HtmlBody, undefined);
  assert.match(site.sent[0].TextBody, /formatted version[^\n]+\nThis email was too long/);
});

test('when Postmark refuses a file type, the email goes without its files and names them', async () => {
  const site = setup({ answers: [() => ({ status: 422, code: 411 })] });
  assert.equal((await site.receive(inbound({ Attachments: [file('setup.exe', 10)] }))).statusCode, 200);
  assert.equal(site.sent[0].Attachments, undefined);
  assert.match(site.sent[0].TextBody, /setup\.exe/);
});

test('nothing of the email is stored, and no log line holds an address or the subject', async () => {
  const site = setup({ recipients: ['gone@example.org', 'ana@example.org'], answers: [() => inactive] });
  await site.receive(inbound({ Attachments: [file('budget.pdf', 10)] }));
  await setup({ answers: [500, 500, 500] }).receive(inbound());
  const stored = JSON.stringify([...site.docs].filter(([key]) => !key.startsWith('config/')));
  assert.ok(stored.includes('ana@example.org'), 'the email log shows who got mail, as for every email');
  for (const secret of ['park', 'jane@', 'Jane', 'budget', 'private words']) assert.ok(!stored.includes(secret), secret);
  assert.ok(site.logged.length > 0);
  for (const line of site.logged) assert.doesNotMatch(line, /@|park|Jane/);
});

test('a closed site still passes mail on to its team', async () => {
  const site = setup({ event: { historicalDemo: true } });
  assert.equal((await site.receive(inbound())).statusCode, 200);
  assert.equal(site.sent.length, 1);
});

test('a call without the password, and a payload that is not an email, send nothing', async () => {
  const site = setup();
  assert.equal((await site.receive(inbound(), 'project:wrong')).statusCode, 401);
  assert.equal((await site.receive({ MessageID: 'x' })).statusCode, 400);
  assert.equal(site.sent.length, 0);
});

test('each email that Postmark still holds raises one alert, without an address', async () => {
  const site = setup();
  const provider = { listUndeliveredInbound: async () => [{ id: 'a', status: 'failed' }, { id: 'b', status: 'blocked' }] };
  assert.equal(await checkSiteMail({ db: site.db, provider, now: () => NOW }), 2);
  assert.equal(await checkSiteMail({ db: site.db, provider, now: () => NOW }), 0);
  const rows = [...site.docs].filter(([key]) => key.startsWith('system_errors/')).map(([, row]) => row);
  assert.deepEqual(rows.map((row) => [row.kind, row.resolved, row.alertedAt]), [['site-mail-failed', false, null], ['site-mail-failed', false, null]]);
  assert.match(rows[1].message, /spam score/);
});

test('the check reads every page of undelivered email', async () => {
  const asked = [];
  const provider = createPostmarkProvider({
    env: { EMAIL_PROVIDER_API_KEY: 'token' },
    fetchImpl: async (address) => {
      const query = new URL(address).searchParams;
      asked.push([query.get('status'), query.get('offset')]);
      const left = query.get('status') === 'failed' ? 501 - Number(query.get('offset')) : 0;
      return new Response(JSON.stringify({ InboundMessages: Array.from({ length: Math.min(left, 500) }, (_, n) => ({ MessageID: `${query.get('offset')}-${n}` })) }));
    },
  });
  assert.equal((await provider.listUndeliveredInbound()).length, 501);
  assert.deepEqual(asked, [['failed', '0'], ['failed', '500'], ['blocked', '0']]);
  const refused = createPostmarkProvider({ env: { EMAIL_PROVIDER_API_KEY: 'token' }, fetchImpl: async () => new Response('{}', { status: 401 }) });
  await assert.rejects(refused.listUndeliveredInbound(), /answered 401/);
});

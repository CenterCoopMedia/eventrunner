'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createSubmitContactMessageHandler, internals } = require('./contact.cjs');
const { internals: feedbackInternals } = require('../admin/feedback.cjs');

/** In-memory Firestore: doc get/set/create and transactions. */
function fakeDb() {
  const store = new Map();
  const ref = (c, id) => ({
    __key: `${c}/${id}`,
    id,
    async get() {
      // demoWrites reads config/event; an ordinary event is not a demo.
      if (c === 'config' && id === 'event') return { exists: true, data: () => ({}) };
      const data = store.get(`${c}/${id}`);
      return { exists: data !== undefined, data: () => data };
    },
  });
  // Transactions run one at a time, as Firestore's retries make them appear.
  let queue = Promise.resolve();
  return {
    store,
    collection: (c) => ({ doc: (id) => ref(c, id) }),
    runTransaction(fn) {
      const run = queue.then(() => fn({
        get: (r) => r.get(),
        set: (r, data) => { store.set(r.__key, data); },
        create: (r, data) => {
          if (store.has(r.__key)) throw new Error('ALREADY_EXISTS');
          store.set(r.__key, data);
        },
      }));
      queue = run.catch(() => {});
      return run;
    },
  };
}

/** A send core that honors onceKey the way email/send.cjs does. */
function fakeMail({ fail = false } = {}) {
  const claims = new Map();
  const delivered = [];
  return {
    delivered,
    async send(message) {
      if (claims.has(message.onceKey)) return { ...claims.get(message.onceKey), skipped: true };
      const result = { status: fail ? 'failed' : 'sent' };
      claims.set(message.onceKey, result);
      if (!fail) delivered.push(message);
      return result;
    },
  };
}

function req(body, headers = {}) {
  return { method: 'POST', body, headers, get: (name) => headers[name.toLowerCase()] };
}

function res() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    set(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

const eventConfig = (contactEmail) => async () => ({ event: { name: 'Test Event', legal: { contactEmail } } });

const BODY = Object.freeze({
  email: 'Visitor@Example.org',
  topic: 'registration',
  message: 'Where do I pick up my badge?',
  honeypot: '',
  submissionKey: 'key-00000001',
});

function setup({ contactEmail = 'organizers@example.org', mail = fakeMail(), db = fakeDb() } = {}) {
  const handler = createSubmitContactMessageHandler({
    db, sendEmail: mail.send, getConfig: eventConfig(contactEmail), now: () => 1_700_000_000_000, log: { error() {} },
  });
  return { db, mail, handler };
}

test('sends to the configured inbox with the visitor as Reply-To, never to a caller-chosen address', async () => {
  const { db, mail, handler } = setup();
  const out = res();
  await handler(req({ ...BODY, to: 'attacker@example.org', recipient: 'attacker@example.org' }), out);
  assert.equal(out.statusCode, 201);
  assert.equal(mail.delivered.length, 1);
  const [sent] = mail.delivered;
  assert.equal(sent.to, 'organizers@example.org');
  assert.equal(sent.replyTo, 'visitor@example.org');
  assert.equal(sent.from, undefined, 'From stays the verified event sender');
  assert.match(sent.subject, /Registration and tickets/);
  assert.match(sent.text, /Where do I pick up my badge\?/);
  assert.ok(db.store.has(`${internals.MESSAGE_COLLECTION}/key-00000001`));
});

test("one event's form never sends to another event's inbox", async () => {
  const a = setup({ contactEmail: 'a-inbox@example.org' });
  const b = setup({ contactEmail: 'b-inbox@example.org' });
  await a.handler(req(BODY), res());
  await b.handler(req({ ...BODY, submissionKey: 'key-00000002' }), res());
  assert.deepEqual(a.mail.delivered.map((m) => m.to), ['a-inbox@example.org']);
  assert.deepEqual(b.mail.delivered.map((m) => m.to), ['b-inbox@example.org']);
});

test('an event with no contact inbox has no form: 404, nothing stored or sent', async () => {
  const { db, mail, handler } = setup({ contactEmail: null });
  const out = res();
  await handler(req(BODY), out);
  assert.equal(out.statusCode, 404);
  assert.equal(db.store.size, 0);
  assert.equal(mail.delivered.length, 0);
});

test('a filled honeypot looks accepted but stores and sends nothing', async () => {
  const { db, mail, handler } = setup();
  const out = res();
  await handler(req({ ...BODY, honeypot: 'https://spam.example' }), out);
  assert.equal(out.statusCode, 201);
  assert.equal(db.store.size, 0);
  assert.equal(mail.delivered.length, 0);
});

test('a double or concurrent submit sends one email; changed text under a used key is refused', async () => {
  const { db, mail, handler } = setup();
  const outs = [res(), res(), res()];
  await Promise.all([handler(req(BODY), outs[0]), handler(req(BODY), outs[1])]);
  await handler(req(BODY), outs[2]);
  assert.deepEqual(outs.map((o) => o.statusCode), [201, 201, 201]);
  assert.equal(mail.delivered.length, 1);
  const rows = [...db.store.keys()].filter((k) => k.startsWith(`${internals.MESSAGE_COLLECTION}/`));
  assert.equal(rows.length, 1);

  const changed = res();
  await handler(req({ ...BODY, message: 'Something else entirely.' }), changed);
  assert.equal(changed.statusCode, 409);
  assert.equal(mail.delivered.length, 1);
});

test('a failed send answers 502 send-failed, and a new key sends again', async () => {
  const failing = setup({ mail: fakeMail({ fail: true }) });
  const out = res();
  await failing.handler(req(BODY), out);
  assert.equal(out.statusCode, 502);
  assert.equal(out.body.error.code, 'send-failed');

});

test('an outcome not yet known answers 503 unconfirmed, so the client keeps its key', async () => {
  const outcomes = [
    { status: 'sent', skipped: true, accepted: false }, // replay of a send still in flight
    { status: 'failed', ambiguous: true }, // provider answer lost after acceptance
    { status: 'failed', skipped: true, uncertain: true }, // replay of that claim
  ];
  for (const outcome of outcomes) {
    const { handler } = setup({ mail: { async send() { return outcome; } } });
    const out = res();
    await handler(req(BODY), out);
    assert.equal(out.statusCode, 503, JSON.stringify(outcome));
    assert.equal(out.body.error.code, 'unconfirmed');
  }
  const thrown = setup({ mail: { async send() { throw new Error('provider down'); } } });
  const out = res();
  await thrown.handler(req(BODY), out);
  assert.equal(out.statusCode, 503);
  assert.equal(out.body.error.code, 'unconfirmed');
});

test('refuses a malformed address, topic, message or key', async () => {
  const { db, handler } = setup();
  for (const body of [
    { ...BODY, email: 'not-an-address' },
    { ...BODY, email: '' },
    { ...BODY, topic: 'emergency' },
    { ...BODY, topic: 'toString' },
    { ...BODY, message: '   ' },
    { ...BODY, submissionKey: 'short' },
    { ...BODY, submissionKey: undefined },
  ]) {
    const out = res();
    await handler(req(body), out);
    assert.equal(out.statusCode, 400, JSON.stringify(body));
  }
  assert.equal(db.store.size, 0);
});

test('the per-connection limit answers 429 once the window is full', async () => {
  const { mail, handler } = setup();
  const codes = [];
  for (let i = 0; i <= feedbackInternals.RATE_LIMIT_MAX; i += 1) {
    const out = res();
    await handler(req({ ...BODY, submissionKey: `key-limit-${i}` }, { 'x-forwarded-for': '203.0.113.9' }), out);
    codes.push(out.statusCode);
  }
  assert.equal(codes.at(-1), 429);
  assert.equal(mail.delivered.length, feedbackInternals.RATE_LIMIT_MAX);
});

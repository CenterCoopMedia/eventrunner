'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createEmailCore, createDeliveryWebhookHandler, internals } = require('./send.cjs');
const { render } = require('./render.cjs');
const { getDefaultTemplate, listTemplateIds } = require('./templates.cjs');
const { createWebhookProvider } = require('./providers/webhook.cjs');
const { createPostmarkProvider } = require('./providers/postmark.cjs');

// --- Fakes -----------------------------------------------------------------

function alreadyExistsError() {
  const err = new Error('6 ALREADY_EXISTS: Document already exists');
  err.code = 6;
  return err;
}

/** Minimal Firestore fake covering what send.cjs touches. */
function fakeDb() {
  const state = { claims: new Map(), sentRows: [], updates: [], event: {} };
  return {
    state,
    collection(name) {
      if (name === 'config') {
        return { doc: (id) => ({
          async get() {
            assert.equal(id, 'event');
            return { exists: state.event !== null, data: () => state.event };
          },
        }) };
      }
      if (name === 'email_claims') {
        return {
          doc: (id) => ({
            async create(data) {
              if (state.claims.has(id)) throw alreadyExistsError();
              state.claims.set(id, data);
            },
          }),
        };
      }
      if (name === 'sent_emails') {
        return {
          async add(row) {
            state.sentRows.push(row);
            return { id: `row-${state.sentRows.length}` };
          },
          where: (field, op, value) => ({
            limit: () => ({
              async get() {
                const i = state.sentRows.findIndex((r) => r[field] === value);
                if (i === -1) return { empty: true, docs: [] };
                return { empty: false, docs: [{ ref: { __index: i }, data: () => state.sentRows[i] }] };
              },
            }),
          }),
        };
      }
      throw new Error(`unexpected collection ${name}`);
    },
    async runTransaction(fn) {
      const tx = {
        get: async (ref) => ({ data: () => state.sentRows[ref.__index] }),
        update: (ref, patch) => {
          Object.assign(state.sentRows[ref.__index], patch);
          state.updates.push({ index: ref.__index, patch });
        },
      };
      return fn(tx);
    },
  };
}

const CONFIG = {
  event: { sender: { email: 'summit@example.org', name: 'Example Summit', replyTo: 'reply@example.org' } },
};

function core({ db = fakeDb(), provider, sleeps = [] } = {}) {
  return {
    db,
    sleeps,
    core: createEmailCore({
      db,
      provider,
      getConfig: async () => CONFIG,
      sleep: async (ms) => { sleeps.push(ms); },
      log: { error() {}, warn() {}, info() {} },
    }),
  };
}

// --- send ------------------------------------------------------------------

test('happy path: sends, defaults sender, writes one audit row', async () => {
  const sent = [];
  const { db, core: c } = core({
    provider: { name: 'console', send: async (m) => { sent.push(m); return { providerMessageId: 'id-1', status: 'sent', providerStatus: 200 }; } },
  });
  const result = await c.send({ to: 'a@example.org', subject: 'Hi', html: '<p>x</p>', text: 'x', tag: 'auth.otp' });
  assert.equal(result.status, 'sent');
  assert.equal(result.providerMessageId, 'id-1');
  assert.equal(result.retries, 0);
  assert.equal(sent[0].from.email, 'summit@example.org');
  assert.equal(sent[0].replyTo, 'reply@example.org');
  assert.equal(db.state.sentRows.length, 1);
  assert.equal(db.state.sentRows[0].templateId, 'auth.otp');
  assert.equal(db.state.sentRows[0].status, 'sent');
});

test('retries on 5xx up to 3 attempts with [500, 2000] backoff', async () => {
  let calls = 0;
  const { db, sleeps, core: c } = core({
    provider: { name: 'x', send: async () => { calls += 1; return { providerMessageId: null, status: 'failed', providerStatus: 503, error: 'unavailable' }; } },
  });
  const result = await c.send({ to: 'a@example.org', subject: 's' });
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [500, 2000]);
  assert.equal(result.status, 'failed');
  assert.equal(result.retries, 2);
  assert.equal(db.state.sentRows.length, 1); // one row despite 3 attempts
  assert.equal(db.state.sentRows[0].retries, 2);
});

test('retries 429 only with a retry hint', async () => {
  let calls = 0;
  const { core: c } = core({
    provider: { name: 'x', send: async () => { calls += 1; return { providerMessageId: null, status: 'failed', providerStatus: 429, error: 'slow down' }; } },
  });
  await c.send({ to: 'a@example.org', subject: 's' });
  assert.equal(calls, 1); // no hint, no retry

  calls = 0;
  const { core: c2 } = core({
    provider: { name: 'x', send: async () => { calls += 1; return { providerMessageId: null, status: 'failed', providerStatus: 429, retryAfterMs: 100, error: 'slow down' }; } },
  });
  await c2.send({ to: 'a@example.org', subject: 's' });
  assert.equal(calls, 3);
});

test('4xx is not retried', async () => {
  let calls = 0;
  const { core: c } = core({
    provider: { name: 'x', send: async () => { calls += 1; return { providerMessageId: null, status: 'failed', providerStatus: 422, error: 'bad address' }; } },
  });
  const result = await c.send({ to: 'a@example.org', subject: 's' });
  assert.equal(calls, 1);
  assert.equal(result.status, 'failed');
});

test('a thrown exception is never retried', async () => {
  let calls = 0;
  const { db, core: c } = core({
    provider: { name: 'x', send: async () => { calls += 1; throw new Error('socket hang up'); } },
  });
  const result = await c.send({ to: 'a@example.org', subject: 's' });
  assert.equal(calls, 1);
  assert.equal(result.status, 'failed');
  assert.match(result.error, /socket hang up/);
  // A throw does not say whether the provider accepted the message.
  assert.equal(result.ambiguous, true);
  assert.equal(db.state.sentRows.length, 1);
});

test('a provider-reported failure is not ambiguous', async () => {
  const { core: c } = core({
    provider: { name: 'x', send: async () => ({ providerMessageId: null, status: 'failed', providerStatus: 422, error: 'Inactive recipient' }) },
  });
  const result = await c.send({ to: 'a@example.org', subject: 's' });
  assert.equal(result.status, 'failed');
  assert.equal(result.ambiguous, undefined);
});

test('onceKey: first send claims, second skips without provider contact or audit row', async () => {
  let calls = 0;
  const db = fakeDb();
  const { core: c } = core({
    db,
    provider: { name: 'x', send: async () => { calls += 1; return { providerMessageId: 'id', status: 'sent', providerStatus: 200 }; } },
  });
  const first = await c.send({ to: 'a@example.org', subject: 's', onceKey: 'welcome:uid-1' });
  const second = await c.send({ to: 'a@example.org', subject: 's', onceKey: 'welcome:uid-1' });
  assert.equal(first.skipped, undefined);
  assert.deepEqual(second, { providerMessageId: null, status: 'sent', skipped: true, retries: 0 });
  assert.equal(calls, 1);
  assert.equal(db.state.sentRows.length, 1);
  assert.equal(db.state.claims.size, 1);
});

test('claim is not rolled back on a failed send', async () => {
  const db = fakeDb();
  const { core: c } = core({
    db,
    provider: { name: 'x', send: async () => ({ providerMessageId: null, status: 'failed', providerStatus: 400, error: 'nope' }) },
  });
  await c.send({ to: 'a@example.org', subject: 's', onceKey: 'k' });
  assert.equal(db.state.claims.size, 1);
  const again = await c.send({ to: 'a@example.org', subject: 's', onceKey: 'k' });
  assert.equal(again.skipped, true);
});

test('storeRendered:false suppresses body storage (auth mail)', async () => {
  const db = fakeDb();
  const { core: c } = core({
    db,
    provider: { name: 'x', send: async () => ({ providerMessageId: 'id', status: 'sent', providerStatus: 200 }) },
  });
  await c.send({ to: 'a@example.org', subject: 'code 123 inside', html: '<p>code 123</p>', text: 'code 123', storeRendered: false });
  const row = db.state.sentRows[0];
  assert.equal(row.bodyStored, false);
  assert.equal(row.html, null);
  assert.equal(row.text, null);
  // The subject is redacted too: an override may reference {{code}} there.
  assert.equal(row.subject, null);
  assert.equal(row.templateId, null);
});

for (const thrown of [false, true]) {
  test(`discussion-points provider ${thrown ? 'exceptions' : 'refusals'} stay out of the audit row`, async () => {
    const secret = 'Private discussion point: <do not publish>';
    const db = fakeDb();
    const { core: c } = core({
      db,
      provider: {
        name: 'x',
        send: async () => {
          if (thrown) throw new Error(`Provider rejected: ${secret}`);
          return { providerMessageId: null, status: 'failed', providerStatus: 422, error: `Provider rejected: ${secret}` };
        },
      },
    });
    const result = await c.send({
      ...render({ template: getDefaultTemplate('speaker.discussion_points'), config: CONFIG }),
      to: 'organizer@example.org',
      subject: `New submission: ${secret}`,
      html: `<p>${secret}</p>`,
      text: secret,
      tag: 'speaker.discussion_points',
      storeRendered: false,
    });

    assert.equal(result.error, `Provider rejected: ${secret}`);
    const row = db.state.sentRows[0];
    assert.equal(row.status, 'failed');
    assert.equal(row.providerStatus, thrown ? null : 422);
    assert.equal(row.subject, null);
    assert.equal(row.html, null);
    assert.equal(row.text, null);
    assert.equal(row.error, 'Private message failure details omitted.');
    assert.doesNotMatch(JSON.stringify(row), /Private discussion point/);
  });
}

for (const id of ['auth.otp', 'speaker.invite', 'ticket.order_confirmation', 'ticket.attendee_confirmation']) {
  for (const thrown of [false, true]) {
    test(`${id} provider ${thrown ? 'exceptions' : 'refusals'} keep bearer values out of the audit row`, async () => {
      const error = 'Provider echoed bearer fixture-token-123456';
      const { db, core: c } = core({
        provider: { name: 'x', send: async () => {
          if (thrown) throw new Error(error);
          return { providerMessageId: null, status: 'failed', providerStatus: 422, error };
        } },
      });
      const result = await c.send({
        ...render({ template: getDefaultTemplate(id), config: CONFIG }),
        to: 'a@example.org', tag: id,
      });
      assert.equal(result.error, error);
      assert.equal(db.state.sentRows[0].error, 'Private message failure details omitted.');
      assert.equal(db.state.sentRows[0].providerStatus, thrown ? null : 422);
      assert.equal(db.state.sentRows[0].bodyStored, false);
      assert.doesNotMatch(JSON.stringify(db.state.sentRows[0]), /fixture-token-123456/);
    });
  }
}

test('a webhook refusal that echoes an OTP never stores the bearer value in the audit', async () => {
  const code = '123456';
  const provider = createWebhookProvider({
    env: { EMAIL_WEBHOOK_URL: 'https://relay.example.test/send', EMAIL_WEBHOOK_SECRET: 'fixture-signing-key' },
    fetchImpl: async (_url, request) => {
      const payload = JSON.parse(request.body);
      assert.match(payload.text, /123456/);
      return { status: 422, text: async () => `Rejected payload: ${payload.text}` };
    },
  });
  const { db, core: c } = core({ provider });
  const result = await c.send({
    ...render({ template: getDefaultTemplate('auth.otp'), tokenValues: { code }, config: CONFIG }),
    to: 'owner@example.test', tag: 'auth.otp',
  });
  assert.match(result.error, /123456/);
  const row = db.state.sentRows[0];
  assert.equal(row.status, 'failed');
  assert.equal(row.providerStatus, 422);
  assert.equal(row.error, 'Private message failure details omitted.');
  assert.doesNotMatch(JSON.stringify(row), /123456/);
});

test('core errors remain visible for every template, including discussion points', async () => {
  let calls = 0;
  const { db, core: c } = core({ provider: { name: 'x', send: async () => { calls += 1; } } });
  for (const id of listTemplateIds()) {
    const rendered = render({ template: getDefaultTemplate(id), config: CONFIG });
    for (const [extra, error] of [[{}, 'no recipient'], [{ to: 'a@example.org', cc: 'copy@example.org' }, 'cc-unsupported']]) {
      const result = await c.send({ ...rendered, tag: id, ...extra });
      assert.equal(result.error, error, id);
      assert.equal(db.state.sentRows.at(-1).error, error, id);
    }
  }
  assert.equal(calls, 0);
  assert.equal(db.state.sentRows.length, listTemplateIds().length * 2);
});

test('stored bodies are truncated at 100KB with bodyTruncated', async () => {
  const db = fakeDb();
  const { core: c } = core({
    db,
    provider: { name: 'x', send: async () => ({ providerMessageId: 'id', status: 'sent', providerStatus: 200 }) },
  });
  await c.send({ to: 'a@example.org', subject: 's', html: 'x'.repeat(200 * 1024), text: 'ok' });
  const row = db.state.sentRows[0];
  assert.equal(row.bodyTruncated, true);
  assert.ok(Buffer.byteLength(row.html, 'utf8') <= internals.BODY_STORE_LIMIT);
  assert.equal(row.text, 'ok');
});

test('claimIdForOnceKey is a stable sha256 hex', () => {
  assert.match(internals.claimIdForOnceKey('welcome:u1'), /^[0-9a-f]{64}$/);
  assert.equal(internals.claimIdForOnceKey('a'), internals.claimIdForOnceKey('a'));
  assert.notEqual(internals.claimIdForOnceKey('a'), internals.claimIdForOnceKey('b'));
});

// --- delivery webhook --------------------------------------------------------

function fakeRes() {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    set(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  return res;
}

test('delivery webhook: 401 when the adapter cannot verify', async () => {
  const handler = createDeliveryWebhookHandler({ db: fakeDb(), provider: { name: 'console' } });
  const res = fakeRes();
  await handler({ method: 'POST', headers: {}, body: {} }, res);
  assert.equal(res.statusCode, 401);
});

test('delivery webhook: 401 on failed verification, never falls back', async () => {
  const handler = createDeliveryWebhookHandler({
    db: fakeDb(),
    provider: { name: 'postmark', verifyDeliveryWebhook: () => false, parseDeliveryEvent: () => [] },
  });
  const res = fakeRes();
  await handler({ method: 'POST', headers: {}, body: {} }, res);
  assert.equal(res.statusCode, 401);
});

test('delivery webhook patches the matching sent_emails row', async () => {
  const db = fakeDb();
  db.state.sentRows.push({ providerMessageId: 'pm-1', to: 'a@example.org', status: 'sent' });
  const handler = createDeliveryWebhookHandler({
    db,
    // A day after the events: the unknown message is no longer waiting for its row.
    now: () => Date.parse('2027-01-02T00:00:00Z'),
    provider: {
      name: 'postmark',
      verifyDeliveryWebhook: () => true,
      parseDeliveryEvent: () => [
        { providerMessageId: 'pm-1', type: 'bounced', recipient: 'a@example.org', occurredAt: '2027-01-01T00:00:00Z', reason: 'mailbox full' },
        { providerMessageId: 'pm-unknown', type: 'delivered', recipient: 'b@example.org', occurredAt: '2027-01-01T00:00:00Z' },
      ],
    },
  });
  const res = fakeRes();
  await handler({ method: 'POST', headers: {}, body: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { processed: 2, patched: 1 });
  assert.equal(db.state.sentRows[0].deliveryStatus, 'bounced');
  assert.equal(db.state.sentRows[0].bounceReason, 'mailbox full');
});

test('Postmark callbacks for an invoice copy cannot change the primary recipient status', async () => {
  const db = fakeDb();
  const messageId = 'pm-invoice';
  const to = 'Billing@example.org';
  const cc = 'copy@example.org';
  const row = { providerMessageId: messageId, to, cc, status: 'sent' };
  db.state.sentRows.push(row);
  const basicAuth = 'example:example';
  const provider = createPostmarkProvider({ env: { EMAIL_PROVIDER_API_KEY: 'test-key', EMAIL_WEBHOOK_BASIC_AUTH: basicAuth } });
  const handler = createDeliveryWebhookHandler({ db, provider });
  const headers = { authorization: `Basic ${Buffer.from(basicAuth).toString('base64')}` };
  async function receive(event, patched) {
    const res = fakeRes();
    await handler({ method: 'POST', headers, body: { MessageID: messageId, ...event } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { processed: 1, patched });
  }

  await receive({ RecordType: 'Delivery', Recipient: cc, DeliveredAt: '2027-01-01T00:01:00Z' }, 0);
  assert.equal(row.deliveryStatus, undefined);

  const deliveredAt = '2027-01-01T00:00:00Z';
  await receive({ RecordType: 'Delivery', Recipient: 'billing@example.org', DeliveredAt: deliveredAt }, 1);
  assert.equal(row.deliveryStatus, 'delivered');

  await receive({ RecordType: 'Bounce', Email: cc, BouncedAt: '2027-01-01T00:02:00Z', Description: 'Copy bounced' }, 0);
  assert.equal(row.deliveryStatus, 'delivered');
  assert.equal(row.deliveryUpdatedAt, deliveredAt);
  assert.equal(row.bounceReason, null);
});

test('delivery webhook asks for a retry when a recent event beats the audit row, and applies it on the retry', async () => {
  const db = fakeDb();
  const occurredAt = '2027-01-01T00:00:05Z';
  const handler = createDeliveryWebhookHandler({
    db,
    now: () => Date.parse('2027-01-01T00:00:06Z'),
    log: { warn() {}, error() {}, info() {} },
    provider: {
      name: 'postmark',
      verifyDeliveryWebhook: () => true,
      parseDeliveryEvent: () => [
        { providerMessageId: 'pm-fast', type: 'bounced', recipient: 'a@example.org', occurredAt, reason: 'no such domain' },
      ],
    },
  });
  const first = fakeRes();
  await handler({ method: 'POST', headers: {}, body: {} }, first);
  assert.equal(first.statusCode, 503, 'Postmark retries a 5xx');
  assert.equal(first.headers['Retry-After'], '60');
  assert.equal(first.body.error.code, 'not-recorded-yet');

  // The sender's audit row lands; the provider's retry finds it.
  db.state.sentRows.push({ providerMessageId: 'pm-fast', to: 'a@example.org', status: 'sent' });
  const retry = fakeRes();
  await handler({ method: 'POST', headers: {}, body: {} }, retry);
  assert.equal(retry.statusCode, 200);
  assert.deepEqual(retry.body, { processed: 1, patched: 1 });
  assert.equal(db.state.sentRows[0].deliveryStatus, 'bounced');
});

test('delivery webhook acknowledges an unknown message once its event is old, so it is not retried for ever', async () => {
  const db = fakeDb();
  const event = { providerMessageId: 'pm-never-sent', type: 'delivered', recipient: 'a@example.org', occurredAt: '2027-01-01T00:00:00Z' };
  const provider = { name: 'postmark', verifyDeliveryWebhook: () => true, parseDeliveryEvent: () => [event] };
  const at = (iso) => createDeliveryWebhookHandler({ db, provider, now: () => Date.parse(iso), log: { warn() {}, error() {}, info() {} } });
  const recent = fakeRes();
  await at('2027-01-01T00:14:00Z')({ method: 'POST', headers: {}, body: {} }, recent);
  assert.equal(recent.statusCode, 503);
  const old = fakeRes();
  await at('2027-01-01T00:16:00Z')({ method: 'POST', headers: {}, body: {} }, old);
  assert.equal(old.statusCode, 200);
  assert.deepEqual(old.body, { processed: 1, patched: 0 });
  // A timestamp far in the future is not a reason to retry either.
  const future = fakeRes();
  await at('2026-12-01T00:00:00Z')({ method: 'POST', headers: {}, body: {} }, future);
  assert.equal(future.statusCode, 200);
});

test('a send with no recipient still writes an audit row', async () => {
  const db = fakeDb();
  const { core: c } = core({ db, provider: { name: 'x', send: async () => { throw new Error('unreachable'); } } });
  const result = await c.send({ subject: 's', source: 'welcome-flow' });
  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'no recipient');
  assert.equal(db.state.sentRows.length, 1);
  assert.equal(db.state.sentRows[0].to, null);
  assert.equal(db.state.sentRows[0].source, 'welcome-flow');
});

test('the configured Tier B message stream reaches the adapter; per-message wins', async () => {
  const seen = [];
  const provider = { name: 'postmark', send: async (m) => { seen.push(m.messageStream); return { providerMessageId: 'id', status: 'sent', providerStatus: 200 }; } };
  const c = createEmailCore({
    db: fakeDb(),
    provider,
    getConfig: async () => ({ ...CONFIG, providers: { email: { provider: 'postmark', messageStream: 'client-a' } } }),
    sleep: async () => {},
    log: { error() {}, warn() {}, info() {} },
  });
  await c.send({ to: 'a@example.org', subject: 's' });
  await c.send({ to: 'a@example.org', subject: 's', messageStream: 'override-stream' });
  assert.deepEqual(seen, ['client-a', 'override-stream']);
});

test('non-template mail gets the configured legal footer; rendered mail does not double it', async () => {
  const seen = [];
  const provider = { name: 'x', send: async (m) => { seen.push(m); return { providerMessageId: 'id', status: 'sent', providerStatus: 200 }; } };
  const c = createEmailCore({
    db: fakeDb(),
    provider,
    getConfig: async () => ({
      event: {
        sender: { email: 's@example.org', name: 'S' },
        legal: { postalAddressHtml: 'Example Org<br>1 Main St' },
      },
    }),
    sleep: async () => {},
    log: { error() {}, warn() {}, info() {} },
  });
  await c.send({ to: 'a@example.org', subject: 's', html: '<p>alert</p>', text: 'alert' });
  assert.ok(seen[0].html.includes('Example Org<br>1 Main St'));
  assert.ok(seen[0].text.includes('Example Org\n1 Main St'));
  await c.send({
    to: 'a@example.org',
    subject: 's',
    html: '<p>Example Org<br>1 Main St</p>',
    text: 'x',
    hasLegalFooterHtml: true,
  });
  assert.equal(seen[1].html.match(/Example Org/g).length, 1);
  // The flags are per body: text still gets the footer appended.
  assert.ok(seen[1].text.includes('Example Org\n1 Main St'));
});

test('an EmailAddress recipient keeps its display name for the adapter', async () => {
  const seen = [];
  const db = fakeDb();
  const { core: c } = core({
    db,
    provider: { name: 'x', send: async (m) => { seen.push(m.to); return { providerMessageId: 'id', status: 'sent', providerStatus: 200 }; } },
  });
  await c.send({ to: { email: 'a@example.org', name: 'Ada' }, subject: 's' });
  assert.deepEqual(seen[0], { email: 'a@example.org', name: 'Ada' });
  assert.equal(db.state.sentRows[0].to, 'a@example.org');
});

test('delivery webhook compares timestamps as instants, not strings', async () => {
  const db = fakeDb();
  db.state.sentRows.push({
    providerMessageId: 'pm-1',
    to: 'a@example.org',
    status: 'sent',
    deliveryStatus: 'delivered',
    deliveryUpdatedAt: '2027-01-01T10:00:00Z',
  });
  const handler = createDeliveryWebhookHandler({
    db,
    provider: {
      name: 'postmark',
      verifyDeliveryWebhook: () => true,
      // 09:30-01:00 is 10:30Z — newer than the stored 10:00Z despite
      // sorting lexically before it.
      parseDeliveryEvent: () => [
        { providerMessageId: 'pm-1', type: 'bounced', recipient: 'a@example.org', occurredAt: '2027-01-01T09:30:00-01:00', reason: 'late bounce' },
      ],
    },
  });
  const res = fakeRes();
  await handler({ method: 'POST', headers: {}, body: {} }, res);
  assert.deepEqual(res.body, { processed: 1, patched: 1 });
  assert.equal(db.state.sentRows[0].deliveryStatus, 'bounced');
});

test('delivery webhook keeps a bounce or a complaint when the address is suppressed because of it', async () => {
  for (const [reason, stored, name = 'postmark'] of [
    ['HardBounce', 'bounced'], ['SpamComplaint', 'complained'], ['ManualSuppression', 'suppressed'], [undefined, 'suppressed'],
    // The reasons are Postmark's words; another provider's report is stored as it came.
    ['HardBounce', 'suppressed', 'webhook'],
  ]) {
    const db = fakeDb();
    db.state.sentRows.push({
      providerMessageId: 'pm-1', to: 'a@example.org', status: 'sent', source: 'ticketing-prompt',
      deliveryStatus: 'bounced', deliveryUpdatedAt: '2027-01-01T10:00:00Z',
    });
    const handler = createDeliveryWebhookHandler({
      db,
      provider: {
        name,
        verifyDeliveryWebhook: () => true,
        parseDeliveryEvent: () => [
          { providerMessageId: 'pm-1', type: 'suppressed', recipient: 'a@example.org', occurredAt: '2027-01-01T10:00:01Z', reason },
        ],
      },
    });
    const res = fakeRes();
    await handler({ method: 'POST', headers: {}, body: {} }, res);
    assert.deepEqual(res.body, { processed: 1, patched: 1 });
    assert.equal(db.state.sentRows[0].deliveryStatus, stored, `${name} ${reason}`);
  }
});

test('delivery webhook ignores an event older than the stored one', async () => {
  const db = fakeDb();
  db.state.sentRows.push({
    providerMessageId: 'pm-1',
    to: 'a@example.org',
    status: 'sent',
    deliveryStatus: 'bounced',
    deliveryUpdatedAt: '2027-01-02T00:00:00Z',
    bounceReason: 'mailbox full',
  });
  const handler = createDeliveryWebhookHandler({
    db,
    provider: {
      name: 'postmark',
      verifyDeliveryWebhook: () => true,
      parseDeliveryEvent: () => [
        { providerMessageId: 'pm-1', type: 'delivered', recipient: 'a@example.org', occurredAt: '2027-01-01T00:00:00Z' },
      ],
    },
  });
  const res = fakeRes();
  await handler({ method: 'POST', headers: {}, body: {} }, res);
  assert.deepEqual(res.body, { processed: 1, patched: 0 });
  assert.equal(db.state.sentRows[0].deliveryStatus, 'bounced');
  assert.equal(db.state.sentRows[0].bounceReason, 'mailbox full');
});

test('delivery webhook rejects non-POST', async () => {
  const handler = createDeliveryWebhookHandler({ db: fakeDb(), provider: { name: 'x' } });
  const res = fakeRes();
  await handler({ method: 'GET', headers: {} }, res);
  assert.equal(res.statusCode, 405);
});

test('historical demo mail refusal has no provider, claim, audit, or config-render side effects', async () => {
  const db = fakeDb();
  db.state.event = { historicalDemo: true };
  const c = createEmailCore({
    db,
    provider: { send: async () => { assert.fail('provider must not be called'); } },
    getConfig: async () => { assert.fail('render config must not be read'); },
  });
  for (const message of [
    { to: 'a@example.org', subject: 'Secret 123456', text: '123456', onceKey: 'auth:test' },
    { to: 'a@example.org', subject: 'Welcome', onceKey: 'get-ticket:test' },
    {},
  ]) {
    assert.deepEqual(await c.send(message), {
      providerMessageId: null, status: 'failed', error: 'read-only-demo', retries: 0,
    });
  }
  assert.equal(db.state.claims.size, 0);
  assert.deepEqual(db.state.sentRows, []);
});

test('mail fails closed on missing, invalid, or failed policy reads without consuming onceKey', async () => {
  const db = fakeDb();
  let sends = 0;
  const { core: c } = core({ db, provider: {
    send: async () => { sends += 1; return { status: 'sent', providerMessageId: 'ok' }; },
  } });
  const message = { to: 'a@example.org', subject: 'Welcome', onceKey: 'welcome:test' };
  for (const event of [null, { historicalDemo: 'false' }]) {
    db.state.event = event;
    await assert.rejects(c.send(message), { code: 'config-unavailable' });
    assert.equal(db.state.claims.size, 0);
    assert.deepEqual(db.state.sentRows, []);
    assert.equal(sends, 0);
  }
  db.state.event = { historicalDemo: false };
  assert.equal((await c.send(message)).status, 'sent');
  assert.equal(sends, 1);
  db.state.event = { historicalDemo: true };
  assert.equal((await c.send({ ...message, onceKey: 'second' })).error, 'read-only-demo');
  assert.equal(sends, 1);
  assert.equal(db.state.claims.size, 1);
  assert.equal(db.state.sentRows.length, 1);

  const broken = createEmailCore({
    db: { collection() { throw new Error('private connection detail'); } },
    provider: { send() { assert.fail('provider must not be called'); } },
  });
  await assert.rejects(broken.send(message), (error) => {
    assert.equal(error.code, 'config-unavailable');
    assert.doesNotMatch(error.message, /private connection/);
    return true;
  });
});

// --- attachments and a copy address (invoice email, #208 part 4) -----------

const PDF_BASE64 = Buffer.from('%PDF-1.7 example').toString('base64');
const ATTACHMENT = { filename: 'INV-0001.pdf', contentType: 'application/pdf', content: PDF_BASE64 };

test('an attachment and a copy address reach a provider that declares both; the audit row keeps no file content', async () => {
  const sent = [];
  const { db, core: c } = core({
    provider: {
      name: 'console',
      capabilities: { attachments: true, cc: true },
      send: async (m) => { sent.push(m); return { providerMessageId: 'id-1', status: 'sent', providerStatus: 200 }; },
    },
  });
  const result = await c.send({
    to: 'billing@example.org', cc: 'finance@example.org', subject: 'Invoice INV-0001', text: 'x', tag: 'invoice.send', attachments: [ATTACHMENT],
  });
  assert.equal(result.status, 'sent');
  assert.deepEqual(sent[0].attachments, [ATTACHMENT]);
  assert.equal(sent[0].cc, 'finance@example.org');
  const row = db.state.sentRows[0];
  assert.equal(row.cc, 'finance@example.org');
  assert.deepEqual(row.attachments, [{ filename: 'INV-0001.pdf', contentType: 'application/pdf', bytes: 16 }]);
  assert.equal(JSON.stringify(row).includes(PDF_BASE64), false);
});

test('an attachment or a copy address the provider cannot carry is refused before any claim or request', async () => {
  for (const [message, error] of [
    [{ attachments: [ATTACHMENT] }, 'attachments-unsupported'],
    [{ cc: 'finance@example.org' }, 'cc-unsupported'],
  ]) {
    let calls = 0;
    const { db, core: c } = core({ provider: { name: 'webhook', send: async () => { calls += 1; return { status: 'sent' }; } } });
    const result = await c.send({ to: 'billing@example.org', subject: 's', text: 'x', onceKey: 'k-1', ...message });
    assert.equal(result.status, 'failed');
    assert.equal(result.error, error);
    assert.equal(calls, 0);
    assert.equal(db.state.claims.size, 0);
    assert.equal(db.state.sentRows.length, 1);
    assert.equal(db.state.sentRows[0].error, error);
  }
});

test('a malformed or oversized attachment is refused before any claim or request', async () => {
  const provider = () => ({
    name: 'console',
    capabilities: { attachments: true, cc: true },
    attachmentLimits: { maxBytes: 10 },
    send: async () => { throw new Error('must not send'); },
  });
  for (const [attachments, error] of [
    [[{ ...ATTACHMENT, filename: 'bad\r\nname.pdf' }], 'invalid-attachment'],
    [[{ ...ATTACHMENT, content: 'not base64 !' }], 'invalid-attachment'],
    [[{ ...ATTACHMENT, contentType: 'text/html' }], 'invalid-attachment'],
    [[{ filename: 'INV-0001.pdf', contentType: 'application/pdf' }], 'invalid-attachment'],
    [[null], 'invalid-attachment'],
    ['one', 'invalid-attachment'],
    [[ATTACHMENT], 'attachments-too-large'],
  ]) {
    const { db, core: c } = core({ provider: provider() });
    const result = await c.send({ to: 'billing@example.org', subject: 's', text: 'x', onceKey: 'k-2', attachments });
    assert.equal(result.error, error, JSON.stringify(attachments));
    assert.equal(db.state.claims.size, 0);
    // The refusal still has its audit row.
    assert.equal(db.state.sentRows.length, 1);
    assert.equal(db.state.sentRows[0].error, error);
  }
});

test('a copy address with characters the shared rule refuses is refused before any claim', async () => {
  const { isBareEmailAddress } = require('shared/email');
  for (const cc of ['a<b@example.org', '"a"@example.org', 'a(b)@example.org', 'a;b@example.org', 'finance@example']) {
    assert.equal(isBareEmailAddress(cc), false, cc);
    const { db, core: c } = core({
      provider: { name: 'console', capabilities: { attachments: true, cc: true }, send: async () => { throw new Error('must not send'); } },
    });
    const result = await c.send({ to: 'billing@example.org', cc, subject: 's', text: 'x', onceKey: 'k-cc' });
    assert.equal(result.error, 'invalid-cc', cc);
    assert.equal(db.state.claims.size, 0);
  }
});

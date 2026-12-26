'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLinearTime } = require('../../../scripts/lib/linear-time.cjs');

const { createSendOtpHandler, createVerifyOtpHandler, generateOtpCode, internals } = require('./otp.cjs');
const { createChallenge, verifyChallenge, internals: challengeInternals } = require('./challenges.cjs');
const { resetTemplateCacheForTest } = require('../email/templates.cjs');

// loadTemplate caches overrides per id for 5 minutes at module scope.
test.beforeEach(() => resetTemplateCacheForTest());

// Reuse the challenge-store fake: the handlers only touch Firestore through
// challenges.cjs plus templates.cjs's loadTemplate (email_templates reads).
function fakeDb() {
  const store = new Map();
  const key = (c, id) => `${c}/${id}`;
  const docRef = (c, id) => ({
    __c: c,
    __id: id,
    async set(data) { store.set(key(c, id), data); },
    async create(data) {
      if (store.has(key(c, id))) {
        const err = new Error('6 ALREADY_EXISTS');
        err.code = 6;
        throw err;
      }
      store.set(key(c, id), data);
    },
    async delete() { store.delete(key(c, id)); },
    async update(patch) {
      if (!store.has(key(c, id))) {
        const err = new Error('5 NOT_FOUND');
        err.code = 5;
        throw err;
      }
      Object.assign(store.get(key(c, id)), patch);
    },
    async get() {
      if (c === 'config' && id === 'event' && !store.has(key(c, id))) {
        return { exists: true, data: () => ({}) };
      }
      const data = store.get(key(c, id));
      return { exists: data !== undefined, data: () => data };
    },
  });
  let autoId = 0;
  return {
    store,
    collection: (c) => ({
      doc: (id) => docRef(c, id),
      async add(data) {
        autoId += 1;
        const id = `auto-${autoId}`;
        store.set(key(c, id), data);
        return { id };
      },
    }),
    async runTransaction(fn) {
      return fn({
        get: async (ref) => ref.get(),
        set: (ref, data) => { store.set(key(ref.__c, ref.__id), data); },
        update: (ref, patch) => { Object.assign(store.get(key(ref.__c, ref.__id)), patch); },
        delete: (ref) => { store.delete(key(ref.__c, ref.__id)); },
      });
    },
  };
}

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    set(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

const CONFIG = {
  event: {
    name: 'Example Summit',
    shortName: 'EX27',
    sender: { email: 's@example.org', name: 'Example Summit' },
    legal: { postalAddressHtml: 'Example Org<br>1 Main St', supportEmail: 'help@example.org' },
  },
  theme: { colors: { primary: 'BRAND', ink: 'INK' } },
  tierA: { publicUrl: 'https://summit.example.org' },
};

function sendDeps({ db = fakeDb(), sendResult, notify, now, sendCeilingMax, sendCeilingWindowMs } = {}) {
  const sent = [];
  const notices = [];
  const deps = {
    db,
    ...(now ? { now } : {}),
    ...(sendCeilingMax ? { sendCeilingMax } : {}),
    ...(sendCeilingWindowMs ? { sendCeilingWindowMs } : {}),
    getConfig: async () => CONFIG,
    sendEmail: async (m) => {
      sent.push(m);
      return sendResult || { providerMessageId: 'id', status: 'sent', providerStatus: 200, retries: 0 };
    },
    notifyOperator: notify === false ? undefined : async (e) => { notices.push(e); return { delivered: true, sink: 'test' }; },
    log: { error() {}, warn() {} },
  };
  return { db, sent, notices, handler: createSendOtpHandler(deps) };
}

test('generateOtpCode is 6 digits with leading zeros kept', () => {
  for (let i = 0; i < 200; i += 1) {
    assert.match(generateOtpCode(), /^\d{6}$/);
  }
});

test('sendOtpCode happy path: challenge stored, mail sent with code in both bodies, no body storage', async () => {
  const { db, sent, handler } = sendDeps({});
  const res = fakeRes();
  await handler({ method: 'POST', body: { email: ' A@Example.org ' } }, res);
  assert.equal(res.statusCode, 200);
  assert.match(res.body.challengeId, /^[0-9a-f]{64}$/);
  assert.equal(res.body.expiresInMinutes, internals.EXPIRY_MINUTES);

  const challenge = db.store.get(`auth_challenges/${res.body.challengeId}`);
  assert.equal(challenge.email, 'a@example.org');

  assert.equal(sent.length, 1);
  const mail = sent[0];
  assert.equal(mail.to, 'a@example.org');
  assert.equal(mail.tag, 'auth.otp');
  assert.equal(mail.storeRendered, false);
  // The code in the challenge hash must be the code in the mail: verify by
  // extracting the 6-digit code from the text body and checking it's in html too.
  const code = mail.text.match(/\b(\d{6})\b/)[1];
  assert.ok(mail.html.includes(code));
});

test('sendOtpCode rejects invalid email and non-POST', async () => {
  const { handler } = sendDeps({});
  const bad = fakeRes();
  await handler({ method: 'POST', body: { email: 'not-an-email' } }, bad);
  assert.equal(bad.statusCode, 400);
  const get = fakeRes();
  await handler({ method: 'GET', body: {} }, get);
  assert.equal(get.statusCode, 405);
});

test('the OTP endpoints refuse a long hostile email in linear time', async () => {
  // Anyone can post this value. The previous address pattern backtracked
  // over every dot in the domain and held the instance for over 30 s at the
  // larger size.
  const { handler: send } = sendDeps({});
  const verify = createVerifyOtpHandler({ db: fakeDb(), auth: fakeAuth() });
  for (const [handler, body] of [
    [send, (email) => ({ email })],
    [verify, (email) => ({ email, code: '123456', challengeId: 'challenge' })],
  ]) {
    await assertLinearTime('hostile OTP email', (n) => `a@b${'.a'.repeat(n)}@`, async (email) => {
      const res = fakeRes();
      await handler({ method: 'POST', body: body(email) }, res);
      assert.equal(res.statusCode, 400);
    }, 10000);
  }
});

test('sendOtpCode rate-limits the 6th request with Retry-After and sends no mail', async () => {
  const { db, sent, handler } = sendDeps({});
  for (let i = 0; i < challengeInternals.RATE_LIMIT_MAX; i += 1) {
    const res = fakeRes();
    await handler({ method: 'POST', body: { email: 'a@example.org' } }, res);
    assert.equal(res.statusCode, 200);
  }
  const res = fakeRes();
  await handler({ method: 'POST', body: { email: 'a@example.org' } }, res);
  assert.equal(res.statusCode, 429);
  assert.ok(Number(res.headers['Retry-After']) > 0);
  // The hint rides in the body too — Retry-After is unreadable cross-origin.
  assert.ok(res.body.error.retryAfterSeconds > 0);
  assert.equal(sent.length, challengeInternals.RATE_LIMIT_MAX);
  assert.equal(db.store.size >= challengeInternals.RATE_LIMIT_MAX, true);
});

test('a broken auth.otp override falls back to the default and notifies the operator', async () => {
  const db = fakeDb();
  const seenAtMs = 1_000_000;
  // Valid per save-time checks it never went through: omits {{code}}.
  db.store.set('email_templates/auth.otp', { html: '<p>Welcome!</p>', text: 'Welcome!' });
  const { sent, notices, handler } = sendDeps({ db, now: () => seenAtMs });
  const res = fakeRes();
  await handler({ method: 'POST', body: { email: 'a@example.org' } }, res);
  // Fallback keeps sign-in working: mail sent from the shipped default.
  assert.equal(res.statusCode, 200);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /\d{6}/);
  assert.equal(notices.length, 1);
  assert.match(notices[0].title, /auth\.otp override/);
  // Durable record independent of the (best-effort) notifier.
  const errorRows = [...db.store.entries()].filter(([k]) => k.startsWith('system_errors/'));
  assert.equal(errorRows.length, 1);
  assert.equal(errorRows[0][1].templateId, 'auth.otp');
  // alertedAt is stamped at creation, since this path notifies inline right
  // here — the collection-wide onSystemErrorCreated trigger must see this
  // row as already-alerted and skip it, not fire a second (inferior) alert.
  const seenAt = new Date(seenAtMs);
  assert.deepEqual(errorRows[0][1].alertedAt, seenAt);
  assert.deepEqual(errorRows[0][1].createdAt, seenAt);
  assert.deepEqual(errorRows[0][1].lastSeenAt, seenAt);
  // Deduplicated: a second request against the same broken override must
  // not mint another durable row (this runs before the rate limit).
  await handler({ method: 'POST', body: { email: 'b@example.org' } }, fakeRes());
  const after = [...db.store.keys()].filter((k) => k.startsWith('system_errors/'));
  assert.equal(after.length, 1);
});

// --- issue #45: infra-level throttles ----------------------------------------

test('the send ceiling trips on distinct addresses the per-email bucket never sees', async () => {
  let clock = 1_000_000;
  const { db, sent, notices, handler } = sendDeps({
    now: () => clock, sendCeilingMax: 3, sendCeilingWindowMs: 60_000,
  });

  // Three different addresses: the 5/15min per-address bucket is untouched.
  for (let i = 0; i < 3; i += 1) {
    const res = fakeRes();
    await handler({ method: 'POST', body: { email: `v${i}@example.org` } }, res);
    assert.equal(res.statusCode, 200);
    clock += 1000;
  }

  const tripped = fakeRes();
  await handler({ method: 'POST', body: { email: 'v3@example.org' } }, tripped);
  // Same shape the per-address limit already answers with — no oracle.
  assert.equal(tripped.statusCode, 429);
  assert.equal(tripped.body.error.code, 'rate-limited');
  assert.ok(tripped.body.error.retryAfterSeconds > 0);
  assert.ok(Number(tripped.headers['Retry-After']) > 0);
  assert.equal(sent.length, 3, 'no mail, no provider cost');
  assert.equal([...db.store.keys()].filter((k) => k.startsWith('auth_challenges/')).length, 3);

  // One OperatorEvent per trip episode, not per request.
  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'error');
  assert.match(notices[0].title, /send ceiling/);
  assert.match(notices[0].summary, /sign-in code attempts were counted/);
  assert.equal(notices[0].summary.includes('were sent'), false);
  assert.equal(notices[0].dedupeKey, 'otp-send-ceiling-tripped');
  assert.equal(notices[0].fields.ceiling, '3');
  assert.equal(notices[0].fields.attemptsInWindow, '3');

  clock += 1000;
  const again = fakeRes();
  await handler({ method: 'POST', body: { email: 'v4@example.org' } }, again);
  assert.equal(again.statusCode, 429);
  assert.equal(notices.length, 1, 'still one alert for this trip');
});

test('the send ceiling resets once the window drains', async () => {
  let clock = 0;
  const { sent, notices, handler } = sendDeps({
    now: () => clock, sendCeilingMax: 2, sendCeilingWindowMs: 60_000,
  });
  for (let i = 0; i < 2; i += 1) {
    await handler({ method: 'POST', body: { email: `v${i}@example.org` } }, fakeRes());
  }
  const tripped = fakeRes();
  await handler({ method: 'POST', body: { email: 'v2@example.org' } }, tripped);
  assert.equal(tripped.statusCode, 429);

  clock = 60_001;
  const recovered = fakeRes();
  await handler({ method: 'POST', body: { email: 'v3@example.org' } }, recovered);
  assert.equal(recovered.statusCode, 200);
  assert.equal(sent.length, 3);

  // A second episode is a second alert.
  await handler({ method: 'POST', body: { email: 'v4@example.org' } }, fakeRes());
  const secondTrip = fakeRes();
  await handler({ method: 'POST', body: { email: 'v5@example.org' } }, secondTrip);
  assert.equal(secondTrip.statusCode, 429);
  assert.equal(notices.length, 2);
});

test('one address cannot spend the whole deployment ceiling', async () => {
  const db = fakeDb();
  const { handler } = sendDeps({ db, sendCeilingMax: 100, sendCeilingWindowMs: 60_000 });
  for (let i = 0; i < challengeInternals.RATE_LIMIT_MAX + 5; i += 1) {
    await handler({ method: 'POST', body: { email: 'a@example.org' } }, fakeRes());
  }
  // The per-address bucket stops it first, so the global counter only ever
  // saw the sends that actually went out.
  assert.equal(
    db.store.get('auth_send_ceiling/global').sends.length,
    challengeInternals.RATE_LIMIT_MAX,
  );
});

test('a failed provider send keeps its ceiling slot', async () => {
  const db = fakeDb();
  const { sent, handler } = sendDeps({
    db,
    sendResult: { providerMessageId: null, status: 'failed', error: 'down', retries: 2 },
    sendCeilingMax: 3,
    sendCeilingWindowMs: 60_000,
  });

  for (let i = 0; i < 3; i += 1) {
    const res = fakeRes();
    await handler({ method: 'POST', body: { email: `v${i}@example.org` } }, res);
    assert.equal(res.statusCode, 502);
  }
  const blocked = fakeRes();
  await handler({ method: 'POST', body: { email: 'v3@example.org' } }, blocked);
  assert.equal(blocked.statusCode, 429);
  assert.equal(sent.length, 3, 'the request past the ceiling never reaches the provider');
  assert.equal(db.store.get('auth_send_ceiling/global').sends.length, 3);
});

test('an ambiguous send throw keeps the ceiling slot', async () => {
  const db = fakeDb();
  const { handler } = sendDeps({ db, sendCeilingMax: 2, sendCeilingWindowMs: 60_000 });
  await handler({ method: 'POST', body: { email: 'ok@example.org' } }, fakeRes());

  // A thrown sender may already have contacted the provider; count it.
  const failing = createSendOtpHandler({
    db,
    getConfig: async () => CONFIG,
    sendEmail: async () => { throw new Error('config unavailable'); },
    sendCeilingMax: 2,
    sendCeilingWindowMs: 60_000,
    log: { error() {}, warn() {} },
  });
  await assert.rejects(
    failing({ method: 'POST', body: { email: 'bad@example.org' } }, fakeRes()),
    /config unavailable/,
  );
  assert.equal(db.store.get('auth_send_ceiling/global').sends.length, 2);
});

test('a challenge write failure returns the ceiling slot, because the provider was not called', async () => {
  const db = fakeDb();
  const { handler } = sendDeps({ db, sendCeilingMax: 2, sendCeilingWindowMs: 60_000 });
  await handler({ method: 'POST', body: { email: 'ok@example.org' } }, fakeRes());

  const realCollection = db.collection.bind(db);
  db.collection = (name) => {
    const col = realCollection(name);
    if (name !== 'auth_challenges') return col;
    return {
      doc(id) {
        const ref = col.doc(id);
        return { ...ref, async set() { throw new Error('firestore unavailable'); } };
      },
    };
  };
  const failing = createSendOtpHandler({
    db,
    getConfig: async () => CONFIG,
    sendEmail: async () => { throw new Error('provider should not be called'); },
    sendCeilingMax: 2,
    sendCeilingWindowMs: 60_000,
    log: { error() {}, warn() {} },
  });
  await assert.rejects(
    failing({ method: 'POST', body: { email: 'bad@example.org' } }, fakeRes()),
    /firestore unavailable/,
  );
  assert.equal(db.store.get('auth_send_ceiling/global').sends.length, 1);
});

test('a successful send keeps its ceiling slot', async () => {
  const db = fakeDb();
  const { handler } = sendDeps({ db, sendCeilingMax: 5, sendCeilingWindowMs: 60_000 });
  for (let i = 0; i < 3; i += 1) {
    await handler({ method: 'POST', body: { email: `v${i}@example.org` } }, fakeRes());
  }
  assert.equal(db.store.get('auth_send_ceiling/global').sends.length, 3);
});

test('EVENT_APP_CHECK_ENFORCED gates enforcement, and only the literal "true" enables it', () => {
  assert.equal(internals.appCheckEnforced({}), false);
  assert.equal(internals.appCheckEnforced({ EVENT_APP_CHECK_ENFORCED: '' }), false);
  assert.equal(internals.appCheckEnforced({ EVENT_APP_CHECK_ENFORCED: 'false' }), false);
  // Anything that is not an explicit "true" leaves enforcement off, so a
  // typo'd value cannot lock every client out of sign-in.
  assert.equal(internals.appCheckEnforced({ EVENT_APP_CHECK_ENFORCED: 'yes' }), false);
  assert.equal(internals.appCheckEnforced({ EVENT_APP_CHECK_ENFORCED: '1' }), false);
  assert.equal(internals.appCheckEnforced({ EVENT_APP_CHECK_ENFORCED: ' TRUE ' }), true);
});

test('the App Check gate is a no-op when unconfigured and never loads the service', async () => {
  let called = 0;
  const handler = internals.withAppCheckGate(
    async (_req, res) => { res.status(200).json({ ok: true }); },
    {
      enforced: false,
      getAppCheck: () => { called += 1; return null; },
      log: { error() {} },
    },
  );
  const res = fakeRes();
  await handler({ method: 'POST', headers: {}, body: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(called, 0, 'firebase-admin must not be touched by an unconfigured deployment');
});

test('the App Check gate refuses unattested requests with one shape, and runs before the handler', async () => {
  const reached = [];
  const gate = (appCheck) => internals.withAppCheckGate(
    async (_req, res) => { reached.push(1); res.status(200).json({ ok: true }); },
    { enforced: true, getAppCheck: () => appCheck, log: { error() {} } },
  );
  const appCheck = {
    async verifyToken(t) {
      if (t !== 'good') throw new Error('app-check/invalid-argument');
      return { appId: 'app-1' };
    },
  };

  // Missing, invalid, and service-unavailable all answer identically — the
  // response cannot say why, and the handler never ran, so nothing about
  // the requested address or challenge could leak.
  const shapes = [];
  for (const [instance, token] of [[appCheck, undefined], [appCheck, 'bad'], [null, 'good']]) {
    const res = fakeRes();
    await gate(instance)(
      { method: 'POST', headers: token ? { 'x-firebase-appcheck': token } : {}, body: { email: 'a@example.org' } },
      res,
    );
    assert.equal(res.statusCode, 401);
    shapes.push(JSON.stringify(res.body));
  }
  assert.equal(new Set(shapes).size, 1, 'one failure shape for every rejection cause');
  assert.equal(reached.length, 0);

  // A valid attestation passes straight through.
  const ok = fakeRes();
  await gate(appCheck)({ method: 'POST', headers: { 'x-firebase-appcheck': 'good' }, body: {} }, ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(reached.length, 1);
});

test('EVENT_OTP_SEND_CEILING_PER_HOUR parses strictly, and never parses to "no ceiling"', () => {
  assert.equal(internals.parseSendCeiling({}), challengeInternals.SEND_CEILING_MAX);
  assert.equal(internals.parseSendCeiling({ EVENT_OTP_SEND_CEILING_PER_HOUR: ' 50 ' }), 50);
  // parseInt would take a valid PREFIX here and silently run at 1 or 50
  // instead of falling back — a fraction of the intended ceiling is a
  // self-inflicted outage, not the documented default.
  for (const bad of ['0', '-1', 'lots', '', '1.5', '50oops', '5e2', ' ', '+50', '0x10']) {
    assert.equal(
      internals.parseSendCeiling({ EVENT_OTP_SEND_CEILING_PER_HOUR: bad }),
      challengeInternals.SEND_CEILING_MAX,
      `"${bad}" must fall back to the default, not to a partial value`,
    );
  }
});

// --- issue #48: the durable row's lifecycle ----------------------------------

test('a resolved system_errors row is reopened when the same fault class recurs', async () => {
  const db = fakeDb();
  db.store.set('email_templates/auth.otp', { html: '<p>Welcome!</p>', text: 'Welcome!' });
  let clock = 1_000_000;
  const { handler } = sendDeps({ db, now: () => clock });

  await handler({ method: 'POST', body: { email: 'a@example.org' } }, fakeRes());
  const [errorKey, first] = [...db.store.entries()].find(([k]) => k.startsWith('system_errors/'));
  assert.equal(first.resolved, false);
  assert.deepEqual(first.lastSeenAt, new Date(1_000_000));

  // The operator fixes the override and marks the row resolved.
  db.store.get(errorKey).resolved = true;

  // A LATER, differently-caused override produces the same validation
  // messages: create() hits ALREADY_EXISTS, so without the reopen the new
  // fault would leave no durable signal at all.
  clock += internals.LAST_SEEN_REFRESH_MS + 1;
  resetTemplateCacheForTest();
  await handler({ method: 'POST', body: { email: 'b@example.org' } }, fakeRes());

  const rows = [...db.store.keys()].filter((k) => k.startsWith('system_errors/'));
  assert.equal(rows.length, 1, 'still one row per fault class');
  const reopened = db.store.get(errorKey);
  assert.equal(reopened.resolved, false);
  assert.deepEqual(reopened.lastSeenAt, new Date(clock));
  assert.deepEqual(reopened.createdAt, new Date(1_000_000), 'first-seen time is preserved');
});

test('reopen refreshes lastSeenAt on a stale unresolved row but not on a fresh one', async () => {
  const db = fakeDb();
  const ref = db.collection('system_errors').doc('fault-1');
  await ref.create({ resolved: false, createdAt: new Date(0), lastSeenAt: new Date(0) });

  // Fresh and already unresolved: no write, so an unauthenticated flood
  // cannot hammer one hot document (the fallback branch runs before the
  // rate limit).
  const fresh = await internals.reopenSystemError({
    db, errorId: 'fault-1', seenAt: new Date(internals.LAST_SEEN_REFRESH_MS - 1),
  });
  assert.equal(fresh, false);
  assert.deepEqual(db.store.get('system_errors/fault-1').lastSeenAt, new Date(0));

  // Stale: refreshed, giving operators a "still happening" signal.
  const stale = new Date(internals.LAST_SEEN_REFRESH_MS + 1);
  assert.equal(await internals.reopenSystemError({ db, errorId: 'fault-1', seenAt: stale }), true);
  assert.deepEqual(db.store.get('system_errors/fault-1').lastSeenAt, stale);

  // A row that vanished between create() and reopen is not resurrected.
  assert.equal(
    await internals.reopenSystemError({ db, errorId: 'missing', seenAt: stale }),
    false,
  );
});

test('the send-boundary gate: unit truth table', () => {
  assert.equal(
    internals.renderedMailCarriesCode({ html: '<p>123456</p>', text: 'no code here' }, '123456'),
    false,
  );
  assert.equal(
    internals.renderedMailCarriesCode({ html: '<p>123456</p>', text: '123456' }, '123456'),
    true,
  );
  assert.equal(internals.renderedMailCarriesCode({ html: 'x', text: 'y' }, ''), false);
});

test('a code-free render 500s at the handler and spends no rate slot, challenge, or mail', async () => {
  const db = fakeDb();
  const sent = [];
  const handler = createSendOtpHandler({
    db,
    getConfig: async () => CONFIG,
    sendEmail: async (m) => { sent.push(m); return { status: 'sent', providerMessageId: 'id', retries: 0 }; },
    log: { error() {}, warn() {} },
    // Injected render seam: a "valid" render whose bodies lack the code —
    // the gate must catch it BEFORE the rate slot (ADR 0001, decision 9).
    renderFn: () => ({
      subject: 's', html: '<p>welcome</p>', text: 'welcome',
      usedFallback: false, overrideErrors: [], warnings: [],
      storeRendered: false, hasLegalFooterHtml: true, hasLegalFooterText: true,
    }),
  });
  const res = fakeRes();
  await handler({ method: 'POST', body: { email: 'a@example.org' } }, res);
  assert.equal(res.statusCode, 500);
  assert.equal(sent.length, 0);
  const keys = [...db.store.keys()];
  assert.equal(keys.filter((k) => k.startsWith('auth_rate_limits/')).length, 0);
  assert.equal(keys.filter((k) => k.startsWith('auth_challenges/')).length, 0);
});

test('sendOtpCode maps a failed provider send to 502', async () => {
  const { handler } = sendDeps({ sendResult: { providerMessageId: null, status: 'failed', error: 'down', retries: 2 } });
  const res = fakeRes();
  await handler({ method: 'POST', body: { email: 'a@example.org' } }, res);
  assert.equal(res.statusCode, 502);
});

// --- verify ------------------------------------------------------------------

function fakeAuth() {
  const users = new Map(); // email -> uid
  const records = new Map(); // uid -> Auth properties
  const updates = [];
  const minted = [];
  return {
    users, records, updates, minted,
    async getUserByEmail(email) {
      if (!users.has(email)) {
        const err = new Error('no user');
        err.code = 'auth/user-not-found';
        throw err;
      }
      return { email, emailVerified: false, ...records.get(users.get(email)), uid: users.get(email) };
    },
    async createUser(props) {
      const uid = `uid-${users.size + 1}`;
      users.set(props.email, uid);
      records.set(uid, { ...props, uid });
      return { ...props, uid };
    },
    async updateUser(uid, props) {
      updates.push({ uid, ...props });
      const email = [...users].find(([, value]) => value === uid)?.[0];
      assert.ok(email, 'only an existing account can be updated');
      users.delete(email);
      users.set(props.email || email, uid);
      const updated = { ...records.get(uid), email: props.email || email, ...props, uid };
      records.set(uid, updated);
      return updated;
    },
    async createCustomToken(uid) {
      minted.push(uid);
      return `custom-token-for-${uid}`;
    },
  };
}

test('verifyOtpCode: full round trip creates the user and returns a custom token', async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  const { token } = await createChallenge({ db, email: 'a@example.org', code: '123456' });
  const handler = createVerifyOtpHandler({ db, auth });
  const res = fakeRes();
  await handler({ method: 'POST', body: { challengeId: token, email: 'a@example.org', code: '123456' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.token, 'custom-token-for-uid-1');
  assert.equal(auth.users.get('a@example.org'), 'uid-1');
  assert.equal(auth.records.get('uid-1').emailVerified, true);
  assert.deepEqual(auth.updates, []);
});

test('verifyOtpCode: existing user is reused, not recreated', async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  auth.users.set('a@example.org', 'uid-existing');
  const { token } = await createChallenge({ db, email: 'a@example.org', code: '123456' });
  const handler = createVerifyOtpHandler({ db, auth });
  const res = fakeRes();
  await handler({ method: 'POST', body: { challengeId: token, email: 'A@Example.org', code: '123456' } }, res);
  assert.equal(res.body.token, 'custom-token-for-uid-existing');
  assert.deepEqual(auth.updates, [{ uid: 'uid-existing', email: 'a@example.org', emailVerified: true }]);
  assert.equal(auth.records.get('uid-existing').emailVerified, true);
  assert.equal(auth.users.size, 1);
});

test('verifyOtpCode: a precreated unverified account is verified before its token is minted', async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  auth.users.set('a@example.org', 'uid-ticket-attendee');
  auth.records.set('uid-ticket-attendee', { email: 'a@example.org', emailVerified: false });
  let finishUpdate;
  let started;
  const updating = new Promise((resolve) => { started = resolve; });
  const update = auth.updateUser;
  auth.updateUser = async (uid, props) => {
    started();
    await new Promise((resolve) => { finishUpdate = resolve; });
    return update(uid, props);
  };
  const mint = auth.createCustomToken;
  auth.createCustomToken = async (uid) => {
    assert.equal(auth.records.get(uid).emailVerified, true);
    return mint(uid);
  };
  const { token } = await createChallenge({ db, email: 'a@example.org', code: '123456' });
  const handler = createVerifyOtpHandler({ db, auth });
  const req = { method: 'POST', body: { challengeId: token, email: ' A@Example.org ', code: '123456' } };
  const res = fakeRes();
  const first = handler(req, res);
  await Promise.race([updating, first]);
  assert.equal(typeof finishUpdate, 'function', 'verified proof must reach the Auth verification update');
  assert.deepEqual(auth.minted, []);
  const replay = fakeRes();
  await handler(req, replay);
  assert.equal(replay.statusCode, 401, 'the in-flight verification keeps its challenge consumed');
  finishUpdate();
  await first;
  assert.equal(res.statusCode, 200);
  assert.deepEqual(auth.updates, [{ uid: 'uid-ticket-attendee', email: 'a@example.org', emailVerified: true }]);
  assert.deepEqual(auth.minted, ['uid-ticket-attendee']);
  assert.equal(db.store.has(`auth_challenges/${token}`), false);
});

test('verifyOtpCode: an already verified account needs no verification write', async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  auth.users.set('a@example.org', 'uid-existing');
  auth.records.set('uid-existing', { email: 'a@example.org', emailVerified: true });
  auth.updateUser = async () => assert.fail('already verified email must not be rewritten');
  const { token } = await createChallenge({ db, email: 'a@example.org', code: '123456' });
  const res = fakeRes();
  await createVerifyOtpHandler({ db, auth })({ method: 'POST', body: { challengeId: token, email: 'a@example.org', code: '123456' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.token, 'custom-token-for-uid-existing');
});

test('verifyOtpCode: wrong code or a different email cannot verify an existing account', async () => {
  const db = fakeDb();
  const auth = new Proxy({}, { get() { assert.fail('unproven OTP must never reach Auth'); } });
  const { token } = await createChallenge({ db, email: 'a@example.org', code: '123456' });
  const handler = createVerifyOtpHandler({ db, auth });
  for (const body of [{ email: 'a@example.org', code: '654321' }, { email: 'b@example.org', code: '123456' }]) {
    const res = fakeRes();
    await handler({ method: 'POST', body: { challengeId: token, ...body } }, res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.error.code, 'invalid-code');
  }
});

test('verifyOtpCode: a lookup identity mismatch cannot verify or sign in an account', async () => {
  for (const record of [
    { uid: 'uid-existing', email: 'other@example.org', emailVerified: false },
    { uid: '', email: 'a@example.org', emailVerified: false },
  ]) {
    const db = fakeDb();
    const auth = fakeAuth();
    auth.getUserByEmail = async () => record;
    const { token } = await createChallenge({ db, email: 'a@example.org', code: '123456' });
    const res = fakeRes();
    await createVerifyOtpHandler({ db, auth, log: { error() {} } })(
      { method: 'POST', body: { challengeId: token, email: 'a@example.org', code: '123456' } }, res,
    );
    assert.equal(res.statusCode, 500);
    assert.deepEqual(auth.updates, []);
    assert.deepEqual(auth.minted, []);
    assert.equal(db.store.get(`auth_challenges/${token}`).consumedAt, null);
  }
});

test('verifyOtpCode: verification must confirm the same UID and proven email before token issuance', async () => {
  for (const mismatch of [
    { uid: 'uid-other' },
    { email: 'other@example.org' },
    { emailVerified: false },
  ]) {
    const db = fakeDb();
    const auth = fakeAuth();
    auth.users.set('a@example.org', 'uid-existing');
    auth.updateUser = async () => ({ uid: 'uid-existing', email: 'a@example.org', emailVerified: true, ...mismatch });
    const { token } = await createChallenge({ db, email: 'a@example.org', code: '123456' });
    const res = fakeRes();
    await createVerifyOtpHandler({ db, auth, log: { error() {} } })(
      { method: 'POST', body: { challengeId: token, email: 'a@example.org', code: '123456' } }, res,
    );
    assert.equal(res.statusCode, 500);
    assert.deepEqual(auth.minted, []);
    assert.equal(db.store.get(`auth_challenges/${token}`).consumedAt, null);
  }
});

test('verifyOtpCode: verification update failures mint no token or replacement account and release the challenge', async () => {
  for (const code of ['auth/internal-error', 'auth/user-not-found', 'auth/email-already-exists']) {
    const db = fakeDb();
    const auth = fakeAuth();
    auth.users.set('a@example.org', 'uid-existing');
    auth.createUser = async () => assert.fail('an update failure must not create a replacement account');
    const update = auth.updateUser;
    auth.updateUser = async () => { throw Object.assign(new Error('Synthetic Auth update failure'), { code }); };
    const { token } = await createChallenge({ db, email: 'a@example.org', code: '123456' });
    const handler = createVerifyOtpHandler({ db, auth, log: { error() {} } });
    const req = { method: 'POST', body: { challengeId: token, email: 'a@example.org', code: '123456' } };
    const refused = fakeRes();
    await handler(req, refused);
    assert.equal(refused.statusCode, 500, code);
    assert.deepEqual(refused.body, { error: { code: 'internal', message: 'Sign-in failed. Try again.' } });
    assert.deepEqual(auth.minted, []);
    assert.equal(db.store.get(`auth_challenges/${token}`).consumedAt, null);
    auth.updateUser = update;
    const retried = fakeRes();
    await handler(req, retried);
    assert.equal(retried.statusCode, 200);
    assert.equal(retried.body.token, 'custom-token-for-uid-existing');
  }
});

test('verifyOtpCode: a failed token mint retries the proven account without repeating verification', async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  auth.users.set('a@example.org', 'uid-existing');
  const mint = auth.createCustomToken;
  auth.createCustomToken = async () => { throw new Error('Synthetic token signing failure'); };
  const { token } = await createChallenge({ db, email: 'a@example.org', code: '123456' });
  const handler = createVerifyOtpHandler({ db, auth, log: { error() {} } });
  const req = { method: 'POST', body: { challengeId: token, email: 'a@example.org', code: '123456' } };
  const refused = fakeRes();
  await handler(req, refused);
  assert.equal(refused.statusCode, 500);
  assert.equal(auth.records.get('uid-existing')?.emailVerified, true);
  assert.equal(db.store.get(`auth_challenges/${token}`).consumedAt, null);
  auth.createCustomToken = mint;
  const retried = fakeRes();
  await handler(req, retried);
  assert.equal(retried.statusCode, 200);
  assert.equal(auth.updates.length, 1);
  assert.deepEqual(auth.minted, ['uid-existing']);
});

test('verifyOtpCode: wrong code, bad shapes, and replay all fail with one shape', async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  const { token } = await createChallenge({ db, email: 'a@example.org', code: '123456' });
  const handler = createVerifyOtpHandler({ db, auth });

  const wrong = fakeRes();
  await handler({ method: 'POST', body: { challengeId: token, email: 'a@example.org', code: '654321' } }, wrong);
  assert.equal(wrong.statusCode, 401);
  assert.equal(wrong.body.error.code, 'invalid-code');

  const badShape = fakeRes();
  await handler({ method: 'POST', body: { challengeId: token, email: 'a@example.org', code: '12345' } }, badShape);
  assert.equal(badShape.statusCode, 400);

  const ok = fakeRes();
  await handler({ method: 'POST', body: { challengeId: token, email: 'a@example.org', code: '123456' } }, ok);
  assert.equal(ok.statusCode, 200);

  const replay = fakeRes();
  await handler({ method: 'POST', body: { challengeId: token, email: 'a@example.org', code: '123456' } }, replay);
  assert.equal(replay.statusCode, 401);
  assert.equal(replay.body.error.code, 'invalid-code');
});

test('verifyOtpCode: an unexpected auth error is a 500, not user creation', async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  auth.getUserByEmail = async () => { const e = new Error('backend down'); e.code = 'auth/internal-error'; throw e; };
  const { token } = await createChallenge({ db, email: 'a@example.org', code: '123456' });
  const handler = createVerifyOtpHandler({ db, auth, log: { error() {}, warn() {} } });
  const res = fakeRes();
  await handler({ method: 'POST', body: { challengeId: token, email: 'a@example.org', code: '123456' } }, res);
  assert.equal(res.statusCode, 500);
  // The correctly answered challenge survives the transient failure: the
  // same code verifies again without a new email/rate slot.
  const retry = await verifyChallenge({ db, token, email: 'a@example.org', code: '123456' });
  assert.equal(retry.ok, true);
});

// Historical-demo policy is server-owned and precedes every mutation.
test('sendOtpCode refuses historical demos before mail, templates, limits, or challenges', async () => {
  const db = fakeDb();
  db.store.set('config/event', { historicalDemo: true });
  // A broken template would write a system error and notify without the gate.
  db.store.set('email_templates/auth.otp', { html: '<p>Broken</p>', text: 'Broken' });
  const before = structuredClone(db.store);
  const { handler, sent, notices } = sendDeps({ db });
  const res = fakeRes();
  await handler({ method: 'POST', body: { email: 'a@example.org', historicalDemo: false } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.code, 'read-only-demo');
  assert.deepEqual(db.store, before);
  assert.deepEqual(sent, []);
  assert.deepEqual(notices, []);
});

test('verifyOtpCode refuses valid and wrong codes without consuming a preexisting challenge or touching Auth', async () => {
  const db = fakeDb();
  const { token } = await createChallenge({ db, email: 'a@example.org', code: '123456' });
  db.store.set('config/event', { historicalDemo: true });
  const before = structuredClone(db.store);
  const auth = new Proxy({}, { get() { assert.fail('Auth must not be touched'); } });
  const handler = createVerifyOtpHandler({ db, auth });
  for (const code of ['123456', '654321']) {
    const res = fakeRes();
    await handler({ method: 'POST', body: { challengeId: token, email: 'a@example.org', code, historicalDemo: false } }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error.code, 'read-only-demo');
    assert.deepEqual(db.store, before);
  }
  // Once policy permits ordinary writes, the unconsumed code still works.
  db.store.set('config/event', { historicalDemo: false });
  const res = fakeRes();
  await createVerifyOtpHandler({ db, auth: fakeAuth() })({
    method: 'POST', body: { challengeId: token, email: 'a@example.org', code: '123456' },
  }, res);
  assert.equal(res.statusCode, 200);
});

test('both OTP endpoints fail closed when config cannot establish write permission', async () => {
  for (const event of [null, { historicalDemo: 'false' }]) {
    const db = fakeDb();
    db.store.set('config/event', event);
    const before = structuredClone(db.store);
    const { handler, sent } = sendDeps({ db });
    for (const endpoint of [handler, createVerifyOtpHandler({ db, auth: fakeAuth() })]) {
      const res = fakeRes();
      await endpoint({ method: 'POST', body: { email: 'a@example.org', challengeId: 'x', code: '123456' } }, res);
      assert.equal(res.statusCode, 503);
      assert.equal(res.body.error.code, 'config-unavailable');
      assert.deepEqual(db.store, before);
    }
    assert.deepEqual(sent, []);
  }
});

test('OTP send sees changed server policy even when the rendered config is stale', async () => {
  const db = fakeDb();
  const { handler, sent } = sendDeps({ db });
  const req = { method: 'POST', body: { email: 'a@example.org' } };
  const first = fakeRes();
  await handler(req, first);
  assert.equal(first.statusCode, 200);
  db.store.set('config/event', { historicalDemo: true });
  const before = structuredClone(db.store);
  const blocked = fakeRes();
  await handler(req, blocked);
  assert.equal(blocked.statusCode, 403);
  assert.equal(sent.length, 1);
  assert.deepEqual(db.store, before);
});

test('cleanupExpiredAuthChallenges states a time limit that fits a full sweep', () => {
  // A full run is up to 40 pages in each of five collections, one query and
  // one batch commit per page. The 60-second default does not fit that.
  const { handlers } = require('./otp.cjs');
  assert.equal(handlers.cleanupExpiredAuthChallenges.__endpoint.timeoutSeconds, 300);
});

test('sendOtpCode mails the code in the sign-in page language the event offers', async () => {
  const bilingual = { ...CONFIG, event: { ...CONFIG.event, contentLanguages: { default: 'en', available: ['en', 'es'] } } };
  const sent = [];
  const handler = createSendOtpHandler({
    db: fakeDb(),
    getConfig: async () => bilingual,
    sendEmail: async (m) => { sent.push(m); return { providerMessageId: 'id', status: 'sent', providerStatus: 200, retries: 0 }; },
    log: { error() {}, warn() {} },
  });
  await handler({ method: 'POST', body: { email: 'es@example.org', lang: 'es' } }, fakeRes());
  await handler({ method: 'POST', body: { email: 'fr@example.org', lang: 'fr' } }, fakeRes());
  assert.equal(sent.length, 2);
  assert.match(sent[0].subject, /^\d{6} es tu código para iniciar sesión en Example Summit$/);
  assert.match(sent[0].html, /<html lang="es">/);
  assert.match(sent[1].subject, /^\d{6} is your sign-in code for Example Summit$/);
});

// Issue 675: the Owners of a read-only site download its data before the
// deletion, and an Owner without a Google account needs the emailed code.
const CLOSING = [
  ['the deletion is on', { conferenceDeletionSince: '2026-12-01T00:00:00Z' }, 'team-only', /This event is over/],
  ['the accounts were deleted', { days: [{ date: '2026-10-21' }], accountsDeletedOn: '2027-10-21' }, 'accounts-deleted', /October 21, 2027/],
];
for (const [name, closing, code, words] of CLOSING) {
  test(`on a read-only site where ${name}, a code reaches anyone and signs in only the team`, async () => {
    const db = fakeDb();
    db.store.set('config/event', { historicalDemo: true, ...closing });
    db.store.set('config/bootstrap', { adminEmails: ['owner@example.org'], viewAccess: { 'viewer@example.org': null } });
    const options = [];
    const send = createSendOtpHandler({
      db, getConfig: async () => CONFIG, log: { error() {}, warn() {} },
      sendEmail: async (_message, option) => { options.push(option); return { providerMessageId: 'id', status: 'sent', providerStatus: 200, retries: 0 }; },
    });
    const answers = [];
    for (const email of ['owner@example.org', 'attendee@example.org']) {
      const res = fakeRes();
      await send({ method: 'POST', body: { email } }, res);
      answers.push([res.statusCode, Object.keys(res.body).sort().join()]);
    }
    assert.equal(answers[0][0], 200);
    assert.deepEqual(answers[0], answers[1], 'the answer must not tell whose address is on the team');
    assert.deepEqual(options, [{ onReadOnlySite: true }, { onReadOnlySite: true }]);

    // The attendee has an account already, so only the team check stops them.
    const auth = fakeAuth();
    for (const email of ['attendee@example.org', 'owner@example.org']) await auth.createUser({ email });
    const verify = async (email, typed) => {
      const { token } = await createChallenge({ db, email, code: '123456' });
      const res = fakeRes();
      await createVerifyOtpHandler({ db, auth })({ method: 'POST', body: { challengeId: token, email, code: typed } }, res);
      return res;
    };
    const wrong = await verify('attendee@example.org', '654321');
    assert.notEqual(wrong.body.error.code, code, 'a wrong code must not reach the team check');
    const refused = await verify('attendee@example.org', '123456');
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body.error.code, code);
    assert.match(refused.body.error.message, words);
    assert.equal(refused.body.customToken, undefined);
    assert.equal((await verify('owner@example.org', '123456')).statusCode, 200);
    // A viewer reads the closed site too.
    assert.equal((await verify('viewer@example.org', '123456')).statusCode, 200);
  });
}

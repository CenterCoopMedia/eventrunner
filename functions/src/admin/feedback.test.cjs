'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createSubmitFeedbackHandler,
  createUpdateFeedbackStatusHandler,
  takeFeedbackRateLimitSlot,
  looksLikeBot,
  internals,
} = require('./feedback.cjs');
const { ScreenshotError } = require('shared/screenshots');

// ---------------------------------------------------------------- fixtures

/** Minimal in-memory Firestore fake: doc get/set/update, collection.doc() auto-id, transactions. */
function fakeDb() {
  const store = new Map();
  const key = (c, id) => `${c}/${id}`;

  let autoId = 0;
  function docRef(c, id) {
    return {
      __c: c,
      __id: id,
      get id() { return id; },
      async get() {
        if (c === 'config' && id === 'event' && !store.has(key(c, id))) {
          return { exists: true, data: () => ({}) };
        }
        // requireAdmin reads config/bootstrap live from this db (fails
        // closed on an absent document); served outside `store` so the
        // "writes nothing" assertions keep counting only what a handler wrote.
        if (c === 'config' && id === 'bootstrap') {
          return { exists: true, data: () => ({ adminEmails: ['admin@example.org'] }) };
        }
        const data = store.get(key(c, id));
        return { exists: data !== undefined, data: () => data };
      },
      async set(data) { store.set(key(c, id), data); },
      async update(patch) {
        const existing = store.get(key(c, id)) || {};
        store.set(key(c, id), { ...existing, ...patch });
      },
      async create(data) {
        if (store.has(key(c, id))) {
          const err = new Error(`ALREADY_EXISTS: document ${c}/${id} already exists`);
          err.code = 6; // gRPC ALREADY_EXISTS, same as the real Firestore SDK
          throw err;
        }
        store.set(key(c, id), data);
      },
    };
  }
  return {
    store,
    collection: (c) => ({
      doc: (id) => docRef(c, id === undefined ? `auto-${(autoId += 1)}` : id),
    }),
    async runTransaction(fn) {
      return fn({
        get: async (ref) => ref.get(),
        set: (ref, data) => { store.set(key(ref.__c, ref.__id), data); },
        update: (ref, patch) => ref.update(patch),
        create: (ref, data) => {
          if (store.has(key(ref.__c, ref.__id))) throw new Error(`ALREADY_EXISTS: document ${ref.__c}/${ref.__id} already exists`);
          store.set(key(ref.__c, ref.__id), data);
        },
      });
    },
  };
}

function fakeReq({ method = 'POST', body = {}, headers = {} } = {}) {
  return {
    method,
    body,
    headers,
    get(name) { return headers[name.toLowerCase()]; },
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

const ADMIN_TOKEN = 'admin-token';
const NON_ADMIN_TOKEN = 'user-token';
const fakeAuth = {
  async verifyIdToken(token) {
    if (token === ADMIN_TOKEN) return { uid: 'admin1', email: 'admin@example.org', email_verified: true };
    if (token === NON_ADMIN_TOKEN) return { uid: 'user1', email: 'user@example.org', email_verified: true };
    throw new Error('bad token');
  },
};
const getConfig = async () => ({ bootstrap: { adminEmails: ['admin@example.org'] } });
function adminReq(body) {
  return { method: 'POST', headers: { authorization: `Bearer ${ADMIN_TOKEN}` }, body };
}

const NOW = 1_700_000_000_000;
/** A submission that clears the honeypot + time-gate checks. */
function realBody(overrides = {}) {
  return {
    message: 'The registration link on the schedule page 404s.',
    startedAt: NOW - internals.MIN_ELAPSED_MS - 1000,
    honeypot: '',
    ...overrides,
  };
}

test('signed-out screenshots require the feedback feature and invalid image decoding spends the existing rate limit', async () => {
  const db = fakeDb();
  let decodes = 0;
  const handler = createSubmitFeedbackHandler({
    db, now: () => NOW,
    render: async () => { decodes += 1; throw new ScreenshotError('Choose a valid screenshot.'); },
  });
  const req = fakeReq({ body: realBody({ screenshots: ['AAAA'] }) });
  const off = fakeRes();
  await handler(req, off);
  assert.equal(off.statusCode, 404);
  assert.equal(decodes, 0);
  await db.collection('config').doc('features').set({ feedbackInbox: true });
  for (let attempt = 0; attempt < internals.RATE_LIMIT_MAX; attempt += 1) {
    const invalid = fakeRes();
    await handler(req, invalid);
    assert.equal(invalid.statusCode, 400);
  }
  const limited = fakeRes();
  await handler(req, limited);
  assert.equal(limited.statusCode, 429);
  assert.equal(decodes, internals.RATE_LIMIT_MAX);
  assert.equal([...db.store.keys()].filter((path) => path.startsWith('feedback/')).length, 0);
});

// --------------------------------------------------------------- looksLikeBot

test('looksLikeBot flags a filled honeypot regardless of timing', () => {
  assert.equal(looksLikeBot({ honeypot: 'i am a bot', startedAt: NOW - 60000, now: NOW }), true);
});

test('looksLikeBot flags a submission faster than a human could type', () => {
  assert.equal(looksLikeBot({ honeypot: '', startedAt: NOW - 100, now: NOW }), true);
});

test('looksLikeBot flags a missing/invalid startedAt', () => {
  assert.equal(looksLikeBot({ honeypot: '', startedAt: undefined, now: NOW }), true);
  assert.equal(looksLikeBot({ honeypot: '', startedAt: 'nope', now: NOW }), true);
});

test('looksLikeBot passes a normal, slower submission', () => {
  assert.equal(looksLikeBot({ honeypot: '', startedAt: NOW - 10000, now: NOW }), false);
});

// ------------------------------------------------------------- submitFeedback

test('accepts a well-formed submission and writes the feedback collection', async () => {
  const db = fakeDb();
  const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
  const res = fakeRes();
  await handler(fakeReq({ body: realBody({ email: 'ATTENDEE@Example.org', category: 'bug' }) }), res);
  assert.equal(res.statusCode, 201);
  assert.ok(res.body.ok);
  const [, row] = [...db.store.entries()].find(([k]) => k.startsWith('feedback/'));
  assert.equal(row.message, realBody().message);
  assert.equal(row.email, 'attendee@example.org');
  assert.equal(row.category, 'bug');
  assert.equal(row.status, 'new');
  assert.match(row.ipHash, /^[0-9a-f]{64}$/);
});

test('rejects non-POST with 405', async () => {
  const handler = createSubmitFeedbackHandler({ db: fakeDb() });
  const res = fakeRes();
  await handler(fakeReq({ method: 'GET' }), res);
  assert.equal(res.statusCode, 405);
});

test('rejects a missing message with 400 and writes nothing', async () => {
  const db = fakeDb();
  const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
  const res = fakeRes();
  await handler(fakeReq({ body: realBody({ message: '' }) }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(db.store.size, 0);
});

test('rejects an invalid email with 400', async () => {
  const db = fakeDb();
  const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
  const res = fakeRes();
  await handler(fakeReq({ body: realBody({ email: 'not-an-email' }) }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(db.store.size, 0);
});

test('accepts a local part the browser email field allows', async () => {
  for (const email of ["o'connor@example.org", 'user!tag@example.org']) {
    const db = fakeDb();
    const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
    const res = fakeRes();
    await handler(fakeReq({ body: realBody({ email }) }), res);
    assert.equal(res.statusCode, 201, email);
    const [, row] = [...db.store.entries()].find(([key]) => key.startsWith('feedback/'));
    assert.equal(row.email, email, email);
  }
});

test('rejects an email that would add a mailto header or a second recipient', async () => {
  for (const email of [
    'ada@example.org?bcc=other@example.org',
    'ada@example.org,other@example.org',
    'ada@example.org&subject=hi',
    'ada@example.org%0abcc:other@example.org',
  ]) {
    const db = fakeDb();
    const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
    const res = fakeRes();
    await handler(fakeReq({ body: realBody({ email }) }), res);
    assert.equal(res.statusCode, 400, email);
    assert.equal(db.store.size, 0, email);
  }
});

test('an unknown category falls back to feedback rather than rejecting', async () => {
  const db = fakeDb();
  const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
  await handler(fakeReq({ body: realBody({ category: 'nonsense' }) }), fakeRes());
  const [, row] = [...db.store.entries()].find(([k]) => k.startsWith('feedback/'));
  assert.equal(row.category, 'feedback');
});

test('rejects an oversized body with 413 before writing anything', async () => {
  const db = fakeDb();
  const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
  const res = fakeRes();
  await handler(fakeReq({ body: realBody({ message: 'x'.repeat(internals.MAX_BODY_BYTES + 1) }) }), res);
  assert.equal(res.statusCode, 413);
  assert.equal(db.store.size, 0);
});

test('truncates an oversized message instead of rejecting', async () => {
  const db = fakeDb();
  const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
  const longMessage = 'm'.repeat(internals.MAX_MESSAGE_LEN + 500);
  await handler(fakeReq({ body: realBody({ message: longMessage }) }), fakeRes());
  const [, row] = [...db.store.entries()].find(([k]) => k.startsWith('feedback/'));
  assert.equal(row.message.length, internals.MAX_MESSAGE_LEN);
});

// --- honeypot / time gate: identical-looking success, nothing written -------------

test('a filled honeypot gets a success-shaped response but writes nothing', async () => {
  const db = fakeDb();
  const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
  const res = fakeRes();
  await handler(fakeReq({ body: realBody({ honeypot: 'gotcha' }) }), res);
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.body, { ok: true });
  assert.equal(db.store.size, 0);
});

test('a submission faster than the minimum elapsed time is silently dropped', async () => {
  const db = fakeDb();
  const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
  const res = fakeRes();
  await handler(fakeReq({ body: realBody({ startedAt: NOW - 10 }) }), res);
  assert.equal(res.statusCode, 201);
  assert.equal(db.store.size, 0);
});

// --- submissionKey (Codex P2: retries after a dropped response must be idempotent) --

test('rejects a malformed submissionKey with 400 and writes nothing', async () => {
  const db = fakeDb();
  const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
  const res = fakeRes();
  await handler(fakeReq({ body: realBody({ submissionKey: 'short' }) }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(db.store.size, 0);
});

test('rejects a submissionKey with characters outside [A-Za-z0-9_-]', async () => {
  const db = fakeDb();
  const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
  const res = fakeRes();
  await handler(fakeReq({ body: realBody({ submissionKey: 'not/a valid key!!' }) }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(db.store.size, 0);
});

test('uses a valid submissionKey as the feedback doc id', async () => {
  const db = fakeDb();
  const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
  const res = fakeRes();
  const key = 'a1b2c3d4e5f6g7h8';
  await handler(fakeReq({ body: realBody({ submissionKey: key }) }), res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.id, key);
  assert.ok(db.store.has(`feedback/${key}`));
});

test('an equivalent retry leaves its feedback row unchanged, takes another rate slot, and sends one confirmation', async () => {
  const db = fakeDb();
  const attemptedOnceKeys = [];
  const deliveredOnceKeys = new Set();
  const sendEmail = async (mail) => {
    attemptedOnceKeys.push(mail.onceKey);
    if (deliveredOnceKeys.has(mail.onceKey)) return { status: 'duplicate' };
    deliveredOnceKeys.add(mail.onceKey);
    return { status: 'sent' };
  };
  const handler = createSubmitFeedbackHandler({
    db,
    now: () => NOW,
    sendEmail,
    getConfig: async () => ({ event: { name: 'Test Summit', sender: {} } }),
  });
  const submissionKey = 'retry-key-0123456789';
  const body = realBody({
    submissionKey,
    message: '  The registration link is broken.  ',
    email: 'ATTENDEE@Example.org',
    category: 'unknown',
  });
  const feedbackRows = () => [...db.store.keys()].filter((k) => k.startsWith('feedback/'));

  const res1 = fakeRes();
  await handler(fakeReq({ body }), res1);
  assert.equal(res1.statusCode, 201);
  assert.equal(feedbackRows().length, 1);
  const storedAfterFirstAttempt = structuredClone(db.store.get(`feedback/${submissionKey}`));

  // Simulate the client never seeing res1 (e.g. the connection dropped) and
  // retrying the same normalized submission.
  const res2 = fakeRes();
  await handler(fakeReq({ body: realBody({
    submissionKey,
    message: 'The registration link is broken.',
    email: 'attendee@example.org',
    category: 'feedback',
  }) }), res2);
  assert.equal(res2.statusCode, 201);
  assert.equal(res2.body.id, res1.body.id);
  assert.equal(feedbackRows().length, 1, 'the retry must not create a second row');
  assert.deepEqual(db.store.get(`feedback/${submissionKey}`), storedAfterFirstAttempt);
  const [, rateLimit] = [...db.store.entries()].find(([key]) => key.startsWith('feedback_rate_limits/'));
  assert.equal(rateLimit.requests.length, 2, 'the retry must consume another rate-limit slot');

  // The retry reaches the email core so a dropped first send can recover,
  // but the stable onceKey lets that core deliver only one confirmation.
  assert.equal(attemptedOnceKeys.length, 2);
  assert.equal(attemptedOnceKeys[0], attemptedOnceKeys[1]);
  assert.equal(deliveredOnceKeys.size, 1);
});

test('identical retries are rate-limited after five requests without another row or email', async () => {
  const db = fakeDb();
  const attemptedOnceKeys = [];
  const deliveredOnceKeys = new Set();
  const handler = createSubmitFeedbackHandler({
    db,
    now: () => NOW,
    sendEmail: async (mail) => {
      attemptedOnceKeys.push(mail.onceKey);
      if (deliveredOnceKeys.has(mail.onceKey)) return { status: 'duplicate' };
      deliveredOnceKeys.add(mail.onceKey);
      return { status: 'sent' };
    },
    getConfig: async () => ({ event: { name: 'Test Summit', sender: {} } }),
  });
  const submissionKey = 'bounded-retry-0123456789';
  const body = realBody({ submissionKey, email: 'attendee@example.org' });

  for (let i = 0; i < internals.RATE_LIMIT_MAX; i += 1) {
    const accepted = fakeRes();
    await handler(fakeReq({ body }), accepted);
    assert.equal(accepted.statusCode, 201, `request ${i + 1} should succeed`);
  }
  const storedAfterAcceptedRequests = structuredClone(db.store.get(`feedback/${submissionKey}`));

  const limited = fakeRes();
  await handler(fakeReq({ body }), limited);

  assert.equal(limited.statusCode, 429);
  assert.equal(limited.body.error.code, 'rate-limited');
  assert.deepEqual(db.store.get(`feedback/${submissionKey}`), storedAfterAcceptedRequests);
  assert.equal([...db.store.keys()].filter((key) => key.startsWith('feedback/')).length, 1);
  const [, rateLimit] = [...db.store.entries()].find(([key]) => key.startsWith('feedback_rate_limits/'));
  assert.equal(rateLimit.requests.length, internals.RATE_LIMIT_MAX);
  assert.equal(attemptedOnceKeys.length, internals.RATE_LIMIT_MAX);
  assert.equal(deliveredOnceKeys.size, 1);
});

test('a used submissionKey with a changed normalized field returns 409 and consumes a rate slot', async (t) => {
  const changes = [
    ['message', 'A different message.'],
    ['email', 'other@example.org'],
    ['category', 'bug'],
  ];

  for (const [field, value] of changes) {
    await t.test(field, async () => {
      const db = fakeDb();
      const sent = [];
      const handler = createSubmitFeedbackHandler({
        db,
        now: () => NOW,
        sendEmail: async (mail) => { sent.push(mail); return { status: 'sent' }; },
        getConfig: async () => ({ event: { name: 'Test Summit', sender: {} } }),
      });
      const submissionKey = `conflict-${field}-0123456789`;
      const original = realBody({
        submissionKey,
        message: 'The registration link is broken.',
        email: 'attendee@example.org',
        category: 'feedback',
      });
      const first = fakeRes();
      await handler(fakeReq({ body: original }), first);
      assert.equal(first.statusCode, 201);
      assert.equal(sent.length, 1);
      const storedAfterFirstAttempt = structuredClone(db.store.get(`feedback/${submissionKey}`));

      const conflict = fakeRes();
      await handler(fakeReq({ body: { ...original, [field]: value } }), conflict);

      assert.equal(conflict.statusCode, 409);
      assert.equal(conflict.body.error.code, 'conflict');
      assert.deepEqual(db.store.get(`feedback/${submissionKey}`), storedAfterFirstAttempt);
      const [, rateLimit] = [...db.store.entries()].find(([key]) => key.startsWith('feedback_rate_limits/'));
      assert.equal(rateLimit.requests.length, 2);
      assert.equal(sent.length, 1);
    });
  }
});

test('conflicting retries are rate-limited on the sixth total request without changing feedback or email', async () => {
  const db = fakeDb();
  const sent = [];
  const handler = createSubmitFeedbackHandler({
    db,
    now: () => NOW,
    sendEmail: async (mail) => { sent.push(mail); return { status: 'sent' }; },
    getConfig: async () => ({ event: { name: 'Test Summit', sender: {} } }),
  });
  const submissionKey = 'bounded-conflict-0123456789';
  const original = realBody({
    submissionKey,
    message: 'The registration link is broken.',
    email: 'attendee@example.org',
  });

  const first = fakeRes();
  await handler(fakeReq({ body: original }), first);
  assert.equal(first.statusCode, 201);
  const storedAfterFirstAttempt = structuredClone(db.store.get(`feedback/${submissionKey}`));

  for (let i = 1; i <= internals.RATE_LIMIT_MAX; i += 1) {
    const conflict = fakeRes();
    await handler(fakeReq({ body: { ...original, message: `Different message ${i}.` } }), conflict);
    if (i < internals.RATE_LIMIT_MAX) {
      assert.equal(conflict.statusCode, 409, `request ${i + 1} should conflict`);
      assert.equal(conflict.body.error.code, 'conflict');
    } else {
      assert.equal(conflict.statusCode, 429, `request ${i + 1} should be rate-limited`);
      assert.equal(conflict.body.error.code, 'rate-limited');
    }
  }

  assert.deepEqual(db.store.get(`feedback/${submissionKey}`), storedAfterFirstAttempt);
  const [, rateLimit] = [...db.store.entries()].find(([key]) => key.startsWith('feedback_rate_limits/'));
  assert.equal(rateLimit.requests.length, internals.RATE_LIMIT_MAX);
  assert.equal(sent.length, 1);
});

test('a submission with no submissionKey still works (older/non-conforming callers)', async () => {
  const db = fakeDb();
  const handler = createSubmitFeedbackHandler({ db, now: () => NOW });
  const res = fakeRes();
  await handler(fakeReq({ body: realBody() }), res);
  assert.equal(res.statusCode, 201);
  assert.ok(typeof res.body.id === 'string' && res.body.id.length > 0);
});

// --- rate limiting -----------------------------------------------------------------

test('bounds submissions per IP: the (N+1)th within the window is rate-limited', async () => {
  const db = fakeDb();
  let nowMs = NOW;
  const handler = createSubmitFeedbackHandler({ db, now: () => nowMs });
  const ip = '198.51.100.9';

  for (let i = 0; i < internals.RATE_LIMIT_MAX; i += 1) {
    const res = fakeRes();
    await handler(
      fakeReq({
        body: realBody({ startedAt: nowMs - internals.MIN_ELAPSED_MS - 1000, message: `report ${i}` }),
        headers: { 'x-forwarded-for': ip },
      }),
      res,
    );
    assert.equal(res.statusCode, 201, `request ${i} should succeed`);
    nowMs += 1;
  }

  const limitedRes = fakeRes();
  await handler(
    fakeReq({
      body: realBody({ startedAt: nowMs - internals.MIN_ELAPSED_MS - 1000, message: 'one too many' }),
      headers: { 'x-forwarded-for': ip },
    }),
    limitedRes,
  );
  assert.equal(limitedRes.statusCode, 429);
  assert.equal(limitedRes.body.error.code, 'rate-limited');
  assert.ok(limitedRes.headers['Retry-After']);

  const rows = [...db.store.keys()].filter((k) => k.startsWith('feedback/'));
  assert.equal(rows.length, internals.RATE_LIMIT_MAX);
});

test('takeFeedbackRateLimitSlot resets after the window elapses', async () => {
  const db = fakeDb();
  let nowMs = 0;
  for (let i = 0; i < internals.RATE_LIMIT_MAX; i += 1) {
    const r = await takeFeedbackRateLimitSlot({ db, ipHash: 'h', now: () => nowMs });
    assert.equal(r.limited, false);
  }
  assert.equal((await takeFeedbackRateLimitSlot({ db, ipHash: 'h', now: () => nowMs })).limited, true);
  nowMs += internals.RATE_LIMIT_WINDOW_MS + 1;
  assert.equal((await takeFeedbackRateLimitSlot({ db, ipHash: 'h', now: () => nowMs })).limited, false);
});

// --- confirmation email (onceKey-gated) ---------------------------------------------

test('sends an onceKey-gated confirmation email when an email address is given', async () => {
  const db = fakeDb();
  const sent = [];
  const sendEmail = async (message) => { sent.push(message); return { status: 'sent' }; };
  const handler = createSubmitFeedbackHandler({
    db,
    now: () => NOW,
    sendEmail,
    getConfig: async () => ({ event: { name: 'Test Summit', sender: {} } }),
  });
  const res = fakeRes();
  await handler(fakeReq({ body: realBody({ email: 'attendee@example.org' }) }), res);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'attendee@example.org');
  assert.equal(sent[0].tag, 'feedback.confirmation');
  assert.equal(sent[0].onceKey, `feedback-confirmation:${res.body.id}`);
});

test('does not attempt to send an email when none was given', async () => {
  const db = fakeDb();
  const sent = [];
  const sendEmail = async (message) => { sent.push(message); return { status: 'sent' }; };
  const handler = createSubmitFeedbackHandler({
    db,
    now: () => NOW,
    sendEmail,
    getConfig: async () => ({ event: { name: 'Test Summit', sender: {} } }),
  });
  await handler(fakeReq({ body: realBody() }), fakeRes());
  assert.equal(sent.length, 0);
});

test('a failed confirmation send still returns success for the durable submission', async () => {
  const db = fakeDb();
  const sendEmail = async () => { throw new Error('provider down'); };
  const handler = createSubmitFeedbackHandler({
    db,
    now: () => NOW,
    sendEmail,
    getConfig: async () => ({ event: { name: 'Test Summit', sender: {} } }),
    log: { error() {}, warn() {} },
  });
  const res = fakeRes();
  await handler(fakeReq({ body: realBody({ email: 'attendee@example.org' }) }), res);
  assert.equal(res.statusCode, 201);
  assert.ok(res.body.ok);
});

// ------------------------------------------------------------ updateFeedbackStatus

test('updateFeedbackStatus marks a row reviewed and logs the action', async () => {
  const db = fakeDb();
  await db.collection('feedback').doc('f1').set({ message: 'x', status: 'new' });
  const handler = createUpdateFeedbackStatusHandler({ db, auth: fakeAuth, getConfig, now: () => NOW });
  const res = fakeRes();
  await handler(adminReq({ id: 'f1', status: 'reviewed' }), res);
  assert.equal(res.statusCode, 200);
  const row = db.store.get('feedback/f1');
  assert.equal(row.status, 'reviewed');
  assert.equal(row.reviewedBy, 'admin@example.org');
  const logEntry = [...db.store.entries()].find(([k]) => k.startsWith('admin_logs/'))?.[1];
  assert.equal(logEntry.action, 'updateFeedbackStatus');
});

// #1790: the admin list reads live, so a press can repeat one that already
// finished, or land at the same moment as another. The shared fake retries a
// transaction whose reads changed, as Firestore does.
test('updateFeedbackStatus: a repeated press and two presses at once each write once', async () => {
  const { makeFakeDb } = require('../cms/firestoreFake.cjs');
  const seed = () => makeFakeDb({
    'config/bootstrap': { adminEmails: ['admin@example.org'] },
    'feedback/f1': { message: 'x', status: 'new' },
  });
  const press = async (db, at) => {
    const res = fakeRes();
    await createUpdateFeedbackStatusHandler({ db, auth: fakeAuth, getConfig, now: () => at })(adminReq({ id: 'f1', status: 'reviewed' }), res);
    return res;
  };
  const db = seed();
  const first = await press(db, NOW);
  const again = await press(db, NOW + 60_000);
  assert.deepEqual([first.statusCode, again.statusCode], [200, 200]);
  assert.deepEqual(again.body, first.body);
  assert.equal(db.read('feedback', 'f1').reviewedAt.getTime(), NOW);
  assert.equal(db.ids('admin_logs').length, 1);

  const both = seed();
  const [a, b] = await Promise.all([press(both, NOW), press(both, NOW)]);
  assert.deepEqual([a.statusCode, b.statusCode], [200, 200]);
  assert.equal(both.read('feedback', 'f1').status, 'reviewed');
  assert.equal(both.ids('admin_logs').length, 1);
});

test('updateFeedbackStatus rejects an unknown status', async () => {
  const db = fakeDb();
  await db.collection('feedback').doc('f1').set({ message: 'x', status: 'new' });
  const handler = createUpdateFeedbackStatusHandler({ db, auth: fakeAuth, getConfig, now: () => NOW });
  const res = fakeRes();
  await handler(adminReq({ id: 'f1', status: 'bogus' }), res);
  assert.equal(res.statusCode, 400);
});

test('updateFeedbackStatus 404s on an unknown id, gates on admin', async () => {
  const db = fakeDb();
  let res = fakeRes();
  await createUpdateFeedbackStatusHandler({ db, auth: fakeAuth, getConfig })(adminReq({ id: 'ghost', status: 'reviewed' }), res);
  assert.equal(res.statusCode, 404);

  await db.collection('feedback').doc('f1').set({ message: 'x', status: 'new' });
  res = fakeRes();
  await createUpdateFeedbackStatusHandler({ db, auth: fakeAuth, getConfig })(
    { method: 'POST', headers: {}, body: { id: 'f1', status: 'reviewed' } },
    res,
  );
  assert.equal(res.statusCode, 401);
  assert.equal(db.store.get('feedback/f1').status, 'new');
});

test('historical demos refuse feedback with or without email before any row, rate slot, or mail', async () => {
  for (const email of [undefined, 'attendee@example.org']) {
    const db = fakeDb();
    db.store.set('config/event', { historicalDemo: true });
    const before = structuredClone(db.store);
    const handler = createSubmitFeedbackHandler({
      db,
      now: () => NOW,
      getConfig: async () => { assert.fail('render config must not be read'); },
      sendEmail: async () => { assert.fail('mail must not be sent'); },
    });
    const res = fakeRes();
    await handler(fakeReq({ body: realBody({ email, historicalDemo: false }) }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error.code, 'read-only-demo');
    assert.deepEqual(db.store, before);
  }
});

test('feedback fails closed for missing, malformed, or unreadable policy', async () => {
  for (const event of [null, { historicalDemo: 'false' }]) {
    const db = fakeDb();
    db.store.set('config/event', event);
    const before = structuredClone(db.store);
    const res = fakeRes();
    await createSubmitFeedbackHandler({ db, now: () => NOW })(fakeReq({ body: realBody() }), res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error.code, 'config-unavailable');
    assert.deepEqual(db.store, before);
  }
  const db = { collection() { throw new Error('config read failed'); } };
  const res = fakeRes();
  await createSubmitFeedbackHandler({ db, now: () => NOW })(fakeReq({ body: realBody() }), res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error.code, 'config-unavailable');
});

test('the confirmation follows the language the form was sent from when the event offers it', async () => {
  const sent = [];
  const handler = createSubmitFeedbackHandler({
    db: fakeDb(),
    now: () => NOW,
    sendEmail: async (mail) => { sent.push(mail); return { status: 'sent' }; },
    getConfig: async () => ({ event: { name: 'Test Summit', sender: {}, contentLanguages: { default: 'en', available: ['en', 'es'] } } }),
  });
  await handler(fakeReq({ body: realBody({ email: 'luz@example.org', lang: 'es', submissionKey: 'spanish-confirmation' }) }), fakeRes());
  await handler(fakeReq({ body: realBody({ email: 'ada@example.org', lang: 'fr', submissionKey: 'french-confirmation' }) }), fakeRes());
  assert.equal(sent.length, 2);
  assert.equal(sent[0].subject, 'Recibimos tus comentarios sobre Test Summit');
  assert.match(sent[0].html, /<html lang="es">/);
  assert.equal(sent[1].subject, 'We received your feedback — Test Summit');
});

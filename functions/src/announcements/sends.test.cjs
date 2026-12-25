'use strict';

// Announcement email handlers (issues #202, #203, #490) end to end through
// the real email core and the real console and Postmark adapters.
//
// Every scenario uses the public Firestore API only, so it runs on two
// backends: an in-memory Firestore (always, under `npm test`) and the
// Firestore emulator when FIRESTORE_EMULATOR_HOST is set, for example:
//
//   npx firebase emulators:exec --only firestore --project demo-announce \
//     "node --test functions/src/announcements/sends.test.cjs"

const test = require('node:test');
const assert = require('node:assert/strict');
const { stripEventMount } = require('shared/config/publicPath');
const { hosting } = require('../../../firebase.json');

const { createEmailCore, createDeliveryWebhookHandler } = require('../email/send.cjs');
const { createConsoleProvider } = require('../email/providers/console.cjs');
const { createPostmarkProvider } = require('../email/providers/postmark.cjs');
const {
  createListAnnouncementSendsHandler,
  createPreviewAnnouncementEmailHandler,
  createSendAnnouncementTestHandler,
  createSendAnnouncementEmailHandler,
  createGetAnnouncementSendHandler,
  internals: sendsInternals,
} = require('./sends.cjs');
const {
  createEmailUnsubscribeHandler,
  createRemoveEmailSuppressionHandler,
  suppressionIdFor,
  internals: suppressionInternals,
} = require('./suppression.cjs');
const { AUDIENCES } = require('./audience.cjs');

// --- In-memory Firestore ------------------------------------------------------

function alreadyExists() {
  const err = new Error('6 ALREADY_EXISTS: Document already exists');
  err.code = 6;
  return err;
}

function compare(a, b) {
  const va = a instanceof Date ? a.getTime() : a;
  const vb = b instanceof Date ? b.getTime() : b;
  if (va === vb) return 0;
  return va < vb ? -1 : 1;
}

function memoryFirestore() {
  const store = new Map(); // path -> data
  let autoId = 0;
  let lock = Promise.resolve();
  const clone = (value) => (value === undefined ? undefined : structuredClone(value));

  function snapshot(path, ref) {
    const data = store.get(path);
    return { id: path.split('/').pop(), ref, exists: data !== undefined, data: () => clone(data) };
  }

  function docRef(collectionName, id) {
    const path = `${collectionName}/${id}`;
    const ref = {
      id,
      path,
      async get() { return snapshot(path, ref); },
      async create(data) {
        await Promise.resolve();
        if (store.has(path)) throw alreadyExists();
        store.set(path, clone(data));
      },
      async set(data) { store.set(path, clone(data)); },
      async update(patch) {
        if (!store.has(path)) throw new Error(`no document to update: ${path}`);
        store.set(path, { ...store.get(path), ...clone(patch) });
      },
      async delete() { store.delete(path); },
    };
    return ref;
  }

  function query(collectionName, spec = { filters: [], orders: [], after: null, max: null }) {
    const next = (patch) => query(collectionName, { ...spec, ...patch });
    return {
      doc: (id) => docRef(collectionName, id ?? `auto${(autoId += 1)}`),
      async add(data) {
        const ref = docRef(collectionName, `auto${(autoId += 1)}`);
        await ref.set(data);
        return ref;
      },
      where: (field, op, value) => next({ filters: [...spec.filters, { field, op, value }] }),
      // '__name__' orders by the document id, as the Admin SDK does.
      orderBy: (field, dir = 'asc') => next({ orders: [...spec.orders, { field, dir }] }),
      startAfter: (...values) => next({ after: values }),
      limit: (max) => next({ max }),
      select: () => next({}),
      async get() {
        const prefix = `${collectionName}/`;
        let docs = [];
        for (const path of store.keys()) {
          if (!path.startsWith(prefix) || path.slice(prefix.length).includes('/')) continue;
          const data = store.get(path);
          const keep = spec.filters.every(({ field, op, value }) => {
            const v = data[field];
            if (op === '==') return v === value;
            if (op === 'in') return value.includes(v);
            if (op === 'array-contains') return Array.isArray(v) && v.includes(value);
            if (op === '!=') return v !== undefined && v !== null && v !== value;
            throw new Error(`unsupported op ${op}`);
          });
          if (keep) docs.push(snapshot(path, docRef(collectionName, path.slice(prefix.length))));
        }
        const valueOf = (doc, field) => (field === '__name__' ? doc.id : doc.data()[field]);
        // Firestore leaves out a document that lacks an ordered field.
        docs = docs.filter((doc) => spec.orders.every(({ field }) => valueOf(doc, field) !== undefined));
        const order = (a, b) => {
          for (const { field, dir } of spec.orders) {
            const c = compare(valueOf(a, field), valueOf(b, field)) * (dir === 'desc' ? -1 : 1);
            if (c !== 0) return c;
          }
          return 0;
        };
        docs.sort(order);
        if (spec.after) {
          docs = docs.filter((doc) => {
            for (let i = 0; i < spec.orders.length; i += 1) {
              const { field, dir } = spec.orders[i];
              const c = compare(valueOf(doc, field), spec.after[i]);
              if (c !== 0) return dir === 'desc' ? c < 0 : c > 0;
            }
            return false;
          });
        }
        if (spec.max != null) docs = docs.slice(0, spec.max);
        return { docs, empty: docs.length === 0, size: docs.length };
      },
    };
  }

  return {
    collection: (name) => query(name),
    async getAll(...refs) { return Promise.all(refs.map((ref) => ref.get())); },
    async runTransaction(fn) {
      // Serial transactions: enough isolation for these handlers' read-then-write.
      const run = lock.then(async () => {
        const writes = [];
        const tx = {
          get: (target) => target.get(),
          set: (ref, data) => writes.push(() => ref.set(data)),
          update: (ref, patch) => writes.push(() => ref.update(patch)),
          create: (ref, data) => writes.push(() => ref.create(data)),
          delete: (ref) => writes.push(() => ref.delete()),
        };
        const result = await fn(tx);
        for (const write of writes) await write();
        return result;
      });
      lock = run.catch(() => {});
      return run;
    },
  };
}

// --- Backends ---------------------------------------------------------------

const backends = [{ name: 'memory', make: async () => memoryFirestore() }];
if (process.env.FIRESTORE_EMULATOR_HOST) {
  const projectId = process.env.GCLOUD_PROJECT || 'demo-announce';
  backends.push({
    name: 'emulator',
    async make() {
      const { initializeApp, getApps } = require('firebase-admin/app');
      const { getFirestore } = require('firebase-admin/firestore');
      const app = getApps().find((a) => a.name === 'announce-test')
        || initializeApp({ projectId }, 'announce-test');
      const response = await fetch(
        `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${projectId}/databases/(default)/documents`,
        { method: 'DELETE' },
      );
      assert.ok(response.ok, 'the emulator cleared its data');
      return getFirestore(app);
    },
  });
}

// --- Fixtures ---------------------------------------------------------------

const STAFF = 'staff@example.org';
const OPERATOR = 'operator@example.org';
const OUTSIDER = 'outsider@example.org';
const SITE = 'https://site.example.org';

const TOKENS = {
  staff: { uid: 'u-staff', email: STAFF, email_verified: true },
  operator: { uid: 'u-op', email: OPERATOR, email_verified: true },
  outsider: { uid: 'u-out', email: OUTSIDER, email_verified: true },
};
const auth = {
  async verifyIdToken(token) { if (TOKENS[token]) return TOKENS[token]; throw new Error('bad token'); },
  async getUsers(ids) { return { users: ids.map(({ email }) => ({ uid: `uid-${email}`, email, emailVerified: true, disabled: false })) }; },
};

const PEOPLE = [
  { uid: 'a', email: 'Ada@Example.org', registrationStatus: 'approved', speakerId: null },
  { uid: 'b', email: 'ben@example.org', registrationStatus: 'ticketed', speakerId: null },
  { uid: 'c', email: 'cy@example.org', registrationStatus: 'pending', speakerId: null },
  { uid: 'd', email: 'dee@example.org', registrationStatus: 'revoked', speakerId: null },
  { uid: 'e', email: 'eve@example.org', registrationStatus: 'pending', speakerId: 'spk-1' },
  // A second account with Ada's address, in other case: one copy only.
  { uid: 'f', email: 'ada@example.org ', registrationStatus: 'approved', speakerId: null },
  { uid: 'g', email: 'not-an-address', registrationStatus: 'approved', speakerId: null },
];

async function seed(db, { people = PEOPLE, event = {} } = {}) {
  await db.collection('config').doc('bootstrap').set({ adminEmails: [OPERATOR], staffEmails: [STAFF] });
  await db.collection('config').doc('event').set({ historicalDemo: false, ...event });
  for (const person of people) {
    const { uid, ...data } = person;
    await db.collection('users').doc(uid).set(data);
  }
}

function makeConfig(db, providers = { email: { provider: 'console', messageStream: null } }, publicUrl = SITE) {
  return async () => {
    const read = async (id) => (await db.collection('config').doc(id).get()).data();
    const event = await read('event');
    return {
      features: await read('features') ?? {},
      organizer: await read('organizer') ?? null,
      event: {
        ...event,
        name: 'Example Event',
        sender: { email: 'events@example.org', name: 'Example Event', replyTo: 'help@example.org' },
        legal: { postalAddressHtml: '1 Example Street', ...event.legal },
      },
      tierA: { publicUrl },
      providers,
    };
  };
}

function consoleProvider() {
  const mail = [];
  const provider = createConsoleProvider({
    env: { FUNCTIONS_EMULATOR: 'true', E2E_MAIL_FILE: '/tmp/unused' },
    log: { log() {} },
    appendFileSync: (_file, line) => mail.push(JSON.parse(line)),
  });
  let batches = 0;
  const counted = { ...provider, async sendBatch(messages) { batches += 1; return provider.sendBatch(messages); } };
  return { provider: counted, mail, batches: () => batches };
}

const QUIET = { error() {}, warn() {}, info() {}, log() {} };

async function harness({ backend, providerKind = 'console', postmarkStream, seedOptions, batchAnswer, publicUrl, stats, now } = {}) {
  const db = await backend.make();
  await seed(db, seedOptions);
  let provider;
  let mail = [];
  let batches = () => 0;
  let fetchCalls = [];
  let providers = { email: { provider: 'console', messageStream: null, announcementStream: 'announcements' } };
  if (providerKind === 'console') {
    ({ provider, mail, batches } = consoleProvider());
  } else if (providerKind === 'webhook') {
    provider = { name: 'webhook', async send() { throw new Error('not used'); } };
  } else {
    providers = { email: { provider: 'postmark', messageStream: 'outbound', announcementStream: postmarkStream?.id ?? null } };
    fetchCalls = [];
    const fetchImpl = async (url, init) => {
      fetchCalls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
      if (url.includes('/message-streams/')) {
        if (!postmarkStream?.body) return { status: 404, headers: { get: () => null }, json: async () => ({}) };
        return { status: 200, headers: { get: () => null }, json: async () => postmarkStream.body };
      }
      if (url.includes('/stats/')) return { status: 200, headers: { get: () => null }, json: async () => stats?.() ?? {} };
      if (url.endsWith('/email/batch')) {
        const body = JSON.parse(init.body);
        const batchCount = fetchCalls.filter((c) => c.url.endsWith('/email/batch')).length;
        const custom = batchAnswer?.(body, batchCount);
        if (custom) return { status: custom.status, headers: { get: () => null }, json: async () => custom.json };
        return { status: 200, headers: { get: () => null }, json: async () => body.map((_, i) => ({ ErrorCode: 0, MessageID: `pm-${fetchCalls.length}-${i}` })) };
      }
      return { status: 200, headers: { get: () => null }, json: async () => ({ ErrorCode: 0, MessageID: 'pm-single' }) };
    };
    provider = createPostmarkProvider({ env: { EMAIL_PROVIDER_API_KEY: 'token' }, fetchImpl });
  }
  const getConfig = makeConfig(db, providers, publicUrl);
  const emailCore = createEmailCore({ db, provider, getConfig, sleep: async () => {}, log: QUIET });
  let ids = 0;
  const deps = { db, auth, getConfig, provider, emailCore, log: QUIET, newId: () => `send-${(ids += 1)}-abcdef`, ...(now ? { now } : {}) };
  return {
    db,
    emailCore,
    provider,
    mail,
    batches,
    fetchCalls: () => fetchCalls,
    list: createListAnnouncementSendsHandler(deps),
    preview: createPreviewAnnouncementEmailHandler(deps),
    testSend: createSendAnnouncementTestHandler(deps),
    send: createSendAnnouncementEmailHandler(deps),
    detail: createGetAnnouncementSendHandler(deps),
    unsubscribe: createEmailUnsubscribeHandler({ db, getConfig, log: QUIET }),
    restore: createRemoveEmailSuppressionHandler({ db, auth, getConfig, getProvider: () => provider, log: QUIET }),
  };
}

function call(handler, { token = 'staff', body = {}, method = 'POST', query = {}, ip = '203.0.113.9' } = {}) {
  const headers = { 'x-forwarded-for': ip };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      headers: {},
      set(name, value) { this.headers[name.toLowerCase()] = value; return this; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload, headers: this.headers }); return this; },
      send(payload) { resolve({ status: this.statusCode, body: payload, headers: this.headers }); return this; },
    };
    Promise.resolve(handler({ method, headers, body, query }, res)).catch(reject);
  });
}

async function docsOf(db, name) {
  return (await db.collection(name).get()).docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

const DRAFT = { subject: 'Doors open at nine', message: 'Doors open at nine.\n\nBring your badge {{event_name}} <b>.', linkUrl: 'https://example.org/schedule', linkLabel: 'Read the schedule' };

async function previewAndSend(h, { audience = 'registered', draft = DRAFT, token = 'staff' } = {}) {
  const preview = await call(h.preview, { token, body: { draft, audience } });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const { sendId, receipt } = preview.body;
  const sent = await call(h.send, { token, body: { sendId, receipt, draft, audience } });
  return { preview, sent };
}

/** Unsubscribe query parameters from a captured message's header. */
function unsubscribeQuery(message) {
  const url = new URL(message.headers['List-Unsubscribe'].slice(1, -1));
  return Object.fromEntries(url.searchParams);
}

for (const backend of backends) {
  const t = (name, fn) => test(`[${backend.name}] ${name}`, fn);

  t('announcements refuse a missing mailing address at preview, test send and new send', async () => {
    for (const postalAddressHtml of ['', '[Replace] Operator postal address for the email footer.']) {
      const h = await harness({ backend });
      const preview = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
      assert.equal(preview.body.canSend, true);
      await h.db.collection('config').doc('event').set({ legal: { postalAddressHtml } });
      const blockedPreview = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
      const message = 'Announcement email needs your organization’s mailing address in the email footer. Contact support to add it.';
      assert.equal(blockedPreview.body.canSend, false);
      assert.equal(blockedPreview.body.receipt, null);
      assert.equal(blockedPreview.body.blocker, message);
      for (const result of [
        await call(h.testSend, { body: { draft: DRAFT } }),
        await call(h.send, { body: {
          draft: DRAFT, audience: 'registered', sendId: preview.body.sendId, receipt: preview.body.receipt,
        } }),
      ]) {
        assert.equal(result.status, 409);
        assert.equal(result.body.error.message, message);
      }
      assert.equal(h.mail.length, 0);
      assert.equal(h.batches(), 0);
      assert.deepEqual(await docsOf(h.db, 'announcement_sends'), []);
      assert.deepEqual(await docsOf(h.db, 'sent_emails'), []);
      assert.deepEqual(await docsOf(h.db, 'email_claims'), []);
    }
  });

  // #1790: the send identity was minted per preview, so a second preview or
  // a second tab mailed the whole audience again.
  t('two previews, two tabs and a concurrent confirm of one email send it once; a second copy goes out only when it is chosen', async () => {
    const h = await harness({ backend });
    const first = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    const second = await call(h.preview, { token: 'operator', body: { draft: DRAFT, audience: 'registered' } });
    assert.equal(first.body.sendId, second.body.sendId);
    assert.equal(first.body.alreadySent, null);
    const confirm = (preview, more = {}) => call(h.send, { body: {
      sendId: preview.body.sendId, receipt: preview.body.receipt, draft: DRAFT, audience: 'registered', ...more,
    } });
    const answers = await Promise.all([confirm(first), confirm(second), confirm(first)]);
    assert.ok(answers.every((res) => res.status === 200), JSON.stringify(answers.map((res) => res.body)));
    let state = answers.map((res) => res.body.send).find((send) => send.status === 'sent');
    for (let i = 0; i < 5 && !state; i += 1) {
      const next = (await confirm(first)).body.send;
      if (next.status === 'sent') state = next;
    }
    assert.equal(state.status, 'sent');
    const recipients = h.mail.map((message) => message.to);
    assert.equal(recipients.length, first.body.recipientCount);
    assert.equal(new Set(recipients).size, recipients.length);
    assert.equal((await docsOf(h.db, 'announcement_sends')).length, 1);

    // A late press from the first preview is still that send.
    const late = await confirm(first);
    assert.equal(late.body.send.status, 'sent');
    assert.equal(h.mail.length, recipients.length);

    // A reload and a new preview is a new send of the same message. It says
    // so, and a page that does not choose a second copy sends none (#2411).
    const again = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    const otherTab = await call(h.preview, { token: 'operator', body: { draft: DRAFT, audience: 'registered' } });
    assert.equal(again.body.canSend, true);
    assert.notEqual(again.body.sendId, first.body.sendId);
    assert.equal(otherTab.body.sendId, again.body.sendId);
    const { count, by, at, key } = again.body.alreadySent;
    assert.equal(count, recipients.length);
    assert.equal(by, STAFF);
    assert.equal(typeof at, 'number');
    for (const more of [{}, { sendAgain: true }, { sendAgain: 'f'.repeat(32) }]) {
      const refused = await confirm(again, more);
      assert.equal(refused.status, 409);
      assert.equal(refused.body.error.code, 'already-sent');
      assert.match(refused.body.error.message, /^This message was already sent to 2 people on this list\. Nothing was sent now\./);
    }
    assert.equal(h.mail.length, recipients.length);
    assert.equal((await docsOf(h.db, 'announcement_sends')).length, 1);
    await Promise.all([confirm(again, { sendAgain: key }), confirm(otherTab, { sendAgain: key })]);
    let resent = null;
    for (let i = 0; i < 5 && resent?.status !== 'sent'; i += 1) resent = (await confirm(again)).body.send;
    assert.equal(resent.status, 'sent');
    assert.equal(h.mail.length, 2 * recipients.length);
    assert.equal((await docsOf(h.db, 'announcement_sends')).length, 2);
    // A client that names its own identity cannot start a second send.
    const forged = await call(h.send, { body: { sendId: 'send-mine-0001', receipt: first.body.receipt, draft: DRAFT, audience: 'registered' } });
    assert.equal(forged.status, 409);
    assert.equal(forged.body.error.code, 'preview-stale');
  });

  // #2411: one new sign-up made the list, and so the send, a different one.
  t('the same message to a list that changed, or to another audience, is refused until a second copy is chosen', async () => {
    const h = await harness({ backend });
    const { sent } = await previewAndSend(h);
    assert.equal(sent.body.send.status, 'sent');
    const before = h.mail.length;
    await h.db.collection('users').doc('new').set({ email: 'new@example.org', registrationStatus: 'approved', speakerId: null });
    const body = { draft: DRAFT, audience: 'registered' };
    const [one, two] = [await call(h.preview, { body }), await call(h.preview, { token: 'operator', body })];
    assert.equal(one.body.recipientCount, before + 1);
    assert.equal(one.body.alreadySent.count, before);
    const blind = await call(h.send, { body: { ...body, sendId: one.body.sendId, receipt: one.body.receipt } });
    assert.equal(blind.body.error.code, 'already-sent');
    const approved = await call(h.preview, { body: { draft: DRAFT, audience: 'approved' } });
    assert.ok(approved.body.alreadySent.count > 0);
    // A changed message is a different email.
    const other = await call(h.preview, { body: { ...body, draft: { ...DRAFT, message: 'Doors open at ten.' } } });
    assert.equal(other.body.alreadySent, null);
    assert.equal(h.mail.length, before);

    // Two people choose a second copy at once: one more copy, not two.
    const choose = (preview) => call(h.send, { body: {
      ...body, sendId: preview.body.sendId, receipt: preview.body.receipt, sendAgain: preview.body.alreadySent.key,
    } });
    await Promise.all([choose(one), choose(two)]);
    assert.equal(h.mail.length, before + one.body.recipientCount);
    // The choice was for the copies that were known then. A later copy needs a new one.
    await h.db.collection('users').doc('newer').set({ email: 'newer@example.org', registrationStatus: 'approved', speakerId: null });
    const third = await call(h.preview, { body });
    const old = await call(h.send, { body: {
      ...body, sendId: third.body.sendId, receipt: third.body.receipt, sendAgain: one.body.alreadySent.key,
    } });
    assert.equal(old.body.error.code, 'already-sent');
    assert.equal(h.mail.length, before + one.body.recipientCount);
  });

  t('two people start the same message for two lists at once: one starts, the other is told', async () => {
    const h = await harness({ backend });
    const previews = [];
    for (const audience of ['registered', 'approved']) {
      previews.push({ audience, ...(await call(h.preview, { body: { draft: DRAFT, audience } })).body });
    }
    const answers = await Promise.all(previews.map(({ audience, sendId, receipt }) => call(h.send, { body: { draft: DRAFT, audience, sendId, receipt } })));
    assert.deepEqual(answers.map((res) => res.status).sort(), [200, 409], JSON.stringify(answers.map((res) => res.body)));
    assert.equal(answers.find((res) => res.status === 409).body.error.code, 'already-sent');
    assert.equal((await docsOf(h.db, 'announcement_sends')).length, 1);
    assert.equal(new Set(h.mail.map((message) => message.to)).size, h.mail.length);
  });

  t('a continued announcement send stops before another chunk when the mailing address is removed', async () => {
    const people = Array.from({ length: sendsInternals.CHUNK_SIZE + 1 }, (_, n) => ({
      uid: `p${n}`, email: `person${n}@example.org`, registrationStatus: 'approved', speakerId: null,
    }));
    const h = await harness({ backend, seedOptions: { people } });
    const { preview, sent } = await previewAndSend(h, { audience: 'approved' });
    assert.equal(sent.body.send.status, 'sending');
    const claimsBefore = await docsOf(h.db, 'email_claims');
    await h.db.collection('config').doc('event').set({ legal: { postalAddressHtml: '' } });
    const blocked = await call(h.send, { body: { sendId: preview.body.sendId } });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.message, 'Announcement email needs your organization’s mailing address in the email footer. Contact support to add it.');
    assert.equal(h.mail.length, sendsInternals.CHUNK_SIZE);
    assert.equal(h.batches(), 1);
    assert.deepEqual(await docsOf(h.db, 'email_claims'), claimsBefore);
  });

  // --- Tiers -----------------------------------------------------------------

  t('every endpoint refuses a caller with no token or no admin tier, and admits staff and operators', async () => {
    const h = await harness({ backend });
    for (const handler of [h.list, h.preview, h.testSend, h.send, h.restore]) {
      assert.equal((await call(handler, { token: null })).status, 401);
      assert.equal((await call(handler, { token: 'outsider' })).status, 403);
    }
    assert.equal((await call(h.list, { token: 'staff' })).status, 200);
    assert.equal((await call(h.list, { token: 'operator' })).status, 200);
    const preview = await call(h.preview, { token: 'operator', body: { draft: DRAFT, audience: 'approved' } });
    assert.equal(preview.status, 200);
  });

  // --- Audience and preview ------------------------------------------------

  t('the preview counts each audience from private records and writes nothing', async () => {
    const h = await harness({ backend });
    const counts = {};
    for (const audience of ['registered', 'approved', 'speakers']) {
      const { body } = await call(h.preview, { body: { draft: DRAFT, audience } });
      counts[audience] = body.recipientCount;
      if (audience === 'registered') {
        assert.equal(body.unusableCount, 1);
        assert.equal(body.canSend, true);
        assert.match(body.receipt, /^[0-9a-f]{64}$/);
        assert.equal(body.from, 'Example Event <events@example.org>');
        // Staff text is escaped, not rendered as tokens or markup.
        assert.match(body.html, /Bring your badge \{\{event_name\}\} &lt;b&gt;\./);
        assert.match(body.text, /Bring your badge \{\{event_name\}\} <b>\./);
        // The preview carries only the inert test link.
        assert.match(body.html, /unsubscribe\?test=1/);
        assert.match(body.unsubscribeNote, /changes nothing/);
      }
    }
    assert.deepEqual(counts, { registered: 2, approved: 1, speakers: 1 });
    assert.equal((await docsOf(h.db, 'announcement_sends')).length, 0);
    assert.equal((await docsOf(h.db, 'email_claims')).length, 0);
    assert.equal((await docsOf(h.db, 'sent_emails')).length, 0);
    assert.equal((await docsOf(h.db, 'announcements')).length, 0, 'no website banner');
    assert.equal(h.mail.length, 0);
  });

  // #2000: an Owner's or an Editor's account (role 'site_team', #1850) is
  // not an attendee, so the attendee audiences agree with the dashboard. A
  // site team member linked to a speaker record is still a speaker.
  t('site team accounts are in no attendee audience, and a linked speaker on the site team stays a speaker', async () => {
    const people = [
      ...PEOPLE,
      { uid: 'o', email: 'owner@example.org', registrationStatus: 'approved', speakerId: null, role: 'site_team' },
      { uid: 'p', email: 'editor@example.org', registrationStatus: 'ticketed', speakerId: null, role: 'site_team' },
      { uid: 'q', email: 'host@example.org', registrationStatus: 'approved', speakerId: 'spk-2', role: 'site_team' },
    ];
    const h = await harness({ backend, seedOptions: { people } });
    const counts = {};
    for (const audience of ['registered', 'approved', 'speakers']) {
      counts[audience] = (await call(h.preview, { body: { draft: DRAFT, audience } })).body.recipientCount;
    }
    assert.deepEqual(counts, { registered: 2, approved: 1, speakers: 2 });
    await previewAndSend(h, { audience: 'registered' });
    assert.deepEqual(h.mail.map((message) => message.to).sort(), ['ada@example.org', 'ben@example.org']);
  });

  // #1815: a removed speaker keeps their account but no longer gets speaker
  // announcements.
  t('a removed speaker is not in the speakers audience', async () => {
    const people = [
      ...PEOPLE,
      { uid: 'r', email: 'removed@example.org', registrationStatus: 'pending', speakerId: null, removedSpeakerId: 'spk-3' },
    ];
    const h = await harness({ backend, seedOptions: { people } });
    await previewAndSend(h, { audience: 'speakers' });
    assert.deepEqual(h.mail.map((message) => message.to), ['eve@example.org']);
  });

  // #1777: a valid ticket and a published or linked speaker record reach the
  // person without an account link. One copy per person: a claimed ticket
  // and a linked speaker record go to their account's address. An
  // unsubscribe wins wherever the address came from.
  t('ticket holders and speaker records are in the audiences, one copy per person, and unsubscribes win', async () => {
    const people = [
      ...PEOPLE,
      // Account holder who also claimed a ticket at another address.
      { uid: 'h', email: 'hal@example.org', registrationStatus: 'ticketed', speakerId: null },
      // Account linked to a speaker record that names another address.
      { uid: 'k', email: 'kai@example.org', registrationStatus: 'pending', speakerId: 'spk-k' },
      { uid: 'o', email: 'owner@example.org', registrationStatus: 'approved', speakerId: null, role: 'site_team' },
    ];
    const h = await harness({ backend, seedOptions: { people } });
    const docs = {
      'tickets/t1': { status: 'valid', email: ' Tia@Example.org', claimedByUid: null, orderId: null },
      'tickets/t2': { status: 'valid', email: 'hal.work@example.org', claimedByUid: 'h', orderId: null },
      'tickets/t3': { status: 'valid', email: 'BEN@example.org', claimedByUid: null, orderId: null },
      'tickets/t4': { status: 'void', email: 'gone@example.org', claimedByUid: null, orderId: null },
      'tickets/t5': { status: 'valid', email: 'una@example.org', claimedByUid: null, orderId: null },
      'tickets/t6': { status: 'valid', email: 'dee@example.org', claimedByUid: null, orderId: null },
      'tickets/t7': { status: 'valid', email: 'owner@example.org', claimedByUid: null, orderId: null },
      'speakers/spk-s': { status: 'approved', email: 'Sam@Example.org', uid: null },
      'speakers/spk-k': { status: 'accepted', email: 'kai.talks@example.org', uid: 'k' },
      'speakers/spk-u': { status: 'approved', email: 'una@example.org', uid: null },
      'speakers/spk-d': { status: 'draft', email: 'drafty@example.org', uid: null },
      'speakers/spk-r': { status: 'removed', email: 'removed@example.org', uid: null },
      [`email_suppressions/${suppressionIdFor('una@example.org')}`]: { reason: 'link' },
    };
    for (const [path, data] of Object.entries(docs)) {
      const [name, id] = path.split('/');
      await h.db.collection(name).doc(id).set(data);
    }

    const registered = await previewAndSend(h, { audience: 'registered' });
    assert.equal(registered.sent.status, 200, JSON.stringify(registered.sent.body));
    assert.equal(registered.preview.body.recipientCount, 4);
    assert.equal(registered.preview.body.suppressedCount, 1);
    assert.deepEqual(h.mail.map((message) => message.to).sort(),
      ['ada@example.org', 'ben@example.org', 'hal@example.org', 'tia@example.org']);

    h.mail.length = 0;
    const speakers = await previewAndSend(h, { audience: 'speakers' });
    assert.equal(speakers.sent.status, 200, JSON.stringify(speakers.sent.body));
    assert.equal(speakers.preview.body.recipientCount, 3);
    assert.deepEqual(h.mail.map((message) => message.to).sort(),
      ['eve@example.org', 'kai@example.org', 'sam@example.org']);

    // Approved access stays an account rule: no ticket adds to it.
    assert.equal((await call(h.preview, { body: { draft: DRAFT, audience: 'approved' } })).body.recipientCount, 1);
  });

  // Everybody with a day ticket for one event day, and nobody else (#2454).
  t('a day audience holds the valid tickets for that day only, and the history keeps the name it had', async () => {
    const day = (id, date) => ({ id, label: id, date, startTime: '09:00', endTime: '17:00' });
    const h = await harness({ backend, seedOptions: { event: { days: [day('thu', '2027-05-13'), day('fri', '2027-05-14')] } } });
    const tickets = {
      friday: { dayIds: ['fri'], email: 'fri@example.org' },
      both: { dayIds: ['thu', 'fri'], email: 'both@example.org' },
      thursday: { dayIds: ['thu'], email: 'thu@example.org' },
      whole: { email: 'whole@example.org' },
      cancelled: { dayIds: ['fri'], email: 'gone@example.org', status: 'void' },
    };
    const audiences = async () => (await call(h.list, { body: {} })).body.audiences.filter(({ id }) => id.startsWith('day:')).map(({ id, label }) => [id, label]);
    assert.deepEqual(await audiences(), []);
    for (const [id, data] of Object.entries(tickets)) await h.db.collection('tickets').doc(id).set({ status: 'valid', claimedByUid: null, orderId: null, ...data });
    assert.deepEqual(await audiences(), [['day:thu', 'Day tickets: Thursday, May 13'], ['day:fri', 'Day tickets: Friday, May 14']]);

    const { preview, sent } = await previewAndSend(h, { audience: 'day:fri' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(preview.body.audienceLabel, 'Day tickets: Friday, May 14');
    assert.deepEqual(h.mail.map((message) => message.to).sort(), ['both@example.org', 'fri@example.org']);

    await h.db.collection('config').doc('event').set({ historicalDemo: false, days: [day('thu', '2027-05-13'), day('fri', '2027-06-04')] });
    assert.deepEqual((await audiences())[1], ['day:fri', 'Day tickets: Friday, June 4']);
    assert.equal((await call(h.list, { body: {} })).body.sends[0].audienceLabel, 'Day tickets: Friday, May 14');

    const unknown = await call(h.preview, { body: { draft: DRAFT, audience: 'day:sat' } });
    assert.equal(unknown.status, 400);
    assert.match(unknown.body.error.message, /must be one of the listed audiences/);
  });

  t('a ticket holder with no account gets the language of their order', async () => {
    const h = await harness({ backend, seedOptions: { ...BILINGUAL, people: BILINGUAL.people.slice(0, 1) } });
    await h.db.collection('ticket_orders').doc('ord-1').set({ registrationLanguage: 'es' });
    await h.db.collection('tickets').doc('t1').set({ status: 'valid', email: 'lu@example.org', claimedByUid: null, orderId: 'ord-1' });
    await h.db.collection('tickets').doc('t2').set({ status: 'valid', email: 'mo@example.org', claimedByUid: null, orderId: null });
    const { sent } = await previewAndSend(h, { draft: SPANISH_DRAFT });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const byTo = Object.fromEntries(h.mail.map((m) => [m.to, m.subject]));
    assert.deepEqual(byTo, {
      'ada@example.org': DRAFT.subject, 'lu@example.org': SPANISH_DRAFT.spanishSubject, 'mo@example.org': DRAFT.subject,
    });
  });

  t('an account with no saved language gets the language of the order of the ticket it claimed', async () => {
    const people = [{ uid: 'n', email: 'nia@example.org', registrationStatus: 'ticketed', speakerId: null }];
    const h = await harness({ backend, seedOptions: { ...BILINGUAL, people } });
    await h.db.collection('ticket_orders').doc('ord-2').set({ registrationLanguage: 'es' });
    await h.db.collection('tickets').doc('t1').set({ status: 'valid', email: 'nia.other@example.org', claimedByUid: 'n', orderId: 'ord-2' });
    const { sent } = await previewAndSend(h, { draft: SPANISH_DRAFT });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.deepEqual(h.mail.map((m) => [m.to, m.subject]), [['nia@example.org', SPANISH_DRAFT.spanishSubject]]);
  });

  t('an account with no form or order language gets the language of its first sign-in', async () => {
    const people = [
      { uid: 'n', email: 'nia@example.org', registrationStatus: 'approved', speakerId: null, signInLanguage: 'es' },
      { uid: 'o', email: 'oz@example.org', registrationStatus: 'approved', speakerId: null, signInLanguage: 'es', registrationLanguage: 'en' },
    ];
    const h = await harness({ backend, seedOptions: { ...BILINGUAL, people } });
    const { sent } = await previewAndSend(h, { draft: SPANISH_DRAFT });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.deepEqual(Object.fromEntries(h.mail.map((m) => [m.to, m.subject])), {
      'nia@example.org': SPANISH_DRAFT.spanishSubject, 'oz@example.org': DRAFT.subject,
    });
  });

  t('a claimed ticket or linked speaker record whose account has no usable address is counted, not mailed elsewhere', async () => {
    const people = [
      { uid: 'x', email: 'not-an-address', registrationStatus: 'ticketed', speakerId: null },
      { uid: 'y', email: '', registrationStatus: 'pending', speakerId: 'spk-y' },
    ];
    const h = await harness({ backend, seedOptions: { people } });
    await h.db.collection('tickets').doc('t1').set({ status: 'valid', email: 'xan@example.org', claimedByUid: 'x', orderId: null });
    await h.db.collection('speakers').doc('spk-y').set({ status: 'approved', email: 'yan@example.org', uid: 'y' });
    for (const audience of ['registered', 'speakers']) {
      const { body } = await call(h.preview, { body: { draft: DRAFT, audience } });
      assert.equal(body.recipientCount, 0, audience);
      assert.equal(body.unusableCount, 1, audience);
    }
    assert.equal(h.mail.length, 0);
  });

  const LIST_ON = { events: true, eventEmails: true };
  const joinList = (h, email, language = 'en') => h.db.collection('event_email_subscribers').doc(suppressionIdFor(email)).set({ email, language });

  t('the event email list gets each confirmed address once, in its own language, and no one who unsubscribed', async () => {
    const people = [
      { uid: 'o', email: 'owner@example.org', registrationStatus: 'approved', speakerId: null, role: 'site_team' },
      { uid: 'r', email: 'revoked@example.org', registrationStatus: 'revoked', speakerId: null },
      { uid: 'a', email: 'attendee@example.org', registrationStatus: 'approved', speakerId: null },
    ];
    const h = await harness({ backend, seedOptions: { ...BILINGUAL, people } });
    await h.db.collection('config').doc('features').set(LIST_ON);
    for (const email of ['owner@example.org', 'revoked@example.org', 'ada@example.org', 'gone@example.org']) await joinList(h, email);
    await joinList(h, 'lu@example.org', 'es');
    await h.db.collection('email_suppressions').doc(suppressionIdFor('gone@example.org')).set({ reason: 'link' });
    const spanish = { ...DRAFT, spanishSubject: 'Asunto', spanishMessage: 'Mensaje', ...(DRAFT.linkUrl ? { spanishLinkLabel: 'Abrir' } : {}) };
    const { preview } = await previewAndSend(h, { audience: 'subscribers', draft: spanish });
    assert.equal(preview.body.audienceLabel, 'Event email list');
    assert.equal(preview.body.suppressedCount, 1);
    assert.equal(preview.body.spanish.recipientCount, 1);
    assert.deepEqual(h.mail.map(({ to }) => to).sort(), ['ada@example.org', 'lu@example.org', 'owner@example.org']);
  });

  t('an email to the event list is from the organizer, not from the conference of the site', async () => {
    const event = { days: [{ date: '2027-03-15' }, { date: '2027-03-16' }], venue: { name: 'Community Hall' } };
    const conference = /Example Event|March 15|Community Hall/;
    const h = await harness({ backend, seedOptions: { event } });
    await h.db.collection('config').doc('organizer').set({ name: 'Press Club' });
    const before = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    assert.match(before.body.html, conference);
    assert.equal(before.body.from, 'Example Event <events@example.org>');

    await h.db.collection('config').doc('features').set(LIST_ON);
    await joinList(h, 'ada@example.org');
    const { preview } = await previewAndSend(h, { audience: 'subscribers' });
    await call(h.testSend, { body: { draft: DRAFT } });
    assert.equal(preview.body.from, 'Press Club <events@example.org>');
    assert.equal(h.mail.length, 2);
    for (const mail of h.mail) {
      assert.deepEqual(mail.from, { email: 'events@example.org', name: 'Press Club' });
      for (const body of [mail.html, mail.text]) {
        assert.match(body, /Press Club/);
        assert.match(body, /1 Example Street/);
        assert.doesNotMatch(body, conference);
      }
    }
  });

  t('the event email list is an audience only while small events and event emails are both on', async () => {
    const h = await harness({ backend });
    await joinList(h, 'ada@example.org');
    const offered = async () => (await call(h.list, { body: {} })).body.audiences.some(({ id }) => id === 'subscribers');
    for (const features of [{}, { events: true }, { eventEmails: true }]) {
      await h.db.collection('config').doc('features').set(features);
      assert.equal(await offered(), false);
      const refused = await call(h.preview, { body: { draft: DRAFT, audience: 'subscribers' } });
      assert.equal(refused.status, 400);
      assert.match(refused.body.error.message, /Event emails is off/);
    }
    await h.db.collection('config').doc('features').set(LIST_ON);
    assert.deepEqual((await call(h.list, { body: {} })).body.audiences.map(({ id }) => id), ['subscribers']);
    // Turned off between the preview and the send.
    const { body: preview } = await call(h.preview, { body: { draft: DRAFT, audience: 'subscribers' } });
    await h.db.collection('config').doc('features').set({ events: true });
    const sent = await call(h.send, { body: { sendId: preview.sendId, receipt: preview.receipt, draft: DRAFT, audience: 'subscribers' } });
    assert.equal(sent.status, 400);
    assert.equal(h.mail.length, 0);
  });

  t('a send that continues leaves out a person staff took off the event email list since', async () => {
    const h = await harness({ backend });
    await h.db.collection('config').doc('features').set(LIST_ON);
    const emails = Array.from({ length: 201 }, (_, index) => `p${String(index).padStart(3, '0')}@example.org`);
    for (const email of emails) await joinList(h, email);
    const { preview, sent } = await previewAndSend(h, { audience: 'subscribers' });
    assert.equal(sent.body.send.status, 'sending');
    await h.db.collection('event_email_subscribers').doc(suppressionIdFor(emails[200])).delete();
    const done = await call(h.send, { body: { sendId: preview.body.sendId } });
    assert.equal(done.body.send.status, 'sent');
    assert.ok(!h.mail.some(({ to }) => to === emails[200]));
    assert.equal(done.body.send.counts.suppressed, 1);
  });

  t('a retry leaves out a person staff took off the event email list', async () => {
    const h = await harness({ backend });
    await h.db.collection('config').doc('features').set(LIST_ON);
    await joinList(h, 'ada@example.org');
    await h.db.collection('announcement_sends').doc('send-earlier').set({
      status: 'sent', audience: 'subscribers', recipients: [], retryRecipients: ['ada@example.org', 'left@example.org'],
    });
    const { body } = await call(h.preview, { body: { draft: DRAFT, audience: 'subscribers', retryOf: 'send-earlier' } });
    assert.equal(body.recipientCount, 1);
  });

  t('an attendee audience of only site team accounts is empty: the preview says so and the server refuses the send', async () => {
    const people = [
      { uid: 'o', email: 'owner@example.org', registrationStatus: 'approved', speakerId: null, role: 'site_team' },
      { uid: 'p', email: 'editor@example.org', registrationStatus: 'ticketed', speakerId: null, role: 'site_team' },
    ];
    const h = await harness({ backend, seedOptions: { people } });
    for (const audience of ['registered', 'approved']) {
      const { preview, sent } = await previewAndSend(h, { audience });
      assert.equal(preview.body.recipientCount, 0);
      assert.equal(preview.body.canSend, false);
      assert.equal(preview.body.blocker, AUDIENCES[audience].empty);
      assert.equal(sent.status, 409);
      assert.equal(sent.body.error.code, 'no-recipients');
    }
    assert.equal(h.mail.length, 0);
    assert.deepEqual(await docsOf(h.db, 'announcement_sends'), []);
  });

  t('a draft or audience the server does not accept is refused with named fields', async () => {
    const h = await harness({ backend });
    const res = await call(h.preview, { body: { draft: { subject: '', message: 'x', linkUrl: 'javascript:alert(1)' }, audience: 'everyone' } });
    assert.equal(res.status, 400);
    assert.match(res.body.error.message, /subject: must contain text/);
    assert.match(res.body.error.message, /linkUrl: must be an absolute http or https URL/);
    assert.match(res.body.error.message, /audience: must be one of the listed audiences/);
  });

  // --- Send ------------------------------------------------------------------

  t('a confirmed send reaches the console adapter as one batch, with an audit row per recipient', async () => {
    const h = await harness({ backend });
    const { sent } = await previewAndSend(h);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.send.status, 'sent');
    assert.deepEqual(sent.body.send.counts, { sent: 2, failed: 0, uncertain: 0, skipped: 0, suppressed: 0 });
    assert.equal(h.batches(), 1);
    assert.deepEqual(h.mail.map((m) => m.to).sort(), ['ada@example.org', 'ben@example.org']);

    const rows = await docsOf(h.db, 'sent_emails');
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => row.source === 'announcement' && row.status === 'sent'));
    // Each recipient row names its send (issue #497); the source stays fixed.
    assert.ok(rows.every((row) => row.sendId === sent.body.send.id));

    // A separate stream, the one-click headers, and a link per recipient.
    for (const message of h.mail) {
      assert.equal(message.messageStream, 'announcements');
      assert.equal(message.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
      const link = message.headers['List-Unsubscribe'].slice(1, -1);
      assert.ok(link.startsWith(`${SITE}/unsubscribe?`));
      assert.ok(message.text.includes(link));
      assert.ok(message.html.includes(link.replace(/&/g, '&amp;')));
      assert.match(message.text, /1 Example Street/);
    }
    assert.notEqual(unsubscribeQuery(h.mail[0]).r, unsubscribeQuery(h.mail[1]).r);

    const logs = await docsOf(h.db, 'admin_logs');
    assert.deepEqual(logs.map((row) => row.action).sort(), ['completeAnnouncementEmail', 'startAnnouncementEmail']);
    assert.ok(logs.every((row) => row.email === STAFF));

    // The history shows the send with its counts and no recipient list.
    const history = await call(h.list);
    assert.equal(history.body.sends.length, 1);
    const row = history.body.sends[0];
    assert.equal(row.subject, DRAFT.subject);
    assert.equal(row.total, 2);
    assert.equal(row.createdBy, STAFF);
    assert.equal(row.recipients, undefined);
    assert.equal(row.unsubscribeKey, undefined);
    // A summary only: no address, no message body (issue #497).
    assert.equal(row.failures, undefined);
    assert.equal(row.message, undefined);
    assert.equal(row.link, undefined);
    assert.equal(row.auditGaps, 0);
    assert.equal(history.body.nextCursor, null);
    assert.deepEqual(history.body.channel, { canSend: true, blocker: null, mode: 'app', canSendAnyway: false });
    assert.deepEqual(history.body.audiences.map((a) => a.id), ['registered', 'approved', 'speakers']);
  });

  // Issue 671: one site's bounces can make the email service stop the mail of every site.
  const EVENT_DAY = Date.parse('2027-05-13T12:00:00Z');
  const OVER = { Sent: 615, Bounced: 64, SpamComplaints: 0 };
  const held = (options) => harness({
    backend,
    providerKind: 'postmark',
    postmarkStream: { id: 'announcements', body: {
      ID: 'announcements', MessageStreamType: 'Broadcasts', ArchivedAt: null, SubscriptionManagementConfiguration: { UnsubscribeHandlingType: 'Postmark' },
    } },
    stats: () => OVER,
    ...options,
    seedOptions: { ...options?.seedOptions, event: { timezone: 'America/New_York', days: [{ id: 'thu', date: '2027-05-13' }] } },
  });
  const batchesOf = (h) => h.fetchCalls().filter(({ url }) => url.endsWith('/email/batch')).length;
  const alertsOf = async (h, kind) => (await docsOf(h.db, 'system_errors')).filter((row) => row.kind === kind);

  t('a site over the bounce limit sends no announcement, says why, and tells support once a day', async () => {
    const h = await held({ now: () => EVENT_DAY - 5 * 86_400_000 });
    for (const token of ['staff', 'operator']) {
      const { body } = await call(h.preview, { token, body: { draft: DRAFT, audience: 'registered' } });
      assert.equal(body.canSend, false);
      assert.equal(body.canSendAnyway, false);
      assert.match(body.blocker, /^Since Apr 8, 2027, this site sent 615 emails: 64 bounced and 0 were reported as spam\. Announcement email is on hold/);
      assert.doesNotMatch(body.blocker, /Owner/);
      const refused = await call(h.send, { token, body: { sendId: body.sendId, receipt: body.receipt, draft: DRAFT, audience: 'registered', sendOverHold: true } });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.error.code, 'mail-held');
    }
    const { channel } = (await call(h.list)).body;
    assert.equal(channel.canSend, false);
    assert.match(channel.blocker, /on hold/);
    assert.equal(batchesOf(h), 0);
    assert.deepEqual(await docsOf(h.db, 'announcement_sends'), []);
    const alerts = await alertsOf(h, 'mail-hold');
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].alertedAt, null);
    assert.doesNotMatch(alerts[0].message, /@/);

    // One copy to the site team, and mail to one person, never ask for the numbers or wait for them.
    assert.equal((await call(h.testSend, { body: { draft: DRAFT } })).status, 200);
    const asked = h.fetchCalls().filter(({ url }) => url.includes('/stats/')).length;
    const code = await h.emailCore.send({ to: 'ada@example.org', subject: 'Your code', text: 'A code.', html: '<p>A code.</p>', tag: 'auth.otp' });
    assert.equal(code.status, 'sent');
    assert.equal(h.fetchCalls().filter(({ url }) => url.includes('/stats/')).length, asked);
  });

  t('on an event day an Owner sends over the hold with a clear choice, an Editor cannot, and support is told', async () => {
    const h = await held({ now: () => EVENT_DAY });
    const staff = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    assert.equal(staff.body.canSendAnyway, false);
    assert.match(staff.body.blocker, /An Owner can send anyway from the preview\.$/);
    const { body } = await call(h.preview, { token: 'operator', body: { draft: DRAFT, audience: 'registered' } });
    assert.equal(body.canSend, false);
    assert.equal(body.canSendAnyway, true);
    const send = { sendId: body.sendId, receipt: body.receipt, draft: DRAFT, audience: 'registered' };
    // The Editor's request, and an Owner's request that does not say so.
    assert.equal((await call(h.send, { body: { ...send, sendOverHold: true } })).status, 409);
    assert.equal((await call(h.send, { token: 'operator', body: send })).status, 409);
    assert.equal(batchesOf(h), 0);
    const sent = await call(h.send, { token: 'operator', body: { ...send, sendOverHold: true } });
    assert.equal(sent.body.send?.status, 'sent', JSON.stringify(sent.body));
    assert.equal(batchesOf(h), 1);
    assert.equal((await alertsOf(h, 'mail-hold-sent-anyway')).length, 1);
    const start = (await docsOf(h.db, 'admin_logs')).find((row) => row.action === 'startAnnouncementEmail');
    assert.equal(start.details.overHold, true);
  });

  t('a hold that starts during a send stops it before the next chunk, and the rest goes later with no second copy', async () => {
    const people = Array.from({ length: sendsInternals.CHUNK_SIZE + 1 }, (_, n) => ({
      uid: `p${n}`, email: `person${n}@example.org`, registrationStatus: 'approved', speakerId: null,
    }));
    let numbers = { Sent: 400, Bounced: 0, SpamComplaints: 0 };
    const h = await held({ now: () => EVENT_DAY, stats: () => numbers, seedOptions: { people } });
    const { preview, sent } = await previewAndSend(h, { audience: 'approved' });
    assert.equal(sent.body.send.status, 'sending');
    numbers = OVER;
    const { sendId } = preview.body;
    for (const more of [{}, { sendOverHold: true }]) {
      const stopped = await call(h.send, { body: { sendId, ...more } });
      assert.equal(stopped.body.error.code, 'mail-held');
    }
    assert.equal(batchesOf(h), 1);
    assert.equal((await call(h.list, { token: 'operator' })).body.channel.canSendAnyway, true);
    const rest = await call(h.send, { token: 'operator', body: { sendId, sendOverHold: true } });
    assert.equal(rest.body.send?.status, 'sent', JSON.stringify(rest.body));
    const mailed = h.fetchCalls().filter(({ url }) => url.endsWith('/email/batch')).flatMap(({ body }) => body.map((message) => message.To));
    assert.equal(new Set(mailed).size, people.length);
    assert.equal(mailed.length, people.length);
    assert.equal((await alertsOf(h, 'mail-hold-sent-anyway')).length, 1);
  });

  t('submitting the same confirmed send again, even at once, sends no second copy', async () => {
    const h = await harness({ backend });
    const preview = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    const body = { sendId: preview.body.sendId, receipt: preview.body.receipt, draft: DRAFT, audience: 'registered' };
    const [first, second] = await Promise.all([call(h.send, { body }), call(h.send, { body })]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const third = await call(h.send, { body });
    assert.equal(third.body.send.status, 'sent');
    assert.equal(h.mail.length, 2);
    assert.equal((await docsOf(h.db, 'announcement_sends')).length, 1);
    assert.equal((await docsOf(h.db, 'sent_emails')).length, 2);
  });

  t('a large send goes in bounded chunks, and a retry after lost progress resumes with no duplicate', async () => {
    const people = Array.from({ length: sendsInternals.CHUNK_SIZE + 50 }, (_, n) => ({
      uid: `p${n}`, email: `person${n}@example.org`, registrationStatus: 'approved', speakerId: null,
    }));
    const h = await harness({ backend, seedOptions: { people } });
    const { preview, sent } = await previewAndSend(h, { audience: 'approved' });
    assert.equal(sent.body.send.status, 'sending');
    assert.equal(sent.body.send.processed, sendsInternals.CHUNK_SIZE);

    // The progress write of a chunk is lost, as if the call died after the
    // provider accepted the batch: the cursor goes back.
    const ref = h.db.collection('announcement_sends').doc(preview.body.sendId);
    await ref.update({ nextIndex: 0, counts: { sent: 0, failed: 0, uncertain: 0, skipped: 0, suppressed: 0 } });

    let state = (await call(h.send, { body: { sendId: preview.body.sendId } })).body.send;
    assert.equal(state.counts.skipped, sendsInternals.CHUNK_SIZE, 'claims skip every recipient already reached');
    while (state.status === 'sending') {
      state = (await call(h.send, { body: { sendId: preview.body.sendId } })).body.send;
    }
    assert.equal(state.status, 'sent');
    assert.equal(h.mail.length, people.length);
    assert.equal(new Set(h.mail.map((m) => m.to)).size, people.length);
    assert.equal((await docsOf(h.db, 'sent_emails')).length, people.length);
  });

  t('a change after the preview is refused before any record or claim', async () => {
    const h = await harness({ backend });
    const preview = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    // Someone new registers between the preview and the confirmation.
    await h.db.collection('users').doc('late').set({ email: 'late@example.org', registrationStatus: 'approved', speakerId: null });
    const stale = await call(h.send, { body: { sendId: preview.body.sendId, receipt: preview.body.receipt, draft: DRAFT, audience: 'registered' } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, 'preview-stale');

    const fresh = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    const edited = await call(h.send, { body: { sendId: fresh.body.sendId, receipt: fresh.body.receipt, draft: { ...DRAFT, subject: 'Changed' }, audience: 'registered' } });
    assert.equal(edited.status, 409);
    assert.equal(edited.body.error.code, 'preview-stale');

    assert.equal((await docsOf(h.db, 'announcement_sends')).length, 0);
    assert.equal((await docsOf(h.db, 'email_claims')).length, 0);
    assert.equal(h.mail.length, 0);
  });

  t('a test send goes to the caller only, with the inert link', async () => {
    const h = await harness({ backend });
    const res = await call(h.testSend, { body: { draft: DRAFT } });
    assert.equal(res.status, 200);
    assert.equal(res.body.sentTo, STAFF);
    assert.equal(h.mail.length, 1);
    assert.equal(h.mail[0].to, STAFF);
    assert.equal(h.mail[0].subject, `Test: ${DRAFT.subject}`);
    assert.match(h.mail[0].text, /unsubscribe\?test=1/);
    const rows = await docsOf(h.db, 'sent_emails');
    assert.deepEqual(rows.map((row) => row.source), ['announcement-test']);
    assert.equal((await docsOf(h.db, 'announcement_sends')).length, 0);

    const page = await call(h.unsubscribe, { method: 'POST', token: null, query: { test: '1' } });
    assert.match(page.body, /Nothing changed/);
    assert.equal((await docsOf(h.db, 'email_suppressions')).length, 0);
  });

  t('a test send goes to a chosen team member in each language, and to nobody off the team', async () => {
    const h = await harness({ backend, seedOptions: BILINGUAL });
    const draft = SPANISH_DRAFT;
    const refused = await call(h.testSend, { body: { draft, to: 'ada@example.org' } });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error.code, 'not-on-team');
    assert.equal(h.mail.length, 0);
    const res = await call(h.testSend, { body: { draft, to: OPERATOR } });
    assert.deepEqual(res.body, { sentTo: OPERATOR });
    assert.deepEqual(h.mail.map((mail) => mail.to), [OPERATOR, OPERATOR]);
    assert.ok(h.mail[0].text.startsWith(`Test sent by ${STAFF}\n\n`));
    assert.ok(h.mail[1].text.startsWith(`Prueba enviada por ${STAFF}\n\n`));
  });

  // --- Unsubscribe -------------------------------------------------------------

  t('mounted unsubscribe links and confirmation POSTs keep the event path', async () => {
    const mount = '/events/conference';
    const h = await harness({ backend, publicUrl: `${SITE}${mount}/` });
    await previewAndSend(h);

    const forward = (browserUrl, options) => {
      const source = stripEventMount(browserUrl.pathname, mount);
      assert.equal(source, '/unsubscribe');
      assert.equal(hosting.rewrites.find((rewrite) => rewrite.source === source).function.functionId, 'emailUnsubscribe');
      return call(h.unsubscribe, { ...options, token: null, query: Object.fromEntries(browserUrl.searchParams) });
    };
    const linkFor = (email) => {
      const message = h.mail.find((mail) => mail.to === email);
      const link = message.headers['List-Unsubscribe'].slice(1, -1);
      assert.ok(message.html.includes(`${SITE}${mount}/unsubscribe?`));
      assert.ok(link.startsWith(`${SITE}${mount}/unsubscribe?`));
      return new URL(link);
    };
    const benLink = linkFor('ben@example.org');
    const confirmation = await forward(benLink, { method: 'GET' });
    assert.equal(confirmation.status, 200);
    assert.equal(confirmation.headers['cache-control'], 'no-store');
    assert.equal(confirmation.headers['x-robots-tag'], 'noindex');
    assert.equal((await docsOf(h.db, 'email_suppressions')).length, 0);

    const action = confirmation.body.match(/<form method="post" action="([^"]+)"/)?.[1];
    assert.ok(action);
    const formUrl = new URL(action.replace(/&amp;/g, '&'), benLink);
    assert.equal(formUrl.href, benLink.href);
    const done = await forward(formUrl, { method: 'POST' });
    assert.equal(done.status, 200);
    assert.equal(done.headers['cache-control'], 'no-store');
    assert.equal(done.headers['x-robots-tag'], 'noindex');
    const oneClick = await forward(linkFor('ada@example.org'), { method: 'POST', body: { 'List-Unsubscribe': 'One-Click' } });
    assert.equal(oneClick.status, 200);
    const suppressions = await docsOf(h.db, 'email_suppressions');
    assert.deepEqual(new Map(suppressions.map(({ id, via }) => [id, via])), new Map([
      [suppressionIdFor('ben@example.org'), 'link'],
      [suppressionIdFor('ada@example.org'), 'one-click'],
    ]));
  });

  t('every unsubscribe page carries its own strict policy and refuses to be framed', async () => {
    const h = await harness({ backend });
    await previewAndSend(h);
    const link = new URL(h.mail.find((mail) => mail.to === 'ben@example.org').headers['List-Unsubscribe'].slice(1, -1));
    const query = Object.fromEntries(link.searchParams);
    const answers = [
      [200, { method: 'GET', query }], [200, { method: 'POST', query }],
      [400, { method: 'GET' }], [405, { method: 'PUT' }],
    ];
    for (const [status, options] of answers) {
      const res = await call(h.unsubscribe, { ...options, token: null });
      assert.equal(res.status, status);
      // Hosting replaces the header on a 200 answer, so the page holds the policy too.
      const policy = /<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(res.body)?.[1];
      assert.equal(policy, "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'");
      assert.equal(res.headers['content-security-policy'], `${policy}; frame-ancestors 'none'`);
      assert.equal(res.headers['x-frame-options'], 'DENY');
    }
  });

  t('a one-click unsubscribe is recorded and every later send leaves the address out', async () => {
    const h = await harness({ backend });
    await previewAndSend(h);
    const ben = h.mail.find((m) => m.to === 'ben@example.org');
    const query = unsubscribeQuery(ben);

    // A GET shows the button and records nothing: a link scanner cannot opt a reader out.
    const page = await call(h.unsubscribe, { method: 'GET', token: null, query });
    assert.equal(page.status, 200);
    assert.match(page.body, /<form method="post"/);
    assert.equal((await docsOf(h.db, 'email_suppressions')).length, 0);

    const done = await call(h.unsubscribe, { method: 'POST', token: null, query, body: { 'List-Unsubscribe': 'One-Click' } });
    assert.equal(done.status, 200);
    assert.match(done.body, /You are unsubscribed/);
    const suppressions = await docsOf(h.db, 'email_suppressions');
    assert.deepEqual(suppressions.map((row) => [row.id, row.via]), [[suppressionIdFor('ben@example.org'), 'one-click']]);
    assert.ok(!JSON.stringify(suppressions).includes('ben@example.org'), 'the record holds no address');
    const log = (await docsOf(h.db, 'admin_logs')).find((row) => row.action === 'emailUnsubscribe');
    assert.ok(log);
    assert.ok(!JSON.stringify(log).includes('ben@'));

    // A repeat is harmless and writes no second log row.
    await call(h.unsubscribe, { method: 'POST', token: null, query });
    assert.equal((await docsOf(h.db, 'admin_logs')).filter((row) => row.action === 'emailUnsubscribe').length, 1);

    const preview = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    assert.equal(preview.body.recipientCount, 1);
    assert.equal(preview.body.suppressedCount, 1);
    h.mail.length = 0;
    await call(h.send, { body: {
      sendId: preview.body.sendId, receipt: preview.body.receipt, draft: DRAFT, audience: 'registered', sendAgain: preview.body.alreadySent.key,
    } });
    assert.deepEqual(h.mail.map((m) => m.to), ['ada@example.org']);

    // The staff removal path restores the address.
    const restored = await call(h.restore, { body: { email: 'Ben@Example.org' } });
    assert.deepEqual(restored.body, { removed: true, provider: 'none' });
    assert.equal((await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } })).body.recipientCount, 2);
    assert.ok((await docsOf(h.db, 'admin_logs')).some((row) => row.action === 'removeEmailSuppression' && row.email === STAFF));
  });

  t('a staff restore lifts the provider block first, and changes nothing while that block stays', async () => {
    const h = await harness({ backend });
    const id = suppressionIdFor('ben@example.org');
    const record = h.db.collection('email_suppressions').doc(id);
    const person = h.db.collection('event_email_subscribers').doc(id);
    await record.set({ scope: 'announcements', via: 'provider' });
    await person.set({ email: 'ben@example.org', emailBlock: null });
    const asked = [];
    for (const [answer, removed, block] of [['newer', false, null], ['refused', false, 'refused'], [new Error('offline'), false, 'unknown'], ['removed', true, null]]) {
      h.provider.removeSuppression = async (...args) => { asked.push(args); if (answer instanceof Error) throw answer; return { outcome: answer }; };
      const { body } = await call(h.restore, { body: { email: 'Ben@Example.org' } });
      assert.deepEqual(body, { removed, provider: answer instanceof Error ? 'unknown' : answer });
      assert.equal((await record.get()).exists, !removed);
      assert.equal((await person.get()).data().emailBlock, block);
    }
    assert.deepEqual(asked.map(([stream, email, { askedAt }]) => [stream, email, Number.isFinite(askedAt)]), Array(4).fill(['announcements', 'ben@example.org', true]));
    await call(h.restore, { token: 'attendee', body: { email: 'ben@example.org' } });
    await h.db.collection('config').doc('event').set({ historicalDemo: true }, { merge: true });
    assert.equal((await call(h.restore, { body: { email: 'ben@example.org' } })).status, 403);
    assert.equal(asked.length, 4, 'only staff reach the provider, and a read-only demo never does');
  });

  t('a preview whose audience all opted out says so instead of asking for approvals', async () => {
    const h = await harness({ backend });
    await previewAndSend(h);
    for (const to of ['ada@example.org', 'ben@example.org']) {
      await call(h.unsubscribe, { method: 'POST', token: null, query: unsubscribeQuery(h.mail.find((m) => m.to === to)), body: { 'List-Unsubscribe': 'One-Click' } });
    }
    const optedOut = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    assert.equal(optedOut.body.recipientCount, 0);
    assert.match(optedOut.body.blocker, /Everyone in this audience has unsubscribed/);
  });

  t('the email log stores each copy with the inert link, never the recipient\'s live signed link', async () => {
    const h = await harness({ backend });
    await previewAndSend(h);
    const ben = h.mail.find((m) => m.to === 'ben@example.org');
    const live = ben.headers['List-Unsubscribe'].slice(1, -1);
    assert.ok(ben.text.includes(live), 'the sent copy carries the live link');
    const rows = (await docsOf(h.db, 'sent_emails')).filter((row) => row.source === 'announcement');
    assert.equal(rows.length, 2);
    const signature = new URL(live).searchParams.get('t');
    for (const row of rows) {
      assert.ok(!row.text.includes(signature) && !row.html.includes(signature), `${row.to}: no signature stored`);
      assert.ok(row.text.includes(`${SITE}/unsubscribe?test=1`), `${row.to}: the inert link stands in`);
      assert.ok(row.html.includes(`${SITE}/unsubscribe?test=1`));
    }
  });

  t('an unsubscribe opt-out recorded during a send holds for the rest of that send', async () => {
    const people = Array.from({ length: sendsInternals.CHUNK_SIZE + 1 }, (_, n) => ({
      uid: `p${n}`, email: `person${String(n).padStart(3, '0')}@example.org`, registrationStatus: 'approved', speakerId: null,
    }));
    const h = await harness({ backend, seedOptions: { people } });
    const { preview, sent } = await previewAndSend(h, { audience: 'approved' });
    assert.equal(sent.body.send.status, 'sending');
    const last = people[people.length - 1].email;
    await h.db.collection('email_suppressions').doc(suppressionIdFor(last)).set({ scope: 'announcements', via: 'link' });
    const done = await call(h.send, { body: { sendId: preview.body.sendId } });
    assert.equal(done.body.send.status, 'sent');
    assert.equal(done.body.send.counts.suppressed, 1);
    assert.ok(!h.mail.some((m) => m.to === last));
  });

  t('a forged, altered, or truncated link changes nothing', async () => {
    const h = await harness({ backend });
    await previewAndSend(h);
    const query = unsubscribeQuery(h.mail[0]);
    const other = suppressionIdFor('someone-else@example.org');
    for (const bad of [
      { ...query, r: other },
      { ...query, t: `${query.t.slice(0, -1)}${query.t.endsWith('A') ? 'B' : 'A'}` },
      { ...query, s: 'send-999-abcdef' },
      { s: query.s, r: query.r },
    ]) {
      const res = await call(h.unsubscribe, { method: 'POST', token: null, query: bad });
      assert.equal(res.status, 400);
    }
    assert.equal((await docsOf(h.db, 'email_suppressions')).length, 0);
  });

  t('signed one-click unsubscribes from one shared address are never rate limited', async () => {
    // Mail providers post one-click opt-outs from their own servers, and
    // link scanners fetch every link: many readers share one client address.
    const people = Array.from({ length: 50 }, (_, n) => ({
      uid: `p${n}`, email: `reader${String(n).padStart(2, '0')}@example.org`, registrationStatus: 'approved', speakerId: null,
    }));
    const h = await harness({ backend, seedOptions: { people } });
    const { sent } = await previewAndSend(h, { audience: 'approved' });
    assert.equal(sent.body.send.status, 'sent');
    assert.equal(h.mail.length, 50);
    for (const message of h.mail) {
      const query = unsubscribeQuery(message);
      const scan = await call(h.unsubscribe, { method: 'GET', token: null, query, ip: '198.51.100.7' });
      assert.equal(scan.status, 200);
      const res = await call(h.unsubscribe, { method: 'POST', token: null, query, body: { 'List-Unsubscribe': 'One-Click' }, ip: '198.51.100.7' });
      assert.equal(res.status, 200, `${message.to}: ${res.status}`);
    }
    assert.equal((await docsOf(h.db, 'email_suppressions')).length, 50);
    assert.equal((await docsOf(h.db, suppressionInternals.RATE_LIMIT_COLLECTION)).length, 0, 'a signed request takes no rate-limit slot');
  });

  t('requests with a bad signature are rate limited per client address, and a signed one still passes', async () => {
    const h = await harness({ backend });
    await previewAndSend(h);
    const forged = { s: 'send-1-abcdef', r: 'a'.repeat(64), t: 'b'.repeat(43) };
    for (let n = 0; n < suppressionInternals.RATE_LIMIT_MAX; n += 1) {
      assert.equal((await call(h.unsubscribe, { method: 'POST', token: null, query: forged })).status, 400);
    }
    const limited = await call(h.unsubscribe, { method: 'GET', token: null, query: forged });
    assert.equal(limited.status, 429);
    const elsewhere = await call(h.unsubscribe, { method: 'GET', token: null, query: forged, ip: '192.0.2.44' });
    assert.equal(elsewhere.status, 400);

    // The same address is over its limit, and a correctly signed opt-out from it is still recorded.
    const signed = unsubscribeQuery(h.mail[0]);
    const res = await call(h.unsubscribe, { method: 'POST', token: null, query: signed, body: { 'List-Unsubscribe': 'One-Click' } });
    assert.equal(res.status, 200);
    assert.equal((await docsOf(h.db, 'email_suppressions')).length, 1);
  });

  // --- Historical demo ---------------------------------------------------------

  t('the historical demo refuses sends, test sends, and opt-out writes', async () => {
    const h = await harness({ backend });
    await previewAndSend(h); // a real send first, so a link exists
    const query = unsubscribeQuery(h.mail[0]);
    h.mail.length = 0;
    await h.db.collection('config').doc('event').set({ historicalDemo: true });

    const preview = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    assert.equal(preview.body.canSend, false);
    assert.match(preview.body.blocker, /read-only/);
    const send = await call(h.send, { body: { sendId: 'send-77-abcdef', receipt: preview.body.receipt, draft: DRAFT, audience: 'registered' } });
    assert.equal(send.status, 403);
    assert.equal(send.body.error.code, 'read-only-demo');
    const testSend = await call(h.testSend, { body: { draft: DRAFT } });
    assert.equal(testSend.status, 403);
    const unsubscribe = await call(h.unsubscribe, { method: 'POST', token: null, query });
    assert.equal(unsubscribe.status, 403);

    assert.equal(h.mail.length, 0);
    assert.equal((await docsOf(h.db, 'announcement_sends')).length, 1);
    assert.equal((await docsOf(h.db, 'email_suppressions')).length, 0);
  });

  // --- Provider channel (issue #490) ---------------------------------------------

  t('the webhook relay is refused before any record, claim, or request', async () => {
    const h = await harness({ backend, providerKind: 'webhook' });
    const preview = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    assert.equal(preview.body.canSend, false);
    assert.match(preview.body.blocker, /email service cannot send announcements/);
    const send = await call(h.send, { body: { sendId: 'send-5-abcdef', receipt: 'a'.repeat(64), draft: DRAFT, audience: 'registered' } });
    assert.equal(send.status, 409);
    assert.equal(send.body.error.code, 'unsupported-provider');
    const testSend = await call(h.testSend, { body: { draft: DRAFT } });
    assert.equal(testSend.status, 409);
    assert.equal((await docsOf(h.db, 'announcement_sends')).length, 0);
    assert.equal((await docsOf(h.db, 'email_claims')).length, 0);
  });

  const STREAM = (overrides = {}) => ({
    id: 'announcements',
    body: {
      ID: 'announcements',
      MessageStreamType: 'Broadcasts',
      ArchivedAt: null,
      SubscriptionManagementConfiguration: { UnsubscribeHandlingType: 'Postmark' },
      ...overrides,
    },
  });

  for (const [label, stream, code] of [
    ['no announcement stream set', { id: null }, 'stream-missing'],
    ['a stream Postmark does not have', { id: 'announcements', body: null }, 'stream-not-found'],
    ['an archived stream', STREAM({ ArchivedAt: '2026-01-01T00:00:00Z' }), 'stream-archived'],
    ['a transactional stream', STREAM({ MessageStreamType: 'Transactional' }), 'stream-transactional'],
    ['a stream with no unsubscribe handling', STREAM({ SubscriptionManagementConfiguration: { UnsubscribeHandlingType: 'None' } }), 'stream-unsubscribe'],
    ['the transactional stream itself', { id: 'outbound', body: STREAM().body }, 'stream-transactional'],
  ]) {
    t(`postmark: ${label} is refused before any claim or send`, async () => {
      const h = await harness({ backend, providerKind: 'postmark', postmarkStream: stream });
      const send = await call(h.send, { body: { sendId: 'send-9-abcdef', receipt: 'a'.repeat(64), draft: DRAFT, audience: 'registered' } });
      assert.equal(send.status, 409);
      assert.equal(send.body.error.code, code);
      assert.equal(h.fetchCalls().filter((c) => c.url.includes('/email')).length, 0);
      assert.equal((await docsOf(h.db, 'email_claims')).length, 0);
      assert.equal((await docsOf(h.db, 'announcement_sends')).length, 0);
    });
  }

  t('postmark with Postmark unsubscribe handling: the batch carries the broadcast stream and no application link', async () => {
    const h = await harness({ backend, providerKind: 'postmark', postmarkStream: STREAM() });
    const preview = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    assert.match(preview.body.unsubscribeNote, /Postmark adds an unsubscribe link/);
    assert.doesNotMatch(preview.body.html, /unsubscribe\?/);
    const sent = await call(h.send, { body: { sendId: preview.body.sendId, receipt: preview.body.receipt, draft: DRAFT, audience: 'registered' } });
    assert.equal(sent.body.send.status, 'sent');
    const batch = h.fetchCalls().filter((c) => c.url.endsWith('/email/batch'));
    assert.equal(batch.length, 1);
    assert.deepEqual(batch[0].body.map((entry) => entry.MessageStream), ['announcements', 'announcements']);
    assert.ok(batch[0].body.every((entry) => !entry.Headers && !entry.TextBody.includes('/unsubscribe?')));
  });

  t('postmark with Custom unsubscribe handling: the application link and headers ride on every entry', async () => {
    const h = await harness({
      backend,
      providerKind: 'postmark',
      postmarkStream: STREAM({ SubscriptionManagementConfiguration: { UnsubscribeHandlingType: 'Custom' } }),
    });
    const { sent } = await previewAndSend(h);
    assert.equal(sent.body.send.status, 'sent');
    const [batch] = h.fetchCalls().filter((c) => c.url.endsWith('/email/batch'));
    for (const entry of batch.body) {
      const names = entry.Headers.map((header) => header.Name);
      assert.deepEqual(names, ['List-Unsubscribe', 'List-Unsubscribe-Post']);
      assert.ok(entry.TextBody.includes(`${SITE}/unsubscribe?`));
    }
  });

  t('postmark: a provider outage leaves the failed addresses for one retry send that reaches only them', async () => {
    // Every attempt of the first batch answers 503: the core gives up and
    // both recipients fail with a transient status.
    const h = await harness({
      backend,
      providerKind: 'postmark',
      postmarkStream: STREAM(),
      batchAnswer: (_body, n) => (n <= 3 ? { status: 503, json: { ErrorCode: 500, Message: 'Unavailable' } } : null),
    });
    const { preview: first, sent } = await previewAndSend(h);
    assert.equal(sent.body.send.status, 'sent');
    assert.equal(sent.body.send.counts.failed, 2);
    assert.equal(sent.body.send.retryCount, 2);
    assert.equal(sent.body.send.retriedBy, null);
    assert.ok(!JSON.stringify(sent.body.send).includes('retryRecipients'), 'the history row holds a count, not the list');

    const retryOf = first.body.sendId;
    const preview = await call(h.preview, { body: { draft: DRAFT, audience: 'registered', retryOf } });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.recipientCount, 2);
    assert.equal(preview.body.retryOf, retryOf);
    assert.notEqual(preview.body.receipt, first.body.receipt);
    // A receipt from the retry preview cannot start a send to the whole audience.
    const mismatch = await call(h.send, { body: { sendId: preview.body.sendId, receipt: preview.body.receipt, draft: DRAFT, audience: 'registered' } });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.error.code, 'preview-stale');

    const retried = await call(h.send, { body: { sendId: preview.body.sendId, receipt: preview.body.receipt, draft: DRAFT, audience: 'registered', retryOf } });
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    assert.equal(retried.body.send.status, 'sent');
    assert.equal(retried.body.send.counts.sent, 2);
    assert.equal(retried.body.send.retryOf, retryOf);
    const batches = h.fetchCalls().filter((c) => c.url.endsWith('/email/batch'));
    assert.equal(batches.length, 4);
    assert.deepEqual(batches[3].body.map((entry) => entry.To).sort(), ['ada@example.org', 'ben@example.org']);

    const list = await call(h.list, { body: {} });
    const earlier = list.body.sends.find((row) => row.id === retryOf);
    assert.equal(earlier.retriedBy, preview.body.sendId);
    assert.ok((await docsOf(h.db, 'admin_logs')).some((row) => row.action === 'startAnnouncementEmail' && row.details?.retryOf === retryOf));

    // A send's failed addresses get one retry: a second would mail them twice.
    const again = await call(h.preview, { body: { draft: DRAFT, audience: 'registered', retryOf } });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'retry-used');
    const againSend = await call(h.send, { body: { sendId: 'send-88-abcdef', receipt: preview.body.receipt, draft: DRAFT, audience: 'registered', retryOf } });
    assert.equal(againSend.status, 409);
    assert.equal(againSend.body.error.code, 'retry-used');
    assert.equal(h.fetchCalls().filter((c) => c.url.endsWith('/email/batch')).length, 4);
  });

  t('postmark: an outage whose progress write fails still leaves the failed addresses for a retry', async () => {
    const h = await harness({
      backend,
      providerKind: 'postmark',
      postmarkStream: STREAM(),
      batchAnswer: (_body, n) => (n <= 3 ? { status: 503, json: { ErrorCode: 500, Message: 'Unavailable' } } : null),
    });
    // The lease transaction runs, then the chunk's progress transaction
    // fails once, after the provider answered.
    const realTransaction = h.db.runTransaction.bind(h.db);
    let transactions = 0;
    h.db.runTransaction = (fn) => {
      transactions += 1;
      return transactions === 3 ? Promise.reject(new Error('deadline exceeded')) : realTransaction(fn);
    };
    const preview = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    const { sendId, receipt } = preview.body;
    const lost = await call(h.send, { body: { sendId, receipt, draft: DRAFT, audience: 'registered' } });
    assert.equal(lost.status, 500);

    // The lease runs out; staff continue the send.
    await h.db.collection('announcement_sends').doc(sendId).update({ lease: null });
    const resumed = await call(h.send, { body: { sendId } });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.send.status, 'sent');
    assert.equal(resumed.body.send.counts.failed, 2);
    assert.equal(resumed.body.send.counts.skipped, 0);
    assert.equal(resumed.body.send.retryCount, 2);
    assert.equal(h.fetchCalls().filter((c) => c.url.endsWith('/email/batch')).length, 3, 'the claims keep the resumed chunk from the provider');

    const retry = await call(h.preview, { body: { draft: DRAFT, audience: 'registered', retryOf: sendId } });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.recipientCount, 2);
  });

  t('postmark: a resumed send records an unreadable claim as uncertain without another send', async () => {
    const h = await harness({
      backend,
      providerKind: 'postmark',
      postmarkStream: STREAM(),
      batchAnswer: (body) => ({
        status: 200,
        json: body.map((entry) => (entry.To === 'ada@example.org'
          ? { ErrorCode: 406, Message: 'Inactive recipient' }
          : { ErrorCode: 0, MessageID: 'pm-ben' })),
      }),
    });
    // Lose the chunk progress after the provider answered and the claims were saved.
    const realTransaction = h.db.runTransaction.bind(h.db);
    let transactions = 0;
    h.db.runTransaction = (fn) => {
      transactions += 1;
      return transactions === 3 ? Promise.reject(new Error('deadline exceeded')) : realTransaction(fn);
    };
    const { preview, sent } = await previewAndSend(h);
    const { sendId } = preview.body;
    assert.equal(sent.status, 500);
    const failedClaim = (await docsOf(h.db, 'email_claims')).find((claim) => claim.failure);
    assert.ok(failedClaim, 'the provider refusal was saved on its claim');

    const realCollection = h.db.collection.bind(h.db);
    h.db.collection = (name) => {
      const col = realCollection(name);
      if (name !== 'email_claims') return col;
      return {
        doc(id) {
          const ref = col.doc(id);
          if (id === failedClaim.id) {
            ref.get = async () => { throw new Error('UNAVAILABLE: claim read failed'); };
          }
          return ref;
        },
      };
    };
    await h.db.collection('announcement_sends').doc(sendId).update({ lease: null });
    const resumed = await call(h.send, { body: { sendId } });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.deepEqual(resumed.body.send.counts, { sent: 0, failed: 0, uncertain: 1, skipped: 1, suppressed: 0 });
    assert.equal(resumed.body.send.retryCount, 0);
    const history = await call(h.list);
    assert.deepEqual(history.body.sends.find((send) => send.id === sendId).counts, resumed.body.send.counts);
    assert.equal(h.fetchCalls().filter((call) => call.url.endsWith('/email/batch')).length, 1);
    assert.equal((await docsOf(h.db, 'sent_emails')).length, 2);
  });

  t('postmark: a recipient the provider refuses for good is not offered for a retry', async () => {
    const h = await harness({
      backend,
      providerKind: 'postmark',
      postmarkStream: STREAM(),
      batchAnswer: (body) => ({
        status: 200,
        json: body.map((entry, i) => (entry.To === 'ada@example.org'
          ? { ErrorCode: 406, Message: 'Inactive recipient' }
          : { ErrorCode: 0, MessageID: `pm-${i}` })),
      }),
    });
    const { preview: first, sent } = await previewAndSend(h);
    assert.equal(sent.body.send.counts.failed, 1);
    assert.equal(sent.body.send.retryCount, 0);
    const retry = await call(h.preview, { body: { draft: DRAFT, audience: 'registered', retryOf: first.body.sendId } });
    assert.equal(retry.status, 409);
    assert.equal(retry.body.error.code, 'nothing-to-retry');
    // The refused address got nothing, so only the other one got a copy (#2411).
    const again = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    assert.equal(again.body.recipientCount, 2);
    assert.equal(again.body.alreadySent.count, 1);
  });

  t('a person who got the email and unsubscribed before a lost progress write was replayed still counts as sent to', async () => {
    const h = await harness({ backend });
    const realTransaction = h.db.runTransaction.bind(h.db);
    let transactions = 0;
    h.db.runTransaction = (fn) => {
      transactions += 1;
      return transactions === 3 ? Promise.reject(new Error('deadline exceeded')) : realTransaction(fn);
    };
    const { preview, sent } = await previewAndSend(h);
    assert.equal(sent.status, 500);
    assert.equal(h.mail.length, 2);
    const optOut = h.db.collection('email_suppressions').doc(suppressionIdFor('ada@example.org'));
    await optOut.set({ via: 'one-click' });
    await h.db.collection('announcement_sends').doc(preview.body.sendId).update({ lease: null });
    const resumed = await call(h.send, { body: { sendId: preview.body.sendId } });
    assert.equal(resumed.body.send.status, 'sent');
    assert.equal(resumed.body.send.counts.suppressed, 1);
    await optOut.delete();
    const again = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    assert.equal(again.body.alreadySent.count, 2);
  });

  t('postmark: a message the provider refused for everyone was sent to nobody, so a new send needs no choice', async () => {
    let refuse = true;
    const h = await harness({
      backend,
      providerKind: 'postmark',
      postmarkStream: STREAM(),
      batchAnswer: (body) => ({
        status: 200,
        json: body.map((_, i) => (refuse ? { ErrorCode: 406, Message: 'Inactive recipient' } : { ErrorCode: 0, MessageID: `pm-${i}` })),
      }),
    });
    const { sent } = await previewAndSend(h);
    assert.equal(sent.body.send.counts.failed, 2);
    refuse = false;
    const { preview, sent: second } = await previewAndSend(h);
    assert.equal(preview.body.alreadySent, null);
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.send.counts.sent, 2);
  });

  t('an opt-out that cannot be saved is asked for again, and a repeat changes nothing', async () => {
    const h = await harness({ backend });
    const row = h.db.collection('sent_emails').doc('row-a');
    const record = h.db.collection('email_suppressions').doc(suppressionIdFor('ada@example.org'));
    const person = h.db.collection('event_email_subscribers').doc(record.id);
    await row.set({ providerMessageId: 'pm-a', source: 'announcement', to: 'ada@example.org' });
    await person.set({ email: 'ada@example.org', confirmedAt: new Date('2026-09-01T00:00:00Z') });
    const provider = createPostmarkProvider({ env: { EMAIL_PROVIDER_API_KEY: 'k', EMAIL_WEBHOOK_BASIC_AUTH: 'u:p' } });
    const body = { RecordType: 'SubscriptionChange', MessageID: 'pm-a', Recipient: 'ada@example.org', SuppressSending: true, ChangedAt: '2026-10-01T00:00:00Z', SuppressionReason: 'ManualSuppression' };
    const report = async (db = h.db) => {
      const answer = { headers: {} };
      const res = { set(name, value) { answer.headers[name] = value; return this; }, status(code) { answer.status = code; return this; }, json(value) { answer.body = value; } };
      await createDeliveryWebhookHandler({ db, provider, log: QUIET })({
        method: 'POST', headers: { authorization: `Basic ${Buffer.from('u:p').toString('base64')}` }, body, rawBody: Buffer.from(JSON.stringify(body)),
      }, res);
      return answer;
    };

    // The opt-out's own transaction fails; every read and the row still work.
    const busy = { collection: (name) => h.db.collection(name), runTransaction: async () => { throw new Error('busy'); } };
    const failed = await report(busy);
    assert.deepEqual([failed.status, failed.headers['Retry-After'], failed.body.error.code], [503, '60', 'opt-out-not-saved']);
    assert.equal((await row.get()).data().deliveryStatus, undefined, 'the retry is not taken for a repeat');
    assert.equal((await person.get()).exists, true);
    // Before this answer existed, a lost opt-out left the row like this.
    await row.update({ deliveryStatus: 'suppressed', deliveryUpdatedAt: new Date(body.ChangedAt).toISOString() });

    assert.equal((await report()).status, 200);
    assert.deepEqual([(await person.get()).exists, (await record.get()).exists], [false, true]);
    const saved = (await record.get()).data();
    assert.deepEqual([(await report()).status, (await record.get()).data()], [200, saved]);

    // Staff restore the address, and the same report comes once more.
    await record.delete();
    assert.equal((await report()).status, 200);
    assert.equal((await record.get()).exists, false);
  });

  t('a Postmark opt-out on an announcement row becomes the suppression record; a transactional one does not', async () => {
    const h = await harness({ backend });
    await h.db.collection('sent_emails').doc('row-a').set({ providerMessageId: 'pm-a', source: 'announcement', to: 'ada@example.org' });
    await h.db.collection('sent_emails').doc('row-b').set({ providerMessageId: 'pm-b', source: 'auth-otp', to: 'ben@example.org' });
    const provider = createPostmarkProvider({ env: { EMAIL_PROVIDER_API_KEY: 'k', EMAIL_WEBHOOK_BASIC_AUTH: 'u:p' } });
    const webhook = createDeliveryWebhookHandler({ db: h.db, provider, log: QUIET });
    const headers = { authorization: `Basic ${Buffer.from('u:p').toString('base64')}` };
    for (const [id, recipient] of [['pm-a', 'ada@example.org'], ['pm-b', 'ben@example.org']]) {
      const body = { RecordType: 'SubscriptionChange', MessageID: id, Recipient: recipient, SuppressSending: true, ChangedAt: '2026-10-01T00:00:00Z', SuppressionReason: 'ManualSuppression' };
      await new Promise((resolve) => {
        const res = { set() { return this; }, status() { return this; }, json: resolve };
        webhook({ method: 'POST', headers, body, rawBody: Buffer.from(JSON.stringify(body)) }, res);
      });
    }
    const ids = (await docsOf(h.db, 'email_suppressions')).map((row) => row.id);
    assert.deepEqual(ids, [suppressionIdFor('ada@example.org')]);

    // A resubscribe record is accepted with nothing to do, so the broadcast
    // stream's webhook can carry SubscriptionChange without a 400.
    const resubscribe = { RecordType: 'SubscriptionChange', MessageID: 'pm-a', Recipient: 'ada@example.org', SuppressSending: false, ChangedAt: '2026-10-02T00:00:00Z' };
    const answer = await new Promise((resolve) => {
      const res = { code: 0, set() { return this; }, status(code) { this.code = code; return this; }, json(body) { resolve({ code: this.code, body }); } };
      webhook({ method: 'POST', headers, body: resubscribe, rawBody: Buffer.from(JSON.stringify(resubscribe)) }, res);
    });
    assert.deepEqual(answer, { code: 200, body: { processed: 0, patched: 0 } });
  });

  // Scheduled attendee reminders (#518) share this record. Only the
  // schedule moves one on: a staff "Continue sending" would skip its quiet
  // hours, its window and its approval.
  t('a scheduled reminder send is marked in the history, and staff cannot continue it', async () => {
    const h = await harness({ backend });
    await h.db.collection('announcement_sends').doc('reminder-attendees-2026-12-01-7d').set({
      status: 'sending',
      audience: 'registered',
      subject: 'See you in 7 days',
      message: 'Soon.',
      link: null,
      mode: 'app',
      receipt: 'r'.repeat(64),
      recipients: [{ uid: 'a', email: 'ada@example.org' }],
      total: 1,
      nextIndex: 0,
      counts: { sent: 0, failed: 0, uncertain: 0, skipped: 0, suppressed: 0 },
      failures: [],
      retryRecipients: [],
      unsubscribeKey: 'ab'.repeat(32),
      lease: null,
      createdAt: new Date('2026-11-24T15:00:00Z'),
      createdBy: { uid: null, email: null },
      reminder: { schedule: 'attendees', windowKey: '2026-12-01-7d', offsetDays: 7 },
    });
    const list = await call(h.list);
    const row = list.body.sends.find((send) => send.id === 'reminder-attendees-2026-12-01-7d');
    assert.equal(row.scheduled, true);
    assert.equal(row.createdBy, null);
    const res = await call(h.send, { body: { sendId: 'reminder-attendees-2026-12-01-7d' } });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'scheduled-send');
    assert.equal(h.mail.length, 0);
    const record = (await h.db.collection('announcement_sends').doc('reminder-attendees-2026-12-01-7d').get()).data();
    assert.equal(record.lease, null);
    assert.equal(record.nextIndex, 0);
  });

  // --- History pages, detail, and recording gaps (issue #497) ----------------

  t('the history list carries no recipient address, even for failed sends', async () => {
    const h = await harness({
      backend,
      providerKind: 'postmark',
      postmarkStream: STREAM(),
      batchAnswer: (body) => ({ status: 200, json: body.map(() => ({ ErrorCode: 406, Message: 'Inactive recipient' })) }),
    });
    const { sent } = await previewAndSend(h);
    assert.equal(sent.body.send.counts.failed, 2);
    const list = await call(h.list);
    const text = JSON.stringify(list.body.sends) + JSON.stringify(sent.body.send);
    for (const address of ['ada@example.org', 'ben@example.org', 'Ada@Example.org']) {
      assert.equal(text.includes(address), false, `${address} is not in the list`);
    }
    assert.equal(text.includes('Bring your badge'), false, 'no body in the list');
  });

  t('the history pages by start time with no send missing or repeated, ties included', async () => {
    const h = await harness({ backend });
    const at = (n) => new Date(Date.UTC(2026, 9, 1, 12, 0, Math.floor(n / 3)));
    const ids = [];
    for (let n = 0; n < 25; n += 1) {
      const id = `send-page-${String(n).padStart(2, '0')}`;
      ids.push(id);
      await h.db.collection('announcement_sends').doc(id).set({
        status: 'sent', audience: 'registered', subject: `Note ${n}`, total: 1, nextIndex: 1,
        counts: { sent: 1 }, createdAt: at(n), createdBy: { uid: 'u-staff', email: STAFF },
      });
    }
    // A record past retention keeps no start time and is not listed.
    await h.db.collection('announcement_sends').doc('send-expired-1').set({ status: 'expired', unsubscribeKey: 'ab'.repeat(32) });
    const seen = [];
    let cursor = null;
    for (let pages = 0; pages < 10; pages += 1) {
      const res = await call(h.list, { body: { limit: 10, ...(cursor ? { cursor } : {}) } });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      seen.push(...res.body.sends.map((send) => send.id));
      cursor = res.body.nextCursor;
      if (!cursor) break;
    }
    assert.equal(seen.length, 25);
    assert.deepEqual([...seen].sort(), [...ids].sort());
    // Newest first.
    assert.equal(seen[0], 'send-page-24');
    assert.equal(seen.at(-1), 'send-page-00');

    for (const body of [{ limit: 0 }, { limit: 51 }, { limit: 'x' }, { cursor: { createdAt: 'x', id: 'send-page-01' } }, { cursor: { createdAt: 1, id: 'a/b' } }]) {
      const res = await call(h.list, { body });
      assert.equal(res.status, 400, JSON.stringify(body));
    }
  });

  t('the detail endpoint shows the frozen content once per audited read, staff only', async () => {
    const h = await harness({
      backend,
      providerKind: 'postmark',
      postmarkStream: STREAM({ SubscriptionManagementConfiguration: { UnsubscribeHandlingType: 'Custom' } }),
      batchAnswer: (body) => ({
        status: 200,
        json: body.map((entry, i) => (entry.To === 'ada@example.org'
          ? { ErrorCode: 406, Message: 'Inactive recipient' }
          : { ErrorCode: 0, MessageID: `pm-${i}` })),
      }),
    });
    const { sent } = await previewAndSend(h);
    const id = sent.body.send.id;
    const before = (await docsOf(h.db, 'admin_logs')).length;

    assert.equal((await call(h.detail, { token: null, body: { id } })).status, 401);
    assert.equal((await call(h.detail, { token: 'outsider', body: { id } })).status, 403);
    assert.equal((await call(h.detail, { body: { id: 'a/b' } })).status, 400);
    assert.equal((await call(h.detail, { body: { id: 'send-missing-1' } })).status, 404);
    assert.equal((await docsOf(h.db, 'admin_logs')).length, before, 'a refused read writes no row');

    const res = await call(h.detail, { body: { id } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { send } = res.body;
    assert.equal(send.id, id);
    assert.deepEqual(send.draft, { subject: DRAFT.subject, message: 'Doors open at nine.\n\nBring your badge {{event_name}} <b>.', linkUrl: DRAFT.linkUrl, linkLabel: DRAFT.linkLabel, spanishSubject: '', spanishMessage: '', spanishLinkLabel: '' });
    assert.equal(send.subject, DRAFT.subject);
    assert.match(send.text, /Bring your badge \{\{event_name\}\} <b>\./);
    assert.match(send.html, /Bring your badge \{\{event_name\}\} &lt;b&gt;\./);
    // The inert test link stands in for every recipient's own link.
    assert.match(send.text, /\/unsubscribe\?test=1/);
    assert.equal(send.html.includes(sendsInternals.UNSUBSCRIBE_SLOT), false);
    assert.equal(send.text.includes(sendsInternals.UNSUBSCRIBE_SLOT), false);
    assert.deepEqual(send.failures, [{ email: 'ada@example.org', error: '406: Inactive recipient' }]);
    assert.equal(send.recipients, undefined);
    assert.equal(send.unsubscribeKey, undefined);
    assert.equal(send.receipt, undefined);

    const logs = (await docsOf(h.db, 'admin_logs')).slice(before);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].action, 'view-announcement-send');
    assert.equal(logs[0].docPath, `announcement_sends/${id}`);
    assert.equal(logs[0].email, STAFF);
    assert.equal(logs[0].details, undefined, 'no subject, body, audience, or recipient in the audit row');

    // A record past retention has no content to show.
    await h.db.collection('announcement_sends').doc('send-expired-1').set({ status: 'expired', unsubscribeKey: 'ab'.repeat(32) });
    assert.equal((await call(h.detail, { body: { id: 'send-expired-1' } })).status, 404);
  });

  t('an audit gap survives a lost progress write: the continued send still counts it once', async () => {
    const h = await harness({ backend });
    const realCollection = h.db.collection.bind(h.db);
    let failNext = 1;
    h.db.collection = (name) => {
      const col = realCollection(name);
      if (name !== 'sent_emails') return col;
      return {
        ...col,
        async add(data) {
          if (failNext > 0) { failNext -= 1; throw new Error('UNAVAILABLE: audit store down'); }
          return col.add(data);
        },
      };
    };
    // The lease transaction runs, then the chunk's progress transaction fails once.
    const realTransaction = h.db.runTransaction.bind(h.db);
    let transactions = 0;
    h.db.runTransaction = (fn) => {
      transactions += 1;
      return transactions === 3 ? Promise.reject(new Error('deadline exceeded')) : realTransaction(fn);
    };
    const preview = await call(h.preview, { body: { draft: DRAFT, audience: 'registered' } });
    const { sendId, receipt } = preview.body;
    const lost = await call(h.send, { body: { sendId, receipt, draft: DRAFT, audience: 'registered' } });
    assert.equal(lost.status, 500);

    await h.db.collection('announcement_sends').doc(sendId).update({ lease: null });
    const resumed = await call(h.send, { body: { sendId } });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.send.status, 'sent');
    assert.equal(resumed.body.send.auditGaps, 1);
    assert.equal(h.mail.length, 2, 'nobody gets a second copy');
  });

  t('a send records that its recipient rows carry its id; an older send says they do not', async () => {
    const h = await harness({ backend });
    const { sent } = await previewAndSend(h);
    const record = (await h.db.collection('announcement_sends').doc(sent.body.send.id).get()).data();
    assert.equal(record.recipientRowsCarrySendId, true);
    assert.equal(sent.body.send.recipientRowsLinked, true);

    // A send recorded before this change: no flag, so no per-send log filter.
    await h.db.collection('announcement_sends').doc('send-legacy-1').set({
      status: 'sent', audience: 'registered', subject: 'Older note', message: 'Old.', link: null, mode: 'app',
      html: '<p>Old.</p>', text: 'Old.', total: 1, nextIndex: 1, counts: { sent: 1 }, failures: [],
      createdAt: new Date('2026-01-01T00:00:00Z'), createdBy: { uid: 'u-staff', email: STAFF },
    });
    const list = await call(h.list);
    assert.equal(list.body.sends.find((s) => s.id === 'send-legacy-1').recipientRowsLinked, false);
    const detail = await call(h.detail, { body: { id: 'send-legacy-1' } });
    assert.equal(detail.body.send.recipientRowsLinked, false);
  });

  t('a failed recipient audit write shows as a recording gap, and nobody gets a second copy', async () => {
    const h = await harness({ backend });
    const realCollection = h.db.collection.bind(h.db);
    let failNext = 1;
    h.db.collection = (name) => {
      const col = realCollection(name);
      if (name !== 'sent_emails') return col;
      return {
        ...col,
        async add(data) {
          if (failNext > 0) { failNext -= 1; throw new Error('UNAVAILABLE: audit store down'); }
          return col.add(data);
        },
      };
    };
    const { preview, sent } = await previewAndSend(h);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.send.status, 'sent');
    assert.equal(sent.body.send.counts.sent, 2, 'an accepted message stays accepted');
    assert.equal(sent.body.send.auditGaps, 1);
    assert.equal((await docsOf(h.db, 'sent_emails')).length, 1);

    const list = await call(h.list);
    assert.equal(list.body.sends[0].auditGaps, 1);
    // A repeat of the send does not turn the gap into a second send.
    const again = await call(h.send, { body: { sendId: preview.body.sendId } });
    assert.equal(again.body.send.auditGaps, 1);
    assert.equal(h.mail.length, 2);
  });
}

const SPANISH_DRAFT = {
  ...DRAFT,
  spanishSubject: 'Las puertas abren a las nueve',
  spanishMessage: 'Las puertas abren a las nueve.\n\nTrae tu gafete.',
  spanishLinkLabel: 'Lee el programa',
};
const BILINGUAL = {
  event: { contentLanguages: { default: 'en', available: ['en', 'es'] } },
  people: [
    { uid: 'a', email: 'ada@example.org', registrationStatus: 'approved', speakerId: null, registrationLanguage: 'en' },
    { uid: 'b', email: 'ben@example.org', registrationStatus: 'ticketed', speakerId: null, registrationLanguage: 'es' },
    { uid: 'c', email: 'cy@example.org', registrationStatus: 'approved', speakerId: null },
  ],
};

for (const backend of backends) {
  const t = (name, fn) => test(`[${backend.name}] ${name}`, fn);

  t('a Spanish subject without a Spanish message, or link words, is refused before any read', async () => {
    const h = await harness({ backend, seedOptions: BILINGUAL });
    for (const [draft, field] of [
      [{ ...DRAFT, spanishSubject: 'Solo asunto' }, /spanishMessage: must contain text/],
      [{ ...DRAFT, spanishMessage: 'Solo mensaje' }, /spanishSubject: must contain text/],
      [{ ...SPANISH_DRAFT, spanishLinkLabel: '' }, /spanishLinkLabel: must contain text/],
      [{ subject: 's', message: 'm', spanishLinkLabel: 'Enlace' }, /spanishLinkLabel: must be empty/],
    ]) {
      const res = await call(h.preview, { body: { draft, audience: 'registered' } });
      assert.equal(res.status, 400);
      assert.match(JSON.stringify(res.body), field);
    }
    assert.equal(h.mail.length, 0);
  });

  t('Spanish readers get the Spanish version; English and unsaved languages get English', async () => {
    const h = await harness({ backend, seedOptions: BILINGUAL });
    const { preview, sent } = await previewAndSend(h, { draft: SPANISH_DRAFT });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(preview.body.spanish.recipientCount, 1);
    assert.equal(preview.body.spanish.subject, SPANISH_DRAFT.spanishSubject);
    assert.match(preview.body.spanish.html, /<html lang="es">/);
    const byTo = Object.fromEntries(h.mail.map((m) => [m.to, m]));
    assert.deepEqual(Object.keys(byTo).sort(), ['ada@example.org', 'ben@example.org', 'cy@example.org']);
    assert.equal(byTo['ben@example.org'].subject, SPANISH_DRAFT.spanishSubject);
    assert.match(byTo['ben@example.org'].text, /Trae tu gafete\./);
    assert.match(byTo['ben@example.org'].text, /Lee el programa: https:\/\/example.org\/schedule/);
    for (const to of ['ada@example.org', 'cy@example.org']) {
      assert.equal(byTo[to].subject, DRAFT.subject);
      assert.match(byTo[to].text, /Read the schedule: https:\/\/example.org\/schedule/);
    }
    const [record] = await docsOf(h.db, 'announcement_sends');
    assert.equal(record.spanish.subject, SPANISH_DRAFT.spanishSubject);
    assert.deepEqual(record.spanishDraft, { subject: SPANISH_DRAFT.spanishSubject, message: SPANISH_DRAFT.spanishMessage, linkLabel: SPANISH_DRAFT.spanishLinkLabel });
    const detail = await call(h.detail, { body: { id: record.id } });
    assert.deepEqual(detail.body.send.draft, SPANISH_DRAFT);
    // A repeat confirmation is the same send: nobody gets a second copy.
    const again = await call(h.send, { body: { sendId: preview.body.sendId, receipt: preview.body.receipt, draft: SPANISH_DRAFT, audience: 'registered' } });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(h.mail.length, 3);
  });

  t('an email with no Spanish version goes out in English to everyone', async () => {
    const h = await harness({ backend, seedOptions: BILINGUAL });
    const { preview, sent } = await previewAndSend(h, { draft: DRAFT });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(preview.body.spanish, null);
    assert.equal(h.mail.length, 3);
    for (const message of h.mail) assert.equal(message.subject, DRAFT.subject);
    const [record] = await docsOf(h.db, 'announcement_sends');
    assert.equal(record.spanish, undefined);
    assert.equal(record.recipients.some((r) => r.language), false);
  });

  t('a test send of a bilingual draft sends the English and the Spanish version to the sender', async () => {
    const h = await harness({ backend, seedOptions: BILINGUAL });
    const res = await call(h.testSend, { body: { draft: SPANISH_DRAFT } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(h.mail.map((m) => [m.to, m.subject]), [
      [STAFF, `Test: ${DRAFT.subject}`],
      [STAFF, `Prueba: ${SPANISH_DRAFT.spanishSubject}`],
    ]);
  });
}

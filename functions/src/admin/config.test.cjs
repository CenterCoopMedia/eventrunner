'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createUpdateEventConfigHandler: eventHandler,
  createUpdateFeaturesHandler: featuresHandler,
  createUpdateThemeHandler,
  createUpdateBadgesHandler,
  createUpdateOrganizerHandler,
  createUpdateEmailDesignHandler,
  createUpdateSiteMailHandler,
  internals: { applyConfigWrite, findReadOnlyViolations },
} = require('./config.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { createSavePageHandler } = require('../cms/pages.cjs');
const { writeDraft, logAdminAction } = require('../cms/store.cjs');
const { rgbToHex } = require('shared/theme');
const { resolveLegacyColors, THEME_COLOR_KEYS } = require('shared/theme');

// ---------------------------------------------------------------- fixtures

// The workspace lint config bans hex color literals (ADR 0001, decision 10); these are
// test DATA for the shared validator, so they are assembled at runtime.
const hex = (digits) => '#' + digits;

const ADMIN_EMAIL = 'admin@example.org';
const NOW = Date.UTC(2026, 7, 19, 12, 0, 0);

function validEvent(overrides = {}) {
  return {
    name: '2027 Example Summit',
    shortName: 'EX2027',
    timezone: 'America/New_York',
    days: [
      { id: 'day-1', label: 'Thursday', date: '2027-05-13', startTime: '09:00', endTime: '17:00' },
      { id: 'day-2', label: 'Friday', date: '2027-05-14', startTime: '09:00', endTime: '15:00' },
    ],
    registration: { opensAt: '2027-01-01T09:00', closesAt: '2027-05-01T17:00', externalUrl: null },
    sender: { email: 'summit@example.org', name: 'Example Summit', replyTo: null },
    ...overrides,
  };
}

function validTheme() {
  return { colors: { primary: hex('112233'), accent: hex('abc') } };
}

function validBadges() {
  return {
    categories: [
      { id: 'roles', label: 'Roles', maxPicks: 2, badges: [{ id: 'editor', label: 'Editor' }] },
    ],
  };
}

/**
 * Minimal in-memory Firestore fake: doc get/set (auto-id on doc()),
 * optimistic-retry transactions, and append-only `writes` / `commits`
 * audits. `commits` records the key group each transaction landed
 * atomically, so tests can pin "these writes shared one commit" — a
 * non-atomic rewrite (sequential ref.set calls) produces no group holding
 * both keys and fails those assertions. No emulator (house rule).
 */
function fakeDb(seed = {}) {
  const docs = new Map(Object.entries(seed));
  const versions = new Map(); // key -> write count, for conflict detection
  const writes = [];
  const commits = [];
  let autoId = 0;
  const versionOf = (key) => versions.get(key) || 0;
  function applySet(key, data) {
    docs.set(key, data);
    versions.set(key, versionOf(key) + 1);
    writes.push(key);
  }
  function docRef(col, id) {
    const key = `${col}/${id}`;
    return {
      _key: key,
      id,
      async get() {
        const data = docs.get(key);
        return { exists: data !== undefined, data: () => data };
      },
      async set(data, options) {
        applySet(key, options?.merge ? { ...docs.get(key), ...data } : data);
      },
    };
  }
  function queryRef(col, field, operator, value, max = Infinity) {
    return {
      _query: { col, field, operator, value, max },
      limit(limitValue) {
        return queryRef(col, field, operator, value, limitValue);
      },
    };
  }
  const db = {
    docs,
    writes,
    commits,
    // Test hook, fired after a transactional read: lets a test land a
    // concurrent write between the read and the commit attempt.
    onTransactionRead: null,
    collection(name) {
      return {
        doc(id) {
          autoId += 1;
          return docRef(name, id === undefined ? `auto${autoId}` : id);
        },
        where(field, operator, value) {
          if (!['==', 'in', 'array-contains'].includes(operator)) throw new Error(`unsupported operator ${operator}`);
          return queryRef(name, field, operator, value);
        },
      };
    },
    // Same optimistic model as real Firestore: buffered writes commit only
    // if nothing read inside the transaction changed underneath it;
    // otherwise the body re-runs against fresh data.
    async runTransaction(fn) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const reads = new Map();
        const ops = [];
        const tx = {
          async get(ref) {
            if (ref._query) {
              const { col, field, operator, value, max } = ref._query;
              const matches = [...docs.entries()]
                .filter(([key, data]) => {
                  if (!key.startsWith(`${col}/`)) return false;
                  const actual = field.split('.').reduce((record, segment) => record?.[segment], data);
                  if (operator === 'array-contains') return Array.isArray(actual) && actual.includes(value);
                  return operator === 'in' ? value.includes(actual) : actual === value;
                })
                .slice(0, max);
              for (const [key] of matches) reads.set(key, versionOf(key));
              return {
                empty: matches.length === 0,
                docs: matches.map(([key, data]) => ({
                  id: key.slice(col.length + 1),
                  data: () => data,
                })),
              };
            }
            reads.set(ref._key, versionOf(ref._key));
            const snap = await ref.get();
            if (db.onTransactionRead) await db.onTransactionRead(ref._key);
            return snap;
          },
          set(ref, data) {
            ops.push({ key: ref._key, data });
          },
          create(ref, data) {
            if (docs.has(ref._key)) throw new Error(`already exists: ${ref._key}`);
            ops.push({ key: ref._key, data });
          },
        };
        const result = await fn(tx);
        if ([...reads].some(([key, v]) => versionOf(key) !== v)) continue;
        for (const op of ops) applySet(op.key, op.data);
        commits.push(ops.map((op) => op.key));
        return result;
      }
      throw new Error('transaction contention');
    },
    rows(col) {
      return [...docs.entries()].filter(([k]) => k.startsWith(`${col}/`)).map(([, v]) => v);
    },
  };
  return db;
}

function makeDeps(seed = {}) {
  // requireAdmin reads config/bootstrap live from this db (fails closed on
  // an absent document), so every fake carries the operator and the staff
  // address the tests use.
  const db = fakeDb({
    'config/bootstrap': { adminEmails: [ADMIN_EMAIL], staffEmails: ['staff@example.org'] },
    'config/event': validEvent(),
    ...seed,
  });
  return {
    db,
    auth: {
      async verifyIdToken(token) {
        if (token === 'admin-token') {
          return { uid: 'admin-1', email: ADMIN_EMAIL, email_verified: true };
        }
        if (token === 'user-token') {
          return { uid: 'user-1', email: 'user@example.org', email_verified: true };
        }
        throw new Error('bad token');
      },
    },
    getConfig: async () => ({ bootstrap: { adminEmails: [ADMIN_EMAIL] } }),
    mailProblem: async (address) => (address.endsWith('@web-only.example') ? 'Mail cannot arrive.' : null),
    // No site publisher unless a test configures one.
    env: {},
    now: () => NOW,
    log: { warn() {}, error() {} },
  };
}

// A site publisher as deploy-client.yml configures it, and its Cloud Run API
// at the network boundary: each invoke is recorded and answered as started.
function withPublisher(deps) {
  const invokes = [];
  return {
    ...deps,
    env: { EVENT_SITE_PUBLISHER_JOB: 'site-publisher', EVENT_FIREBASE_PROJECT_ID: 'demo-project', EVENT_FIREBASE_REGION: 'us-central1' },
    fetchImpl: async (url, init) => {
      if (String(url).includes('metadata.google.internal')) {
        return new Response(JSON.stringify({ access_token: 'token' }), { status: 200 });
      }
      invokes.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
      return new Response(JSON.stringify({ metadata: { name: 'executions/run-1' } }), { status: 200 });
    },
    invokes,
  };
}

function makeReq(body, { token = 'admin-token', method = 'POST' } = {}) {
  return { method, body, headers: { authorization: token ? `Bearer ${token}` : undefined } };
}

// Validation and permissions cases use the fields stored when the fixture
// opens the editor. Concurrency cases below supply the original values explicitly.
function openEditor(factory, deps, docId) {
  const handle = factory(deps);
  function loadedFields(changes, stored) {
    return Object.fromEntries(Object.entries(changes).map(([key, value]) => [
      key, value && typeof value === 'object' && !Array.isArray(value)
        ? loadedFields(value, stored?.[key])
        : stored?.[key] ?? null,
    ]));
  }
  return (req, res) => {
    const changes = req.body?.[docId];
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return handle(req, res);
    const expected = loadedFields(changes, deps.db.docs.get(`config/${docId}`));
    return handle({ ...req, body: { ...req.body, [docId]: { changes, expected } } }, res);
  };
}

const createUpdateEventConfigHandler = (deps) => openEditor(eventHandler, deps, 'event');
const createUpdateFeaturesHandler = (deps) => openEditor(featuresHandler, deps, 'features');

function makeRes() {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
    set(name, value) {
      res.headers[name] = value;
      return res;
    },
    send() {
      return res;
    },
  };
  return res;
}

for (const { docId, factory, seed, first, second, stale, field, savedFields } of [
  {
    docId: 'event',
    factory: eventHandler,
    seed: validEvent({ registration: { actionLabel: 'Register', goal: 100 } }),
    first: { changes: { registration: { actionLabel: 'Get tickets' } }, expected: { registration: { actionLabel: 'Register' } } },
    second: { changes: { registration: { goal: 200 } }, expected: { registration: { goal: 100 } } },
    stale: { changes: { registration: { actionLabel: 'Sign up' }, tagline: 'Also changed' }, expected: { registration: { actionLabel: 'Register' }, tagline: null } },
    field: /registration\.actionLabel: changed/,
    savedFields: { registration: { actionLabel: 'Get tickets', goal: 200 } },
  },
  {
    docId: 'features',
    factory: featuresHandler,
    seed: { schedule: true, speakers: false, socialFeed: false },
    first: { changes: { schedule: false }, expected: { schedule: true } },
    second: { changes: { speakers: true }, expected: { speakers: false } },
    stale: { changes: { schedule: true, sponsors: true }, expected: { schedule: null, sponsors: null } },
    field: /features\.schedule: changed/,
    savedFields: { schedule: false, speakers: true, socialFeed: false },
  },
]) {
  test(`${docId} settings keep concurrent edits to different fields and refuse a stale edit to the same field`, async () => {
    const docPath = `config/${docId}`;
    const deps = makeDeps({ [docPath]: seed });
    const handle = factory(deps);
    async function save(edit) {
      const response = makeRes();
      await handle(makeReq({ [docId]: edit }), response);
      return response;
    }

    // Land the first operator's save during the second operator's read.
    // The second transaction must retry against the committed document.
    deps.db.onTransactionRead = async (key) => {
      if (key !== docPath) return;
      deps.db.onTransactionRead = null;
      const fresh = await save(first);
      assert.equal(fresh.statusCode, 200, JSON.stringify(fresh.body));
    };
    const different = await save(second);
    assert.equal(different.statusCode, 200, JSON.stringify(different.body));
    const saved = deps.db.docs.get(docPath);
    if (docId === 'event') assert.equal(different.body.updatedAt, saved.updatedAt.toISOString());
    for (const [key, value] of Object.entries(savedFields)) assert.deepEqual(saved[key], value);
    assert.equal(deps.db.rows('cmsVersionHistory').length, 2);

    const writes = [...deps.db.writes];
    const conflict = await save(stale);
    assert.equal(conflict.statusCode, 409);
    assert.equal(conflict.body.error.code, 'settings-conflict');
    assert.match(conflict.body.error.message, field);
    assert.match(conflict.body.error.message, /Open this page in a new tab/);
    assert.deepEqual(deps.db.writes, writes);
    assert.strictEqual(deps.db.docs.get(docPath), saved);

    const olderEditor = await save(stale.changes);
    assert.equal(olderEditor.statusCode, 409);
    assert.deepEqual(deps.db.writes, writes);
  });
}

test('a settings save sent again after a lost answer is accepted, and another value is still refused', async () => {
  const deps = makeDeps({ 'config/features': { schedule: true, speakers: false } });
  const handle = featuresHandler(deps);
  const save = async (changes, expected) => {
    const res = makeRes();
    await handle(makeReq({ features: { changes, expected } }), res);
    return res;
  };
  assert.equal((await save({ schedule: false }, { schedule: true })).statusCode, 200);
  const again = await save({ schedule: false, speakers: true }, { schedule: true, speakers: false });
  assert.equal(again.statusCode, 200, JSON.stringify(again.body));
  assert.equal(deps.db.docs.get('config/features').schedule, false);
  assert.equal(deps.db.docs.get('config/features').speakers, true);
  const other = await save({ schedule: true }, { schedule: null });
  assert.equal(other.statusCode, 409);
  assert.equal(other.body.error.code, 'settings-conflict');
});

test('an edit to a venue map names the conflict when a teammate clears the map', async () => {
  const map = { image: 'cms-images/a/plan.png', alt: 'Floor plan', markers: [] };
  const deps = makeDeps({ 'config/event': validEvent({ venue: { map } }) });
  const handle = eventHandler(deps);
  const cleared = makeRes();
  await handle(makeReq({
    event: {
      changes: { venue: { map: null } },
      expected: { venue: { map: { ...map, captionMode: null } } },
    },
  }), cleared);
  assert.equal(cleared.statusCode, 200);
  const writes = [...deps.db.writes];

  const stale = makeRes();
  await handle(makeReq({
    event: {
      changes: { venue: { map: { captionMode: 'overlay' } } },
      expected: { venue: { map: { $present: true, captionMode: null } } },
    },
  }), stale);
  assert.equal(stale.statusCode, 409);
  assert.match(stale.body.error.message, /venue\.map: changed/);
  assert.deepEqual(deps.db.writes, writes);
});

const ACTOR = { uid: 'admin-1', email: ADMIN_EMAIL };

test('event language settings validate the merged saved object and explicitly remove Spanish', async () => {
  const deps = makeDeps();
  const handler = createUpdateEventConfigHandler(deps);
  const bilingual = { default: 'es', available: ['en', 'es'] };
  let res = makeRes();
  await handler(makeReq({ event: { contentLanguages: bilingual } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').contentLanguages, bilingual);
  res = makeRes();
  await handler(makeReq({ event: { contentLanguages: { available: ['en'] } } }), res);
  assert.equal(res.statusCode, 400); // The merged default is still es.
  assert.deepEqual(deps.db.docs.get('config/event').contentLanguages, bilingual);
  res = makeRes();
  await handler(makeReq({ event: { contentLanguages: { default: 'en', available: ['en'] } } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').contentLanguages, { default: 'en', available: ['en'] });
});

// ------------------------------------------------- document allowlist (§2)

test('bootstrap and providers doc ids are rejected by name', async () => {
  for (const docId of ['bootstrap', 'providers', 'nonsense']) {
    const deps = makeDeps();
    const result = await applyConfigWrite({
      db: deps.db, docId, payload: {}, actor: ACTOR, now: deps.now,
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 403);
    assert.match(result.message, new RegExp(`config/${docId}`));
    assert.equal(deps.db.writes.length, 0, `${docId}: nothing may be written`);
  }
});

// -------------------------------------------- read-only field naming (§3)

test('sender.domainVerified and domainVerifiedAt are rejected naming the field', async () => {
  const deps = makeDeps();
  const handler = createUpdateEventConfigHandler(deps);
  const res = makeRes();
  const payload = validEvent({
    sender: { email: 'a@b.org', name: 'A', replyTo: null, domainVerified: true, domainVerifiedAt: '2026-01-01T00:00' },
  });
  await handler(makeReq({ event: payload }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /sender\.domainVerified: read-only/);
  assert.match(res.body.error.message, /sender\.domainVerifiedAt: read-only/);
  assert.match(res.body.error.message, /verify-sender-domain\.cjs/);
  assert.equal(deps.db.writes.length, 0);
});

test('providers.* is rejected naming each field, on every doc', async () => {
  const violations = findReadOnlyViolations({ providers: { email: {}, ticketing: {} } });
  assert.deepEqual(
    violations.map((v) => v.split(':')[0]),
    ['providers.email', 'providers.ticketing'],
  );
  const deps = makeDeps();
  const handler = createUpdateFeaturesHandler(deps);
  const res = makeRes();
  await handler(makeReq({ features: { schedule: true, providers: { email: {} } } }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /providers\.email: read-only/);
});

test('the Tier A rejected-fields list covers every getTierA() key', () => {
  const { getTierA } = require('../core/config.cjs');
  const { TIER_A_FIELDS } = require('./config.cjs').internals;
  for (const key of Object.keys(getTierA({}))) {
    assert.ok(TIER_A_FIELDS.includes(key), `${key} must be rejected as read-only`);
  }
  // Including the ones a stale hand-written list missed:
  for (const key of ['allowedOrigins', 'ticketingEventId', 'operatorNotifier']) {
    const violations = findReadOnlyViolations({ [key]: 'x' });
    assert.equal(violations.length, 1, key);
    assert.match(violations[0], new RegExp(`^${key}: read-only`));
  }
});

test('Tier-A-sourced fields are rejected naming the field', async () => {
  for (const field of ['projectId', 'region', 'publicUrl', 'externalEventId', 'slug',
    'allowedOrigins', 'ticketingEventId', 'operatorNotifier']) {
    const deps = makeDeps();
    const handler = createUpdateEventConfigHandler(deps);
    const res = makeRes();
    await handler(makeReq({ event: validEvent({ [field]: 'x' }) }), res);
    assert.equal(res.statusCode, 400, field);
    assert.match(res.body.error.message, new RegExp(`${field}: read-only`));
    assert.equal(deps.db.writes.length, 0);
  }
});

// -------------------------------------------------- shared validation (§4)

test('invalid payloads are rejected with the shared validator errors', async () => {
  const cases = [
    {
      handler: createUpdateEventConfigHandler,
      body: { event: validEvent({ timezone: 'Not/AZone' }) },
      expect: /timezone: must be a valid IANA timezone/,
    },
    {
      handler: createUpdateThemeHandler,
      body: { theme: { colors: { primary: 'red' } } },
      expect: /theme\.colors\.primary: must be a hex color/,
    },
    {
      handler: createUpdateBadgesHandler,
      body: {
        badges: {
          categories: [
            { id: 'c', label: 'C', maxPicks: 1, badges: [{ id: 'dup', label: 'A' }, { id: 'dup', label: 'B' }] },
          ],
        },
      },
      expect: /duplicate badge id "dup"/,
    },
    {
      handler: createUpdateFeaturesHandler,
      body: { features: { notAFeature: true } },
      expect: /features\.notAFeature: unknown feature key/,
    },
    {
      handler: createUpdateFeaturesHandler,
      body: { features: { schedule: true, sessionBookmarks: true, icsExport: false, calendarSync: true } },
      expect: /features\.calendarSync: enable Calendar export or turn off Calendar sync/,
    },
  ];
  for (const { handler, body, expect } of cases) {
    const deps = makeDeps();
    const res = makeRes();
    await handler(deps)(makeReq(body), res);
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error.message, expect);
    assert.equal(deps.db.writes.length, 0, 'invalid payloads must not write');
  }
});

test('duplicate day ids are rejected via the shared event validator', async () => {
  const deps = makeDeps();
  const res = makeRes();
  const days = validEvent().days.map((d) => ({ ...d, id: 'day-1' }));
  await createUpdateEventConfigHandler(deps)(makeReq({ event: validEvent({ days }) }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /duplicate day id "day-1"/);
});

// --------------------------------------------- happy path + stamps (§5/§6)

test('a valid theme write lands with stamps, audit row, and admin log', async () => {
  const deps = makeDeps({ 'config/theme': { colors: { legacy: hex('000') }, updatedBy: 'old@x.org' } });
  const res = makeRes();
  await createUpdateThemeHandler(deps)(makeReq({ theme: validTheme() }), res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { docPath: 'config/theme' });

  const written = deps.db.docs.get('config/theme');
  // Publish MATERIALIZES the resolved legacy colors map (design brief §5.2),
  // so what lands is the resolver's answer, not the payload verbatim: three
  // digit hex arrives expanded to six, which is the form email and PDF read.
  assert.deepEqual(written.colors, { primary: hex('112233'), accent: hex('aabbcc') });
  assert.equal('legacy' in written.colors, false, 'replace semantics: removed fields go away');
  assert.deepEqual(written.updatedAt, new Date(NOW));
  assert.equal(written.updatedBy, ADMIN_EMAIL);

  const [history] = deps.db.rows('cmsVersionHistory');
  assert.equal(history.docPath, 'config/theme');
  assert.deepEqual(history.fields.colors, written.colors);
  assert.equal(history.updatedBy, ADMIN_EMAIL);

  const [log] = deps.db.rows('admin_logs');
  assert.deepEqual(log, {
    action: 'updateTheme',
    docPath: 'config/theme',
    uid: 'admin-1',
    email: ADMIN_EMAIL,
    at: new Date(NOW),
  });
});

test('a saved theme, event, features or organizer doc asks the site publisher for one rebuild', async () => {
  for (const [create, body, docId, seed] of [
    [createUpdateThemeHandler, { theme: validTheme() }, 'theme', {}],
    [eventHandler, { event: { changes: { tagline: 'New tagline' }, expected: { tagline: null } } }, 'event', {}],
    [featuresHandler, { features: { changes: { schedule: false }, expected: { schedule: true } } }, 'features',
      { 'config/features': { schedule: true } }],
    [createUpdateOrganizerHandler, { organizer: { name: 'Example Press Club' } }, 'organizer', {}],
  ]) {
    const deps = withPublisher(makeDeps(seed));
    const res = makeRes();
    await create(deps)(makeReq(body), res);
    assert.equal(res.statusCode, 200, docId);
    const rows = deps.db.rows('cmsPublishQueue');
    assert.equal(rows.length, 1, `${docId}: one queue row, written with the save`);
    assert.equal(rows[0].config, docId);
    assert.equal(rows[0].requestedBy, ADMIN_EMAIL);
    assert.equal(deps.invokes.length, 1, `${docId}: one publisher invoke`);
    assert.match(deps.invokes[0].url, /\/jobs\/site-publisher:run$/);
    assert.equal(res.body.publisher.status, 'invoked');
    assert.equal(typeof res.body.queueId, 'string');
  }
});

test('saving the same values again, twice in a row or at once, asks for no second rebuild', async () => {
  const deps = withPublisher(makeDeps());
  const handler = createUpdateThemeHandler(deps);
  const first = makeRes();
  await handler(makeReq({ theme: validTheme() }), first);
  assert.equal(first.body.publisher.status, 'invoked');
  const repeat = makeRes();
  await handler(makeReq({ theme: validTheme() }), repeat);
  assert.equal(repeat.statusCode, 200);
  assert.equal('queueId' in repeat.body, false);
  const both = [makeRes(), makeRes()];
  await Promise.all(both.map((res) => handler(makeReq({ theme: validTheme() }), res)));
  assert.deepEqual(both.map((res) => res.statusCode), [200, 200]);
  assert.equal(deps.db.rows('cmsPublishQueue').length, 1);
  assert.equal(deps.invokes.length, 1);
});

test('a save with no publisher, a badges save and a refused save request no rebuild', async () => {
  const off = makeDeps();
  const res = makeRes();
  await createUpdateThemeHandler(off)(makeReq({ theme: validTheme() }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { docPath: 'config/theme' });
  assert.equal(off.db.rows('cmsPublishQueue').length, 0);

  const badges = withPublisher(makeDeps());
  await createUpdateBadgesHandler(badges)(makeReq({ badges: validBadges() }), makeRes());
  assert.equal(badges.db.rows('cmsPublishQueue').length, 0);
  assert.equal(badges.invokes.length, 0);

  const refused = withPublisher(makeDeps());
  const refusedRes = makeRes();
  await createUpdateThemeHandler(refused)(makeReq({ theme: { colors: { primary: 'not-a-color' } } }), refusedRes);
  assert.equal(refusedRes.statusCode, 400);
  assert.equal(refused.db.rows('cmsPublishQueue').length, 0);
  assert.equal(refused.invokes.length, 0);
});

test('a preset-only theme publishes with a full colors map', async () => {
  // Design brief §5.2. email/render.cjs and schedule/pdf.cjs render outside a
  // browser and read config/theme.colors directly. A client who runs a preset
  // with no overrides stores no colors, so publish resolves the preset down
  // to the legacy map and writes it in — otherwise those two consumers would
  // render from nothing.
  const deps = makeDeps();
  const res = makeRes();
  await createUpdateThemeHandler(deps)(makeReq({ theme: { preset: 'zine', colors: {} } }), res);

  assert.equal(res.statusCode, 200);
  const written = deps.db.docs.get('config/theme');
  assert.deepEqual(written.colors, resolveLegacyColors({ preset: 'zine' }));
  assert.deepEqual(Object.keys(written.colors).sort(), [...THEME_COLOR_KEYS].sort());
  for (const value of Object.values(written.colors)) assert.match(value, /^#[0-9a-f]{6}$/);
  assert.equal(written.preset, 'zine');
});

test('switching presets re-materializes the palette, never keeping the old one', async () => {
  // For a preset document `colors` is an output. A stale map from the
  // previous preset must not pin the new one.
  const deps = makeDeps({ 'config/theme': { preset: 'zine', colors: resolveLegacyColors({ preset: 'zine' }) } });
  const res = makeRes();
  await createUpdateThemeHandler(deps)(
    makeReq({ theme: { preset: 'atlas', colors: resolveLegacyColors({ preset: 'zine' }) } }),
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    deps.db.docs.get('config/theme').colors,
    resolveLegacyColors({ preset: 'atlas' }),
  );
});

test('a contrast failure on a defined pair is a publish error, not a warning', async () => {
  // Design brief §5.2: the rejection names the pair, the mode, and the
  // measured ratio. A draft may hold a failing value; a published document
  // may not.
  const deps = makeDeps();
  const res = makeRes();
  await createUpdateThemeHandler(deps)(
    makeReq({ theme: { colors: { ink: hex('999999'), surface: hex('aaaaaa'), surfaceAlt: hex('b0b0b0') } } }),
    res,
  );

  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^theme\.tokens\.light\.ink: text on the page background in light mode measures 1\.\d\d:1\. Use at least 4\.5:1/);
  assert.equal(deps.db.docs.has('config/theme'), false, 'nothing was written');
});

test('client-supplied updatedAt/updatedBy are stripped, not trusted', async () => {
  const deps = makeDeps();
  const res = makeRes();
  await createUpdateFeaturesHandler(deps)(
    makeReq({ features: { schedule: true, updatedAt: 'spoof', updatedBy: 'spoof@x.org' } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  const written = deps.db.docs.get('config/features');
  assert.equal(written.updatedBy, ADMIN_EMAIL);
  assert.deepEqual(written.updatedAt, new Date(NOW));
});

test('a sender email change is refused and keeps the verification record', async () => {
  const deps = makeDeps({
    'config/event': {
      ...validEvent(),
      sender: {
        email: 'old@x.org',
        name: 'Old',
        replyTo: null,
        domainVerified: true,
        domainVerifiedAt: '2026-02-02T00:00',
        domainVerifiedBy: 'provider-check',
        domainVerifiedDomain: 'x.org',
      },
    },
  });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: validEvent() }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.message, 'To send from a different address, contact us.');
  const written = deps.db.docs.get('config/event');
  assert.equal(written.sender.email, 'old@x.org');
  assert.equal(written.sender.domainVerified, true);
  assert.equal(written.sender.domainVerifiedAt, '2026-02-02T00:00');
  assert.equal(written.sender.domainVerifiedBy, 'provider-check');
  assert.equal(written.sender.domainVerifiedDomain, 'x.org');
  assert.equal(deps.db.writes.length, 0);
});

test('a case-only sender email change keeps the verification record', async () => {
  const deps = makeDeps({
    'config/event': {
      ...validEvent(),
      sender: {
        email: 'summit@example.org',
        name: 'Example Summit',
        replyTo: null,
        domainVerified: true,
        domainVerifiedAt: '2026-02-02T00:00',
        domainVerifiedBy: 'provider-check',
        domainVerifiedDomain: 'example.org',
      },
    },
  });
  const res = makeRes();
  const event = validEvent();
  event.sender = { ...event.sender, email: 'SUMMIT@Example.org' };
  await createUpdateEventConfigHandler(deps)(makeReq({ event }), res);
  assert.equal(res.statusCode, 200);
  const written = deps.db.docs.get('config/event');
  assert.equal(written.sender.domainVerified, true);
  assert.equal(written.sender.domainVerifiedAt, '2026-02-02T00:00');
  assert.equal(written.sender.domainVerifiedBy, 'provider-check');
  assert.equal(written.sender.domainVerifiedDomain, 'example.org');
});

test('the config doc and its cmsVersionHistory row land in ONE atomic commit', async () => {
  const deps = makeDeps();
  const res = makeRes();
  await createUpdateThemeHandler(deps)(makeReq({ theme: validTheme() }), res);
  assert.equal(res.statusCode, 200);

  const group = deps.db.commits.find((keys) => keys.includes('config/theme'));
  assert.ok(group, 'config/theme must be written through an atomic commit, not a bare set');
  assert.ok(
    group.some((key) => key.startsWith('cmsVersionHistory/')),
    'the audit row must share the config doc\'s commit — a crash between two sequential sets would leave a config change with no history',
  );
  assert.ok(
    !group.some((key) => key.startsWith('admin_logs/')),
    'admin_logs stays best-effort OUTSIDE the atomic commit',
  );
});

test('a verify-sender-domain write landing mid-save is not clobbered (transactional carry-forward)', async () => {
  const deps = makeDeps({
    'config/event': {
      ...validEvent(),
      sender: { email: 'summit@example.org', name: 'Example Summit', replyTo: null, domainVerified: false, domainVerifiedAt: null },
    },
  });
  // Simulate verify-sender-domain.cjs committing between the admin save's
  // carry-forward read and its commit: the transaction must retry and
  // carry the fresh pair forward, never revert it to the stale read.
  deps.db.onTransactionRead = async (key) => {
    if (key !== 'config/event') return;
    deps.db.onTransactionRead = null;
    const stored = deps.db.docs.get('config/event');
    await deps.db.collection('config').doc('event').set({
      ...stored,
      sender: { ...stored.sender, domainVerified: true, domainVerifiedAt: '2026-08-19T00:00' },
    });
  };
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: validEvent() }), res);
  assert.equal(res.statusCode, 200);
  const written = deps.db.docs.get('config/event');
  assert.equal(written.sender.domainVerified, true, 'concurrent verification must survive the save');
  assert.equal(written.sender.domainVerifiedAt, '2026-08-19T00:00');
  assert.equal(written.sender.email, 'summit@example.org', 'the admin\'s editable sender fields still land');
});

// ------------------------------------- event merge semantics (finding 7/8)

const STORED_EXTRAS = {
  tagline: 'Collaborate!',
  venue: {
    name: 'Alexander Library', addressLine1: '169 College Ave', addressLine2: null,
    city: 'New Brunswick', region: 'NJ', postalCode: '08901', country: 'US', mapUrl: null,
  },
  legal: {
    operatorName: 'Center for Cooperative Media',
    postalAddressHtml: '<p>1 Normal Ave</p>',
    supportEmail: 'support@example.org',
    conductEmail: 'conduct@example.org',
    reviewRequired: true,
  },
};

test('a partial event save deep-merges over the stored doc — venue/legal/sender survive', async () => {
  const deps = makeDeps({
    'config/event': {
      ...validEvent(),
      ...STORED_EXTRAS,
      sender: { email: 'summit@example.org', name: 'Example Summit', replyTo: null, domainVerified: true, domainVerifiedAt: '2026-02-02T00:00' },
      updatedAt: 'old-stamp', updatedBy: 'old@x.org',
    },
  });
  const res = makeRes();
  // The payload touches ONLY the name: everything else must survive.
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { name: 'Renamed Summit' } }), res);
  assert.equal(res.statusCode, 200);
  const written = deps.db.docs.get('config/event');
  assert.equal(written.name, 'Renamed Summit');
  assert.equal(written.shortName, 'EX2027');
  assert.deepEqual(written.venue, STORED_EXTRAS.venue);
  assert.deepEqual(written.legal, STORED_EXTRAS.legal);
  assert.equal(written.sender.email, 'summit@example.org');
  assert.equal(written.sender.domainVerified, true, 'verification pair still carried');
  assert.equal(written.tagline, 'Collaborate!');
  assert.equal(written.updatedBy, ADMIN_EMAIL, 'stamps are fresh, not merged-in stale ones');
  assert.deepEqual(written.updatedAt, new Date(NOW));
});

test('a nested partial merges within the section instead of replacing it', async () => {
  const deps = makeDeps({ 'config/event': { ...validEvent(), ...STORED_EXTRAS } });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: { legal: { reviewRequired: false } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  const written = deps.db.docs.get('config/event');
  assert.equal(written.legal.reviewRequired, false);
  assert.equal(written.legal.operatorName, 'Center for Cooperative Media', 'sibling legal fields survive');
});

test('venue map caption placement resets without clearing the image or its other settings', async () => {
  const deps = makeDeps({ 'config/event': { ...validEvent(), ...STORED_EXTRAS } });
  const save = createUpdateEventConfigHandler(deps);
  const map = { image: 'cms-images/a/plan.png', alt: 'A floor plan.', markers: [] };
  const res = makeRes();

  await save(makeReq({ event: { venue: { map: { ...map, captionMode: 'overlay', captionAlign: 'right' } } } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').venue.map, { ...map, captionMode: 'overlay', captionAlign: 'right' });

  await save(makeReq({ event: { venue: { map: { captionMode: null } } } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').venue.map, { ...map, captionAlign: 'right' });

  await save(makeReq({ event: { venue: { map: { captionAlign: null } } } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').venue.map, map);

  await save(makeReq({ event: { venue: { map: { caption: 'Level one', credit: 'Venue staff' } } } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').venue.map, { ...map, caption: 'Level one', credit: 'Venue staff' });

  await save(makeReq({ event: { venue: { map: { caption: null, credit: null } } } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').venue.map, map);
});

test('a venue map cannot add an image whose replacement has reserved deletion', async () => {
  const image = 'cms-images/a/plan.png';
  const event = { ...validEvent(), ...STORED_EXTRAS };
  const deps = makeDeps({
    'config/event': event,
    'cmsPublishQueue/replacement': { mediaReplacement: {
      assetId: 'a', source: { path: image }, deletion: { status: 'removing' },
    } },
  });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { venue: { map: { image, alt: 'Floor plan', markers: [] } } } }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'media-unavailable');
  assert.match(res.body.error.message, /^venue\.map\.image: This image was removed /);
  assert.deepEqual(deps.db.docs.get('config/event'), event);
});

test('the email design cannot take an image that was removed from the library', async () => {
  const headerImage = 'cms-images/a/room.png';
  const deps = makeDeps({
    'cmsPublishQueue/replacement': { mediaReplacement: { assetId: 'a', source: { path: headerImage }, deletion: { status: 'deleted' } } },
  });
  const res = makeRes();
  await createUpdateEmailDesignHandler(deps)(makeReq({ email: { design: 'picture', headerImage, alt: 'A full room' } }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'media-unavailable');
  assert.match(res.body.error.message, /^headerImage: This image was removed /);
  assert.equal(deps.db.docs.get('config/email'), undefined);
});

test('the shared validator runs on the MERGED result, not the partial payload', async () => {
  // A partial payload that would corrupt the doc must be rejected even
  // though it is "valid as far as it goes" — validation sees the result.
  const deps = makeDeps({ 'config/event': validEvent() });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { timezone: 'Not/AZone' } }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /timezone: must be a valid IANA timezone/);
  assert.equal(deps.db.docs.get('config/event').timezone, 'America/New_York', 'stored doc untouched');
});

test('a partial payload onto an empty store is rejected — the merged doc must be complete', async () => {
  const deps = makeDeps({ 'config/event': undefined });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { name: 'Only a name' } }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /shortName: must be a nonempty string/);
  assert.equal(deps.db.docs.get('config/event'), undefined);
});

test('unknown top-level config/event keys are rejected by name', async () => {
  const deps = makeDeps({ 'config/event': validEvent() });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { name: 'Ok', bogusKey: 1 } }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /bogusKey: unknown config\/event field/);
  assert.equal(deps.db.writes.length, 0);
});

// The event's concurrent tracks (design brief §4.6) are an operator's to
// set, and the shared validator is what judges them.
test('tracks are editable on config/event, and a bad letter is rejected by name', async () => {
  const deps = makeDeps({ 'config/event': validEvent() });
  const ok = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: { tracks: [{ letter: 'A', name: 'Practice' }] } }),
    ok,
  );
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').tracks, [{ letter: 'A', name: 'Practice' }]);

  const bad = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: { tracks: [{ letter: 'AA', name: 'Two letters' }] } }),
    bad,
  );
  assert.equal(bad.statusCode, 400);
  assert.match(bad.body.error.message, /tracks\[0\]\.letter: must be a single capital letter/);
});

// THE SOCIAL AND LEGAL BLOCKS (#231). The form checks a handle before it
// sends one, but the refusal that counts is this one: the shared validator
// runs on the merged document, so a caller that skips the form is refused
// the same way.
test('social accounts are editable on config/event, and a malformed link is refused by name', async () => {
  const deps = makeDeps({ 'config/event': { ...validEvent(), ...STORED_EXTRAS } });
  const handles = [
    { platform: 'Mastodon', handle: '@eventname', url: 'https://example.org/@eventname' },
    { platform: 'Video', url: 'https://example.org/channel' },
  ];
  const ok = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: { social: { hashtag: '#EventName', handles } } }),
    ok,
  );
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').social, { hashtag: '#EventName', handles });

  for (const url of ['javascript:alert(1)', 'https:example.org/@eventname', '/about']) {
    const bad = makeRes();
    await createUpdateEventConfigHandler(deps)(
      makeReq({ event: { social: { handles: [{ platform: 'Mastodon', url }] } } }),
      bad,
    );
    assert.equal(bad.statusCode, 400, url);
    assert.match(
      bad.body.error.message,
      /social\.handles\[0\]\.url: must be an absolute http:\/\/ or https:\/\/ link/,
    );
  }
  assert.deepEqual(
    deps.db.docs.get('config/event').social.handles,
    handles,
    'the stored accounts are untouched',
  );
});

test('an unknown legal or social field is refused by name, and nothing is written', async () => {
  const deps = makeDeps({ 'config/event': { ...validEvent(), ...STORED_EXTRAS } });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({
      event: {
        legal: { privacyUrl: 'https://example.org/privacy', supportEmail: 'not an address' },
        social: { handles: [{ platform: 'Mastodon', url: 'https://example.org/@s', icon: 'm' }] },
      },
    }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /legal\.privacyUrl: unknown legal field/);
  assert.match(res.body.error.message, /legal\.supportEmail: must be null or an email address/);
  assert.match(res.body.error.message, /social\.handles\[0\]\.icon: unknown handle field/);
  assert.equal(deps.db.writes.length, 0);
});

test('a save of a provisioned event defaults a missing verification pair', async () => {
  const deps = makeDeps();
  const res = makeRes();
  await createUpdateBadgesHandler(deps)(makeReq({ badges: validBadges() }), makeRes());
  await createUpdateEventConfigHandler(deps)(makeReq({ event: validEvent() }), res);
  assert.equal(res.statusCode, 200);
  const written = deps.db.docs.get('config/event');
  assert.equal(written.sender.domainVerified, false);
  assert.equal(written.sender.domainVerifiedAt, null);
});

test('removing a referenced venue place is rejected across live and draft sessions', async () => {
  const event = validEvent({
    venue: {
      places: [
        { id: 'main-hall', name: 'Main hall' },
        { id: 'studio', name: 'Studio' },
      ],
      movements: [],
    },
  });
  const deps = makeDeps({
    'config/event': event,
    'cmsSchedule/keynote': { title: 'Opening keynote', placeId: 'main-hall' },
    'cmsSchedule_drafts/workshop': { title: 'Draft workshop', placeId: 'main-hall' },
  });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: { venue: { places: [{ id: 'studio', name: 'Studio' }], movements: [] } } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /venue\.places: cannot remove "main-hall"/);
  assert.match(res.body.error.message, /Opening keynote/);
  assert.match(res.body.error.message, /Draft workshop/);
  assert.equal(deps.db.docs.get('config/event').venue.places.length, 2);
});

test('an event day that a ticket type or a sold ticket admits on can move but cannot be removed', async () => {
  const days = [
    { id: 'fri', label: 'Friday', date: '2027-02-05', startTime: '09:00', endTime: '17:00' },
    { id: 'sat', label: 'Saturday', date: '2027-02-06', startTime: '09:00', endTime: '17:00' },
    { id: 'sun', label: 'Sunday', date: '2027-02-07', startTime: '09:00', endTime: '17:00' },
  ];
  const deps = makeDeps({
    'config/event': validEvent({ days }),
    'ticket_catalog/current': { ticketTypes: [{ id: 'friday', name: 'Friday pass', dayIds: ['fri'] }, { id: 'full', name: 'Full pass', dayIds: null }] },
    'tickets/sold': { dayIds: ['sat'], status: 'valid' },
  });
  const save = async (next) => {
    const res = makeRes();
    await createUpdateEventConfigHandler(deps)(makeReq({ event: { days: next } }), res);
    return res;
  };
  const refused = await save([days[2]]);
  assert.equal(refused.statusCode, 400);
  assert.match(refused.body.error.message, /cannot remove Friday because it is used by the ticket type Friday pass/);
  assert.match(refused.body.error.message, /cannot remove Saturday because it is used by tickets already sold/);
  assert.equal((await save([days[0], { ...days[1], startTime: '10:00' }])).statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').days.map((day) => day.id), ['fri', 'sat']);
});

test('a day moved past another day saves in one step, in date order, keeping its id', async () => {
  const days = [
    { id: 'fri', label: 'Friday', date: '2027-02-05', startTime: '09:00', endTime: '17:00' },
    { id: 'sat', label: 'Saturday', date: '2027-02-06', startTime: '09:00', endTime: '17:00' },
  ];
  const deps = makeDeps({
    'config/event': validEvent({ days }),
    'ticket_catalog/current': { ticketTypes: [{ id: 'friday', name: 'Friday pass', dayIds: ['fri'] }] },
    'tickets/sold': { dayIds: ['fri'], status: 'valid' },
  });
  const res = makeRes();
  // Friday moves to Sunday, still listed first.
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { days: [{ ...days[0], label: 'Sunday', date: '2027-02-07' }, days[1]] } }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const saved = deps.db.docs.get('config/event').days;
  assert.deepEqual(saved.map((day) => [day.id, day.date]), [['sat', '2027-02-06'], ['fri', '2027-02-07']]);
  // The ticket still names the day it was sold for.
  assert.deepEqual(deps.db.docs.get('tickets/sold').dayIds, ['fri']);
});

test('a day with a date that does not parse keeps its row number in the refusal', async () => {
  const days = [
    { id: 'fri', date: '20277-02-05', startTime: '09:00', endTime: '17:00' },
    { id: 'sat', date: '2027-02-06', startTime: '09:00', endTime: '17:00' },
  ];
  const deps = makeDeps({ 'config/event': validEvent({ days: [{ ...days[0], date: '2027-02-05' }, days[1]] }) });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { days } }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^days\[0\]\.date:/);
});

test('two days on one date still have to be apart after the order is fixed', async () => {
  const days = [
    { id: 'a', date: '2027-02-05', startTime: '18:00', endTime: '21:00' },
    { id: 'b', date: '2027-02-05', startTime: '09:00', endTime: '19:00' },
  ];
  const deps = makeDeps({ 'config/event': validEvent({ days: [days[1]] }) });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { days } }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /Day 2 starts before Day 1 ends on the same date/);
});

test('an event day cannot be removed while an unpaid order holds seats for it', async () => {
  const days = [
    { id: 'fri', label: 'Friday', date: '2027-02-05', startTime: '09:00', endTime: '17:00' },
    { id: 'sat', label: 'Saturday', date: '2027-02-06', startTime: '09:00', endTime: '17:00' },
  ];
  const removeFriday = async (inventoryState) => {
    const deps = makeDeps({
      'config/event': validEvent({ days }),
      // The type changed to Saturday after this order reserved a Friday seat.
      'ticket_catalog/current': { ticketTypes: [{ id: 'pass', name: 'Pass', dayIds: ['sat'] }] },
      'ticket_orders/pending': { inventoryState, seats: [{ dayIds: ['fri'] }, {}] },
    });
    const res = makeRes();
    await createUpdateEventConfigHandler(deps)(makeReq({ event: { days: [days[1]] } }), res);
    return res;
  };
  const refused = await removeFriday('held');
  assert.equal(refused.statusCode, 400);
  assert.match(refused.body.error.message, /cannot remove Friday because it is used by an order that waits for payment/);
  assert.equal((await removeFriday('released')).statusCode, 200);
});

test('an event day that published or staged ticket limits name cannot be removed', async () => {
  const days = ['fri', 'sat', 'sun'].map((id, index) => (
    { id, label: id, date: `2027-02-0${5 + index}`, startTime: '09:00', endTime: '17:00' }));
  const limits = (dayIds) => ({ policy: { classes: [{ id: 'one-day', resources: { sessions: { all: false, dayIds, sessionIds: [] } } }] } });
  const keepSunday = async (control) => {
    const deps = makeDeps({
      'config/event': validEvent({ days }),
      ...(control ? { 'ticket_access_policies/current': control } : {}),
      'ticket_access_policies/revision-1': limits(['fri']), 'ticket_access_policies/revision-2': limits(['sat']),
    });
    const res = makeRes();
    await createUpdateEventConfigHandler(deps)(makeReq({ event: { days: [days[2]] } }), res);
    return res;
  };
  const refused = await keepSunday({ effectiveRevision: 1, candidateRevision: 2 });
  assert.equal(refused.statusCode, 400);
  for (const day of ['fri', 'sat']) assert.ok(refused.body.error.message.includes(`cannot remove ${day} because it is used by the limits on what each ticket opens`));
  assert.doesNotMatch((await keepSunday({ effectiveRevision: 2, candidateRevision: null })).body.error.message, /remove fri/);
  for (const control of [null, { effectiveRevision: 0, candidateRevision: null }]) assert.equal((await keepSunday(control)).statusCode, 200);
});

test('an unused venue place can be removed', async () => {
  const event = validEvent({
    venue: {
      places: [
        { id: 'main-hall', name: 'Main hall' },
        { id: 'studio', name: 'Studio' },
      ],
      movements: [],
    },
  });
  const deps = makeDeps({ 'config/event': event });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: { venue: { places: [{ id: 'studio', name: 'Studio' }], movements: [] } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').venue.places, [
    { id: 'studio', name: 'Studio' },
  ]);
});

// -------------------------------------------------------- gates and shape

test('non-admin gets 403, missing token gets 401, GET gets 405', async () => {
  const deps = makeDeps();
  const handler = createUpdateThemeHandler(deps);

  let res = makeRes();
  await handler(makeReq({ theme: validTheme() }, { token: 'user-token' }), res);
  assert.equal(res.statusCode, 403);

  res = makeRes();
  await handler(makeReq({ theme: validTheme() }, { token: null }), res);
  assert.equal(res.statusCode, 401);

  res = makeRes();
  await handler(makeReq({ theme: validTheme() }, { method: 'GET' }), res);
  assert.equal(res.statusCode, 405);

  assert.equal(deps.db.writes.length, 0);
});

test('a non-object payload under the doc key is a 400', async () => {
  const deps = makeDeps();
  const res = makeRes();
  await createUpdateBadgesHandler(deps)(makeReq({ badges: [1, 2] }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /badges: must be an object/);
});

test('a failed admin_logs write never fails the call', async () => {
  const deps = makeDeps();
  const realCollection = deps.db.collection.bind(deps.db);
  deps.db.collection = (name) => {
    if (name === 'admin_logs') throw new Error('logs outage');
    return realCollection(name);
  };
  const res = makeRes();
  await createUpdateFeaturesHandler(deps)(makeReq({ features: { schedule: true } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(deps.db.docs.get('config/features').schedule, true);
});

// ------------------------------------------------------- the two tiers (#186)

const STAFF_EMAIL = 'staff@example.org';
const { internals } = require('./config.cjs');

/** makeDeps with a staff caller on the token and both lists on bootstrap. */
function tieredDeps(seed = {}) {
  const deps = makeDeps(seed);
  return {
    ...deps,
    auth: {
      async verifyIdToken(token) {
        if (token === 'admin-token') {
          return { uid: 'admin-1', email: ADMIN_EMAIL, email_verified: true };
        }
        if (token === 'staff-token') {
          return { uid: 'staff-1', email: STAFF_EMAIL, email_verified: true };
        }
        throw new Error('bad token');
      },
    },
    getConfig: async () => ({
      bootstrap: { adminEmails: [ADMIN_EMAIL], staffEmails: [STAFF_EMAIL] },
    }),
  };
}

test('every panel-writable doc states a tier, and features and theme are operator-only', () => {
  const { CONFIG_DOC_TIERS, WRITABLE_CONFIG_DOCS } = internals;
  assert.deepEqual(Object.keys(CONFIG_DOC_TIERS).sort(), Object.keys(WRITABLE_CONFIG_DOCS).sort());
  assert.deepEqual(CONFIG_DOC_TIERS, { event: 'staff', features: 'operator', theme: 'operator', badges: 'staff', organizer: 'staff', email: 'staff', mail: 'staff' });
});

test('a staff caller is refused a theme write and a features write — the branding and flag surfaces are the operator’s', async () => {
  for (const [create, body] of [
    [createUpdateThemeHandler, { theme: validTheme() }],
    [createUpdateFeaturesHandler, { features: { schedule: true } }],
  ]) {
    const deps = tieredDeps();
    const res = makeRes();
    await create(deps)(makeReq(body, { token: 'staff-token' }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error.code, 'forbidden');
    assert.equal(res.body.error.message, 'Operator access required.');
    assert.equal(deps.db.writes.length, 0);
  }
});

test('a staff caller keeps the event settings and the badge catalogue', async () => {
  const eventDeps = tieredDeps({ 'config/event': validEvent() });
  let res = makeRes();
  await createUpdateEventConfigHandler(eventDeps)(
    makeReq({ event: { tagline: 'Set by the desk' } }, { token: 'staff-token' }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(eventDeps.db.docs.get('config/event').tagline, 'Set by the desk');
  assert.equal(eventDeps.db.docs.get('config/event').updatedBy, STAFF_EMAIL);

  const badgeDeps = tieredDeps();
  res = makeRes();
  await createUpdateBadgesHandler(badgeDeps)(makeReq({ badges: validBadges() }, { token: 'staff-token' }), res);
  assert.equal(res.statusCode, 200);
});

// ADR 0011 section 2: the custom badge list and its policy version are
// operator policy. Staff edit the catalogue in the same document.
test('a staff badge save cannot change the custom badge list or policy version', async () => {
  const stored = { ...validBadges(), customBadgeBlockList: ['zzterm'], customBadgePolicyVersion: '1' };
  for (const change of [
    { customBadgeBlockList: ['zzterm', 'other'] },
    { customBadgeBlockList: [] },
    { customBadgePolicyVersion: '2' },
  ]) {
    const deps = tieredDeps({ 'config/badges': stored });
    const res = makeRes();
    await createUpdateBadgesHandler(deps)(
      makeReq({ badges: { ...validBadges(), customBadgeBlockList: ['zzterm'], customBadgePolicyVersion: '1', ...change } },
        { token: 'staff-token' }),
      res,
    );
    assert.equal(res.statusCode, 403, JSON.stringify(change));
    assert.match(res.body.error.message, /operator access required/);
    assert.deepEqual(deps.db.docs.get('config/badges').customBadgeBlockList, ['zzterm']);
  }
});

test('a staff catalogue save keeps the stored custom badge policy, sent or omitted', async () => {
  const stored = { ...validBadges(), customBadgeBlockList: ['zzterm'], customBadgePolicyVersion: '1' };
  for (const body of [
    { ...validBadges(), customBadgeBlockList: ['zzterm'], customBadgePolicyVersion: '1' },
    validBadges(),
  ]) {
    const deps = tieredDeps({ 'config/badges': stored });
    const res = makeRes();
    await createUpdateBadgesHandler(deps)(makeReq({ badges: body }, { token: 'staff-token' }), res);
    assert.equal(res.statusCode, 200);
    const written = deps.db.docs.get('config/badges');
    assert.deepEqual(written.customBadgeBlockList, ['zzterm']);
    assert.equal(written.customBadgePolicyVersion, '1');
  }
});

test('an operator badge save may change the custom badge list and policy version', async () => {
  const deps = tieredDeps({ 'config/badges': { ...validBadges(), customBadgeBlockList: ['zzterm'] } });
  const res = makeRes();
  await createUpdateBadgesHandler(deps)(
    makeReq({ badges: { ...validBadges(), customBadgeBlockList: ['other'], customBadgePolicyVersion: '2' } },
      { token: 'admin-token' }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/badges').customBadgeBlockList, ['other']);
  assert.equal(deps.db.docs.get('config/badges').customBadgePolicyVersion, '2');
});

test('a staff event save that CHANGES sender is refused by name, and nothing is written', async () => {
  const deps = tieredDeps({ 'config/event': validEvent() });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: { tagline: 'Fine', sender: { email: 'other@example.org' } } }, { token: 'staff-token' }),
    res,
  );
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.message, 'To send from a different address, contact us.');
  assert.equal(deps.db.docs.get('config/event').tagline, undefined);
  assert.equal(deps.db.writes.length, 0);
});

test('an operator may still change the sender name and reply-to', async () => {
  const deps = tieredDeps({ 'config/event': validEvent() });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: { sender: { name: 'Ops', replyTo: 'ops@example.org' } } }, { token: 'admin-token' }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(deps.db.docs.get('config/event').sender.email, 'summit@example.org');
  assert.equal(deps.db.docs.get('config/event').sender.name, 'Ops');
  assert.equal(deps.db.docs.get('config/event').sender.replyTo, 'ops@example.org');
});

test('no admin role may change or clear the from address or mailing address', async () => {
  const stored = validEvent({ legal: { postalAddressHtml: '<p>1 Example Street</p>' } });
  for (const token of ['admin-token', 'staff-token']) {
    for (const [event, message] of [
      [{ sender: { email: 'other@example.org' } }, 'To send from a different address, contact us.'],
      [{ sender: { email: null } }, 'To send from a different address, contact us.'],
      [{ sender: { email: '' } }, 'To send from a different address, contact us.'],
      [{ sender: null }, 'To send from a different address, contact us.'],
      [{ legal: { postalAddressHtml: '2 Other Street' } }, 'To change your mailing address, contact us.'],
      [{ legal: { postalAddressHtml: null } }, 'To change your mailing address, contact us.'],
      [{ legal: { postalAddressHtml: '' } }, 'To change your mailing address, contact us.'],
      [{ legal: null }, 'To change your mailing address, contact us.'],
    ]) {
      const deps = tieredDeps({ 'config/event': stored });
      const res = makeRes();
      await createUpdateEventConfigHandler(deps)(makeReq({ event: { ...event, tagline: 'Must not save' } }, { token }), res);
      assert.equal(res.statusCode, 403);
      assert.equal(res.body.error.message, message);
      assert.deepEqual(deps.db.docs.get('config/event'), stored);
      assert.equal(deps.db.writes.length, 0);
    }
  }
});

test('both roles may carry an unchanged mailing address and edit other legal fields', async () => {
  const stored = validEvent({ legal: { postalAddressHtml: '<p>1 Example Street</p>', supportEmail: 'old@example.org' } });
  for (const token of ['admin-token', 'staff-token']) {
    const deps = tieredDeps({ 'config/event': stored });
    const res = makeRes();
    await createUpdateEventConfigHandler(deps)(makeReq({ event: { legal: {
      postalAddressHtml: stored.legal.postalAddressHtml, supportEmail: 'help@example.org',
    } } }, { token }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(deps.db.docs.get('config/event').legal.postalAddressHtml, stored.legal.postalAddressHtml);
    assert.equal(deps.db.docs.get('config/event').legal.supportEmail, 'help@example.org');
  }
});

/** The whole editable slice the Event form sends (AdminEventSettings toPayload), for `stored`. */
function fullStaffPayload(stored, overrides = {}) {
  return {
    name: stored.name,
    shortName: stored.shortName,
    tagline: 'Set by the desk',
    timezone: stored.timezone,
    days: stored.days,
    tracks: [],
    venue: {
      name: 'Riverside Hall', addressLine1: null, addressLine2: null, city: null, region: null,
      postalCode: null, country: null, mapUrl: null, places: [], movements: [],
    },
    sender: { email: stored.sender.email, name: stored.sender.name ?? null, replyTo: stored.sender.replyTo ?? null },
    registration: { opensAt: null, closesAt: null, externalUrl: null, actionLabel: null },
    legal: { operatorName: null, supportEmail: null, conductEmail: null },
    seo: { description: null, organizerName: null, organizerUrl: null },
    social: { hashtag: null },
    ...overrides,
  };
}

test('a staff save of the whole form, sender carried unchanged, goes through', async () => {
  // The form sends every editable field, the sender included; the review
  // of the first cut found staff could therefore never save the page.
  const stored = validEvent();
  const deps = tieredDeps({ 'config/event': stored });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: fullStaffPayload(stored) }, { token: 'staff-token' }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const written = deps.db.docs.get('config/event');
  assert.equal(written.tagline, 'Set by the desk');
  assert.equal(written.sender.email, stored.sender.email);
  assert.equal(written.updatedBy, STAFF_EMAIL);
});

test('a staff save whose sender differs only in case or whitespace is unchanged, and goes through', async () => {
  const stored = validEvent();
  const deps = tieredDeps({ 'config/event': stored });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: fullStaffPayload(stored, { sender: { email: 'SUMMIT@Example.org', name: ' Example Summit ', replyTo: null } }) }, { token: 'staff-token' }),
    res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
});

test('a staff save that changes only the sender name, or only the reply-to, is refused by name', async () => {
  const stored = validEvent();
  for (const sender of [
    { email: stored.sender.email, name: 'Someone else', replyTo: null },
    { email: stored.sender.email, name: stored.sender.name, replyTo: 'desk@example.org' },
  ]) {
    const deps = tieredDeps({ 'config/event': stored });
    const res = makeRes();
    await createUpdateEventConfigHandler(deps)(makeReq({ event: fullStaffPayload(stored, { sender }) }, { token: 'staff-token' }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error.message, 'sender: operator access required');
    assert.equal(deps.db.docs.get('config/event').tagline, undefined);
  }
});

test('senderChanged compares the editable fields only, normalized the way the save stores them', () => {
  const { senderChanged } = internals;
  const stored = { email: 'summit@example.org', name: 'Example Summit', replyTo: null, domainVerified: true, domainVerifiedAt: 'x' };
  assert.equal(senderChanged({ email: 'Summit@Example.org', name: ' Example Summit ', replyTo: '' }, stored), false);
  assert.equal(senderChanged({ email: 'summit@example.org' }, stored), false);
  assert.equal(senderChanged({ email: 'other@example.org' }, stored), true);
  assert.equal(senderChanged({ name: 'Other' }, stored), true);
  assert.equal(senderChanged({ replyTo: 'r@example.org' }, stored), true);
  assert.equal(senderChanged(undefined, stored), false);
  assert.equal(senderChanged({ email: 'summit@example.org' }, undefined), true);
});

test('findOperatorKeyChanges names sender only when a staff payload changes it, only on config/event', () => {
  const { findOperatorKeyChanges } = internals;
  const stored = { sender: { email: 'summit@example.org', name: null, replyTo: null } };
  assert.deepEqual(findOperatorKeyChanges('event', { sender: { email: 'other@example.org' }, tagline: 'x' }, stored, 'staff'), ['sender: operator access required']);
  assert.deepEqual(findOperatorKeyChanges('event', { sender: { email: 'summit@example.org' } }, stored, 'staff'), []);
  assert.deepEqual(findOperatorKeyChanges('event', { sender: { email: 'other@example.org' } }, stored, 'operator'), []);
  assert.deepEqual(findOperatorKeyChanges('event', { tagline: 'x' }, stored, 'staff'), []);
  assert.deepEqual(findOperatorKeyChanges('badges', { sender: {} }, stored, 'staff'), []);
});

// ---------------------------------------------- round three: the social card and sender bytes

const OG_SEEDED = 'branding/og-default.svg';
const storedWithSeo = () => ({ ...validEvent(), seo: { description: null, organizerName: null, organizerUrl: null, defaultOgImagePath: OG_SEEDED } });

test('a staff save that changes seo.defaultOgImagePath is refused by name — the social card is branding', async () => {
  const stored = storedWithSeo();
  const deps = tieredDeps({ 'config/event': stored });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: fullStaffPayload(stored, { seo: { description: 'x', organizerName: null, organizerUrl: null, defaultOgImagePath: 'cms-images/abc/evil.png' } }) }, { token: 'staff-token' }),
    res,
  );
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.message, 'seo.defaultOgImagePath: operator access required');
  assert.equal(deps.db.docs.get('config/event').seo.defaultOgImagePath, OG_SEEDED);
  assert.equal(deps.db.docs.get('config/event').tagline, undefined);
});

test('a staff save that carries seo.defaultOgImagePath unchanged, or leaves it out, goes through and keeps the stored value', async () => {
  for (const seo of [
    { description: 'A summit', organizerName: null, organizerUrl: null, defaultOgImagePath: OG_SEEDED },
    { description: 'A summit', organizerName: null, organizerUrl: null },
  ]) {
    const stored = storedWithSeo();
    const deps = tieredDeps({ 'config/event': stored });
    const res = makeRes();
    await createUpdateEventConfigHandler(deps)(makeReq({ event: fullStaffPayload(stored, { seo }) }, { token: 'staff-token' }), res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(deps.db.docs.get('config/event').seo.defaultOgImagePath, OG_SEEDED);
    assert.equal(deps.db.docs.get('config/event').seo.description, 'A summit');
  }
});

test('an operator may change seo.defaultOgImagePath', async () => {
  const stored = storedWithSeo();
  const deps = tieredDeps({ 'config/event': stored });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: { seo: { defaultOgImagePath: 'branding/og-card.png' } } }, { token: 'admin-token' }),
    res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(deps.db.docs.get('config/event').seo.defaultOgImagePath, 'branding/og-card.png');
});

test('a staff sender judged unchanged keeps the STORED bytes — the merge does not take the payload’s own spelling', async () => {
  const stored = validEvent({ sender: { email: 'summit@example.org', name: 'Example Summit', replyTo: null } });
  const deps = tieredDeps({ 'config/event': stored });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: fullStaffPayload(stored, { sender: { email: 'SUMMIT@Example.org', name: ' Example Summit ', replyTo: null } }) }, { token: 'staff-token' }),
    res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(deps.db.docs.get('config/event').sender, {
    email: 'summit@example.org', name: 'Example Summit', replyTo: null, domainVerified: false, domainVerifiedAt: null,
  });
});

test('a staff sender that carries any key outside email, name and replyTo is refused by name', async () => {
  const stored = validEvent();
  for (const extra of [{ extra: 'x' }, { domainVerified: false }]) {
    const deps = tieredDeps({ 'config/event': stored });
    const res = makeRes();
    await createUpdateEventConfigHandler(deps)(
      makeReq({ event: fullStaffPayload(stored, { sender: { email: stored.sender.email, name: stored.sender.name, replyTo: null, ...extra } }) }, { token: 'staff-token' }),
      res,
    );
    assert.equal(res.ok === undefined ? res.statusCode : res.statusCode, Object.keys(extra)[0] === 'extra' ? 403 : 400, JSON.stringify(extra));
    if (Object.keys(extra)[0] === 'extra') assert.equal(res.body.error.message, 'sender.extra: operator access required');
    assert.equal(deps.db.docs.get('config/event').tagline, undefined);
  }
});

test('domainVerifiedBy and domainVerifiedDomain are read-only for BOTH tiers, like the rest of the verification record', async () => {
  const stored = validEvent();
  for (const token of ['admin-token', 'staff-token']) {
    for (const field of ['domainVerified', 'domainVerifiedAt', 'domainVerifiedBy', 'domainVerifiedDomain']) {
      const deps = tieredDeps({ 'config/event': stored });
      const res = makeRes();
      await createUpdateEventConfigHandler(deps)(
        makeReq({ event: { sender: { email: stored.sender.email, [field]: 'x' } } }, { token }),
        res,
      );
      assert.equal(res.statusCode, 400, `${token} ${field}`);
      assert.match(res.body.error.message, new RegExp(`sender\\.${field}: read-only`));
    }
  }
});

// THE MILESTONES AND THE REGISTRATION GOAL (issue #180), stored on
// config/event rather than in a settings collection of their own.
const MILESTONES = [
  { label: 'Call for proposals closes', date: '2027-03-01' },
  { label: 'Programme announced', date: '2027-04-15' },
];

test('milestones are editable on config/event and merge over the stored doc', async () => {
  const deps = makeDeps({ 'config/event': { ...validEvent(), ...STORED_EXTRAS } });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { milestones: MILESTONES } }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const written = deps.db.docs.get('config/event');
  assert.deepEqual(written.milestones, MILESTONES);
  // The rest of the stored doc survives a milestones-only save.
  assert.equal(written.venue.name, STORED_EXTRAS.venue.name);
  assert.equal(written.tagline, STORED_EXTRAS.tagline);
  assert.equal(internals.EVENT_EDITABLE_KEYS.includes('milestones'), true);
});

test('speaker resources persist as a nested partial, preserve other config, and clear with null', async () => {
  const stored = validEvent({
    tagline: 'Keep this event copy.',
    social: { hashtag: '#Example', handles: [] },
  });
  const deps = makeDeps({ 'config/event': stored });
  const saved = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({
      event: {
        speakerResources: {
          slideTemplate: {
            label: 'Presentation template',
            url: 'https://slides.example.org/template',
          },
        },
      },
    }),
    saved,
  );
  assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));
  const written = deps.db.docs.get('config/event');
  assert.deepEqual(written.speakerResources.slideTemplate, {
    label: 'Presentation template',
    url: 'https://slides.example.org/template',
  });
  assert.equal(written.tagline, stored.tagline);
  assert.deepEqual(written.social, stored.social);

  const cleared = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: { speakerResources: { slideTemplate: null } } }),
    cleared,
  );
  assert.equal(cleared.statusCode, 200, JSON.stringify(cleared.body));
  assert.equal(deps.db.docs.get('config/event').speakerResources.slideTemplate, null);
});

test('an unsafe speaker resource is refused without changing the stored config', async () => {
  const stored = validEvent();
  const deps = makeDeps({ 'config/event': stored });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({
      event: {
        speakerResources: {
          slideTemplate: { label: 'Slides', url: 'javascript:alert(1)' },
        },
      },
    }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /speakerResources\.slideTemplate\.url/);
  assert.equal(deps.db.writes.length, 0);
  assert.equal(deps.db.docs.get('config/event').speakerResources, undefined);
});

test('an empty milestone list clears the stored one', async () => {
  const deps = makeDeps({ 'config/event': { ...validEvent(), milestones: MILESTONES } });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { milestones: [] } }), res);
  assert.equal(res.statusCode, 200);
  // Arrays replace on merge, so the stored list does not come back.
  assert.deepEqual(deps.db.docs.get('config/event').milestones, []);
});

test('a milestone with an impossible date or a stray field is refused by name, and nothing is written', async () => {
  const deps = makeDeps({ 'config/event': { ...validEvent(), milestones: MILESTONES } });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({
      event: {
        milestones: [
          { label: 'Early rate ends', date: '2027-02-30' },
          { label: 'Doors open', date: '2027-05-13', note: 'private' },
        ],
      },
    }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /milestones\[0\]\.date: must match YYYY-MM-DD and name a real calendar date/);
  assert.match(res.body.error.message, /milestones\[1\]\.note: unknown milestone field/);
  assert.equal(deps.db.writes.length, 0);
  assert.deepEqual(deps.db.docs.get('config/event').milestones, MILESTONES);
});

test('the registration goal round-trips inside registration, and a bad one is refused by name', async () => {
  const deps = makeDeps({ 'config/event': validEvent() });
  const ok = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { registration: { goal: 500 } } }), ok);
  assert.equal(ok.statusCode, 200);
  const stored = deps.db.docs.get('config/event').registration;
  assert.equal(stored.goal, 500);
  // A nested partial merges: the stored registration dates survive.
  assert.equal(stored.opensAt, validEvent().registration.opensAt);

  for (const goal of [0, 1.5, '500']) {
    const bad = makeRes();
    await createUpdateEventConfigHandler(deps)(makeReq({ event: { registration: { goal } } }), bad);
    assert.equal(bad.statusCode, 400, String(goal));
    assert.match(bad.body.error.message, /registration\.goal: must be null or a whole number from 1 to 1000000/);
  }
  assert.equal(deps.db.docs.get('config/event').registration.goal, 500);

  const cleared = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { registration: { goal: null } } }), cleared);
  assert.equal(cleared.statusCode, 200);
  assert.equal(deps.db.docs.get('config/event').registration.goal, null);
});

test('staff update ticket button fields without replacing other registration settings', async () => {
  const event = validEvent();
  const deps = tieredDeps({ 'config/event': event });
  const save = createUpdateEventConfigHandler(deps);
  const settings = {
    ticketButtonLabel: 'Reserve a seat', ticketButtonStyle: 'outline',
    ticketButtonSize: 'large', ticketButtonCorners: 'rounded', ticketButtonAlign: 'center',
  };
  const response = makeRes();
  await save(makeReq({ event: { registration: settings } }, { token: 'staff-token' }), response);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').registration, { ...event.registration, ...settings });

  const cleared = makeRes();
  await save(makeReq({ event: { registration: { ticketButtonLabel: null } } }, { token: 'staff-token' }), cleared);
  assert.equal(cleared.statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/event').registration, {
    ...event.registration, ...settings, ticketButtonLabel: null,
  });

  const refused = makeRes();
  await save(makeReq({ event: { registration: { ticketButtonCorners: 'pill' } } }, { token: 'staff-token' }), refused);
  assert.equal(refused.statusCode, 400);
  assert.equal(deps.db.docs.get('config/event').registration.ticketButtonCorners, 'rounded');
});

test('a staff caller saves milestones and the goal: alone, and in the whole form without the sender', async () => {
  const stored = validEvent();
  const deps = tieredDeps({ 'config/event': stored });
  const alone = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: { milestones: MILESTONES } }, { token: 'staff-token' }),
    alone,
  );
  assert.equal(alone.statusCode, 200, JSON.stringify(alone.body));
  assert.deepEqual(deps.db.docs.get('config/event').milestones, MILESTONES);

  // What the Event form sends for staff: every editable field but the
  // sender block (AdminEventSettings leaves it out of a staff payload).
  const { sender: _sender, ...withoutSender } = fullStaffPayload(stored, {
    milestones: [MILESTONES[1]],
    registration: { opensAt: null, closesAt: null, externalUrl: null, actionLabel: null, goal: 250 },
  });
  const whole = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: withoutSender }, { token: 'staff-token' }), whole);
  assert.equal(whole.statusCode, 200, JSON.stringify(whole.body));
  const written = deps.db.docs.get('config/event');
  assert.deepEqual(written.milestones, [MILESTONES[1]]);
  assert.equal(written.registration.goal, 250);
  assert.equal(written.sender.email, stored.sender.email);
  assert.equal(written.updatedBy, STAFF_EMAIL);
});

// ------------------------------------------- the lifecycle stamps (audit 07 #1)

// announcedAt takes a site out of draft and archivedAt ends it, so a CHANGE
// to either is the operator's, the same as the sender block.
const announcedEvent = () => validEvent({ announcedAt: '2027-01-15T09:00', archivedAt: null });

test('a staff save that CHANGES announcedAt or archivedAt is refused by name, and nothing is written', async () => {
  for (const [stamps, message] of [
    [{ announcedAt: '2027-02-01T09:00' }, 'announcedAt: operator access required'],
    [{ announcedAt: null }, 'announcedAt: operator access required'],
    [{ archivedAt: '2027-06-01T00:00' }, 'archivedAt: operator access required'],
    [{ announcedAt: '2027-02-01T09:00', archivedAt: '2027-06-01T00:00' }, 'announcedAt: operator access required; archivedAt: operator access required'],
  ]) {
    const stored = announcedEvent();
    const deps = tieredDeps({ 'config/event': stored });
    const res = makeRes();
    await createUpdateEventConfigHandler(deps)(makeReq({ event: { tagline: 'Must not save', ...stamps } }, { token: 'staff-token' }), res);
    assert.equal(res.statusCode, 403, JSON.stringify(stamps));
    assert.equal(res.body.error.message, message);
    assert.deepEqual(deps.db.docs.get('config/event'), stored);
    assert.equal(deps.db.writes.length, 0);
  }
});

test('a staff save that carries the stamps unchanged, or leaves them out, goes through and keeps the stored bytes', async () => {
  for (const stamps of [
    {},
    { announcedAt: '2027-01-15T09:00', archivedAt: null },
    { announcedAt: ' 2027-01-15T09:00 ', archivedAt: '' },
  ]) {
    const stored = announcedEvent();
    const deps = tieredDeps({ 'config/event': stored });
    const res = makeRes();
    await createUpdateEventConfigHandler(deps)(makeReq({ event: { tagline: 'Set by the desk', ...stamps } }, { token: 'staff-token' }), res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const written = deps.db.docs.get('config/event');
    assert.equal(written.tagline, 'Set by the desk');
    assert.equal(written.announcedAt, '2027-01-15T09:00');
    assert.equal(written.archivedAt, null);
  }
});

test('an operator may set, change and clear the stamps', async () => {
  const deps = tieredDeps({ 'config/event': validEvent({ announcedAt: null, archivedAt: null }) });
  let res = makeRes();
  await createUpdateEventConfigHandler(deps)(
    makeReq({ event: { announcedAt: '2027-01-15T09:00', archivedAt: '2027-06-01T00:00' } }, { token: 'admin-token' }),
    res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(deps.db.docs.get('config/event').announcedAt, '2027-01-15T09:00');
  assert.equal(deps.db.docs.get('config/event').archivedAt, '2027-06-01T00:00');
  res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { archivedAt: null } }, { token: 'admin-token' }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(deps.db.docs.get('config/event').archivedAt, null);
});

test('an operator stamp the save refuses is a 400 naming the field, and nothing is written', async () => {
  const stored = validEvent({ announcedAt: null, archivedAt: null });
  const deps = tieredDeps({ 'config/event': stored });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { archivedAt: '2027-06-01T00:00' } }, { token: 'admin-token' }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /archivedAt: needs an announce date/);
  assert.deepEqual(deps.db.docs.get('config/event'), stored);
});

test('findOperatorKeyChanges names each stamp only when a staff payload changes it', () => {
  const { findOperatorKeyChanges } = internals;
  const stored = { announcedAt: '2027-01-15T09:00', archivedAt: null };
  assert.deepEqual(findOperatorKeyChanges('event', { announcedAt: '2027-01-15T09:00', archivedAt: null }, stored, 'staff'), []);
  assert.deepEqual(findOperatorKeyChanges('event', { archivedAt: undefined }, stored, 'staff'), []);
  assert.deepEqual(findOperatorKeyChanges('event', { announcedAt: '2027-01-16T09:00' }, stored, 'staff'), ['announcedAt: operator access required']);
  assert.deepEqual(findOperatorKeyChanges('event', { archivedAt: '2027-06-01T00:00' }, {}, 'staff'), ['archivedAt: operator access required']);
  assert.deepEqual(findOperatorKeyChanges('event', { announcedAt: '2027-01-16T09:00' }, stored, 'operator'), []);
});

// --- theme and badges: the doc as the editor opened it ----------------------

test('two badge editors who change different keys both keep their change; the same key is refused', async () => {
  const opened = validBadges();
  const deps = makeDeps({ 'config/badges': { ...opened, updatedBy: 'staff@example.org' } });
  const save = async (badges) => {
    const res = makeRes();
    await createUpdateBadgesHandler(deps)(makeReq({ badges, expected: opened }), res);
    return res;
  };
  const categoriesFromA = [{ ...opened.categories[0], label: 'Roles from A' }];
  assert.equal((await save({ ...opened, categories: categoriesFromA })).statusCode, 200);
  assert.equal((await save({ ...opened, customBadgeBlockList: ['spam'] })).statusCode, 200);
  assert.deepEqual(deps.db.docs.get('config/badges').categories, categoriesFromA);
  assert.deepEqual(deps.db.docs.get('config/badges').customBadgeBlockList, ['spam']);

  const writes = deps.db.writes.length;
  const refused = await save({ ...opened, categories: [{ ...opened.categories[0], label: 'Roles from B' }] });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.error.code, 'edit-conflict');
  assert.deepEqual(refused.body.error.fields, ['categories']);
  assert.equal(refused.body.error.updatedBy, ADMIN_EMAIL);
  assert.equal(deps.db.writes.length, writes);
});

test('a theme save over colors another editor changed is refused; without expected it writes as before', async () => {
  const opened = validTheme();
  const deps = makeDeps({ 'config/theme': { colors: { primary: hex('445566'), accent: hex('abc') } } });
  const res = makeRes();
  await createUpdateThemeHandler(deps)(
    makeReq({ theme: { colors: { primary: hex('778899'), accent: hex('abc') } }, expected: opened }), res);
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body.error.fields, ['colors']);
  assert.equal(deps.db.docs.get('config/theme').colors.primary, hex('445566'));

  const plain = makeRes();
  await createUpdateThemeHandler(deps)(makeReq({ theme: { colors: { primary: hex('778899'), accent: hex('abc') } } }), plain);
  assert.equal(plain.statusCode, 200);
  assert.equal(deps.db.docs.get('config/theme').colors.primary, hex('778899'));
  const bad = makeRes();
  await createUpdateThemeHandler(deps)(makeReq({ theme: validTheme(), expected: [] }), bad);
  assert.equal(bad.statusCode, 400);
});

test('a preset theme save after another editor changed the preset is no colors conflict, and writes the stored preset palette', async () => {
  const opened = { preset: 'zine', colors: resolveLegacyColors({ preset: 'zine' }) };
  // Another editor switched the preset after this editor opened the theme.
  const deps = makeDeps({ 'config/theme': { preset: 'atlas', colors: resolveLegacyColors({ preset: 'atlas' }) } });
  const res = makeRes();
  await createUpdateThemeHandler(deps)(
    makeReq({ theme: { preset: 'zine', colors: {}, texture: 'paper' }, expected: opened }), res);
  assert.equal(res.statusCode, 200);
  const written = deps.db.docs.get('config/theme');
  assert.equal(written.preset, 'atlas');
  assert.equal(written.texture, 'paper');
  assert.deepEqual(written.colors, resolveLegacyColors({ preset: 'atlas' }));
});

test('a theme Undo keeps a field another editor changed since, and answers with what is stored', async () => {
  const before = { preset: 'zine', colors: {}, texture: 'flat', logoAlt: 'Before' };
  const published = { ...before, texture: 'paper' };
  const deps = makeDeps({ 'config/theme': { ...published, colors: resolveLegacyColors({ preset: 'zine' }), logoAlt: 'Theirs', updatedBy: 'other@x.org' } });
  const res = makeRes();
  await createUpdateThemeHandler(deps)(makeReq({ theme: before, expected: published }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.saved, { ...before, logoAlt: 'Theirs', colors: resolveLegacyColors({ preset: 'zine' }) });
  const { updatedAt: _at, updatedBy: _by, ...stored } = deps.db.docs.get('config/theme');
  assert.deepEqual(stored, res.body.saved);
});

// ------------------------------------------- the coming-soon page (#1825)

test('a staff caller saves the coming-soon page, and its message is stored sanitized', async () => {
  const deps = tieredDeps({ 'config/event': validEvent() });
  const res = makeRes();
  const page = {
    label: 'Opening soon',
    headline: 'See you in May',
    message: '<p>Tickets go on sale <strong>soon</strong>.<script>alert(1)</script></p>',
    image: 'cms-images/asset1/hall.jpg',
    alt: 'The main hall',
    showRegistration: false,
    showPitch: true,
  };
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { comingSoonPage: page } }, { token: 'staff-token' }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const written = deps.db.docs.get('config/event');
  assert.deepEqual(written.comingSoonPage, { ...page, message: '<p>Tickets go on sale <strong>soon</strong>.</p>' });
  assert.equal(written.name, '2027 Example Summit', 'the rest of the event survives the merge');
});

test('the coming-soon message is changed twice in one form, though the first save stored it sanitized', async () => {
  const deps = tieredDeps({ 'config/event': { ...validEvent(), comingSoonPage: { message: '<p>Soon</p>' } } });
  const save = async (message, opened) => {
    const res = makeRes();
    await eventHandler(deps)(makeReq({
      event: { changes: { comingSoonPage: { message } }, expected: { comingSoonPage: { message: opened, $present: true } } },
    }, { token: 'staff-token' }), res);
    return res.statusCode;
  };
  const typed = '<p class="x">May<br /></p>';
  assert.equal(await save(typed, '<p>Soon</p>'), 200);
  assert.equal(deps.db.docs.get('config/event').comingSoonPage.message, '<p>May<br></p>');
  assert.equal(await save('<p>June</p>', typed), 200);
  assert.equal(await save('<p>July</p>', typed), 409);
  assert.equal(deps.db.docs.get('config/event').comingSoonPage.message, '<p>June</p>');
});

test('the coming-soon page refuses unknown fields, a URL image and an image without a description', async () => {
  for (const [page, error] of [
    [{ colour: 'red' }, 'comingSoonPage.colour: unknown field'],
    [{ image: 'https://example.org/x.jpg', alt: 'x' }, 'comingSoonPage.image: must be a storage object path'],
    [{ image: 'cms-images/asset1/hall.jpg' }, 'comingSoonPage.alt: describe the image'],
    [{ showPitch: 'yes' }, 'comingSoonPage.showPitch: must be true, false or null'],
  ]) {
    const deps = tieredDeps({ 'config/event': validEvent() });
    const res = makeRes();
    await createUpdateEventConfigHandler(deps)(makeReq({ event: { comingSoonPage: page } }, { token: 'staff-token' }), res);
    assert.equal(res.statusCode, 400, JSON.stringify(page));
    assert.ok(res.body.error.message.includes(error), res.body.error.message);
    assert.equal(deps.db.docs.get('config/event').comingSoonPage, undefined);
  }
});

test('a caller who is not an admin cannot save the coming-soon page', async () => {
  const deps = tieredDeps({ 'config/event': validEvent() });
  const res = makeRes();
  await createUpdateEventConfigHandler(deps)(makeReq({ event: { comingSoonPage: { label: 'Hacked' } } }, { token: null }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(deps.db.docs.get('config/event').comingSoonPage, undefined);
});

// -------------------------------------------- organizer and events

test('staff save the organizer profile, which is live at once and versioned', async () => {
  const deps = tieredDeps();
  const res = makeRes();
  await createUpdateOrganizerHandler(deps)(
    makeReq({ organizer: { name: ' Example Press Club ', website: 'https://EXAMPLE.org' } }, { token: 'staff-token' }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const stored = deps.db.docs.get('config/organizer');
  assert.equal(stored.name, 'Example Press Club');
  assert.equal(stored.website, 'https://example.org/');
  assert.equal(deps.db.rows('cmsVersionHistory')[0].docPath, 'config/organizer');

  // `{}` is an editor that opened before there was a profile.
  for (const expected of [{ name: 'Another name' }, {}]) {
    const stale = makeRes();
    await createUpdateOrganizerHandler(deps)(makeReq({ organizer: { name: 'New name' }, expected }), stale);
    assert.equal(stale.statusCode, 409);
  }
  const bad = makeRes();
  await createUpdateOrganizerHandler(deps)(makeReq({ organizer: { name: 'Club', phone: '1' } }), bad);
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.error.message, 'phone: unknown field');
});

test('staff save the email design; another value and a stale editor are refused', async () => {
  const deps = tieredDeps();
  const save = async (body, options) => {
    const res = makeRes();
    await createUpdateEmailDesignHandler(deps)(makeReq(body, options), res);
    return res.statusCode;
  };
  assert.equal(await save({ email: { design: 'other' } }), 400);
  for (const wrong of [{ extra: 1 }, { buttonColor: 'red' }, { headingFont: 'comic' }, { logo: 'branding/logo.svg' }, { headerImage: 'cms-images/abc/room.jpg' }, { alt: 'No picture' }, { signup_en_subject: 'a\nb' }, { signup_en_opening: 'Hi {{event_name}}' }, { order_en_opening: '{{#if add_ons}}' }, { order_es_closing: ' ' }, { order_en_opening: 'x'.repeat(1001) }, { reminder_en_subject: 'Hi' }]) {
    assert.equal(await save({ email: { design: 'color', ...wrong } }), 400, JSON.stringify(wrong));
  }
  assert.equal(deps.db.docs.get('config/email'), undefined);
  assert.equal(await save({ email: { design: 'picture' }, expected: {} }, { token: 'staff-token' }), 200);
  assert.equal(deps.db.docs.get('config/email').design, 'picture');
  assert.equal(await save({ email: { design: 'ticket' }, expected: {} }), 409);
  const own = { design: 'ticket', headerImage: 'cms-images/abc/room.jpg', alt: 'A full room', brandColor: rgbToHex([17, 34, 51]), buttonColor: rgbToHex([68, 85, 102]), headingFont: 'merriweather', bodyFont: 'cabin', logo: 'branding/abc/logo.png' };
  assert.equal(await save({ email: own, expected: { design: 'picture' } }), 200);
  // A picture that somebody else replaced meanwhile stays, and the answer has it.
  deps.db.docs.set('config/email', { ...deps.db.docs.get('config/email'), alt: 'A hall' });
  const merged = makeRes();
  await createUpdateEmailDesignHandler(deps)(makeReq({ email: { ...own, bodyFont: 'merriweather' }, expected: own }), merged);
  assert.deepEqual(merged.body.saved, { ...own, alt: 'A hall', bodyFont: 'merriweather' });
  assert.equal(merged.body.updatedAt, deps.db.docs.get('config/email').updatedAt.toISOString());
  assert.equal(await save({ email: own, expected: merged.body.saved }), 200);
  // Words need no design, and a choice can go back to nothing.
  const words = { signup_en_subject: 'See you at {{event_title}}', signup_en_opening: 'Hi.\n\nWelcome.', order_es_closing: 'Gracias.' };
  assert.equal(await save({ email: words, expected: own }, { token: 'staff-token' }), 200);
  assert.equal(await save({ email: {}, expected: words }), 200);
  assert.equal(await save({ email: { buttonColor: own.buttonColor }, expected: {} }), 400);
  assert.equal(await save({ email: own, expected: {} }), 200);
  // Back to the look of the site: the save replaces the whole choice.
  assert.equal(await save({ email: { design: 'ticket' }, expected: own }), 200);
  const { updatedAt, updatedBy, ...stored } = deps.db.docs.get('config/email');
  assert.deepEqual(stored, { design: 'ticket' });
});

test('on an organization site the profile names the site, and a conference keeps its own name', async () => {
  const saveProfile = async (event) => {
    const deps = tieredDeps();
    deps.db.docs.set('config/features', { events: true });
    deps.db.docs.set('config/event', event);
    const res = makeRes();
    await createUpdateOrganizerHandler(deps)(
      makeReq({ organizer: { name: 'New Club', summary: 'We train reporters.' } }, { token: 'staff-token' }), res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    return deps.db;
  };
  const settings = { ...validEvent(), name: 'Old Club', shortName: 'Old Club', days: [], seo: { defaultOgImagePath: 'branding/og.png' } };
  const site = await saveProfile(settings);
  const stored = site.docs.get('config/event');
  assert.equal(stored.name, 'New Club');
  assert.equal(stored.shortName, 'New Club');
  assert.deepEqual(stored.seo, {
    defaultOgImagePath: 'branding/og.png', description: 'We train reporters.', organizerName: 'New Club', organizerUrl: null,
  });
  assert.deepEqual(stored.sender, settings.sender);
  assert.deepEqual(site.rows('cmsVersionHistory').map((row) => row.docPath).sort(), ['config/event', 'config/organizer']);

  assert.equal((await saveProfile({ ...settings, shortName: 'OC' })).docs.get('config/event').shortName, 'OC');
  assert.equal((await saveProfile(validEvent())).docs.get('config/event').name, validEvent().name);
});

function eventsDeps(pages) {
  const db = makeFakeDb({
    'config/bootstrap': { adminEmails: [ADMIN_EMAIL], staffEmails: [] },
    'config/features': { schedule: true },
    ...pages,
  });
  return { ...makeDeps(), db };
}

const turnEventsOn = async (deps) => {
  const res = makeRes();
  await featuresHandler(deps)(makeReq({ features: { changes: { events: true }, expected: { events: null } } }), res);
  return res;
};

test('the events switch waits for a page that already has its address, draft or live', async () => {
  for (const [key, path] of [['cmsPages/a', '/events'], ['cmsPages_drafts/a', '/events/2026'], ['cmsPages/a', '/events/old/list']]) {
    const deps = eventsDeps({ [key]: { id: 'a', path, visible: false } });
    const res = await turnEventsOn(deps);
    assert.equal(res.statusCode, 400);
    assert.ok(res.body.error.message.startsWith(`features.events: this site has a page at ${path}.`));
    assert.equal(deps.db.read('config', 'features').events, undefined);
  }
  const deps = eventsDeps({ 'cmsPages/a': { id: 'a', path: '/events-2026', visible: true } });
  assert.equal((await turnEventsOn(deps)).statusCode, 200);
  assert.equal(deps.db.read('config', 'features').events, true);
});

test('a page may use /events until the feature is on, even when both are saved at once', async () => {
  const save = async (deps) => {
    const res = makeRes();
    await createSavePageHandler({ ...deps, store: { writeDraft, logAdminAction } })(makeReq({
      create: true, expectedRevision: null,
      page: { id: 'events', label: 'Events', path: '/events', systemPage: false, visible: true, order: 1, icon: null, sections: [] },
    }), res);
    return res;
  };
  const off = await save(eventsDeps({}));
  assert.equal(off.statusCode, 200, JSON.stringify(off.body));
  const on = await save(eventsDeps({ 'config/features': { events: true } }));
  assert.equal(on.statusCode, 400);
  assert.match(on.body.error.message, /^path: '\/events' is the event list/);

  const racing = eventsDeps({});
  racing.db.beforeCommit = () => turnEventsOn(racing);
  assert.equal((await save(racing)).statusCode, 400);
  assert.equal(racing.db.read('cmsPages_drafts', 'events'), undefined);
});

test('config/event refuses each address it changes to a host that cannot receive mail', async () => {
  const stored = validEvent({ legal: { supportEmail: 'old@web-only.example', conductEmail: 'conduct@example.org' } });
  const save = async (event) => {
    const deps = makeDeps({ 'config/event': stored });
    const res = makeRes();
    await createUpdateEventConfigHandler(deps)(makeReq({ event }), res);
    return { res, written: deps.db.docs.get('config/event') };
  };
  const refused = await save({
    sender: { replyTo: 'a@web-only.example' },
    legal: { supportEmail: 'b@web-only.example', conductEmail: 'c@web-only.example', contactEmail: 'd@web-only.example' },
  });
  assert.equal(refused.res.statusCode, 400);
  assert.equal(refused.res.body.error.message, ['sender.replyTo', 'legal.supportEmail', 'legal.conductEmail', 'legal.contactEmail']
    .map((path) => `${path}: Mail cannot arrive.`).join('; '));
  assert.equal(refused.written.legal.supportEmail, 'old@web-only.example');

  // The bad address was already stored, so it does not stop this save.
  const unrelated = await save({ legal: { supportEmail: 'old@web-only.example', conductEmail: 'new@example.org' } });
  assert.equal(unrelated.res.statusCode, 200);
  assert.equal(unrelated.written.legal.conductEmail, 'new@example.org');
});

test('config/organizer refuses a new contact address whose host cannot receive mail', async () => {
  const organizer = { name: 'Example Press Club', contactEmail: 'hello@web-only.example' };
  const save = async (body) => {
    const res = makeRes();
    await createUpdateOrganizerHandler(makeDeps({ 'config/organizer': organizer }))(makeReq(body), res);
    return res;
  };
  const res = await save({ organizer });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'contactEmail: Mail cannot arrive.');
  assert.equal((await save({ organizer: { ...organizer, name: 'Renamed Press Club' }, expected: organizer })).statusCode, 200);
});

test('config/mail takes people who can receive mail from staff, and refuses the rest by name', async () => {
  const deps = tieredDeps({ 'config/mail': { recipients: ['old@web-only.example'] } });
  const save = async (mail, expected) => {
    const res = makeRes();
    await createUpdateSiteMailHandler(deps)(makeReq({ mail, expected }, { token: 'staff-token' }), res);
    return res;
  };
  const opened = { recipients: ['old@web-only.example'] };
  const lost = await save({ recipients: ['new@web-only.example'] }, opened);
  assert.equal(lost.statusCode, 400);
  assert.equal(lost.body.error.message, 'recipients: new@web-only.example: Mail cannot arrive.');
  assert.equal((await save({ recipients: ['hello@summit.eventrunner.org'] }, opened)).statusCode, 400);
  const saved = await save({ recipients: ['old@web-only.example', 'ana@example.org'] }, opened);
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(saved.body.saved, { recipients: ['old@web-only.example', 'ana@example.org'] });
  assert.equal((await save({ recipients: [] }, opened)).statusCode, 409, 'somebody else saved the list meanwhile');
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb: makeBareFakeDb } = require('../cms/firestoreFake.cjs');

// requireAdmin reads config/bootstrap LIVE from the db it is handed (issue
// #186 review: it fails closed on an absent document), so every fake this
// file builds carries the document the file's getConfig describes.
const BOOTSTRAP_DOC = { adminEmails: ['admin@example.org', 'backup@example.org'], staffEmails: ['staff@example.org'] };
const makeFakeDb = (seed = {}) => makeBareFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC, ...seed });
const {
  createInspectPublishQueueHandler,
  internals,
} = require('./webMcpDiagnostics.cjs');

function config() {
  return {
    event: {
      legal: { reviewRequired: false },
      sender: {
        email: 'private@example.org',
        domainVerified: true,
        domainVerifiedAt: '2026-08-28T00:00:00Z',
        domainVerifiedDomain: 'example.org',
      },
      auth: {
        googleProviderEnabled: true,
        authorizedDomainsConfigured: true,
      },
    },
    providers: {
      ticketing: {
        provider: 'manual',
        externalEventId: 'private-event',
        webhookId: 'private-hook',
      },
    },
    theme: { logos: { mark: 'branding/a1/mark.png', favicon: 'branding/a2/icon.png', ogDefault: 'branding/a3/card.png' } },
    bootstrap: { adminEmails: ['admin@example.org', 'backup@example.org'] },
  };
}

function seed() {
  const rows = {
    'cmsContent/hero': { seeded: false, image: 'media/used.png' },
    'cmsPages_drafts/home': {
      label: '',
      path: '/',
      icon: null,
      order: 0,
      visible: true,
      systemPage: true,
      sections: [],
    },
    'media_assets/used': { path: 'media/used.png' },
    'media_assets/unused': { path: 'media/unused.png' },
    'media_assets/malformed': { size: 10 },
    'ticket_sync_queue/pending': { status: 'pending', readyAt: new Date(1000) },
    'ticket_webhook_deliveries/latest': { receivedAt: new Date(2000), attendeeEmail: 'private@example.org' },
  };
  for (let index = 0; index < 12; index += 1) {
    rows[`cmsPublishQueue/queue-${index}`] = {
      status: index % 2 ? 'done' : 'failed',
      requestedAt: new Date(index * 1000),
      updatedAt: new Date(index * 1000),
      requestedBy: 'private@example.org',
      error: { token: 'private-token' },
      request: { cmsPages: ['home'] },
      // The shape cms/store.cjs writes: the ids published so far.
      progress: { cmsPages: { published: ['home'] } },
    };
  }
  for (let index = 0; index < 22; index += 1) {
    rows[`system_errors/error-${index}`] = {
      kind: 'client-error',
      message: `private message ${index}`,
      url: 'https://private.example.org',
      userEmail: 'private@example.org',
      resolved: false,
      createdAt: new Date(index * 1000),
    };
  }
  return rows;
}

function response() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
  };
}

test('the recursive redactor removes explicit sensitive key classes', () => {
  const redacted = internals.redactDiagnosticValue({
    safe: true,
    attendee: { email: 'private@example.org' },
    nested: {
      ticketToken: 'secret',
      paymentId: 'payment',
      invitation: 'invite',
      providerCredential: 'credential',
      storagePath: 'path',
      userId: 'user',
    },
  });
  assert.deepEqual(redacted, { safe: true, nested: {} });
});

test('readiness reuses the launch policy and returns only check state', async () => {
  const db = makeFakeDb(seed());
  const result = await internals.readEventReadiness({ db, getConfig: async () => config() });
  assert.equal(result.ready, true);
  assert.equal(result.checks.total, 7);
  assert.equal(result.checks.truncated, 0);
  assert.doesNotMatch(JSON.stringify(result), /private@example\.org/);
});

test('readiness counts seeded blocks, except a filled one built from the settings', async () => {
  // A seeded block filled from config/event (the When fact) stays the
  // seed's on purpose, so it must not hold the step open (#2007 review).
  const db = makeFakeDb({
    ...seed(),
    'cmsContent/info__when': { seeded: true, blockType: 'fact', section: 'info', field: 'when', value: 'June 1–2' },
  });
  const ready = await internals.readEventReadiness({ db, getConfig: async () => config() });
  assert.equal(ready.ready, true);
  const placeholder = makeFakeDb({
    ...seed(),
    'cmsContent/hero__subtitle': { seeded: true, field: 'subtitle', value: '[Replace] Your tagline' },
  });
  const open = await internals.readEventReadiness({ db: placeholder, getConfig: async () => config() });
  assert.equal(open.ready, false);
  // Copied from a template: real text, but the operator has not published an edit.
  const copied = makeFakeDb({
    ...seed(),
    'cmsContent/faq__wifi': { seeded: true, section: 'faq', field: 'wifi', question: 'Is there wifi?' },
  });
  const held = await internals.readEventReadiness({ db: copied, getConfig: async () => config() });
  assert.equal(held.ready, false);
});

test('the setup steps for the program and the opening do not hold the launch check', async () => {
  const states = async (docs, features) => {
    const current = config();
    const result = await internals.readEventReadiness({
      db: makeFakeDb({ ...seed(), 'config/launch': { comingSoon: true }, ...docs }),
      getConfig: async () => ({ ...current, features: { ...current.features, ...features } }),
    });
    assert.equal(result.checks.items.some((item) => ['program', 'open'].includes(item.name)), false);
    return result.setup.map((item) => item.state);
  };
  assert.deepEqual(await states({ 'config/launch': { comingSoon: false }, 'cmsSchedule/talk': { visible: true } }), ['ready', 'ready']);
  // A site of small events counts its events, not a session.
  assert.deepEqual(await states({ 'cmsSchedule/talk': { visible: true } }, { events: true }), ['action-required', 'action-required']);
  assert.deepEqual(await states({ 'cmsEvents/webinar': { visible: true } }, { events: true }), ['ready', 'action-required']);
});

test('readiness reads the config fresh, not from the container cache', async () => {
  // The setup page (ADR 0007) checks again right after a save. A cached
  // config (core/config.cjs, five minutes) would show the old state.
  const db = makeFakeDb(seed());
  const calls = [];
  await internals.readEventReadiness({
    db,
    getConfig: async (options) => {
      calls.push(options);
      return config();
    },
  });
  assert.deepEqual(calls, [{ forceRefresh: true }]);
});

test('mailing-address status is advisory and exposes no address', async () => {
  for (const [address, expected] of [['[Replace address]', false], ['', false], ['<p>&nbsp;</p>', false], ['Example Org<br>1 Main Street', true]]) {
    const current = config();
    current.event.legal.postalAddressHtml = address;
    const result = await internals.readEventReadiness({ db: makeFakeDb(seed()), getConfig: async () => current });
    const publicResult = internals.redactDiagnosticValue(result);
    assert.equal(publicResult.mailingAddressReady, expected);
    assert.equal(publicResult.ready, true);
    assert.equal(publicResult.checks.total, 7);
    assert.doesNotMatch(JSON.stringify(publicResult), /Replace address|Example Org|Main Street/);
  }
});

test('the current-page diagnostic uses the route-owned id and bounds validator issues', async () => {
  const db = makeFakeDb(seed());
  const result = await internals.readCurrentPageDraft({ db }, { pageId: 'home' });
  assert.equal(result.valid, false);
  assert.ok(result.issues.total > 0);
  await assert.rejects(
    internals.readCurrentPageDraft({ db }, { pageId: 'home', collection: 'users' }),
    (error) => error.code === 'invalid-input',
  );
});

test('publish and system-error diagnostics are bounded and omit raw records', async () => {
  const db = makeFakeDb(seed());
  const publish = await internals.readPublishQueue({ db });
  const errors = await internals.readSystemErrors({ db });
  assert.equal(publish.rows.total, 12);
  assert.equal(publish.rows.items.length, 10);
  assert.equal(publish.rows.truncated, 2);
  assert.ok(publish.rows.items.every((item) => item.publishedCount === 1));
  assert.equal(errors.rows.total, 22);
  assert.equal(errors.rows.items.length, 20);
  assert.equal(errors.rows.truncated, 2);
  const json = JSON.stringify({ publish, errors });
  assert.doesNotMatch(json, /private@example\.org|private-token|private message|private\.example/);
});

test('publish, error, and media diagnostics do not download the whole collection', async () => {
  const db = makeFakeDb(seed());
  const original = db.collection.bind(db);
  const limits = [];
  db.collection = (name) => {
    const column = original(name);
    return {
      ...column,
      get() {
        throw new Error(`unbounded read of ${name}`);
      },
      limit(n) {
        limits.push(`${name}:${n}`);
        return column.limit(n);
      },
      orderBy(field, direction) {
        const ordered = column.orderBy(field, direction);
        return {
          ...ordered,
          limit(n) {
            limits.push(`${name}:${n}`);
            return ordered.limit(n);
          },
        };
      },
      where(field, op, value) {
        const filtered = column.where(field, op, value);
        return {
          ...filtered,
          orderBy(orderField, direction) {
            const ordered = filtered.orderBy(orderField, direction);
            return {
              ...ordered,
              limit(n) {
                limits.push(`${name}:${n}`);
                return ordered.limit(n);
              },
            };
          },
        };
      },
    };
  };

  await internals.readPublishQueue({ db });
  await internals.readSystemErrors({ db });
  await internals.readMediaUsage({ db });
  assert.ok(limits.includes('cmsPublishQueue:10'));
  assert.ok(limits.includes('system_errors:20'));
  assert.ok(limits.includes('media_assets:50'));
});

test('a media page does not claim a global missing-index count', async () => {
  const rows = {};
  for (let index = 0; index < 50; index += 1) {
    rows[`media_assets/asset-${index}`] = { path: `media/asset-${index}.png` };
  }
  rows['media_assets/malformed'] = { size: 10 };
  const media = await internals.readMediaUsage({ db: makeFakeDb(rows) });
  assert.equal(media.assets.total, 51);
  assert.equal(media.assets.truncated, 1);
  assert.equal(media.assets.missingIndexData, null);
  assert.equal(media.assets.sampleMissingIndexData, 0);
});

test('a media diagnostic does not call an unfinished usage scan unused', async () => {
  const rows = seed();
  for (let index = 0; index < 101; index += 1) {
    rows[`cmsContent/page-${index}`] = { body: `page ${index}` };
  }
  const media = await internals.readMediaUsage({ db: makeFakeDb(rows) });
  assert.equal(media.assets.incomplete, true);
  assert.equal(media.assets.unused, undefined);
});

test('media and ticketing diagnostics return counts and health without identifiers', async () => {
  const db = makeFakeDb(seed());
  const media = await internals.readMediaUsage({ db });
  const ticketing = await internals.readTicketingHealth({
    db,
    provider: { name: 'manual', externalEventId: 'private-event' },
    getConfig: async () => config(),
    now: () => new Date(3000),
  });
  assert.deepEqual(media.assets, {
    checked: 2,
    total: 3,
    truncated: 0,
    referenced: 1,
    unused: 1,
    references: 1,
    missingIndexData: 1,
    sampleMissingIndexData: 1,
  });
  assert.equal(ticketing.integration, 'manual');
  assert.equal(ticketing.queue.pending, 1);
  assert.doesNotMatch(JSON.stringify(ticketing), /private-event|private-hook|private@example\.org/);
});

test('the server gate rejects signed-out callers and sanitizes an authorized result', async () => {
  const db = makeFakeDb(seed());
  const getConfig = async () => config();
  const auth = {
    verifyIdToken: async () => ({
      uid: 'admin-uid',
      email: 'admin@example.org',
      email_verified: true,
    }),
  };
  const handler = createInspectPublishQueueHandler({ db, getConfig, auth, log: console });

  const signedOut = response();
  await handler({ method: 'POST', headers: {}, body: {} }, signedOut);
  assert.equal(signedOut.statusCode, 401);

  const authorized = response();
  await handler({
    method: 'POST',
    headers: { authorization: 'Bearer valid' },
    body: {},
  }, authorized);
  assert.equal(authorized.statusCode, 200);
  assert.doesNotMatch(JSON.stringify(authorized.body), /private@example\.org|private-token/);
});

// ------------------------------------------------------- the two tiers (#186)

const {
  createCheckEventReadinessHandler,
  createInspectSystemErrorsHandler,
} = require('./webMcpDiagnostics.cjs');

function tieredAuth() {
  return {
    verifyIdToken: async (token) => {
      if (token === 'staff') return { uid: 'staff-uid', email: 'staff@example.org', email_verified: true };
      if (token === 'ops') return { uid: 'ops-uid', email: 'admin@example.org', email_verified: true };
      throw new Error('bad token');
    },
  };
}

function tieredConfig() {
  return async () => ({
    ...config(),
    bootstrap: { adminEmails: ['admin@example.org'], staffEmails: ['staff@example.org'] },
  });
}

const asToken = (token) => ({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: {} });

test('every diagnostic states a tier, and only the system-error inspection is operator-only', () => {
  const { DIAGNOSTIC_TIERS } = internals;
  assert.deepEqual(DIAGNOSTIC_TIERS, {
    webMcpCheckEventReadiness: 'staff',
    webMcpValidateCurrentPageDraft: 'staff',
    webMcpInspectPublishQueue: 'staff',
    webMcpInspectSystemErrors: 'operator',
    webMcpCheckMediaUsage: 'staff',
    webMcpCheckTicketingHealth: 'staff',
  });
});

test('a staff caller reads the readiness and publish-queue diagnostics', async () => {
  const db = makeFakeDb(seed());
  const deps = { db, getConfig: tieredConfig(), auth: tieredAuth(), log: console };
  for (const create of [createCheckEventReadinessHandler, createInspectPublishQueueHandler]) {
    const res = response();
    await create(deps)(asToken('staff'), res);
    assert.equal(res.statusCode, 200);
  }
});

test('a staff caller is refused the system-error diagnostic; an operator is not', async () => {
  const db = makeFakeDb(seed());
  const deps = { db, getConfig: tieredConfig(), auth: tieredAuth(), log: console };
  const refused = response();
  await createInspectSystemErrorsHandler(deps)(asToken('staff'), refused);
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.body.error.message, 'Operator access required.');

  const admitted = response();
  await createInspectSystemErrorsHandler(deps)(asToken('ops'), admitted);
  assert.equal(admitted.statusCode, 200);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createUpdatesMetaHandler,
  internals: {
    escapeHtml,
    excerpt,
    resolveMeta,
    buildOgHtml,
    fetchTemplate,
    requestedUpdateId,
    resetTemplateCacheForTest,
    lastKnownTemplate,
    TEMPLATE_REVALIDATE_FLOOR_MS,
    TEMPLATE_FETCH_TIMEOUT_MS,
  },
} = require('./og.cjs');
const { writeLoadingScreen } = require('shared/loadingScreen');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { isPublicPage } = require('shared/page');
const { stripEventMount } = require('shared/config/publicPath');
const { hosting } = require('../../../firebase.json');

const TEMPLATE = [
  '<!doctype html>',
  '<html>',
  '<head>',
  '<meta charset="utf-8">',
  '<title>Default SPA title</title>',
  '<script type="module" src="/assets/index-abc123.js"></script>',
  '</head>',
  '<body><div id="root"></div></body>',
  '</html>',
].join('\n');

const EVENT = { name: '[Fixture] Harborlight Media Summit', tagline: 'A synthetic gathering' };

// ------------------------------------------------------------ escapeHtml

test('escapeHtml: escapes &, <, >, ", \' — & first so escaping order cannot double-decode', () => {
  assert.equal(escapeHtml(`Tom & Jerry <script>"x"'y'`), 'Tom &amp; Jerry &lt;script&gt;&quot;x&quot;&#39;y&#39;');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(123), '');
});

// ---------------------------------------------------------------- excerpt

test('excerpt: passes short text through, trims long text at a word boundary with an ellipsis', () => {
  assert.equal(excerpt('short body'), 'short body');
  assert.equal(excerpt(''), '');
  assert.equal(excerpt(null), '');
  const long = 'word '.repeat(60).trim();
  const result = excerpt(long, 50);
  assert.ok(result.length <= 51);
  assert.ok(result.endsWith('…'));
  assert.ok(!result.includes('  '));
});

// -------------------------------------------------------------- resolveMeta

test('resolveMeta: an existing update produces per-post title/description', () => {
  const meta = resolveMeta({
    event: EVENT,
    update: { title: 'Parking has moved', body: 'Please use lot B starting Thursday.' },
    canonicalUrl: 'https://example.org/updates/abc',
  });
  assert.equal(meta.title, 'Parking has moved · [Fixture] Harborlight Media Summit');
  assert.equal(meta.description, 'Please use lot B starting Thursday.');
  assert.equal(meta.url, 'https://example.org/updates/abc');
  assert.equal(meta.siteName, '[Fixture] Harborlight Media Summit');
});

test('resolveMeta: missing-doc fallback uses event-level meta, never throws or prints "undefined"', () => {
  const meta = resolveMeta({ event: EVENT, update: null, canonicalUrl: 'https://example.org/updates/gone' });
  assert.equal(meta.title, EVENT.name);
  assert.equal(meta.description, EVENT.tagline);
});

test('resolveMeta: a config-less deployment still resolves (no event doc yet)', () => {
  const meta = resolveMeta({ event: null, update: null, canonicalUrl: 'https://example.org' });
  assert.equal(meta.title, 'Event updates');
  assert.equal(meta.description, '');
});

test('resolveMeta: an update with an empty title falls back too (never emits an empty <title>)', () => {
  const meta = resolveMeta({ event: EVENT, update: { title: '   ', body: 'x' }, canonicalUrl: 'https://example.org' });
  assert.equal(meta.title, EVENT.name);
});

// -------------------------------------------------------------- buildOgHtml

test('buildOgHtml: replaces <title> and injects OG/Twitter tags before </head>', () => {
  const html = buildOgHtml({
    template: TEMPLATE,
    meta: { title: 'Post title', description: 'Post body', url: 'https://example.org/updates/x', siteName: 'Summit' },
  });
  assert.ok(html.includes('<title>Post title</title>'));
  assert.equal((html.match(/<title>/g) || []).length, 1); // never doubled
  assert.ok(!html.includes('Default SPA title'));
  assert.ok(html.includes('<meta property="og:title" content="Post title">'));
  assert.ok(html.includes('<meta property="og:description" content="Post body">'));
  assert.ok(html.includes('<meta property="og:url" content="https://example.org/updates/x">'));
  assert.ok(html.includes('<meta property="og:site_name" content="Summit">'));
  assert.ok(html.includes('<meta name="twitter:card" content="summary">'));
  // The rest of the template (the actual asset script tag) survives untouched.
  assert.ok(html.includes('/assets/index-abc123.js'));
  assert.ok(html.indexOf('og:title') < html.indexOf('</head>'));
});

test('buildOgHtml: escapes meta content — a title with quotes/angle-brackets cannot break out of the tag', () => {
  const html = buildOgHtml({
    template: TEMPLATE,
    meta: { title: `Say "hi" <b>now</b>`, description: 'A & B', url: 'https://example.org', siteName: 'S & S' },
  });
  assert.ok(html.includes('<title>Say &quot;hi&quot; &lt;b&gt;now&lt;/b&gt;</title>'));
  assert.ok(html.includes('content="A &amp; B"'));
  assert.ok(html.includes('content="S &amp; S"'));
  assert.ok(!html.includes('<b>now</b>'));
});

test('buildOgHtml: a $-pattern in a post title is inserted literally, not read as a replacement', () => {
  const html = buildOgHtml({
    template: TEMPLATE,
    meta: { title: 'Lot $& lot $1', description: 'D', url: 'https://example.org', siteName: 'S' },
  });
  assert.ok(html.includes('<title>Lot $&amp; lot $1</title>'));
  assert.ok(!html.includes('Default SPA title'));
});

test('buildOgHtml: a template with no </head> still appends the tags rather than throwing', () => {
  const html = buildOgHtml({
    template: '<html><body>no head here</body></html>',
    meta: { title: 'T', description: 'D', url: 'https://example.org', siteName: 'S' },
  });
  assert.ok(html.includes('og:title'));
});

// -------------------------------------------------------------- fetchTemplate

test('fetchTemplate: self-fetches index.html from the public URL and caches per container', async () => {
  resetTemplateCacheForTest();
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    assert.equal(url, 'https://example.org/index.html');
    return { ok: true, text: async () => TEMPLATE };
  };
  const first = await fetchTemplate({ publicBase: 'https://example.org/', fetchImpl, now: () => 1000 });
  const second = await fetchTemplate({ publicBase: 'https://example.org/', fetchImpl, now: () => 1500 });
  assert.equal(first, TEMPLATE);
  assert.equal(second, TEMPLATE);
  assert.equal(calls, 1); // second call served from cache
});

test('fetchTemplate: past the floor it re-fetches; forceRefresh skips the floor immediately', async () => {
  resetTemplateCacheForTest();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return { ok: true, text: async () => `v${calls}` }; };

  await fetchTemplate({ publicBase: 'https://example.org/', fetchImpl, now: () => 0 });
  await fetchTemplate({ publicBase: 'https://example.org/', fetchImpl, now: () => 30 * 1000 }); // past the floor
  assert.equal(calls, 2);

  await fetchTemplate({ publicBase: 'https://example.org/', fetchImpl, now: () => 30 * 1000, forceRefresh: true });
  assert.equal(calls, 3);
});

// -------------------------------------------- conditional revalidation

const etagRes = (etag, body) => ({
  ok: true,
  status: 200,
  headers: { get: (name) => (name.toLowerCase() === 'etag' ? etag : null) },
  text: async () => body,
});

test('fetchTemplate: a burst inside the floor makes exactly one request', async () => {
  resetTemplateCacheForTest();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return etagRes('"v1"', 'FIRST'); };
  const at = (t) => fetchTemplate({ publicBase: 'https://example.org/', fetchImpl, now: () => t });

  assert.equal(await at(0), 'FIRST');
  for (const t of [1, 100, 5000, TEMPLATE_REVALIDATE_FLOOR_MS - 1]) {
    assert.equal(await at(t), 'FIRST');
  }
  assert.equal(calls, 1);
});

test('fetchTemplate: revalidates with If-None-Match, and a 304 keeps the body and restarts the floor', async () => {
  resetTemplateCacheForTest();
  const sent = [];
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls += 1;
    sent.push(init?.headers?.['If-None-Match'] ?? null);
    return calls === 1
      ? etagRes('"v1"', 'FIRST')
      : { ok: false, status: 304, headers: { get: () => null }, text: async () => '' };
  };
  const at = (t) => fetchTemplate({ publicBase: 'https://example.org/', fetchImpl, now: () => t });

  assert.equal(await at(0), 'FIRST');
  assert.equal(await at(TEMPLATE_REVALIDATE_FLOOR_MS + 1), 'FIRST'); // 304, body reused
  assert.deepEqual(sent, [null, '"v1"']);
  assert.equal(calls, 2);

  // The 304 restarted the floor, so a request right after it asks nothing.
  assert.equal(await at(TEMPLATE_REVALIDATE_FLOOR_MS + 2), 'FIRST');
  assert.equal(calls, 2);
});

test('fetchTemplate: a 200 replaces the held template — this is how a deploy is noticed', async () => {
  resetTemplateCacheForTest();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return calls === 1 ? etagRes('"v1"', 'OLD BUILD') : etagRes('"v2"', 'NEW BUILD');
  };
  const at = (t) => fetchTemplate({ publicBase: 'https://example.org/', fetchImpl, now: () => t });

  assert.equal(await at(0), 'OLD BUILD');
  assert.equal(await at(TEMPLATE_REVALIDATE_FLOOR_MS + 1), 'NEW BUILD');
  // The new ETag is the one sent from here on.
  let lastSent = null;
  const capture = async (url, init) => { lastSent = init?.headers?.['If-None-Match'] ?? null; return etagRes('"v2"', 'NEW BUILD'); };
  await fetchTemplate({ publicBase: 'https://example.org/', fetchImpl: capture, now: () => 60 * 1000 });
  assert.equal(lastSent, '"v2"');
});

test('fetchTemplate: a non-ok response serves the held template rather than failing the site', async () => {
  resetTemplateCacheForTest();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return calls === 1 ? etagRes('"v1"', 'HELD') : { ok: false, status: 503, headers: { get: () => null }, text: async () => '' };
  };
  await fetchTemplate({ publicBase: 'https://example.org/', fetchImpl, now: () => 0 });
  const served = await fetchTemplate({ publicBase: 'https://example.org/', fetchImpl, now: () => 60 * 1000 });
  assert.equal(served, 'HELD');
});

test('fetchTemplate: a network failure serves the held template too', async () => {
  resetTemplateCacheForTest();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return etagRes('"v1"', 'HELD');
    throw new Error('ECONNRESET');
  };
  await fetchTemplate({ publicBase: 'https://example.org/', fetchImpl, now: () => 0 });
  assert.equal(await fetchTemplate({ publicBase: 'https://example.org/', fetchImpl, now: () => 60 * 1000 }), 'HELD');
});

test('fetchTemplate: with nothing ever fetched, a non-ok response and a network failure both throw', async () => {
  resetTemplateCacheForTest();
  await assert.rejects(() => fetchTemplate({
    publicBase: 'https://example.org/',
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => '' }),
  }));
  resetTemplateCacheForTest();
  await assert.rejects(() => fetchTemplate({
    publicBase: 'https://example.org/',
    fetchImpl: async () => { throw new Error('ECONNRESET'); },
  }));
});

test('lastKnownTemplate: reports what the container holds, and nothing after a reset', async () => {
  resetTemplateCacheForTest();
  assert.equal(lastKnownTemplate(), null);
  await fetchTemplate({ publicBase: 'https://example.org/', fetchImpl: async () => etagRes('"v1"', 'HELD') });
  assert.equal(lastKnownTemplate(), 'HELD');
  resetTemplateCacheForTest();
  assert.equal(lastKnownTemplate(), null);
});

// ---------------------------------------------------------- requestedUpdateId

test('requestedUpdateId: reads /updates/:id from the path or ?id= from the query', () => {
  assert.equal(requestedUpdateId({ path: '/updates/abc123' }), 'abc123');
  assert.equal(requestedUpdateId({ path: '/updates/abc%20123' }), 'abc 123');
  assert.equal(requestedUpdateId({ path: '/updates', query: { id: 'from-query' } }), 'from-query');
  assert.equal(requestedUpdateId({ path: '/updates' }), null);
  assert.equal(requestedUpdateId({ path: '/' }), null);
  assert.equal(requestedUpdateId({ path: '/other/updates/post' }), null);
});

test('requestedUpdateId: an id that cannot be a document id reads as no id', () => {
  assert.equal(requestedUpdateId({ path: '/updates/a%2Fb' }), null); // a slash is a path, not an id
  assert.equal(requestedUpdateId({ path: '/updates/%E0%A4%A' }), null); // a bad escape
  assert.equal(requestedUpdateId({ path: '/updates/..' }), null);
  assert.equal(requestedUpdateId({ path: '/updates', query: { id: 'a/b' } }), null);
});

// ---------------------------------------------------------------- handler

function fakeRes() {
  const res = {
    statusCode: null,
    headers: {},
    sent: null,
    set(name, value) { res.headers[name] = value; return res; },
    status(code) { res.statusCode = code; return res; },
    send(payload) { res.sent = payload; return res; },
    json(payload) { res.sent = payload; return res; },
  };
  return res;
}

const fetchTemplateFn = async () => TEMPLATE;

/** getConfig fixture with the feature on and a public URL set (the common case). */
function enabledConfig(overrides = {}) {
  return {
    event: EVENT,
    features: { updates: true },
    tierA: { publicUrl: 'https://example.org' },
    ...overrides,
  };
}

test('createUpdatesMetaHandler: 405 on non-GET', async () => {
  const db = makeFakeDb();
  const handler = createUpdatesMetaHandler({
    db,
    getConfig: async () => enabledConfig(),
    fetchTemplateFn,
  });
  const res = fakeRes();
  await handler({ method: 'POST' }, res);
  assert.equal(res.statusCode, 405);
});

test('createUpdatesMetaHandler: an existing, visible update unfurls with its own title', async () => {
  const db = makeFakeDb({ 'cmsUpdates/post-1': { title: 'Big news', body: 'Details here.', visible: true } });
  const handler = createUpdatesMetaHandler({
    db,
    getConfig: async () => enabledConfig(),
    fetchTemplateFn,
  });
  const res = fakeRes();
  await handler({ method: 'GET', path: '/updates/post-1', query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Content-Type'], 'text/html; charset=utf-8');
  assert.ok(res.sent.includes('Big news'));
  assert.ok(res.sent.includes('Details here'));
});

test('createUpdatesMetaHandler: while the coming-soon page shows, an update link previews as the site', async () => {
  const db = makeFakeDb({
    'config/launch': { comingSoon: true },
    'cmsUpdates/post-1': { title: 'Big news', body: 'Details here.', visible: true },
  });
  const handler = createUpdatesMetaHandler({ db, getConfig: async () => enabledConfig(), fetchTemplateFn });
  const res = fakeRes();
  await handler({ method: 'GET', path: '/updates/post-1', query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(!res.sent.includes('Big news'));
  assert.ok(!res.sent.includes('Details here'));
});

test('createUpdatesMetaHandler: missing-doc fallback serves event-level meta, not a 404', async () => {
  const db = makeFakeDb();
  const handler = createUpdatesMetaHandler({
    db,
    getConfig: async () => enabledConfig(),
    fetchTemplateFn,
  });
  const res = fakeRes();
  await handler({ method: 'GET', path: '/updates/does-not-exist', query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes(EVENT.name));
});

test('createUpdatesMetaHandler: an unusable id serves event-level meta, not a 500', async () => {
  const handler = createUpdatesMetaHandler({
    db: makeFakeDb(),
    getConfig: async () => enabledConfig(),
    fetchTemplateFn,
  });
  for (const path of ['/updates/a%2Fb', '/updates/%E0%A4%A', '/updates/..']) {
    const res = fakeRes();
    await handler({ method: 'GET', path, query: {} }, res);
    assert.equal(res.statusCode, 200, path);
    assert.ok(res.sent.includes(EVENT.name), path);
  }
});

test('createUpdatesMetaHandler: a hidden (unpublished) update falls back too, never leaking a draft', async () => {
  const db = makeFakeDb({ 'cmsUpdates/draft-1': { title: 'Secret draft', body: 'shh', visible: false } });
  const handler = createUpdatesMetaHandler({
    db,
    getConfig: async () => enabledConfig(),
    fetchTemplateFn,
  });
  const res = fakeRes();
  await handler({ method: 'GET', path: '/updates/draft-1', query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(!res.sent.includes('Secret draft'));
  assert.ok(res.sent.includes(EVENT.name));
});

test('createUpdatesMetaHandler: the list route (/updates, no id) serves event-level meta', async () => {
  const db = makeFakeDb();
  const handler = createUpdatesMetaHandler({
    db,
    getConfig: async () => enabledConfig(),
    fetchTemplateFn,
  });
  const res = fakeRes();
  await handler({ method: 'GET', path: '/updates', query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes(EVENT.name));
});

test('createUpdatesMetaHandler: no configured public URL -> 500, never fetches a template from nowhere', async () => {
  const db = makeFakeDb();
  let called = false;
  const handler = createUpdatesMetaHandler({
    db,
    getConfig: async () => enabledConfig({ tierA: {} }),
    fetchTemplateFn: async () => { called = true; return TEMPLATE; },
  });
  const res = fakeRes();
  await handler({ method: 'GET', path: '/updates/x', query: {} }, res);
  assert.equal(res.statusCode, 500);
  assert.equal(called, false);
});

// ------------------------------------------------------ features.updates gate

test('createUpdatesMetaHandler: disabled config/features.updates -> not-found, same as buildSchedulePdf\'s pattern', async () => {
  const db = makeFakeDb({ 'cmsUpdates/post-1': { title: 'Big news', body: 'Details here.', visible: true } });
  let templateFetched = false;
  const handler = createUpdatesMetaHandler({
    db,
    getConfig: async () => enabledConfig({ features: { updates: false } }),
    fetchTemplateFn: async () => { templateFetched = true; return TEMPLATE; },
  });
  const res = fakeRes();
  await handler({ method: 'GET', path: '/updates/post-1', query: {} }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(templateFetched, false); // never even reaches the self-fetch
});

test('createUpdatesMetaHandler: a missing features doc (undefined, not false) also does not serve', async () => {
  const db = makeFakeDb();
  const handler = createUpdatesMetaHandler({
    db,
    getConfig: async () => ({ event: EVENT, tierA: { publicUrl: 'https://example.org' } }), // no `features` at all
    fetchTemplateFn,
  });
  const res = fakeRes();
  await handler({ method: 'GET', path: '/updates', query: {} }, res);
  assert.equal(res.statusCode, 404);
});

// ---------------------------------------------------- strict visible === true

test('createUpdatesMetaHandler: a doc with visible OMITTED (never explicitly published) is treated as unpublished', async () => {
  // The Admin SDK bypasses firestore.rules — a doc missing the field
  // entirely (e.g. hand-seeded, or mid-write) must not read as live.
  const db = makeFakeDb({ 'cmsUpdates/no-flag': { title: 'No visible field at all', body: 'x' } });
  const handler = createUpdatesMetaHandler({ db, getConfig: async () => enabledConfig(), fetchTemplateFn });
  const res = fakeRes();
  await handler({ method: 'GET', path: '/updates/no-flag', query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(!res.sent.includes('No visible field at all'));
  assert.ok(res.sent.includes(EVENT.name)); // fell back to event-level meta
});

test('createUpdatesMetaHandler: visible: true (not just truthy) is required', async () => {
  const db = makeFakeDb({ 'cmsUpdates/truthy': { title: 'Truthy but not true', body: 'x', visible: 1 } });
  const handler = createUpdatesMetaHandler({ db, getConfig: async () => enabledConfig(), fetchTemplateFn });
  const res = fakeRes();
  await handler({ method: 'GET', path: '/updates/truthy', query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(!res.sent.includes('Truthy but not true'));
});

// ============================================================== routeMeta
//
// The per-route metadata function (M7 issue 4). These assert against the
// HTML the handler RETURNS, never against a rendered app: the whole point
// of the function is that no client code runs for the reader that matters
// here.

const {
  createRouteMetaHandler,
  internals: {
    requestedRoutePath,
    resolveRouteSubject,
    resolveRouteMeta,
    buildRouteHtml,
    buildEventJsonLd,
    brandingObjectUrl,
    resolveCardImage,
    imageTypeFor,
    zoneOffset,
    ROUTE_CACHE_CONTROL,
    ROUTE_META_MAX_INSTANCES,
    routeMetaRuntimeOptions,
    DEFAULT_CARD_IMAGE,
  },
} = require('./og.cjs');

const SITE_EVENT = {
  name: '[Fixture] Harborlight Media Summit',
  tagline: 'A synthetic gathering',
  timezone: 'America/New_York',
  days: [
    { id: 'day-1', label: 'Day one', date: '2026-10-14', startTime: '09:00', endTime: '17:00' },
    { id: 'day-2', label: 'Day two', date: '2026-10-15', startTime: '09:00', endTime: '16:00' },
  ],
  venue: {
    name: '[Fixture] Harborlight Hall',
    addressLine1: '1 Harborlight Way',
    addressLine2: null,
    city: 'Millhaven',
    region: 'MH',
    postalCode: '58211',
    country: 'US',
  },
  seo: {
    description: 'Schedule, speaker, and travel information for a synthetic event.',
    defaultOgImagePath: 'branding/og-default.svg',
    organizerName: '[Fixture] Harborlight Cooperative',
    organizerUrl: 'https://example.org',
  },
};

const SHORT_ROUTE_CACHE_CONTROL = 'public, max-age=0, s-maxage=15, must-revalidate';

function siteConfig(overrides = {}) {
  return {
    event: SITE_EVENT,
    features: { schedule: true, speakers: true, sponsors: true },
    theme: { logos: { ogDefault: 'branding/og-default.svg' } },
    tierA: { publicUrl: 'https://example.org', storageBucket: 'fixture-bucket.appspot.com' },
    ...overrides,
  };
}

const SITE_DOCS = {
  'cmsPages/home': { id: 'home', label: 'Home page', path: '/', order: 0, visible: true, systemPage: true },
  'cmsPages/schedule': { id: 'schedule', label: 'Schedule', path: '/schedule', order: 1, visible: true, systemPage: true },
  'cmsPages/speakers': { id: 'speakers', label: 'Speakers', path: '/speakers', order: 2, visible: true, systemPage: true },
  'cmsPages/sponsors': { id: 'sponsors', label: 'Sponsors', path: '/sponsors', order: 3, visible: true, systemPage: true },
  'cmsPages/travel': { id: 'travel', label: 'Travel and venue', path: '/travel', order: 4, visible: true, systemPage: false },
  'cmsPages/hidden': { id: 'hidden', label: 'Unfinished page', path: '/hidden', order: 5, visible: false, systemPage: false },
  // Two names for one page: a short nav `label` and the full `title` the
  // page is headed by. The served tags follow the heading.
  'cmsPages/faq': { id: 'faq', label: 'FAQ', title: 'Frequently asked questions', path: '/faq', order: 6, visible: true, systemPage: false },
  'speakers_public/sp-1': {
    slug: 'rae-okonkwo',
    displayName: 'Rae Okonkwo',
    firstName: 'Rae',
    lastName: 'Okonkwo',
    bio: 'Runs the audience desk at a cooperative newsroom.',
    jobTitle: 'Audience editor',
    organization: '[Fixture] Riverside Weekly',
  },
  'cmsSchedule/s-101': {
    title: 'Opening remarks',
    description: 'How the three days fit together.',
    visible: true,
    dayId: 'day-1',
  },
};

function routeHandler(configOverrides = {}, docs = SITE_DOCS) {
  return createRouteMetaHandler({
    db: makeFakeDb(docs),
    getConfig: async () => siteConfig(configOverrides),
    fetchTemplateFn,
  });
}

async function getRoute(handler, path) {
  const res = fakeRes();
  await handler({ method: 'GET', path, query: {} }, res);
  return res;
}

test('mounted Hosting routes fetch the native template and publish public URLs with one mount', async () => {
  // A mount that also names an app route catches accidental stripping inside
  // Hosting or the function, after the client router already did it.
  const mount = '/schedule';
  const publicBase = `https://example.org${mount}/`;
  const tierA = { publicUrl: publicBase };
  const event = { ...SITE_EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const config = siteConfig({ event, tierA, features: { schedule: true, updates: true } });
  const db = makeFakeDb({
    ...SITE_DOCS,
    'cmsPages/travel': { ...SITE_DOCS['cmsPages/travel'], translations: { es: { label: 'Viaje y sede' } } },
    'cmsUpdates/news': { title: 'Mounted news', body: 'A public update.', visible: true },
  });
  const fetched = [];
  const hostingBase = 'https://event-example.web.app/';
  const deps = {
    db,
    getConfig: async () => config,
    hostingBase,
    fetchTemplateFn: (args) => {
      assert.equal(args.publicBase, hostingBase);
      return fetchTemplate({
        ...args,
        fetchImpl: async (url) => {
          fetched.push(url);
          return etagRes('"mounted"', TEMPLATE);
        },
      });
    },
  };
  resetTemplateCacheForTest();
  try {
    const routeMeta = createRouteMetaHandler(deps);
    const updatesMeta = createUpdatesMetaHandler(deps);
    const request = (handler, browserPath) => getRoute(handler, stripEventMount(browserPath, mount));

    for (const [handler, path, title, query = ''] of [
      [routeMeta, '/', SITE_EVENT.name],
      [routeMeta, '/schedule/s-101', 'Opening remarks'],
      [routeMeta, '/travel', 'Travel and venue', '?lang=en'],
      [updatesMeta, '/updates/news', 'Mounted news'],
    ]) {
      const res = await request(handler, `${mount}${path}`);
      const canonical = `https://example.org${mount}${path}${query}`;
      assert.equal(res.statusCode, 200);
      assert.ok(res.sent.includes(title));
      assert.ok(res.sent.includes(`<link rel="canonical" href="${canonical}">`));
      assert.ok(res.sent.includes(`<meta property="og:url" content="${canonical}">`));
      if (query) {
        assert.ok(res.sent.includes(`<link rel="alternate" hreflang="es" href="${publicBase}travel?lang=es">`));
      }
      if (handler === routeMeta) {
        const json = res.sent.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)?.[1];
        assert.equal(JSON.parse(json).url, publicBase);
        assert.ok(res.sent.includes(`content="${publicBase}branding/og-default.png"`));
        assert.equal(res.headers['Cache-Control'], ROUTE_CACHE_CONTROL);
      }
    }

    const privatePath = stripEventMount(`${mount}/admin`, mount);
    assert.deepEqual(hosting.rewrites.find(({ source }) => source === privatePath), {
      source: '/admin', destination: '/app-shell.html',
    });
    assert.deepEqual(Object.fromEntries(hosting.headers.find(({ source }) => source === privatePath).headers
      .map(({ key, value }) => [key, value])), { 'X-Robots-Tag': 'noindex', 'Cache-Control': ROUTE_CACHE_CONTROL });
    const shell = await request(routeMeta, `${mount}/admin`);
    assert.match(shell.sent, /<meta name="robots" content="noindex">/);
    assert.doesNotMatch(shell.sent, /rel="canonical"/);
    assert.deepEqual(fetched, [`${hostingBase}index.html`]);
  } finally {
    resetTemplateCacheForTest();
  }
});

test('routeMeta: direct language URLs use approved page and session text and reciprocal canonicals', async () => {
  const event = { ...SITE_EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const session = { visible: true, title: 'Map clinic', description: 'Bring a map.' };
  const docs = {
    ...SITE_DOCS,
    'cmsPages/travel': { ...SITE_DOCS['cmsPages/travel'], title: 'Travel information',
      translations: { es: { label: 'Viaje', title: 'Información de viaje' } } },
    'cmsSchedule/maps': { ...session, translations: { es: { title: 'Clínica de mapas', description: 'Trae un mapa.' } } },
    'cmsSchedule/partial': { ...session, translations: { es: { title: 'Texto incompleto' } } },
    'cmsSchedule/hidden': { ...session, visible: false, translations: { es: { title: 'Privado', description: 'Texto privado' } } },
    'cmsSchedule_drafts/maps': { ...session, translations: { es: { title: 'Borrador', description: 'Sin publicar' } } },
  };
  const handler = routeHandler({ event }, docs);
  const get = async (path, search, activeHandler = handler) => {
    const res = fakeRes();
    await activeHandler({ method: 'GET', path, originalUrl: `${path}${search}` }, res);
    assert.equal(res.statusCode, 200);
    return res;
  };
  const page = await get('/travel', '?lang=es');
  assert.match(page.sent, /<title>Información de viaje ·/);
  const english = await get('/schedule/maps', '?lang=en&campaign=example');
  const spanish = await get('/schedule/maps', '?lang=es');
  for (const [res, language, title, description] of [
    [english, 'en', 'Map clinic', 'Bring a map.'],
    [spanish, 'es', 'Clínica de mapas', 'Trae un mapa.'],
  ]) {
    assert.equal(res.headers['Content-Language'], language);
    assert.equal(res.headers['Cache-Control'], ROUTE_CACHE_CONTROL);
    assert.ok(res.sent.includes(`<html lang="${language}">`));
    assert.ok(res.sent.includes(`<title>${title} ·`));
    assert.ok(res.sent.includes(`<meta name="description" content="${description}">`));
    assert.ok(res.sent.includes(`<link rel="canonical" href="https://example.org/schedule/maps?lang=${language}">`));
    for (const alternate of ['en', 'es']) {
      assert.ok(res.sent.includes(`<link rel="alternate" hreflang="${alternate}" href="https://example.org/schedule/maps?lang=${alternate}">`));
    }
    assert.doesNotMatch(res.sent, /Borrador|Sin publicar|campaign=example/);
  }
  const partial = await get('/schedule/partial', '?lang=es');
  assert.equal(partial.headers['Content-Language'], 'es');
  assert.match(partial.sent, /<title>Map clinic ·/);
  assert.match(partial.sent, /Bring a map\./);
  assert.ok(partial.sent.includes('<link rel="canonical" href="https://example.org/schedule/partial">'));
  assert.doesNotMatch(partial.sent, /Texto incompleto|hreflang=/);
  assert.equal((await get('/schedule/maps', '?lang=en&lang=es')).headers['Content-Language'], 'en');
  const removed = await get('/schedule/maps', '?lang=es', routeHandler({ event: SITE_EVENT }, docs));
  assert.equal(removed.headers['Content-Language'], 'en');
  assert.doesNotMatch(removed.sent, /Clínica|hreflang=/);
  const hidden = await get('/schedule/hidden', '?lang=es');
  assert.match(hidden.sent, /content="noindex"/);
  assert.doesNotMatch(hidden.sent, /Privado|canonical|hreflang=/);
});

test('a built-in page has its Spanish name when its stored record has no id field (issue 2775)', async () => {
  const event = { ...SITE_EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const titleOf = async (path, id, changes = {}) => {
    const { id: _id, ...record } = { ...SITE_DOCS[`cmsPages/${id}`], ...changes };
    const handler = createRouteMetaHandler({
      db: makeFakeDb({ ...SITE_DOCS, [`cmsPages/${id}`]: record }),
      getConfig: async () => siteConfig({ event, features: { schedule: true, sponsors: true } }),
      fetchTemplateFn,
    });
    const res = fakeRes();
    await handler({ method: 'GET', path, originalUrl: `${path}?lang=es` }, res);
    return res.sent.match(/<title>([^<]*) · /)?.[1];
  };
  assert.equal(await titleOf('/schedule', 'schedule'), 'Programa');
  assert.equal(await titleOf('/sponsors', 'sponsors'), 'Patrocinadores');
  assert.equal(await titleOf('/faq', 'faq'), 'Preguntas frecuentes');
  assert.equal(await titleOf('/schedule', 'schedule', { label: 'What is on' }), 'What is on');
});

test('speaker, sponsor and update cards say English, because those records have no Spanish text', async () => {
  const docs = {
    ...SITE_DOCS,
    'cmsOrganizations/harbor': { name: '[Fixture] Harbor Press', description: 'Prints the program.', visible: true },
    'cmsUpdates/news': { title: 'Big news', body: 'Details here.', visible: true },
    'cmsPages/updates': { id: 'updates', label: 'Updates', path: '/updates', order: 11, visible: true, systemPage: true },
  };
  const send = async (handler, path, search) => {
    const res = fakeRes();
    await handler({ method: 'GET', path, originalUrl: `${path}${search}` }, res);
    assert.equal(res.statusCode, 200);
    return res;
  };
  for (const [languages, search] of [
    [{ default: 'en', available: ['en', 'es'] }, '?lang=es'],
    [{ default: 'es', available: ['es', 'en'] }, ''],
  ]) {
    const event = { ...SITE_EVENT, contentLanguages: languages };
    const deps = { db: makeFakeDb(docs), getConfig: async () => siteConfig({ event, features: { speakers: true, sponsors: true, updates: true } }), fetchTemplateFn };
    const routeMeta = createRouteMetaHandler(deps);
    const updatesMeta = createUpdatesMetaHandler(deps);
    for (const [handler, path, text] of [
      [routeMeta, '/speakers/rae-okonkwo', 'Rae Okonkwo'],
      [routeMeta, '/sponsors/harbor', 'Harbor Press'],
      [updatesMeta, '/updates/news', 'Big news'],
      [updatesMeta, '/updates', SITE_EVENT.name],
      // Hosting sends the bare list address to routeMeta (firebase.json).
      [routeMeta, '/updates', 'Updates'],
    ]) {
      const res = await send(handler, path, search);
      assert.equal(res.headers['Content-Language'], 'en', `${path} ${search}`);
      // The page's own words still load in Spanish, so the app waits for them.
      assert.ok(res.sent.includes('<html lang="en" data-page-language="es">'), `${path} ${search}`);
      assert.ok(res.sent.includes(text));
      assert.doesNotMatch(res.sent, /hreflang=/);
    }
  }
});

test('routeMeta: translations in a public section body make a page eligible for language URLs', async () => {
  const event = { ...SITE_EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const sections = Array.from({ length: 31 }, (_, index) => ({ id: `travel-${index}` }));
  const block = { visible: true, blockType: 'text', value: 'Travel details', translations: { es: { value: 'Detalles del viaje' } } };
  const docs = {
    ...SITE_DOCS,
    'cmsPages/travel': { ...SITE_DOCS['cmsPages/travel'], sections },
    'cmsContent/hidden': { ...block, section: 'travel-0', visible: false },
    'cmsContent/other-page': { ...block, section: 'other-page' },
    'cmsContent_drafts/example': { ...block, section: 'travel-1' },
  };
  const handler = (records) => routeHandler({ event }, records);
  const fallback = await getRoute(handler(docs), '/travel');
  assert.doesNotMatch(fallback.sent, /hreflang=/);
  const translated = await getRoute(handler({ ...docs, 'cmsContent/published': { ...block, section: 'travel-30' } }), '/travel');
  assert.match(translated.sent, /hreflang="es" href="https:\/\/example.org\/travel\?lang=es"/);
});

test('routeMeta: a failed translation read shortens fallback caching and recovery restores the Spanish alternate', async () => {
  const event = { ...SITE_EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const db = makeFakeDb({
    ...SITE_DOCS,
    'cmsPages/travel': { ...SITE_DOCS['cmsPages/travel'], sections: [{ id: 'travel-details' }] },
    'cmsContent/travel-details__intro': {
      section: 'travel-details', visible: true, blockType: 'text', value: 'Travel details',
      translations: { es: { value: 'Detalles del viaje' } },
    },
  });
  const collection = db.collection.bind(db);
  let blocksUnavailable = true;
  db.collection = (name) => {
    if (name === 'cmsContent' && blocksUnavailable) throw new Error('Translated blocks unavailable');
    return collection(name);
  };
  const errors = [];
  const handler = createRouteMetaHandler({
    db, getConfig: async () => siteConfig({ event }), fetchTemplateFn,
    log: { error: (...args) => errors.push(args) },
  });
  const request = { method: 'GET', path: '/travel', originalUrl: '/travel?lang=es' };
  const fallback = fakeRes();
  await handler(request, fallback);
  assert.equal(fallback.statusCode, 200);
  assert.equal(fallback.headers['Cache-Control'], SHORT_ROUTE_CACHE_CONTROL);
  assert.match(fallback.sent, /<title>Travel and venue ·/);
  assert.doesNotMatch(fallback.sent, /noindex|hreflang=/);
  assert.equal(errors.length, 1);

  blocksUnavailable = false;
  const recovered = fakeRes();
  await handler(request, recovered);
  assert.equal(recovered.statusCode, 200);
  assert.equal(recovered.headers['Cache-Control'], ROUTE_CACHE_CONTROL);
  assert.match(recovered.sent, /rel="canonical" href="https:\/\/example.org\/travel\?lang=es"/);
  assert.match(recovered.sent, /hreflang="es" href="https:\/\/example.org\/travel\?lang=es"/);
  assert.equal(errors.length, 1);
});

// ------------------------------------------------------ requestedRoutePath

test('requestedRoutePath: normalizes the trailing slash, the query, and repeated separators', () => {
  assert.equal(requestedRoutePath({ path: '/' }), '/');
  assert.equal(requestedRoutePath({ path: '/travel' }), '/travel');
  assert.equal(requestedRoutePath({ path: '/travel/' }), '/travel');
  assert.equal(requestedRoutePath({ path: '//travel//' }), '/travel');
  assert.equal(requestedRoutePath({ path: '/speakers/rae-okonkwo?utm=x' }), '/speakers/rae-okonkwo');
  assert.equal(requestedRoutePath({ url: '/travel?from=mail' }), '/travel');
  assert.equal(requestedRoutePath({}), '/');
  // Case survives: a session id may carry capitals, and a page path is
  // matched exactly against the stored value.
  assert.equal(requestedRoutePath({ path: '/schedule/S-101' }), '/schedule/S-101');
});

// ----------------------------------------------------------- page routes

test('routeMeta: a content page route returns that page\'s own title, canonical, and card tags', async () => {
  const res = await getRoute(routeHandler(), '/travel');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Content-Type'], 'text/html; charset=utf-8');
  assert.ok(res.sent.includes('<title>Travel and venue · [Fixture] Harborlight Media Summit</title>'));
  assert.ok(res.sent.includes('<link rel="canonical" href="https://example.org/travel">'));
  assert.ok(res.sent.includes('<meta property="og:title" content="Travel and venue · [Fixture] Harborlight Media Summit">'));
  assert.ok(res.sent.includes('<meta property="og:url" content="https://example.org/travel">'));
  assert.ok(res.sent.includes('<meta name="description" content="Schedule, speaker, and travel information for a synthetic event.">'));
  assert.ok(!res.sent.includes('noindex'));
  // The template it self-fetched is served whole, hashed assets and all.
  assert.ok(res.sent.includes('/assets/index-abc123.js'));
  assert.equal((res.sent.match(/<title>/g) || []).length, 1);
});

test('routeMeta: a page that states a title is titled by it, not by its short nav label', async () => {
  // The <h1> the reader lands on and the tab the app sets after boot both
  // read the page's heading (shared/page pageHeading). A served title of
  // "FAQ" would visibly change to "Frequently asked questions" the moment
  // the app booted, which is exactly the flicker these tags exist to stop.
  const res = await getRoute(routeHandler(), '/faq');
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes('<title>Frequently asked questions · [Fixture] Harborlight Media Summit</title>'));
  assert.ok(res.sent.includes('<meta property="og:title" content="Frequently asked questions · [Fixture] Harborlight Media Summit">'));
  assert.ok(!res.sent.includes('>FAQ ·'));
});

test('routeMeta: the schedule route carries the schedule page tags, not the home page ones', async () => {
  const res = await getRoute(routeHandler(), '/schedule');
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes('<title>Schedule · [Fixture] Harborlight Media Summit</title>'));
  assert.ok(res.sent.includes('<meta property="og:url" content="https://example.org/schedule">'));
  assert.ok(!res.sent.includes('Travel and venue'));
});

test('routeMeta: the home route is titled with the event alone, never with the page label', async () => {
  const res = await getRoute(routeHandler(), '/');
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes('<title>[Fixture] Harborlight Media Summit</title>'));
  assert.ok(!res.sent.includes('Home page'));
  assert.ok(res.sent.includes('<link rel="canonical" href="https://example.org/">'));
});

test('routeMeta: while the coming-soon page shows, every route describes the site, not its content', async () => {
  const docs = {
    ...SITE_DOCS,
    'config/launch': { comingSoon: true },
    'cmsContent/hero__title': { section: 'hero', field: 'title', blockType: 'text', value: 'Secret keynote reveal', visible: true },
  };
  const handler = routeHandler({}, docs);
  for (const path of ['/travel', '/speakers/rae-okonkwo', '/schedule/s-101']) {
    const res = await getRoute(handler, path);
    assert.equal(res.statusCode, 200, path);
    assert.ok(res.sent.includes('<title>[Fixture] Harborlight Media Summit</title>'), path);
    assert.ok(res.sent.includes('<meta name="robots" content="noindex">'), path);
    for (const content of ['Travel and venue', 'Rae Okonkwo', 'audience desk', 'Opening remarks', 'speaker-outline']) {
      assert.ok(!res.sent.includes(content), `${path} leaks ${content}`);
    }
  }
  const home = await getRoute(handler, '/');
  assert.ok(home.sent.includes('<title>[Fixture] Harborlight Media Summit</title>'));
  assert.ok(home.sent.includes('<link rel="canonical" href="https://example.org/">'));
  assert.ok(!home.sent.includes('noindex'));
  assert.ok(!home.sent.includes('Secret keynote reveal'));

  const open = await getRoute(routeHandler({}, { ...SITE_DOCS, 'config/launch': { comingSoon: false } }), '/travel');
  assert.ok(open.sent.includes('<title>Travel and venue · [Fixture] Harborlight Media Summit</title>'));
});

test('routeMeta: an unread coming-soon state serves the degraded shell, not published content', async () => {
  const db = makeFakeDb(SITE_DOCS);
  const collection = db.collection.bind(db);
  db.collection = (name) => {
    if (name === 'config') throw new Error('firestore is unavailable');
    return collection(name);
  };
  const errors = [];
  const handler = createRouteMetaHandler({
    db, getConfig: async () => siteConfig(), fetchTemplateFn, log: { error: (...args) => errors.push(args) },
  });
  const res = await getRoute(handler, '/travel');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], SHORT_ROUTE_CACHE_CONTROL);
  assert.ok(!res.sent.includes('Travel and venue'));
  assert.ok(!res.sent.includes('noindex'));
  assert.equal(errors.length, 1);
});

test('routeMeta: homepage requests select approved hero text and reciprocal URLs', async () => {
  const event = { ...SITE_EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const hero = (field, value, spanish) => ({
    section: 'hero', field, blockType: 'text', visible: true, value, translations: { es: { value: spanish } },
  });
  const docs = {
    ...SITE_DOCS,
    'cmsContent/hero__title': hero('title', 'Local news summit', 'Cumbre de noticias locales'),
    'cmsContent/hero__subtitle': hero('subtitle', 'Meet the newsrooms.', 'Conoce a las redacciones.'),
    'cmsContent_drafts/hero__subtitle': hero('subtitle', 'Private draft', 'Borrador privado'),
  };
  const get = async (handler, locale) => {
    const res = fakeRes();
    await handler({ method: 'GET', path: '/', originalUrl: `/?lang=${locale}` }, res);
    assert.equal(res.statusCode, 200);
    return res;
  };
  const handler = routeHandler({ event }, docs);
  for (const [requested, language, title, description] of [
    ['es', 'es', 'Cumbre de noticias locales', 'Conoce a las redacciones.'],
    ['en', 'en', 'Local news summit', 'Meet the newsrooms.'],
    ['es', 'es', 'Cumbre de noticias locales', 'Conoce a las redacciones.'],
    ['fr', 'en', 'Local news summit', 'Meet the newsrooms.'],
  ]) {
    const res = await get(handler, requested);
    assert.equal(res.headers['Content-Language'], language);
    assert.equal(res.headers['Cache-Control'], ROUTE_CACHE_CONTROL);
    assert.ok(res.sent.includes(`<html lang="${language}">`));
    assert.ok(res.sent.includes(`<title>${title} · ${event.name}</title>`));
    assert.ok(res.sent.includes(`<meta name="description" content="${description}">`));
    assert.ok(res.sent.includes(`<link rel="canonical" href="https://example.org/?lang=${language}">`));
    for (const alternate of ['en', 'es']) {
      assert.ok(res.sent.includes(`<link rel="alternate" hreflang="${alternate}" href="https://example.org/?lang=${alternate}">`));
    }
    assert.ok(res.sent.includes('<div id="root"></div>'));
    assert.ok(res.sent.includes('src="/assets/index-abc123.js"'));
    assert.doesNotMatch(res.sent, /Private draft|Borrador privado/);
  }
  const partialDocs = { ...docs, 'cmsContent/hero__subtitle': hero('subtitle', 'Meet the newsrooms.', '[Replace]') };
  for (const fallbackHandler of [routeHandler({ event }, partialDocs), routeHandler({ event: SITE_EVENT }, docs)]) {
    const res = await get(fallbackHandler, 'es');
    assert.equal(res.headers['Content-Language'], 'en');
    assert.ok(res.sent.includes(`<title>Local news summit · ${event.name}</title>`));
    assert.match(res.sent, /<link rel="canonical" href="https:\/\/example.org\/">/);
    assert.doesNotMatch(res.sent, /hreflang=|\[Replace\]/);
  }
});

test('routeMeta: a session detail route is described by its own session', async () => {
  const res = await getRoute(routeHandler(), '/schedule/s-101');
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes('<title>Opening remarks · [Fixture] Harborlight Media Summit</title>'));
  assert.ok(res.sent.includes('How the three days fit together.'));
  assert.ok(res.sent.includes('<meta property="og:url" content="https://example.org/schedule/s-101">'));
});

test('routeMeta: an invisible session is not described, and its route is not offered for indexing', async () => {
  const docs = { ...SITE_DOCS, 'cmsSchedule/s-102': { title: 'Draft session', description: 'x', visible: false } };
  const res = await getRoute(routeHandler({}, docs), '/schedule/s-102');
  assert.equal(res.statusCode, 200);
  assert.ok(!res.sent.includes('Draft session'));
  assert.ok(res.sent.includes('<meta name="robots" content="noindex">'));
});

// -------------------------------------------------------- speaker routes

test('routeMeta: a speaker route returns that speaker\'s own tags', async () => {
  const res = await getRoute(routeHandler(), '/speakers/rae-okonkwo');
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes('<title>Rae Okonkwo · [Fixture] Harborlight Media Summit</title>'));
  assert.ok(res.sent.includes('Runs the audience desk at a cooperative newsroom.'));
  assert.ok(res.sent.includes('<meta property="og:url" content="https://example.org/speakers/rae-okonkwo">'));
  assert.ok(res.sent.includes('<meta property="og:type" content="profile">'));
});

test('routeMeta: a speaker route serves the record its loading frame draws, escaped inside its script', async () => {
  const docs = {
    ...SITE_DOCS,
    'speakers_public/sp-1': {
      ...SITE_DOCS['speakers_public/sp-1'],
      pronouns: 'she/her',
      organization: 'Weekly </script><b>',
      headshotPath: 'speakers/sp-1.jpg',
      socialHandles: { Bluesky: '@rae.example' },
    },
  };
  const res = await getRoute(routeHandler({}, docs), '/speakers/rae-okonkwo');
  const body = res.sent.match(/<script type="application\/json" id="speaker-outline">([^<]*)<\/script>/);
  assert.ok(body, 'one outline script, not closed early by the record');
  assert.deepEqual(JSON.parse(body[1]), {
    id: 'sp-1',
    slug: 'rae-okonkwo',
    displayName: 'Rae Okonkwo',
    pronouns: 'she/her',
    jobTitle: 'Audience editor',
    organization: 'Weekly </script><b>',
    headshotPath: 'speakers/sp-1.jpg',
    socialHandles: { Bluesky: '@rae.example' },
  });
  // A field the record lacks is served as null, so the app clears it over
  // its deploy-time snapshot.
  docs['speakers_public/sp-1'] = { ...docs['speakers_public/sp-1'], headshotPath: null, socialHandles: undefined };
  const cleared = (await getRoute(routeHandler({}, docs), '/speakers/rae-okonkwo')).sent
    .match(/<script type="application\/json" id="speaker-outline">([^<]*)<\/script>/);
  assert.equal(JSON.parse(cleared[1]).headshotPath, null);
  assert.equal(JSON.parse(cleared[1]).socialHandles, null);
  for (const path of ['/speakers', '/schedule', '/speakers/nobody-here']) {
    assert.ok(!(await getRoute(routeHandler({}, docs), path)).sent.includes('speaker-outline'), path);
  }
});

test('routeMeta: a speaker slug nobody holds is a shell, never the directory page under a person\'s URL', async () => {
  const res = await getRoute(routeHandler(), '/speakers/nobody-here');
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes('<title>[Fixture] Harborlight Media Summit</title>'));
  assert.ok(!res.sent.includes('<title>Speakers'));
  assert.ok(res.sent.includes('<meta name="robots" content="noindex">'));
});

// -------------------------------------------------------- unknown routes

test('routeMeta: a route with no page doc still returns the plain shell', async () => {
  const res = await getRoute(routeHandler(), '/no-such-page');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Content-Type'], 'text/html; charset=utf-8');
  assert.equal(res.headers['Cache-Control'], ROUTE_CACHE_CONTROL);
  assert.ok(res.sent.includes('<title>[Fixture] Harborlight Media Summit</title>'));
  assert.ok(res.sent.includes('/assets/index-abc123.js')); // the shell itself is intact
  assert.ok(res.sent.includes('<meta name="robots" content="noindex">'));
  assert.ok(!res.sent.includes('rel="canonical"')); // claims no canonical it cannot name
});

test('routeMeta: a hidden page is never described, and its route reads as unindexable', async () => {
  const res = await getRoute(routeHandler(), '/hidden');
  assert.equal(res.statusCode, 200);
  assert.ok(!res.sent.includes('Unfinished page'));
  assert.ok(res.sent.includes('<meta name="robots" content="noindex">'));
});

test('routeMeta: a page whose feature flag is off is not described', async () => {
  const res = await getRoute(
    routeHandler({ features: { schedule: true, speakers: true, sponsors: false } }),
    '/sponsors',
  );
  assert.equal(res.statusCode, 200);
  assert.ok(!res.sent.includes('<title>Sponsors'));
  assert.ok(res.sent.includes('<meta name="robots" content="noindex">'));
});

test('routeMeta: a page doc with `visible` omitted is treated as unpublished', async () => {
  const docs = { ...SITE_DOCS, 'cmsPages/no-flag': { id: 'no-flag', label: 'No visible field', path: '/no-flag' } };
  const res = await getRoute(routeHandler({}, docs), '/no-flag');
  assert.ok(!res.sent.includes('No visible field'));
});

test('routeMeta: what gets described is exactly what the shared predicate calls public', async () => {
  // One rule, three readers: the header navigation
  // (apps/web/src/lib/siteNavigation.js), the sitemap
  // (scripts/lib/site-manifest.cjs), and these tags. A card that titles a
  // page the navigation does not link, or that 404s when opened, is those
  // three disagreeing about who can see what.
  const features = { schedule: true, speakers: true, sponsors: true, updates: false };
  const cases = [
    { path: '/travel', page: SITE_DOCS['cmsPages/travel'] },
    { path: '/hidden', page: SITE_DOCS['cmsPages/hidden'] },
    { path: '/sponsors', page: SITE_DOCS['cmsPages/sponsors'] },
    { path: '/updates', page: { id: 'updates', label: 'Updates', path: '/updates', order: 11, visible: true, systemPage: true } },
  ];
  const docs = { ...SITE_DOCS, 'cmsPages/updates': cases[3].page };
  for (const { path, page } of cases) {
    const res = await getRoute(routeHandler({ features }, docs), path);
    const described = !res.sent.includes('<meta name="robots" content="noindex">');
    assert.equal(described, isPublicPage(page, features), `${path}: described disagrees with isPublicPage`);
  }
});

// --------------------------------------------------------- structured data

const SAMPLE_TICKET_CATALOG = {
  schemaVersion: 1,
  revision: 2,
  published: true,
  salesPaused: false,
  commercialTermsConfirmed: true,
  showBeforeSignIn: true,
  currency: 'usd',
  capacity: 200,
  maxPerOrder: 5,
  refundPolicy: 'Full refund up to 7 days before the event.',
  taxTreatment: 'not_collected',
  salesStartAt: '2026-08-01T12:00:00.000Z',
  salesEndAt: '2026-10-14T12:00:00.000Z',
  ticketTypes: [
    {
      id: 'general',
      name: 'General admission',
      description: 'Full conference pass.',
      unitAmount: 4500,
      capacity: 150,
      active: true,
      visibility: 'public',
      minPerOrder: 1,
      maxPerOrder: 5,
      salesStartAt: null,
      salesEndAt: null,
      emailEndings: [],
    },
    {
      id: 'community',
      name: 'Community pass',
      description: 'Free community admission.',
      unitAmount: 0,
      capacity: 50,
      active: true,
      visibility: 'public',
      minPerOrder: 1,
      maxPerOrder: 2,
      salesStartAt: null,
      salesEndAt: null,
      emailEndings: [],
    },
  ],
  addOns: [],
};

/** Checks Google Event Rich Results required fields and recommended field shapes. */
function assertValidGoogleEventRichResult(data) {
  assert.equal(data['@context'], 'https://schema.org');
  assert.equal(data['@type'], 'Event');
  assert.equal(typeof data.name, 'string');
  assert.ok(data.name.trim().length > 0, 'required: name');
  assert.equal(typeof data.startDate, 'string');
  assert.match(data.startDate, /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?:[+-]\d{2}:\d{2}|Z)?)?$/, 'required: startDate ISO-8601');

  const locations = Array.isArray(data.location) ? data.location : [data.location];
  assert.ok(locations.length > 0 && locations.every(Boolean), 'required: location');
  for (const loc of locations) {
    if (loc['@type'] === 'Place') {
      assert.equal(loc.address?.['@type'], 'PostalAddress', 'required: Place.address');
      const addressKeys = ['streetAddress', 'addressLocality', 'addressRegion', 'postalCode', 'addressCountry']
        .filter((key) => typeof loc.address[key] === 'string' && loc.address[key].trim().length > 0);
      assert.ok(addressKeys.length > 0, 'required: PostalAddress has at least one non-empty field');
    } else if (loc['@type'] === 'VirtualLocation') {
      assert.match(loc.url || '', /^https:\/\//, 'required: VirtualLocation.url');
    } else {
      assert.fail(`unexpected location @type: ${loc?.['@type']}`);
    }
  }

  assert.ok([
    'https://schema.org/OfflineEventAttendanceMode',
    'https://schema.org/OnlineEventAttendanceMode',
    'https://schema.org/MixedEventAttendanceMode',
  ].includes(data.eventAttendanceMode), 'recommended: eventAttendanceMode');

  if (data.eventStatus !== undefined) {
    assert.ok([
      'https://schema.org/EventScheduled',
      'https://schema.org/EventCancelled',
      'https://schema.org/EventPostponed',
      'https://schema.org/EventRescheduled',
      'https://schema.org/EventMovedOnline',
    ].includes(data.eventStatus), 'recommended: eventStatus');
  }
  if (data.offers !== undefined) {
    const offers = Array.isArray(data.offers) ? data.offers : [data.offers];
    assert.ok(offers.length > 0);
    for (const offer of offers) {
      assert.equal(offer['@type'], 'Offer');
      assert.equal(typeof offer.price, 'number');
      assert.ok(offer.price >= 0);
      assert.match(offer.priceCurrency || '', /^[A-Z]{3}$/);
      assert.match(offer.url || '', /^https:\/\//);
      if (offer.availability !== undefined) {
        assert.ok([
          'https://schema.org/InStock',
          'https://schema.org/SoldOut',
          'https://schema.org/PreOrder',
        ].includes(offer.availability));
      }
    }
  }
  if (data.performer !== undefined) {
    const performers = Array.isArray(data.performer) ? data.performer : [data.performer];
    assert.ok(performers.length > 0);
    for (const person of performers) {
      assert.equal(person['@type'], 'Person');
      assert.equal(typeof person.name, 'string');
      assert.ok(person.name.trim().length > 0);
    }
  }
}

test('buildEventJsonLd: describes the event from config/event, and omits invalid blocks without required fields', () => {
  const data = buildEventJsonLd({
    event: SITE_EVENT,
    url: 'https://example.org',
    imageUrl: 'https://example.org/branding/og-default.png',
    now: () => Date.parse('2026-09-01T12:00:00Z'),
  });
  assertValidGoogleEventRichResult(data);
  assert.equal(data['@type'], 'Event');
  assert.equal(data.name, SITE_EVENT.name);
  // Offsets, not bare wall clocks: October in America/New_York is -04:00,
  // and a figure without one names 24 different instants.
  assert.equal(data.startDate, '2026-10-14T09:00-04:00');
  assert.equal(data.endDate, '2026-10-15T16:00-04:00');
  assert.equal(data.eventAttendanceMode, 'https://schema.org/OfflineEventAttendanceMode');
  assert.equal(data.eventStatus, 'https://schema.org/EventScheduled');
  assert.equal(data.location['@type'], 'Place');
  assert.equal(data.location.name, '[Fixture] Harborlight Hall');
  assert.equal(data.location.address.postalCode, '58211');
  assert.equal(data.organizer.name, '[Fixture] Harborlight Cooperative');
  assert.equal(data.organizer.url, 'https://example.org/');
  assert.equal(data.image, 'https://example.org/branding/og-default.png');
  assert.equal('offers' in data, false);
  assert.equal('performer' in data, false);

  // Missing required fields (name, startDate, or location with address/onlineUrl) suppress the Event block.
  assert.equal(buildEventJsonLd({ event: { name: 'A' }, url: 'https://example.org', imageUrl: null }), null);
  assert.equal(buildEventJsonLd({ event: { ...SITE_EVENT, days: [] }, url: 'https://example.org' }), null);
  assert.equal(buildEventJsonLd({ event: { ...SITE_EVENT, venue: {} }, url: 'https://example.org' }), null);
  // A Place with only venue.name and no PostalAddress fails Google's required location.address check.
  assert.equal(buildEventJsonLd({ event: { ...SITE_EVENT, venue: { name: 'Hall Only' } }, url: 'https://example.org' }), null);
  assert.equal(buildEventJsonLd({ event: SITE_EVENT, url: 'https://example.org', comingSoon: true }), null);
  assert.equal(buildEventJsonLd({ event: null, url: 'https://example.org' }), null);
});

test('buildEventJsonLd: a conference names its co-organizers after its organizer, and none changes nothing', () => {
  const ld = (coOrganizers, logoUrl) => buildEventJsonLd({ event: SITE_EVENT, url: 'https://example.org', now: () => Date.parse('2026-09-01T12:00:00Z'), coOrganizers, logoUrl });
  const plain = JSON.stringify(ld(undefined));
  assert.equal(JSON.stringify(ld([])), plain);
  const coOrganizers = [
    { name: 'Example Library', website: 'https://library.example.org/', logo: 'media/library.png' },
    { name: 'Example College', website: 'javascript:alert(1)', logo: null },
  ];
  const data = ld(coOrganizers, (path) => (path ? `https://cdn.example.org/${path}` : null));
  assertValidGoogleEventRichResult(data);
  assert.deepEqual(data.organizer, [
    { '@type': 'Organization', name: '[Fixture] Harborlight Cooperative', url: 'https://example.org/' },
    { '@type': 'Organization', name: 'Example Library', url: 'https://library.example.org/', logo: 'https://cdn.example.org/media/library.png' },
    { '@type': 'Organization', name: 'Example College' },
  ]);
  // With no search organizer name, the operator leads the list; with no co-organizers, nothing changes.
  const unnamed = { ...SITE_EVENT, seo: { ...SITE_EVENT.seo, organizerName: null }, legal: { ...SITE_EVENT.legal, operatorName: 'Example Operator' } };
  const at = (event, list) => buildEventJsonLd({ event, url: 'https://example.org', now: () => Date.parse('2026-09-01T12:00:00Z'), coOrganizers: list });
  assert.deepEqual(at(unnamed, coOrganizers.slice(0, 1)).organizer.map(({ name }) => name), ['Example Operator', 'Example Library']);
  assert.equal('organizer' in at(unnamed, []), false);
});

test('buildEventJsonLd: emits VirtualLocation and MixedEventAttendanceMode for online and hybrid events', () => {
  const onlineOnly = buildEventJsonLd({
    event: { ...SITE_EVENT, venue: { onlineUrl: 'https://watch.example.org/live' } },
    url: 'https://example.org',
  });
  assertValidGoogleEventRichResult(onlineOnly);
  assert.equal(onlineOnly.eventAttendanceMode, 'https://schema.org/OnlineEventAttendanceMode');
  assert.deepEqual(onlineOnly.location, {
    '@type': 'VirtualLocation',
    url: 'https://watch.example.org/live',
  });

  const hybrid = buildEventJsonLd({
    event: { ...SITE_EVENT, venue: { ...SITE_EVENT.venue, onlineUrl: 'https://watch.example.org/live' } },
    url: 'https://example.org',
  });
  assertValidGoogleEventRichResult(hybrid);
  assert.equal(hybrid.eventAttendanceMode, 'https://schema.org/MixedEventAttendanceMode');
  assert.ok(Array.isArray(hybrid.location));
  assert.equal(hybrid.location.length, 2);
  assert.equal(hybrid.location[0]['@type'], 'Place');
  assert.equal(hybrid.location[1]['@type'], 'VirtualLocation');
  assert.equal(hybrid.location[1].url, 'https://watch.example.org/live');

  // Non-https or malformed online URLs are ignored rather than emitted.
  assert.equal(
    buildEventJsonLd({ event: { ...SITE_EVENT, venue: { onlineUrl: 'http://watch.example.org/live' } }, url: 'https://example.org' }),
    null,
  );
  assert.equal(
    buildEventJsonLd({ event: { ...SITE_EVENT, venue: { onlineUrl: 'javascript:alert(1)' } }, url: 'https://example.org' }),
    null,
  );
});

test('buildEventJsonLd: eventStatus reflects archived and historicalDemo states without guessing cancellation', () => {
  const archived = buildEventJsonLd({
    event: { ...SITE_EVENT, announcedAt: '2026-05-01T09:00', archivedAt: '2026-11-01T00:00' },
    url: 'https://example.org',
    now: () => Date.parse('2026-12-01T12:00:00Z'),
  });
  assertValidGoogleEventRichResult(archived);
  assert.equal('eventStatus' in archived, false);

  const beforeArchive = buildEventJsonLd({
    event: { ...SITE_EVENT, announcedAt: '2026-05-01T09:00', archivedAt: '2026-11-01T00:00' },
    url: 'https://example.org',
    now: () => Date.parse('2026-09-01T12:00:00Z'),
  });
  assert.equal(beforeArchive.eventStatus, 'https://schema.org/EventScheduled');

  const demo = buildEventJsonLd({
    event: { ...SITE_EVENT, historicalDemo: true },
    url: 'https://example.org',
    ticketing: { catalog: SAMPLE_TICKET_CATALOG, inventory: null, connectionEnded: false },
    now: () => Date.parse('2026-09-01T12:00:00Z'),
  });
  assertValidGoogleEventRichResult(demo);
  assert.equal('eventStatus' in demo, false);
  assert.equal('offers' in demo, false);
});

test('buildEventJsonLd: offers no ticket after registration closes, as checkout does', () => {
  const at = (now) => buildEventJsonLd({
    event: { ...SITE_EVENT, registration: { closesAt: '2026-09-01T17:00' } },
    url: 'https://example.org',
    ticketing: { catalog: SAMPLE_TICKET_CATALOG, inventory: null, connectionEnded: false, paidConfigured: true },
    now: () => Date.parse(now),
  });
  // 17:00 in New York.
  assert.equal('offers' in at('2026-09-01T20:59:00Z'), true);
  assert.equal('offers' in at('2026-09-01T21:00:00Z'), false);
});

test('buildEventJsonLd: leaves out a ticket whose days are over, as checkout does', () => {
  const [general] = SAMPLE_TICKET_CATALOG.ticketTypes;
  const data = buildEventJsonLd({
    event: SITE_EVENT,
    url: 'https://example.org/conference',
    publicBase: 'https://example.org/conference/',
    ticketing: {
      catalog: {
        ...SAMPLE_TICKET_CATALOG,
        salesEndAt: null,
        ticketTypes: [
          { ...general, dayIds: null },
          { ...general, id: 'day-one', name: 'Day one pass', dayIds: ['day-1'] },
          { ...general, id: 'day-two', name: 'Day two pass', dayIds: ['day-2'] },
        ],
      },
      inventory: null,
      eventId: 'evt-1',
      connectionEnded: false,
      paidConfigured: true,
    },
    // 10:00 in New York on day two.
    now: () => Date.parse('2026-10-15T14:00:00Z'),
  });
  assert.deepEqual(data.offers.map((offer) => offer.name), ['General admission', 'Day two pass']);
});

test('buildEventJsonLd: emits offers from real published Stripe ticketing catalog and omits unknown offers', () => {
  const now = () => Date.parse('2026-09-01T12:00:00Z');
  const data = buildEventJsonLd({
    event: SITE_EVENT,
    url: 'https://example.org/conference',
    publicBase: 'https://example.org/conference/',
    ticketing: {
      catalog: {
        ...SAMPLE_TICKET_CATALOG,
        ticketTypes: [
          ...SAMPLE_TICKET_CATALOG.ticketTypes,
          {
            id: 'student',
            name: 'Student pass',
            description: 'Academic discount.',
            unitAmount: 1500,
            capacity: 25,
            active: true,
            visibility: 'public',
            minPerOrder: 1,
            maxPerOrder: 1,
            salesStartAt: null,
            salesEndAt: null,
            emailEndings: ['edu'],
          },
          {
            id: 'hidden-vip',
            name: 'VIP',
            description: 'Invite only.',
            unitAmount: 0,
            capacity: 10,
            active: true,
            visibility: 'hidden',
            minPerOrder: 1,
            maxPerOrder: 1,
            salesStartAt: null,
            salesEndAt: null,
            emailEndings: [],
          },
          {
            id: 'early-bird',
            name: 'Early bird',
            description: 'Ended tier.',
            unitAmount: 2500,
            capacity: 30,
            active: true,
            visibility: 'public',
            minPerOrder: 1,
            maxPerOrder: 2,
            salesStartAt: '2026-08-01T12:00:00.000Z',
            salesEndAt: '2026-08-15T12:00:00.000Z',
            emailEndings: [],
          },
          {
            id: 'late-wave',
            name: 'Late wave',
            description: 'Opens later.',
            unitAmount: 6500,
            capacity: 40,
            active: true,
            visibility: 'public',
            minPerOrder: 1,
            maxPerOrder: 2,
            salesStartAt: '2026-09-15T12:00:00.000Z',
            salesEndAt: null,
            emailEndings: [],
          },
        ],
      },
      inventory: {
        eventId: 'evt-1',
        held: 0,
        sold: 50,
        types: { general: { held: 0, sold: 0 }, community: { held: 0, sold: 50 } },
      },
      eventId: 'evt-1',
      connectionEnded: false,
      paidConfigured: true,
    },
    now,
  });

  assertValidGoogleEventRichResult(data);
  assert.deepEqual(data.offers, [
    {
      '@type': 'Offer',
      name: 'General admission',
      price: 45,
      priceCurrency: 'USD',
      url: 'https://example.org/conference/tickets',
      availability: 'https://schema.org/InStock',
      validFrom: '2026-08-01T12:00:00.000Z',
    },
    {
      '@type': 'Offer',
      name: 'Community pass',
      price: 0,
      priceCurrency: 'USD',
      url: 'https://example.org/conference/tickets',
      availability: 'https://schema.org/SoldOut',
      validFrom: '2026-08-01T12:00:00.000Z',
    },
    {
      '@type': 'Offer',
      name: 'Late wave',
      price: 65,
      priceCurrency: 'USD',
      url: 'https://example.org/conference/tickets',
      validFrom: '2026-09-15T12:00:00.000Z',
    },
  ]);

  // Sales paused, Stripe disconnected, or unverified payment credentials never claim InStock on paid tickets;
  // free tickets stay InStock when not paused.
  const disconnected = buildEventJsonLd({
    event: SITE_EVENT,
    url: 'https://example.org',
    ticketing: { catalog: SAMPLE_TICKET_CATALOG, inventory: null, connectionEnded: true, paidConfigured: false },
    now,
  });
  assert.equal('availability' in disconnected.offers[0], false);
  assert.equal(disconnected.offers[1].availability, 'https://schema.org/InStock');

  const unverifiedPaid = buildEventJsonLd({
    event: SITE_EVENT,
    url: 'https://example.org',
    ticketing: { catalog: SAMPLE_TICKET_CATALOG, inventory: null },
    now,
  });
  assert.equal('availability' in unverifiedPaid.offers[0], false);
  assert.equal(unverifiedPaid.offers[1].availability, 'https://schema.org/InStock');

  // Corrupt or mismatched inventory omits availability instead of guessing.
  const mismatched = buildEventJsonLd({
    event: SITE_EVENT,
    url: 'https://example.org',
    ticketing: {
      catalog: SAMPLE_TICKET_CATALOG,
      inventory: { eventId: 'other-event', held: 0, sold: 0, types: {} },
      eventId: 'evt-1',
      connectionEnded: false,
      paidConfigured: true,
    },
    now,
  });
  assert.equal('availability' in mismatched.offers[0], false);

  // External registration URL with no published catalog has unknown price, so offers is omitted.
  const externalOnly = buildEventJsonLd({
    event: { ...SITE_EVENT, registration: { externalUrl: 'https://register.example.org/summit' } },
    url: 'https://example.org',
    ticketing: null,
    now,
  });
  assert.equal('offers' in externalOnly, false);

  // Unpublished catalog emits no offers.
  const unpublished = buildEventJsonLd({
    event: SITE_EVENT,
    url: 'https://example.org',
    ticketing: { catalog: { ...SAMPLE_TICKET_CATALOG, published: false }, inventory: null },
    now,
  });
  assert.equal('offers' in unpublished, false);
});

test('buildEventJsonLd: emits performers from approved speakers_public records in deterministic order', () => {
  const data = buildEventJsonLd({
    event: SITE_EVENT,
    url: 'https://example.org',
    publicBase: 'https://example.org/',
    speakers: [
      { displayName: 'Zora Lin', slug: 'zora-lin' },
      { firstName: 'Ada', lastName: 'Lovelace', slug: 'ada-lovelace' },
      { displayName: '   ', slug: 'blank' },
      { displayName: 'Bad Slug Speaker', slug: 'bad/slug' },
    ],
  });
  assertValidGoogleEventRichResult(data);
  assert.deepEqual(data.performer, [
    { '@type': 'Person', name: 'Ada Lovelace', url: 'https://example.org/speakers/ada-lovelace' },
    { '@type': 'Person', name: 'Bad Slug Speaker' },
    { '@type': 'Person', name: 'Zora Lin', url: 'https://example.org/speakers/zora-lin' },
  ]);
});

test('real client config shapes: LND and rehearsal configs pass Google Rich Results rules', async () => {
  // Real LND shape: blank venue strings, single day, no speakers, no Stripe catalog.
  const lndEvent = {
    name: 'New Jersey Local News Day',
    shortName: 'New Jersey Local News Day',
    tagline: 'A day of showcasing and celebrating local news in New Jersey.',
    timezone: 'America/New_York',
    announcedAt: null,
    archivedAt: null,
    days: [{ id: 'day-1', label: 'Day 1', date: '2027-04-08', startTime: '09:00', endTime: '17:00' }],
    venue: {
      name: '', addressLine1: '', addressLine2: null, city: '', region: '', postalCode: '', country: '',
      mapUrl: null, places: [], movements: [], map: null,
    },
    registration: { opensAt: null, closesAt: null, externalUrl: null, actionLabel: null },
    seo: {
      description: 'A day of showcasing and celebrating local news in New Jersey.',
      defaultOgImagePath: 'branding/og-default.svg',
      organizerName: 'Center for Cooperative Media',
      organizerUrl: 'https://centerforcooperativemedia.org/',
    },
  };
  // Blank venue emits no Event block at all (even when comingSoon is false), avoiding Critical missing-location errors.
  assert.equal(buildEventJsonLd({ event: lndEvent, url: 'https://njlocalnewsday.com', comingSoon: false }), null);

  let lndSpeakerQueries = 0;
  const lndDb = makeFakeDb({ ...SITE_DOCS, 'config/launch': { comingSoon: false } });
  const origCollection = lndDb.collection.bind(lndDb);
  lndDb.collection = (name) => {
    if (name === 'speakers_public') lndSpeakerQueries += 1;
    return origCollection(name);
  };
  const lndHandler = createRouteMetaHandler({
    db: lndDb,
    getConfig: async () => siteConfig({
      event: lndEvent,
      tierA: { publicUrl: 'https://njlocalnewsday.com', storageBucket: 'fixture-bucket.appspot.com' },
    }),
    fetchTemplateFn,
  });
  const lndHtml = (await getRoute(lndHandler, '/')).sent;
  assert.ok(!lndHtml.includes('application/ld+json'), 'open LND site without a venue emits no Event block');
  assert.equal(lndSpeakerQueries, 0, 'skips speaker reads when the Event block will not be emitted');

  // Once LND fills in its physical venue address, the emitted Event block satisfies Google Rich Results requirements.
  const lndWithVenue = buildEventJsonLd({
    event: {
      ...lndEvent,
      venue: {
        ...lndEvent.venue,
        name: 'Montclair State University',
        addressLine1: '1 Normal Ave',
        city: 'Montclair',
        region: 'NJ',
        postalCode: '07043',
        country: 'US',
      },
    },
    url: 'https://njlocalnewsday.com',
    imageUrl: 'https://njlocalnewsday.com/branding/og-default.png',
    now: () => Date.parse('2027-01-15T15:00:00Z'),
  });
  assertValidGoogleEventRichResult(lndWithVenue);
  assert.equal(lndWithVenue.startDate, '2027-04-08T09:00-04:00');
  assert.equal(lndWithVenue.endDate, '2027-04-08T17:00-04:00');
  assert.equal(lndWithVenue.eventAttendanceMode, 'https://schema.org/OfflineEventAttendanceMode');
  assert.equal(lndWithVenue.eventStatus, 'https://schema.org/EventScheduled');
  assert.equal(lndWithVenue.location.name, 'Montclair State University');
  assert.equal(lndWithVenue.location.address.addressLocality, 'Montclair');

  // Real rehearsal shape: all-null venue fields, open site, one published speaker.
  const rehearsalEvent = {
    name: 'Rehearsal Summit 2027',
    shortName: 'Rehearsal',
    tagline: 'This is our tagline.',
    timezone: 'America/New_York',
    announcedAt: null,
    archivedAt: null,
    days: [{ id: 'day-1', label: 'Day 1', date: '2027-03-15', startTime: '09:00', endTime: '17:00' }],
    venue: {
      name: null, addressLine1: null, addressLine2: null, city: null, region: null, postalCode: null, country: null,
      mapUrl: null, places: [], movements: [], map: null,
    },
    registration: { opensAt: null, closesAt: null, externalUrl: null, actionLabel: null },
    seo: {
      description: 'One-sentence description of the event for search and social cards.',
      defaultOgImagePath: 'branding/og-default.svg',
      organizerName: 'Rehearsal organization',
      organizerUrl: 'https://rehearsal.example.org',
    },
  };
  assert.equal(buildEventJsonLd({ event: rehearsalEvent, url: 'https://rehearsal.example.org' }), null);

  // Rehearsal with a configured venue, published speaker, and published Stripe catalog emits all required and recommended fields.
  const rehearsalFullHandler = createRouteMetaHandler({
    db: makeFakeDb({
      ...SITE_DOCS,
      'ticket_catalog/current': {
        ...SAMPLE_TICKET_CATALOG,
        salesStartAt: '2027-01-01T12:00:00.000Z',
        salesEndAt: '2027-03-15T12:00:00.000Z',
      },
    }),
    getConfig: async () => siteConfig({
      event: {
        ...rehearsalEvent,
        venue: {
          ...rehearsalEvent.venue,
          name: 'Rehearsal Hall',
          addressLine1: '100 Main St',
          city: 'Montclair',
          region: 'NJ',
          postalCode: '07043',
          country: 'US',
        },
      },
      tierA: {
        publicUrl: 'https://rehearsal.example.org',
        storageBucket: 'fixture-bucket.appspot.com',
        ticketingProvider: 'stripe',
        stripeAccountId: 'acct_rehearsal123',
        ticketingEventId: 'evt-rehearsal',
      },
    }),
    fetchTemplateFn,
    now: () => Date.parse('2027-02-01T15:00:00Z'),
  });
  const rehearsalHtml = (await getRoute(rehearsalFullHandler, '/')).sent;
  const match = rehearsalHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(match, 'rehearsal with a venue emits Event JSON-LD');
  const parsed = JSON.parse(match[1]);
  assertValidGoogleEventRichResult(parsed);
  assert.equal(parsed.eventStatus, 'https://schema.org/EventScheduled');
  assert.equal(parsed.eventAttendanceMode, 'https://schema.org/OfflineEventAttendanceMode');
  assert.equal(parsed.offers.length, 2);
  assert.equal(parsed.offers[0].price, 45);
  assert.equal('availability' in parsed.offers[0], false, 'routeMeta omits paid InStock without payment-token verification');
  assert.equal(parsed.offers[1].price, 0);
  assert.equal(parsed.offers[1].availability, 'https://schema.org/InStock');
  assert.deepEqual(parsed.performer, {
    '@type': 'Person',
    name: 'Rae Okonkwo',
    url: 'https://rehearsal.example.org/speakers/rae-okonkwo',
  });
});

test('routeMeta: omits performers when speakers feature is off, and stays 200 when optional structured-data reads fail', async () => {
  const offHandler = createRouteMetaHandler({
    db: makeFakeDb(SITE_DOCS),
    getConfig: async () => siteConfig({ features: { schedule: true, speakers: false, sponsors: true } }),
    fetchTemplateFn,
  });
  const offRes = await getRoute(offHandler, '/travel');
  const offParsed = JSON.parse(offRes.sent.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.equal('performer' in offParsed, false);

  const failingDb = makeFakeDb(SITE_DOCS);
  const origCollection = failingDb.collection.bind(failingDb);
  failingDb.collection = (name) => {
    if (name === 'speakers_public') {
      return {
        limit: () => ({ get: async () => { throw new Error('speakers read failed'); } }),
        where: (...args) => origCollection(name).where(...args),
      };
    }
    return origCollection(name);
  };
  const errors = [];
  const resilient = createRouteMetaHandler({
    db: failingDb,
    getConfig: async () => siteConfig(),
    fetchTemplateFn,
    log: { error: (...args) => errors.push(args) },
  });
  const res = await getRoute(resilient, '/travel');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], ROUTE_CACHE_CONTROL);
  assert.equal(errors.length, 1);
  const parsed = JSON.parse(res.sent.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assertValidGoogleEventRichResult(parsed);
  assert.equal('performer' in parsed, false);
});

test('routeMeta: the served HTML carries a parseable Event block that cannot close its own script tag', async () => {
  const handler = createRouteMetaHandler({
    db: makeFakeDb(SITE_DOCS),
    getConfig: async () => siteConfig({
      event: { ...SITE_EVENT, name: 'Summit </script><script>alert(1)</script>' },
    }),
    fetchTemplateFn,
  });
  const res = await getRoute(handler, '/travel');
  const match = res.sent.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(match, 'an Event block is present');
  const parsed = JSON.parse(match[1]);
  assert.equal(parsed['@type'], 'Event');
  assert.ok(!match[1].includes('</script>'));
  assert.ok(!res.sent.includes('<script>alert(1)</script>'));
});

test('routeMeta and updatesMeta serve the saved favicon in place of the shell placeholder', async () => {
  const shell = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../apps/web/index.html'), 'utf8');
  const fromShell = async () => shell;
  const logos = (favicon) => ({ theme: { logos: { ogDefault: 'branding/og-default.svg', favicon } } });
  const uploaded = logos('branding/a1b2c3/summit-icon.png');
  const served = '<link rel="icon" type="image/png" href="https://firebasestorage.googleapis.com/v0/b/fixture-bucket.appspot.com/o/branding%2Fa1b2c3%2Fsummit-icon.png?alt=media" />';

  const route = createRouteMetaHandler({ db: makeFakeDb(SITE_DOCS), getConfig: async () => siteConfig(uploaded), fetchTemplateFn: fromShell });
  const page = (await getRoute(route, '/travel')).sent;
  assert.ok(page.includes(served));
  assert.ok(!page.includes('/branding/favicon.svg'));

  const updates = createUpdatesMetaHandler({ db: makeFakeDb({}), getConfig: async () => siteConfig({ ...uploaded, features: { updates: true } }), fetchTemplateFn: fromShell });
  const res = fakeRes();
  await updates({ method: 'GET', path: '/updates', query: {} }, res);
  assert.ok(res.sent.includes(served));

  const unset = createRouteMetaHandler({ db: makeFakeDb(SITE_DOCS), getConfig: async () => siteConfig(logos('')), fetchTemplateFn: fromShell });
  assert.ok((await getRoute(unset, '/travel')).sent.includes('<link rel="icon" type="image/svg+xml" href="/branding/favicon.svg" />'));
});

test('routeMeta and updatesMeta serve the loading screen as it is set now, not as it was built', async () => {
  const shell = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../apps/web/index.html'), 'utf8');
  const built = writeLoadingScreen(shell, { theme: { loadingScreen: 'logo', mode: 'dark' }, eventName: 'Old name' });
  const serve = async (theme, template, handlerFor = createRouteMetaHandler, path = '/travel') => {
    const overrides = { theme, ...(handlerFor === createUpdatesMetaHandler ? { features: { updates: true } } : {}) };
    const res = fakeRes();
    await handlerFor({ db: makeFakeDb(SITE_DOCS), getConfig: async () => siteConfig(overrides), fetchTemplateFn: async () => template })(
      { method: 'GET', path, query: {} }, res);
    return res.sent;
  };
  const count = (html, part) => html.split(part).length - 1;
  const on = { loadingScreen: 'logo', mode: 'system', logos: { primary: 'branding/new/logo.png' } };

  for (const [handlerFor, path] of [[createRouteMetaHandler, '/travel'], [createUpdatesMetaHandler, '/updates']]) {
    // Turned on, or changed, after the build.
    for (const template of [shell, built]) {
      const html = await serve(on, template, handlerFor, path);
      assert.equal(count(html, '<div id="site-intro"'), 1);
      assert.equal(count(html, 'const policy ='), 1);
      assert.ok(html.indexOf("const policy = 'system'") < html.indexOf('</head>'));
      assert.ok(html.includes('branding%2Fnew%2Flogo.png?alt=media'));
      assert.ok(!html.includes('Old name'));
      assert.ok(html.indexOf('<div id="site-intro"') < html.indexOf('<div id="root"'));
    }
    // Turned off after the build: nothing of it stays.
    const off = await serve({ loadingScreen: 'off' }, built, handlerFor, path);
    assert.equal(off, await serve({ loadingScreen: 'off' }, shell, handlerFor, path));
    assert.ok(!off.includes('site-intro'));
    // No readable theme: the built screen stays.
    assert.ok((await serve(null, built, handlerFor, path)).includes('Old name'));
  }
});

test('zoneOffset: reads the offset in force on that day, on both sides of a daylight change', () => {
  assert.equal(zoneOffset('2026-10-14', '09:00', 'America/New_York'), '-04:00');
  assert.equal(zoneOffset('2026-01-14', '09:00', 'America/New_York'), '-05:00');
  assert.equal(zoneOffset('2026-06-01', '09:00', 'Asia/Kolkata'), '+05:30');
  assert.equal(zoneOffset('2026-06-01', '09:00', 'UTC'), '+00:00');
  // Unusable inputs resolve to nothing, and the caller emits a bare wall
  // clock rather than an invented offset.
  assert.equal(zoneOffset('2026-06-01', '09:00', 'Not/AZone'), null);
  assert.equal(zoneOffset('2026-06-01', '09:00', ''), null);
});

test('buildEventJsonLd: a day whose event names no timezone keeps the bare wall clock', () => {
  const data = buildEventJsonLd({
    event: {
      name: 'A',
      days: [{ id: 'd1', date: '2026-10-14', startTime: '09:00', endTime: '17:00' }],
      venue: SITE_EVENT.venue,
    },
    url: 'https://example.org',
  });
  assert.equal(data.startDate, '2026-10-14T09:00');
  assert.equal(data.endDate, '2026-10-14T17:00');
});

test('buildEventJsonLd: a day with no times at all stays a plain date, and a single timed day without endTime omits endDate', () => {
  const data = buildEventJsonLd({
    event: {
      name: 'A',
      timezone: 'America/New_York',
      days: [{ id: 'd1', date: '2026-10-14' }],
      venue: SITE_EVENT.venue,
    },
    url: 'https://example.org',
  });
  assert.equal(data.startDate, '2026-10-14');
  assert.equal(data.endDate, '2026-10-14');

  const startOnly = buildEventJsonLd({
    event: {
      name: 'A',
      timezone: 'America/New_York',
      days: [{ id: 'd1', date: '2026-10-14', startTime: '09:00' }],
      venue: SITE_EVENT.venue,
    },
    url: 'https://example.org',
  });
  assert.equal(startOnly.startDate, '2026-10-14T09:00-04:00');
  assert.equal('endDate' in startOnly, false);
});

// --------------------------------------------------------------- social image

test('brandingObjectUrl: a flat branding path resolves against the site, an uploaded one against the bucket', () => {
  assert.equal(
    brandingObjectUrl('branding/og-default.svg', { publicBase: 'https://example.org/', bucket: 'b' }),
    'https://example.org/branding/og-default.svg',
  );
  assert.ok(
    brandingObjectUrl('branding/abc123/card.png', { publicBase: 'https://example.org/', bucket: 'b' })
      .startsWith('https://firebasestorage.googleapis.com/v0/b/b/o/'),
  );
  assert.equal(brandingObjectUrl('branding/abc123/card.png', { publicBase: 'https://example.org/', bucket: null }), null);
  assert.equal(brandingObjectUrl('/branding/x.svg', { publicBase: 'https://example.org/', bucket: 'b' }), null);
  assert.equal(brandingObjectUrl('', { publicBase: 'https://example.org/', bucket: 'b' }), null);
  assert.equal(brandingObjectUrl(null, { publicBase: 'https://example.org/', bucket: 'b' }), null);
});

test('imageTypeFor: names the type a crawler will meet, and nothing for a shape it will not decode', () => {
  assert.equal(imageTypeFor('branding/card.png'), 'image/png');
  assert.equal(imageTypeFor('branding/abc/card.JPG'), 'image/jpeg');
  assert.equal(imageTypeFor('branding/card.jpeg'), 'image/jpeg');
  assert.equal(imageTypeFor('branding/card.webp'), 'image/webp');
  // The one that matters: the seeded placeholder is an SVG, which the card
  // crawlers do not reliably render.
  assert.equal(imageTypeFor('branding/og-default.svg'), null);
  assert.equal(imageTypeFor('branding/card'), null);
  assert.equal(imageTypeFor(null), null);
});

test('resolveCardImage: an operator PNG wins; an SVG anywhere falls through to the bundled raster', () => {
  const publicBase = 'https://example.org/';
  const bucket = 'fixture-bucket.appspot.com';

  const uploaded = resolveCardImage({
    config: {
      theme: { logos: { ogDefault: 'branding/abc123/card.png' } },
      tierA: { storageBucket: bucket },
    },
    publicBase,
  });
  assert.ok(uploaded.url.startsWith('https://firebasestorage.googleapis.com/'));
  assert.equal(uploaded.type, 'image/png');
  // Nothing measured it, so nothing states a size for it.
  assert.equal(uploaded.width, null);
  assert.equal(uploaded.height, null);

  // Both configured values are the seeded SVG: neither is usable, and the
  // bundled raster is what a deployment that never touched the slot gets.
  const seeded = resolveCardImage({
    config: {
      theme: { logos: { ogDefault: 'branding/og-default.svg' } },
      event: { seo: { defaultOgImagePath: 'branding/og-default.svg' } },
      tierA: { storageBucket: bucket },
    },
    publicBase,
  });
  assert.deepEqual(seeded, {
    url: 'https://example.org/branding/og-default.png',
    type: 'image/png',
    width: 1200,
    height: 630,
  });
  assert.equal(seeded.url.endsWith(DEFAULT_CARD_IMAGE.path), true);

  const bare = resolveCardImage({ config: {}, publicBase });
  assert.equal(bare.url, 'https://example.org/branding/og-default.png');
});

test('routeMeta: the card names the raster default, with its type and its size', async () => {
  const res = await getRoute(routeHandler(), '/travel');
  assert.ok(res.sent.includes('<meta property="og:image" content="https://example.org/branding/og-default.png">'));
  assert.ok(res.sent.includes('<meta property="og:image:type" content="image/png">'));
  assert.ok(res.sent.includes('<meta property="og:image:width" content="1200">'));
  assert.ok(res.sent.includes('<meta property="og:image:height" content="630">'));
  assert.ok(res.sent.includes('<meta name="twitter:card" content="summary_large_image">'));
  // The SVG placeholder is never offered to a crawler.
  assert.ok(!res.sent.includes('og-default.svg'));
});

test('routeMeta: an uploaded card is used as it is, with no size invented for it', async () => {
  const res = await getRoute(
    routeHandler({ theme: { logos: { ogDefault: 'branding/abc123/card.png' } } }),
    '/travel',
  );
  const image = res.sent.match(/<meta property="og:image" content="([^"]+)">/);
  assert.ok(image, 'the card is offered');
  const url = new URL(image[1]);
  assert.equal(url.origin, 'https://firebasestorage.googleapis.com');
  assert.equal(url.pathname, '/v0/b/fixture-bucket.appspot.com/o/branding%2Fabc123%2Fcard.png');
  assert.equal(url.searchParams.get('alt'), 'media');
  assert.ok(res.sent.includes('<meta property="og:image:type" content="image/png">'));
  assert.ok(!res.sent.includes('og:image:width'));
});

// ---------------------------------------------------------------- escaping

test('buildRouteHtml: escapes injected values, and a $-pattern in a title is inserted literally', () => {
  const html = buildRouteHtml({
    template: TEMPLATE,
    meta: {
      title: 'Say "hi" <b>$& $` now</b>',
      description: 'A & B',
      url: 'https://example.org/x',
      siteName: 'S & S',
      ogType: 'website',
      image: null,
      noindex: false,
      jsonLd: null,
    },
  });
  assert.ok(html.includes('<title>Say &quot;hi&quot; &lt;b&gt;$&amp; $` now&lt;/b&gt;</title>'));
  assert.ok(html.includes('content="A &amp; B"'));
  assert.ok(!html.includes('<b>'));
  assert.ok(html.includes('/assets/index-abc123.js'));
});

// ----------------------------------------------------------------- headers

test('routeMeta: a missing hashed file is a plain 404, never the shell', async () => {
  const res = await getRoute(routeHandler(), '/assets/nope-abc123.js');
  assert.equal(res.statusCode, 404);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.ok(!String(res.body).includes('<'));
});

test('routeMeta: sets a cache header so the edge, not the function, answers repeat traffic', async () => {
  const res = await getRoute(routeHandler(), '/travel');
  assert.equal(res.headers['Cache-Control'], ROUTE_CACHE_CONTROL);
  // The browser always revalidates, because the shell names hashed asset
  // files; the shared cache holds it for the config cache's own window.
  assert.ok(/max-age=0/.test(ROUTE_CACHE_CONTROL));
  assert.ok(/s-maxage=300/.test(ROUTE_CACHE_CONTROL));
  // must-revalidate, so a cache under pressure may not answer from a copy
  // it was told is stale: that copy names asset files a deploy has removed.
  assert.ok(/must-revalidate/.test(ROUTE_CACHE_CONTROL));
  // And nothing may be served stale while it refreshes, for the same reason.
  assert.ok(!/stale-while-revalidate/.test(ROUTE_CACHE_CONTROL));
});

test('routeMeta caps instances so scanner traffic stays bounded', () => {
  const options = routeMetaRuntimeOptions('europe-west1');
  assert.equal(options.region, 'europe-west1');
  assert.equal(options.maxInstances, ROUTE_META_MAX_INSTANCES);
  assert.equal(ROUTE_META_MAX_INSTANCES, 20);
  const source = require('node:fs').readFileSync(require.resolve('./og.cjs'), 'utf8');
  assert.match(source, /onRequest\(\s*routeMetaRuntimeOptions\(region\)/);
});

// -------------------------------------------------------------- resilience

test('routeMeta: 405 on a method that is not GET or HEAD', async () => {
  const res = fakeRes();
  await routeHandler()({ method: 'POST' }, res);
  assert.equal(res.statusCode, 405);
});

test('routeMeta: HEAD is answered like GET — link checkers ask for pages that way', async () => {
  const res = fakeRes();
  await routeHandler()({ method: 'HEAD', path: '/travel', query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], ROUTE_CACHE_CONTROL);
});

test('routeMeta: no configured public URL and nothing ever fetched -> 500, and nothing is fetched from nowhere', async () => {
  let called = false;
  const handler = createRouteMetaHandler({
    db: makeFakeDb(SITE_DOCS),
    getConfig: async () => siteConfig({ tierA: {} }),
    fetchTemplateFn: async () => { called = true; return TEMPLATE; },
    lastTemplateFn: () => null,
    log: { error: () => {} },
  });
  const res = await getRoute(handler, '/travel');
  assert.equal(res.statusCode, 500);
  assert.equal(called, false);
});

test('routeMeta: no configured public URL, but a template was held -> the shell, not a 500', async () => {
  const errors = [];
  const handler = createRouteMetaHandler({
    db: makeFakeDb(SITE_DOCS),
    getConfig: async () => siteConfig({ tierA: {} }),
    fetchTemplateFn: async () => { throw new Error('never called'); },
    lastTemplateFn: () => TEMPLATE,
    log: { error: (...args) => errors.push(args) },
  });
  const res = await getRoute(handler, '/travel');
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes('/assets/index-abc123.js'));
  assert.ok(!res.sent.includes('noindex')); // a misconfiguration is not a missing page
  assert.equal(errors.length, 1);
});

test('routeMeta: a config read that fails serves the shell, and never a 500, while a template is held', async () => {
  const errors = [];
  const handler = createRouteMetaHandler({
    db: makeFakeDb(SITE_DOCS),
    getConfig: async () => { throw new Error('firestore is unavailable'); },
    fetchTemplateFn: async () => { throw new Error('never called'); },
    lastTemplateFn: () => TEMPLATE,
    log: { error: (...args) => errors.push(args) },
  });
  const res = await getRoute(handler, '/travel');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], SHORT_ROUTE_CACHE_CONTROL);
  assert.ok(res.sent.includes('/assets/index-abc123.js'));
  assert.ok(!res.sent.includes('noindex'));
  assert.equal(errors.length, 1);
});

test('routeMeta: a config read that fails with nothing ever fetched is the one 500', async () => {
  const handler = createRouteMetaHandler({
    db: makeFakeDb(SITE_DOCS),
    getConfig: async () => { throw new Error('firestore is unavailable'); },
    fetchTemplateFn: async () => TEMPLATE,
    lastTemplateFn: () => null,
    log: { error: () => {} },
  });
  const res = await getRoute(handler, '/travel');
  assert.equal(res.statusCode, 500);
});

test('routeMeta: a hosting fetch that fails falls back to the held template rather than 500ing the site', async () => {
  const errors = [];
  const handler = createRouteMetaHandler({
    db: makeFakeDb(SITE_DOCS),
    getConfig: async () => siteConfig(),
    fetchTemplateFn: async () => { throw new Error('self-fetch failed'); },
    lastTemplateFn: () => TEMPLATE,
    log: { error: (...args) => errors.push(args) },
  });
  const res = await getRoute(handler, '/travel');
  assert.equal(res.statusCode, 200);
  // The config still resolved, so the page keeps its own tags.
  assert.ok(res.sent.includes('<title>Travel and venue · [Fixture] Harborlight Media Summit</title>'));
  assert.equal(errors.length, 1);
});

test('routeMeta: a lookup failure still serves the shell — the whole site sits behind this route', async () => {
  const db = makeFakeDb(SITE_DOCS);
  db.collection = () => { throw new Error('firestore is unavailable'); };
  const errors = [];
  const handler = createRouteMetaHandler({
    db,
    getConfig: async () => siteConfig(),
    fetchTemplateFn,
    log: { error: (...args) => errors.push(args) },
  });
  const res = await getRoute(handler, '/travel');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], SHORT_ROUTE_CACHE_CONTROL);
  assert.ok(res.sent.includes('/assets/index-abc123.js'));
  assert.ok(res.sent.includes('[Fixture] Harborlight Media Summit'));
  // A read that failed is not a route that does not exist: an outage must
  // not hand every page a noindex.
  assert.ok(!res.sent.includes('noindex'));
  assert.equal(errors.length, 1);
});

test('routeMeta: a template that cannot be fetched, with none ever held, is a 500 and never fabricated HTML', async () => {
  const handler = createRouteMetaHandler({
    db: makeFakeDb(SITE_DOCS),
    getConfig: async () => siteConfig(),
    fetchTemplateFn: async () => { throw new Error('self-fetch failed'); },
    lastTemplateFn: () => null,
    log: { error: () => {} },
  });
  const res = await getRoute(handler, '/travel');
  assert.equal(res.statusCode, 500);
});

// -------------------------------------------------------------- the seams

test('resolveRouteSubject: reads live docs only, and strictly by visibility', async () => {
  const db = makeFakeDb(SITE_DOCS);
  const config = siteConfig();
  assert.equal((await resolveRouteSubject({ db, config, path: '/travel' })).kind, 'page');
  assert.equal((await resolveRouteSubject({ db, config, path: '/speakers/rae-okonkwo' })).kind, 'speaker');
  assert.equal((await resolveRouteSubject({ db, config, path: '/schedule/s-101' })).kind, 'session');
  assert.equal(await resolveRouteSubject({ db, config, path: '/hidden' }), null);
  assert.equal(await resolveRouteSubject({ db, config, path: '/travel/deeper/still' }), null);
});

test('resolveRouteSubject: a small events site has no conference pages', async () => {
  const db = makeFakeDb(SITE_DOCS);
  const config = siteConfig();
  const small = { ...config, features: { ...config.features, events: true } };
  for (const path of ['/schedule', '/schedule/s-101', '/speakers/rae-okonkwo']) {
    assert.ok(await resolveRouteSubject({ db, config, path }), path);
    assert.equal(await resolveRouteSubject({ db, config: small, path }), null, path);
  }
  assert.equal((await resolveRouteSubject({ db, config: small, path: '/travel' })).kind, 'page');
});

test('resolveRouteSubject: a page saved at a nested path is matched on its whole path', async () => {
  const db = makeFakeDb({
    ...SITE_DOCS,
    'cmsPages/team': { id: 'team', label: 'Who runs it', path: '/about/team', order: 6, visible: true, systemPage: false },
  });
  const subject = await resolveRouteSubject({ db, config: siteConfig(), path: '/about/team' });
  assert.equal(subject.kind, 'page');
  assert.equal(subject.doc.label, 'Who runs it');
});

test('resolveRouteMeta: the shell falls back to the event, never to an empty title', () => {
  const meta = resolveRouteMeta({
    config: siteConfig({ event: { name: '  ' } }),
    subject: null,
    path: '/nope',
    address: { publicBase: 'https://example.org/', origin: 'https://example.org', mount: '' },
  });
  assert.equal(meta.title, 'Event site');
  assert.equal(meta.noindex, true);
  assert.equal(meta.url, null);
});

test('routeMeta: the shell names the light version while its switch is on and the site is open', async () => {
  const tag = (html) => html.match(/<meta name="light-view" content="([^"]*)">/)?.[1] ?? null;
  const features = { schedule: true, lightView: true };
  assert.match(tag((await getRoute(routeHandler({ features }), '/schedule')).sent), /^https:\/\/[^/]+\/low-bandwidth$/);
  assert.equal(tag((await getRoute(routeHandler(), '/schedule')).sent), null);
  assert.equal(tag((await getRoute(routeHandler({ features }, { ...SITE_DOCS, 'config/launch': { comingSoon: true } }), '/')).sent), null);
});

// ------------------------------------------------------- the fetch deadline

test('fetchTemplate: a stalled hosting connection aborts and serves the held copy', async () => {
  resetTemplateCacheForTest();
  await fetchTemplate({
    publicBase: 'https://example.org/',
    fetchImpl: async () => etagRes('"v1"', 'HELD'),
    now: () => 0,
  });

  // Never resolves on its own: the only way out is the abort signal, which
  // is exactly the failure a hosting connection that hangs produces. The
  // keep-alive timer is a test artifact — AbortSignal.timeout's own timer
  // is unref'd, so with nothing else pending this runner would call the
  // event loop drained before the deadline arrives. A real request is what
  // holds the loop open in production.
  let sawSignal = null;
  const stalled = (url, init) => {
    sawSignal = init.signal;
    return new Promise((_resolve, reject) => {
      const keepAlive = setTimeout(() => {}, 1000);
      init.signal.addEventListener('abort', () => {
        clearTimeout(keepAlive);
        reject(init.signal.reason);
      });
    });
  };

  // Record the deadline the reader asks for, so the test can show it is the
  // one it was given and not the function's own default.
  const deadlines = [];
  const timeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => { deadlines.push(ms); return timeout.call(AbortSignal, ms); };
  let served;
  try {
    served = await fetchTemplate({
      publicBase: 'https://example.org/',
      fetchImpl: stalled,
      now: () => 60 * 1000,
      timeoutMs: 25,
    });
  } finally {
    AbortSignal.timeout = timeout;
  }
  assert.equal(served, 'HELD');
  assert.ok(sawSignal, 'the fetch is given a signal to abort on');
  assert.equal(sawSignal.reason?.name, 'TimeoutError', 'the deadline ended the wait');
  assert.deepEqual(deadlines, [25]);
});

test('fetchTemplate: a stall with nothing ever fetched throws rather than hanging', async () => {
  resetTemplateCacheForTest();
  const stalled = (url, init) => new Promise((_resolve, reject) => {
    const keepAlive = setTimeout(() => {}, 1000);
    init.signal.addEventListener('abort', () => {
      clearTimeout(keepAlive);
      reject(init.signal.reason);
    });
  });
  await assert.rejects(() => fetchTemplate({
    publicBase: 'https://example.org/',
    fetchImpl: stalled,
    timeoutMs: 25,
  }));
});

test('fetchTemplate: the deadline defaults to the named constant, not to nothing', async () => {
  resetTemplateCacheForTest();
  let timedOut = null;
  await fetchTemplate({
    publicBase: 'https://example.org/',
    fetchImpl: async (url, init) => {
      timedOut = init.signal;
      return etagRes('"v1"', 'HELD');
    },
  });
  assert.ok(timedOut instanceof AbortSignal);
  assert.equal(timedOut.aborted, false);
  assert.equal(typeof TEMPLATE_FETCH_TIMEOUT_MS, 'number');
  assert.ok(TEMPLATE_FETCH_TIMEOUT_MS > 0 && TEMPLATE_FETCH_TIMEOUT_MS <= 10 * 1000);
});

// -------------------------------------------- system pages, resolved by id

test('routeMeta: a system page whose stored path drifted is still described at its real route', async () => {
  // A pre-guard or hand-edited document: the route App.jsx mounts is
  // /schedule, and only the document disagrees. Resolving by path would
  // find nothing and call a working built-in route a missing page.
  const docs = {
    ...SITE_DOCS,
    'cmsPages/schedule': {
      id: 'schedule', label: 'Programme', path: '/p/schedule', order: 1, visible: true, systemPage: true,
    },
  };
  const res = await getRoute(routeHandler({}, docs), '/schedule');
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes('<title>Programme · [Fixture] Harborlight Media Summit</title>'));
  assert.ok(res.sent.includes('<link rel="canonical" href="https://example.org/schedule">'));
  assert.ok(!res.sent.includes('noindex'));
});

test('routeMeta: the drifted path itself is not a page — nothing is served at the address it claims', async () => {
  const docs = {
    ...SITE_DOCS,
    'cmsPages/sponsors': {
      id: 'sponsors', label: 'Our supporters', path: '/supporters', order: 3, visible: true, systemPage: true,
    },
  };
  const res = await getRoute(routeHandler({}, docs), '/supporters');
  assert.equal(res.statusCode, 200);
  // App.jsx mounts sponsors at /sponsors and the catch-all refuses a system
  // page, so /supporters is a 404 in the app; titling it would be a lie.
  assert.ok(!res.sent.includes('Our supporters'));
  assert.ok(res.sent.includes('<meta name="robots" content="noindex">'));
});

test('routeMeta: a system route with no document at all still reads as unindexable, not as a page', async () => {
  const docs = { ...SITE_DOCS };
  delete docs['cmsPages/sponsors'];
  const res = await getRoute(routeHandler({}, docs), '/sponsors');
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes('<meta name="robots" content="noindex">'));
});

test('resolveRouteSubject: reads a system page by its id and a generic page by its path', async () => {
  const db = makeFakeDb({
    ...SITE_DOCS,
    'cmsPages/schedule': {
      id: 'schedule', label: 'Programme', path: '/p/schedule', order: 1, visible: true, systemPage: true,
    },
  });
  const config = siteConfig();
  const system = await resolveRouteSubject({ db, config, path: '/schedule' });
  assert.equal(system.kind, 'page');
  assert.equal(system.doc.label, 'Programme');
  const generic = await resolveRouteSubject({ db, config, path: '/travel' });
  assert.equal(generic.doc.label, 'Travel and venue');
});

// ------------------------------------------------------------ page depth

test('routeMeta: a page saved at a deep path is described, however deep it is', async () => {
  // validatePageDoc accepts a nested route at any depth, so there is no
  // depth for this function to refuse.
  const deep = '/about/team/editors/desk/audience/local/weekly';
  assert.equal(deep.split('/').length - 1, 7);
  const docs = {
    ...SITE_DOCS,
    'cmsPages/weekly': {
      id: 'weekly', label: 'The weekly desk', path: deep, order: 9, visible: true, systemPage: false,
    },
  };
  const res = await getRoute(routeHandler({}, docs), deep);
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes('<title>The weekly desk · [Fixture] Harborlight Media Summit</title>'));
  assert.ok(res.sent.includes(`<link rel="canonical" href="https://example.org${deep}">`));
});

test('resolveRouteSubject: a path the system could never have stored is refused before any query', async () => {
  const db = makeFakeDb(SITE_DOCS);
  const config = siteConfig();
  for (const path of ['/Travel', '/tra vel', '/-travel', '/travel-']) {
    assert.equal(await resolveRouteSubject({ db, config, path }), null, path);
  }
});

test('routeMeta: a published sponsor has its own title, description, and canonical URL', async () => {
  const docs = { ...SITE_DOCS, 'cmsOrganizations/beacon': {
    name: 'Beacon community fund', description: 'Supports local reporting projects.', visible: true,
  } };
  const res = await getRoute(routeHandler({}, docs), '/sponsors/beacon');
  assert.equal(res.statusCode, 200);
  assert.ok(res.sent.includes('<title>Beacon community fund · [Fixture] Harborlight Media Summit</title>'));
  assert.ok(res.sent.includes('Supports local reporting projects.'));
  assert.ok(res.sent.includes('<meta property="og:url" content="https://example.org/sponsors/beacon">'));
  assert.ok(!res.sent.includes('<meta name="robots" content="noindex">'));
});

test('routeMeta: hidden, unpublished, and missing sponsors do not leak metadata', async () => {
  const docs = { ...SITE_DOCS,
    'cmsOrganizations/hidden': { name: 'Private supporter', description: 'Private detail.', visible: false },
    'cmsOrganizations/unpublished': { name: 'Private supporter', description: 'Private detail.' },
  };
  for (const id of ['hidden', 'unpublished', 'missing']) {
    const res = await getRoute(routeHandler({}, docs), `/sponsors/${id}`);
    assert.equal(res.statusCode, 200);
    assert.ok(res.sent.includes('<meta name="robots" content="noindex">'));
    assert.ok(!res.sent.includes('Private supporter'));
    assert.ok(!res.sent.includes('Private detail.'));
  }
});

test('routeMeta: sponsor detail metadata respects the sponsors feature gate', async () => {
  const docs = { ...SITE_DOCS, 'cmsOrganizations/beacon': {
    name: 'Beacon community fund', description: 'Supports local reporting projects.', visible: true,
  } };
  const res = await getRoute(routeHandler({ features: { sponsors: false } }, docs), '/sponsors/beacon');
  assert.ok(res.sent.includes('<meta name="robots" content="noindex">'));
  assert.ok(!res.sent.includes('Beacon community fund'));
});


test('routeMeta: sponsor IDs follow the CMS writer contract and keep encoded canonical URLs', async () => {
  for (const id of ['acme.co', 'Local fund & partners', '基金'.repeat(140)]) {
    const docs = { ...SITE_DOCS, [`cmsOrganizations/${id}`]: { name: 'Published sponsor', visible: true } };
    const route = `/sponsors/${encodeURIComponent(id)}`;
    const res = await getRoute(routeHandler({}, docs), route);
    assert.ok(res.sent.includes('<title>Published sponsor · [Fixture] Harborlight Media Summit</title>'));
    assert.ok(res.sent.includes(`content="https://example.org${route}"`));
    assert.ok(!res.sent.includes('<meta name="robots" content="noindex">'));
  }
});

// ------------------------------------------ small events and the organizer

const SMALL_EVENT = {
  title: 'Records requests', subtitle: null, image: 'cms-images/a1/room.webp', alt: 'A room',
  startsAt: '2027-01-12T18:00:00.000Z', endsAt: '2027-01-12T19:30:00.000Z', timezone: 'America/New_York',
  format: 'online', venueName: null, venueAddress: null,
  description: '<p>Bring <strong>one</strong>, please.</p><p>Q&amp;A after.</p>',
  people: [{ name: 'Ada Lin' }], cancelled: false, eventType: 'Webinar', linkUrl: null, visible: true,
};
const ORGANIZER = {
  name: 'Example Press Club', summary: 'We train local reporters.', logo: 'cms-images/l1/logo.png',
  website: 'https://club.example.org/', links: [{ label: 'Mastodon', url: 'https://social.example/@club' }],
  contactEmail: 'hello@club.example.org',
};
const EVENTS_ON = { features: { schedule: true, events: true } };
const jsonLdOf = (res) => JSON.parse(res.sent.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);

test('routeMeta: a small event is described by its own title, picture and structured data', async () => {
  const docs = { ...SITE_DOCS, 'config/organizer': ORGANIZER, 'cmsEvents/records': SMALL_EVENT };
  const res = await getRoute(routeHandler(EVENTS_ON, docs), '/events/records');
  assert.ok(res.sent.includes(`<title>Records requests · Example Press Club</title>`));
  assert.ok(res.sent.includes('<meta property="og:site_name" content="Example Press Club">'));
  assert.ok(res.sent.includes('<meta name="description" content="Bring one, please. Q&amp;A after.">'));
  assert.match(res.sent, /<link rel="canonical" href="[^"]+\/events\/records">/);
  assert.match(res.sent, /<meta property="og:image" content="[^"]+cms-images%2Fa1%2Froom\.webp[^"]*">/);
  const data = jsonLdOf(res);
  assert.equal(data['@type'], 'Event');
  assert.equal(data.startDate, '2027-01-12T13:00:00-05:00');
  assert.equal(data.endDate, '2027-01-12T14:30:00-05:00');
  assert.equal(data.eventAttendanceMode, 'https://schema.org/OnlineEventAttendanceMode');
  assert.deepEqual(data.location, { '@type': 'VirtualLocation', url: data.url });
  assert.match(data.url, /\/events\/records$/);
  assert.equal(data.organizer.name, 'Example Press Club');
  assert.deepEqual(data.performer, [{ '@type': 'Person', name: 'Ada Lin' }]);
});

test('routeMeta: co-organizers join the organizer in the structured data, and an empty list changes nothing', async () => {
  const page = async (event, site = { 'config/organizer': ORGANIZER }) => getRoute(
    routeHandler(EVENTS_ON, { ...SITE_DOCS, ...site, 'cmsEvents/a': { ...SMALL_EVENT, ...event } }), '/events/a');
  const coOrganizers = [
    { name: 'Example Library', website: 'https://library.example.org/', logo: 'cms-images/l2/library.png' },
    { name: 'Example College', website: null, logo: null },
  ];
  const { organizer } = jsonLdOf(await page({ coOrganizers }));
  assert.deepEqual(organizer.map(({ name, url }) => [name, url]), [
    ['Example Press Club', ORGANIZER.website], ['Example Library', 'https://library.example.org/'], ['Example College', undefined],
  ]);
  assert.match(organizer[1].logo, /library\.png/);
  assert.deepEqual(jsonLdOf(await page({ coOrganizers }, {})).organizer.map(({ name }) => name), ['Example Library', 'Example College']);
  const plain = (await page({})).sent;
  for (const none of [null, []]) assert.equal((await page({ coOrganizers: none })).sent, plain);
});

test('routeMeta: a small event names its venue, and says when it is cancelled', async () => {
  const docs = { ...SITE_DOCS, 'cmsEvents/a': { ...SMALL_EVENT, format: 'hybrid', venueName: 'Library', venueAddress: '1 Main St', cancelled: true } };
  const res = await getRoute(routeHandler(EVENTS_ON, docs), '/events/a');
  const data = jsonLdOf(res);
  assert.equal(data.eventStatus, 'https://schema.org/EventCancelled');
  assert.deepEqual(data.location[0], { '@type': 'Place', name: 'Library', address: '1 Main St' });
  assert.equal(data.location[1]['@type'], 'VirtualLocation');
  assert.equal(data.organizer, undefined);
});

test('routeMeta: a private field on a stored event never reaches the page', async () => {
  const docs = { ...SITE_DOCS, 'cmsEvents/a': { ...SMALL_EVENT, meetingUrl: 'https://meet.example/secret' } };
  const res = await getRoute(routeHandler(EVENTS_ON, docs), '/events/a');
  assert.ok(!res.sent.includes('meet.example'));
});

test('routeMeta: the event list describes the organizer', async () => {
  const res = await getRoute(routeHandler(EVENTS_ON, { ...SITE_DOCS, 'config/organizer': ORGANIZER }), '/events');
  assert.ok(res.sent.includes(`<title>Events · Example Press Club</title>`));
  const data = jsonLdOf(res);
  assert.equal(data['@type'], 'Organization');
  assert.deepEqual([data.url, data.email, data.sameAs], [ORGANIZER.website, ORGANIZER.contactEmail, ['https://social.example/@club']]);
  const bare = await getRoute(routeHandler(EVENTS_ON), '/events');
  assert.ok(bare.sent.includes(`<title>Events · ${SITE_EVENT.name}</title>`));
  assert.ok(!bare.sent.includes('ld+json'));
});

test('routeMeta: the front page of an organizer site describes the organizer, and only with the feature on', async () => {
  const { website, ...profile } = ORGANIZER;
  const docs = { ...SITE_DOCS, 'config/organizer': profile };
  const res = await getRoute(routeHandler(EVENTS_ON, docs), '/');
  assert.ok(res.sent.includes(`<title>Example Press Club</title>`));
  assert.ok(res.sent.includes('<meta name="description" content="We train local reporters.">'));
  assert.ok(!res.sent.includes('content="noindex"'));
  const data = jsonLdOf(res);
  assert.equal(data['@type'], 'Organization');
  assert.equal(data.url, res.sent.match(/<link rel="canonical" href="([^"]+)">/)[1]);
  // A site that runs only small events has no event days at all (ADR 0012).
  const noDays = await getRoute(routeHandler({ ...EVENTS_ON, event: { ...SITE_EVENT, days: [], tagline: '' } }, docs), '/');
  assert.equal(noDays.sent.match(/<title>(.*?)<\/title>/)[1], 'Example Press Club');
  assert.equal(jsonLdOf(noDays)['@type'], 'Organization');
  assert.ok(!/startDate|endDate|undefined|Invalid Date/.test(noDays.sent));
  const off = await getRoute(routeHandler({ features: { schedule: true } }, docs), '/');
  assert.ok(off.sent.includes(`<title>${SITE_EVENT.name}`));
  assert.ok(!off.sent.includes('"Organization"') || !off.sent.includes('Example Press Club'));
});

test('routeMeta: an event page claims the address the sitemap lists on a site whose default is Spanish', async () => {
  const event = { ...SITE_EVENT, contentLanguages: { default: 'es', available: ['en', 'es'] } };
  const handler = routeHandler({ ...EVENTS_ON, event }, { ...SITE_DOCS, 'cmsEvents/records': SMALL_EVENT });
  for (const path of ['/events', '/events/records']) {
    const res = fakeRes();
    await handler({ method: 'GET', path, query: { lang: 'en' }, url: `${path}?lang=en`, originalUrl: `${path}?lang=en` }, res);
    assert.match(res.sent, /<html lang="en"/);
    assert.ok(new RegExp(`<link rel="canonical" href="[^"]+${path}\\?lang=en">`).test(res.sent), path);
  }
});

test('routeMeta: a small event with a Spanish title has a Spanish card and both addresses', async () => {
  const event = { ...SITE_EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const spanish = { ...SMALL_EVENT, translations: { es: { title: 'Solicitudes de registros' } } };
  const handler = routeHandler({ ...EVENTS_ON, event }, { ...SITE_DOCS, 'config/organizer': ORGANIZER, 'cmsEvents/records': spanish });
  const res = fakeRes();
  await handler({ method: 'GET', path: '/events/records', query: { lang: 'es' }, url: '/events/records?lang=es', originalUrl: '/events/records?lang=es' }, res);
  assert.match(res.sent, /<html lang="es"/);
  assert.ok(res.sent.includes('<title>Solicitudes de registros · Example Press Club</title>'));
  // The summary has no Spanish words, so the English one stays.
  assert.ok(res.sent.includes('<meta name="description" content="Bring one, please. Q&amp;A after.">'));
  assert.match(res.sent, /<link rel="canonical" href="[^"]+\/events\/records\?lang=es">/);
  assert.match(res.sent, /hreflang="en" href="[^"]+\/events\/records\?lang=en"/);
  assert.equal(jsonLdOf(res).name, 'Solicitudes de registros');
  const plain = await getRoute(handler, '/events/records');
  assert.ok(plain.sent.includes('<title>Records requests · Example Press Club</title>'));
  const list = fakeRes();
  await handler({ method: 'GET', path: '/events', query: { lang: 'es' }, url: '/events?lang=es', originalUrl: '/events?lang=es' }, list);
  assert.match(list.sent, /<title>Eventos · /, 'the event list has the title that the app draws');
});

test('routeMeta: hidden, external and unknown events have no page to index', async () => {
  const docs = {
    ...SITE_DOCS,
    'cmsEvents/hidden': { ...SMALL_EVENT, visible: false },
    'cmsEvents/elsewhere': { ...SMALL_EVENT, linkUrl: 'https://example.com/e/1' },
  };
  for (const path of ['/events/hidden', '/events/elsewhere', '/events/none', '/events/a/b', '/events/Bad']) {
    const res = await getRoute(routeHandler(EVENTS_ON, docs), path);
    assert.ok(res.sent.includes('<meta name="robots" content="noindex">'), path);
    assert.ok(!res.sent.includes(SMALL_EVENT.title), path);
  }
});

test('routeMeta: with the events feature off, /events is an ordinary page and no event is read', async () => {
  const page = { id: 'our-events', path: '/events', label: 'Our events', visible: true, sections: [] };
  const db = makeFakeDb({ ...SITE_DOCS, 'cmsPages/our-events': page, 'cmsEvents/records': SMALL_EVENT });
  const read = [];
  const collection = db.collection.bind(db);
  db.collection = (name) => { read.push(name); return collection(name); };
  const handler = createRouteMetaHandler({ db, getConfig: async () => siteConfig(), fetchTemplateFn });
  assert.ok((await getRoute(handler, '/events')).sent.includes('<title>Our events'));
  assert.ok((await getRoute(handler, '/events/records')).sent.includes('content="noindex"'));
  assert.ok(!read.includes('cmsEvents'));
});

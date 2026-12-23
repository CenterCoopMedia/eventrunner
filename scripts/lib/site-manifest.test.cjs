'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  classifyPage,
  classifyPages,
  buildSessionRoutes,
  buildSpeakerRoutes,
  buildSponsorRoutes,
  collectPublicRoutes,
  buildUpdateRoutes,
  buildSitemapXml,
  buildRobotsTxt,
  buildWebManifest,
  buildSiteArtifacts,
} = require('./site-manifest.cjs');
const { isPublicPage } = require('shared/page');

const PUBLIC_URL = 'https://example.org';

/** A default-shaped `config/features` doc: the §2.2 four on, the rest off. */
const FEATURES = Object.freeze({
  schedule: true,
  speakers: true,
  sponsors: true,
  attendeeDirectory: true,
  sessionBookmarks: false,
  sessionReactions: false,
  sessionMaterials: false,
  badges: false,
  liveUpdates: false,
  feedbackInbox: false,
  schedulePdf: false,
  icsExport: false,
  updates: false,
  autoApproveTicketHolders: false,
  publicAttendeeProfiles: false,
  webmcpPublic: false,
  webmcpAdmin: false,
});

function page(overrides) {
  return {
    id: 'travel', label: 'Travel', path: '/travel', order: 4, visible: true, systemPage: false,
    ...overrides,
  };
}

const PAGES = [
  page({ id: 'home', label: 'Home', path: '/', order: 0, systemPage: true }),
  page({ id: 'schedule', label: 'Schedule', path: '/schedule', order: 1, systemPage: true }),
  page({ id: 'speakers', label: 'Speakers', path: '/speakers', order: 2, systemPage: true }),
  page({ id: 'sponsors', label: 'Sponsors', path: '/sponsors', order: 3, systemPage: true }),
  page({ id: 'travel', label: 'Travel and venue', path: '/travel', order: 4 }),
  page({ id: 'faq', label: 'FAQ', path: '/faq', order: 5 }),
  // A system page whose own feature flag is off by default.
  page({ id: 'updates', label: 'Updates', path: '/updates', order: 11, systemPage: true }),
  // The authenticated attendee route: visible, its own feature
  // (attendeeDirectory) is on, but publicAttendeeProfiles is off.
  page({ id: 'attendees', label: 'Attendees', path: '/attendees', order: 10, systemPage: true }),
  // A hidden page: visible: false.
  page({ id: 'secret', label: 'Draft page', path: '/secret', order: 20, visible: false }),
];

// --- classifyPage / classifyPages ------------------------------------------

test('a page is publishable only when the shared predicate calls it public and its route needs no sign-in', () => {
  // One rule, three readers: the header navigation
  // (apps/web/src/lib/siteNavigation.js), this sitemap, and the route
  // metadata the server writes (functions/src/public/og.cjs). What is
  // local to this file is `access`: a route that shows a signed-out
  // visitor a sign-in prompt is still linked in the navigation, but it is
  // not a page to put in a sitemap.
  const features = { ...FEATURES, updates: true, publicAttendeeProfiles: false };
  for (const p of PAGES) {
    const c = classifyPage({ page: p, features });
    assert.equal(
      c.publishable,
      isPublicPage(p, features) && c.access === 'public',
      `${p.id}: publishable disagrees with isPublicPage`,
    );
  }
  // The attendees route is the case where the two answers differ.
  const attendees = PAGES.find((p) => p.id === 'attendees');
  assert.equal(isPublicPage(attendees, features), true);
  assert.equal(classifyPage({ page: attendees, features }).publishable, false);
});

test('a page that never stated whether it is visible is not published', () => {
  const stateless = { id: 'about', label: 'About', path: '/about', order: 1, systemPage: false };
  assert.equal(isPublicPage(stateless, FEATURES), false);
  const c = classifyPage({ page: stateless, features: FEATURES });
  assert.equal(c.visible, false);
  assert.equal(c.publishable, false);
});

test('a visible page with no feature gate is public', () => {
  const c = classifyPage({ page: page({ id: 'travel', path: '/travel' }), features: FEATURES });
  assert.equal(c.publishable, true);
  assert.equal(c.access, 'public');
});

test('a hidden page (visible: false) is never publishable', () => {
  const c = classifyPage({ page: page({ id: 'secret', path: '/secret', visible: false }), features: FEATURES });
  assert.equal(c.publishable, false);
  assert.equal(c.visible, false);
});

test('visible is read strictly === true — an absent field is not published', () => {
  const noVisibleField = { id: 'mid-write', path: '/mid-write' };
  const c = classifyPage({ page: noVisibleField, features: FEATURES });
  assert.equal(c.publishable, false);
  assert.equal(c.visible, false);
});

test('a system page whose own feature flag is off is not publishable', () => {
  const c = classifyPage({
    page: page({ id: 'updates', path: '/updates', systemPage: true }),
    features: { ...FEATURES, updates: false },
  });
  assert.equal(c.featureOn, false);
  assert.equal(c.publishable, false);
});

test('a system page whose own feature flag is on is publishable', () => {
  const c = classifyPage({
    page: page({ id: 'updates', path: '/updates', systemPage: true }),
    features: { ...FEATURES, updates: true },
  });
  assert.equal(c.featureOn, true);
  assert.equal(c.publishable, true);
});

test('the attendee directory is authenticated while publicAttendeeProfiles is off (the default)', () => {
  const c = classifyPage({
    page: page({ id: 'attendees', path: '/attendees', systemPage: true }),
    features: { ...FEATURES, publicAttendeeProfiles: false },
  });
  assert.equal(c.access, 'authenticated');
  assert.equal(c.publishable, false);
});

test('the attendee directory is public once publicAttendeeProfiles is turned on', () => {
  const c = classifyPage({
    page: page({ id: 'attendees', path: '/attendees', systemPage: true }),
    features: { ...FEATURES, publicAttendeeProfiles: true },
  });
  assert.equal(c.access, 'public');
  assert.equal(c.publishable, true);
});

test('classifyPages splits public pages from excluded pages and appends the static private routes', () => {
  const { public: publicRoutes, excluded } = classifyPages({ pages: PAGES, features: FEATURES });
  const publicIds = publicRoutes.map((r) => r.id).sort();
  assert.deepEqual(publicIds, ['faq', 'home', 'schedule', 'speakers', 'sponsors', 'travel']);

  const excludedIds = excluded.map((r) => r.id);
  assert.ok(excludedIds.includes('updates'));
  assert.ok(excludedIds.includes('attendees'));
  assert.ok(excludedIds.includes('secret'));

  // Every static private route from apps/web/src/App.jsx is present, each
  // carrying no cmsPages id.
  const staticPaths = [
    '/admin', '/signin', '/profile', '/dashboard', '/registration', '/tickets/mine', '/tickets/status',
    '/schedule/mine', '/speaker/profile', '/speaker/accept', '/ticket/claim',
  ];
  for (const path of staticPaths) {
    assert.ok(excluded.some((r) => r.path === path && r.id === null), `${path} must be a static excluded route`);
  }
});

test('only routes with their own subtree of further pages carry hasChildren', () => {
  const { excluded } = classifyPages({ pages: PAGES, features: FEATURES });
  const byPath = Object.fromEntries(excluded.map((r) => [r.path, r]));
  assert.equal(byPath['/admin'].hasChildren, true);
  assert.equal(byPath['/updates'].hasChildren, true);
  assert.equal(byPath['/attendees'].hasChildren, true);
  // Account pages live under /profile, such as /profile/organization (#334).
  assert.equal(byPath['/profile'].hasChildren, true);
  assert.equal(byPath['/dashboard'].hasChildren, false);
  // Its steps live under it, as /registration/:stepSlug.
  assert.equal(byPath['/registration'].hasChildren, true);
  assert.equal(byPath['/tickets/mine'].hasChildren, false);
  assert.equal(byPath['/signin'].hasChildren, false);
});

// --- buildSitemapXml --------------------------------------------------------

test('sitemap lists the Spanish address of a small event whose title reads in Spanish', () => {
  const xml = buildSitemapXml({
    event: { contentLanguages: { default: 'en', available: ['en', 'es'] } },
    publicUrl: PUBLIC_URL, pages: PAGES, features: { ...FEATURES, events: true },
    events: [
      { id: 'clinic', title: 'Records clinic', visible: true, translations: { es: { title: 'Taller de registros' } } },
      { id: 'plain', title: 'Plain', visible: true, translations: { es: { subtitle: 'Solo el resumen' } } },
    ],
  });
  for (const language of ['en', 'es']) assert.ok(xml.includes(`<loc>${PUBLIC_URL}/events/clinic?lang=${language}</loc>`));
  assert.ok(xml.includes(`<loc>${PUBLIC_URL}/events/plain</loc>`));
  assert.doesNotMatch(xml, /plain\?lang/);
});

test('sitemap pairs approved canonical language URLs and preserves route exclusions', () => {
  const event = { contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const args = {
    event, publicUrl: PUBLIC_URL, features: FEATURES,
    pages: PAGES.map((p) => ({ ...p, translations: { es: { label: 'Información' } } })),
    sessions: [
      { id: 'maps', title: 'Maps', visible: true, translations: { es: { title: 'Mapas' } } },
      { id: 'partial', title: 'Maps', description: 'Bring a map.', visible: true, translations: { es: { title: 'Mapas' } } },
      { id: 'hidden', title: 'Hidden', visible: false, translations: { es: { title: 'Oculto' } } },
    ],
  };
  const xml = buildSitemapXml(args);
  assert.match(xml, /xmlns:xhtml="http:\/\/www.w3.org\/1999\/xhtml"/);
  for (const route of ['/travel', '/schedule/maps']) {
    for (const language of ['en', 'es']) {
      const href = `${PUBLIC_URL}${route}?lang=${language}`;
      assert.ok(xml.includes(`<loc>${href}</loc>`));
      assert.equal(xml.split(`<xhtml:link rel="alternate" hreflang="${language}" href="${href}"/>`).length - 1, 2);
    }
  }
  assert.match(xml, /<loc>https:\/\/example.org\/schedule\/partial<\/loc>/);
  assert.doesNotMatch(xml, /example.org\/\?lang|partial\?lang|\/schedule\/hidden|\/attendees|\/secret|\/updates/);
  const removed = buildSitemapXml({ ...args, event: {} });
  assert.match(removed, /<loc>https:\/\/example.org\/schedule\/maps<\/loc>/);
  assert.doesNotMatch(removed, /lang=|xmlns:xhtml/);
  const demo = buildSiteArtifacts({ ...args, hashRouter: true }).sitemapXml;
  assert.doesNotMatch(demo, /lang=|xmlns:xhtml/);
});

test('the sitemap lists only public routes as absolute URLs', () => {
  const xml = buildSitemapXml({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES });
  assert.match(xml, /<loc>https:\/\/example\.org\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/example\.org\/travel<\/loc>/);
  assert.match(xml, /<loc>https:\/\/example\.org\/schedule<\/loc>/);
});

test('the homepage only advertises a Spanish document when its published metadata is available', () => {
  const event = { name: 'Local news summit', contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const subtitle = {
    section: 'hero', field: 'subtitle', blockType: 'text', visible: true,
    value: 'Meet the newsrooms.', translations: { es: { value: 'Conoce a las redacciones.' } },
  };
  const args = { publicUrl: PUBLIC_URL, event, pages: PAGES, features: FEATURES, blocks: [subtitle] };
  const xml = buildSitemapXml(args);
  for (const language of ['en', 'es']) {
    const href = `${PUBLIC_URL}/?lang=${language}`;
    assert.ok(xml.includes(`<loc>${href}</loc>`));
    assert.equal(xml.split(`<xhtml:link rel="alternate" hreflang="${language}" href="${href}"/>`).length - 1, 2);
  }
  const hidden = buildSitemapXml({ ...args, blocks: [{ ...subtitle, visible: false }] });
  const demo = buildSiteArtifacts({ ...args, hashRouter: true }).sitemapXml;
  for (const english of [hidden, demo]) {
    assert.ok(english.includes(`<loc>${PUBLIC_URL}/</loc>`));
    assert.doesNotMatch(english, /\/?lang=/);
  }
});

test('a hidden page never appears in the sitemap', () => {
  const xml = buildSitemapXml({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES });
  assert.doesNotMatch(xml, /\/secret</);
});

test('a system page whose flag is off never appears in the sitemap', () => {
  const xml = buildSitemapXml({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES });
  assert.doesNotMatch(xml, /\/updates</);
});

test('the authenticated attendee route never appears in the sitemap', () => {
  const xml = buildSitemapXml({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES });
  assert.doesNotMatch(xml, /\/attendees</);
});

test('a trailing slash on the configured public URL is not doubled', () => {
  const xml = buildSitemapXml({ publicUrl: `${PUBLIC_URL}/`, pages: PAGES, features: FEATURES });
  assert.match(xml, /<loc>https:\/\/example\.org\/<\/loc>/);
  assert.doesNotMatch(xml, /example\.org\/\//);
});

test('an XML-sensitive character in a path segment is percent-encoded, never left as a raw XML special', () => {
  const withAmp = [...PAGES, page({ id: 'q-and-a', path: '/q&a' })];
  const xml = buildSitemapXml({ publicUrl: PUBLIC_URL, pages: withAmp, features: FEATURES });
  // encodeURIComponent handles '&' itself (-> %26), so escapeXml never sees
  // a raw '&' to turn into '&amp;' — percent-encoding runs first.
  assert.match(xml, /<loc>https:\/\/example\.org\/q%26a<\/loc>/);
  assert.doesNotMatch(xml, /q&a</);
  assert.doesNotMatch(xml, /q&amp;a/);
});

test('a route segment with a space is percent-encoded before it is XML-escaped', () => {
  const sessions = [{ id: 'opening session', visible: true }];
  const xml = buildSitemapXml({
    publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES, sessions,
  });
  assert.match(xml, /<loc>https:\/\/example\.org\/schedule\/opening%20session<\/loc>/);
  assert.doesNotMatch(xml, /opening session</);
});

test('a route segment with a non-ASCII character is percent-encoded', () => {
  const speakers = [{ slug: 'josé-garcía' }];
  const xml = buildSitemapXml({
    publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES, speakers,
  });
  assert.match(xml, /<loc>https:\/\/example\.org\/speakers\/jos%C3%A9-garc%C3%ADa<\/loc>/);
});

test('crawler files require the validated public base', () => {
  for (const publicUrl of ['', undefined, null, '  https://example.org/  ', 'not a url', 'https://example.org/site/?x=1#y']) {
    const args = { publicUrl, pages: PAGES, features: FEATURES };
    assert.throws(() => buildSitemapXml(args), /public URL is required|must be an HTTPS URL/);
    assert.throws(() => buildRobotsTxt(args), /public URL is required|must be an HTTPS URL/);
  }
});

test('mounted crawler files cover the event and preserve robots match boundaries', () => {
  const mount = '/events/conference';
  const publicUrl = `${PUBLIC_URL}${mount}`;
  const pages = PAGES.map((page) => page.id === 'home' ? { ...page, visible: false } : page);
  const args = { publicUrl, pages, features: FEATURES };
  const { sitemapXml, robotsTxt, manifest } = buildSiteArtifacts(args);
  const locations = Array.from(sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/gu), ([, url]) => url);
  assert.ok(locations.includes(`${publicUrl}/travel`));
  assert.ok(locations.every((url) => url.startsWith(`${publicUrl}/`)));

  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.ok(manifest.icons.every(({ src }) => !src.startsWith('/')));

  const lines = robotsTxt.split('\n');
  assert.ok(lines.includes('User-agent: *'));
  assert.ok(lines.includes(`Sitemap: ${publicUrl}/sitemap.xml`));
  const rules = lines.filter((line) => line.startsWith('Disallow: ')).map((line) => line.slice('Disallow: '.length));
  assert.ok(rules.every((rule) => rule.startsWith(`${mount}/`)));
  assert.ok(!lines.some((line) => line.startsWith('Allow: ')));
  for (const path of ['/$', '/secret$', '/admin$', '/admin/*', '/speaker/accept', '/ticket/claim']) {
    assert.ok(rules.includes(`${mount}${path}`), path);
  }
  assert.ok(rules.some((rule) => `${mount}/ticket/claim?token=fixture`.startsWith(rule)));
  assert.ok(!rules.some((rule) => `${mount}-next/admin`.startsWith(rule)));
});

// --- buildRobotsTxt ----------------------------------------------------------

test('robots.txt names the hidden page, the flag-off system page, and the attendee route, exact-path anchored', () => {
  const robots = buildRobotsTxt({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES });
  assert.match(robots, /^Disallow: \/secret\$$/m);
  assert.match(robots, /^Disallow: \/updates\$$/m);
  assert.match(robots, /^Disallow: \/attendees\$$/m);
  assert.match(robots, /^Disallow: \/admin\$$/m);
});

test('robots.txt names every non-token static private route, exact-path anchored', () => {
  const robots = buildRobotsTxt({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES });
  for (const path of ['/signin', '/profile', '/dashboard', '/registration', '/tickets/mine', '/tickets/status', '/schedule/mine', '/speaker/profile']) {
    assert.ok(robots.split('\n').includes(`Disallow: ${path}$`), path);
  }
});

test('robots.txt disallows the account pages under /profile as well as /profile itself', () => {
  const robots = buildRobotsTxt({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES }).split('\n');
  assert.ok(robots.includes('Disallow: /profile$'));
  assert.ok(robots.includes('Disallow: /profile/*'));
});

test('a token-bearing route is disallowed as an unanchored prefix, not an anchored exact path', () => {
  const robots = buildRobotsTxt({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES });
  assert.match(robots, /^Disallow: \/speaker\/accept$/m);
  assert.match(robots, /^Disallow: \/ticket\/claim$/m);
  // Never the anchored form — it would refuse to match the real,
  // token-bearing URL these rules exist to keep out of a search index.
  assert.doesNotMatch(robots, /^Disallow: \/speaker\/accept\$$/m);
  assert.doesNotMatch(robots, /^Disallow: \/ticket\/claim\$$/m);
});

test('the unanchored token-route rule matches the real query-bearing URL it is meant to block', () => {
  // functions/src/speakers/inviteTokens.cjs builds exactly this shape.
  const realUrl = '/speaker/accept?token=abc123XYZ';
  const robots = buildRobotsTxt({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES });
  const rule = robots.split('\n').find((line) => line.startsWith('Disallow: /speaker/accept'));
  assert.ok(rule, 'a /speaker/accept disallow rule must exist');
  const value = rule.slice('Disallow: '.length);
  // robots.txt disallow matching is a plain prefix test over path+query
  // (Google's spec) unless the rule ends in $ — this asserts the actual
  // matching behavior the unanchored fix depends on.
  assert.ok(realUrl.startsWith(value), `${JSON.stringify(value)} must be a prefix of ${realUrl}`);
});

test('a route with children also gets a subtree wildcard rule', () => {
  const robots = buildRobotsTxt({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES });
  assert.match(robots, /^Disallow: \/admin\/\*$/m);
  assert.match(robots, /^Disallow: \/updates\/\*$/m);
  assert.match(robots, /^Disallow: \/attendees\/\*$/m);
});

test('a childless excluded route gets no subtree wildcard rule', () => {
  const robots = buildRobotsTxt({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES });
  assert.doesNotMatch(robots, /^Disallow: \/secret\/\*$/m);
  assert.doesNotMatch(robots, /^Disallow: \/signin\/\*$/m);
});

test('a hidden home page is disallowed as the exact root, never as a bare prefix that blocks the whole site', () => {
  const withHiddenHome = PAGES.map((p) => (p.id === 'home' ? { ...p, visible: false } : p));
  const robots = buildRobotsTxt({ publicUrl: PUBLIC_URL, pages: withHiddenHome, features: FEATURES });
  assert.match(robots, /^Disallow: \/\$$/m);
  // Never the unanchored form — that would read as "disallow everything".
  assert.doesNotMatch(robots, /^Disallow: \/$/m);
});

test('robots.txt allows the site by default and names its sitemap', () => {
  const robots = buildRobotsTxt({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES });
  assert.match(robots, /^User-agent: \*$/m);
  assert.match(robots, /^Allow: \/$/m);
  assert.match(robots, /^Sitemap: https:\/\/example\.org\/sitemap\.xml$/m);
});

test('robots.txt never disallows a public route', () => {
  const robots = buildRobotsTxt({ publicUrl: PUBLIC_URL, pages: PAGES, features: FEATURES });
  assert.doesNotMatch(robots, /^Disallow: \/travel\$$/m);
  assert.doesNotMatch(robots, /^Disallow: \/schedule\$$/m);
  assert.doesNotMatch(robots, /^Disallow: \/\$$/m);
});

test('an anchored disallow rule does not also block a look-alike sibling path', () => {
  // The whole point of the $ anchor: /travel must not shadow /travel-guide.
  const withGuide = [...PAGES, page({ id: 'travel-guide', path: '/travel-guide', visible: false })];
  const robots = buildRobotsTxt({ publicUrl: PUBLIC_URL, pages: withGuide, features: FEATURES });
  assert.match(robots, /^Disallow: \/travel-guide\$$/m);
  // /travel itself stays public and undisallowed.
  assert.doesNotMatch(robots, /^Disallow: \/travel\$$/m);
});

// --- buildSessionRoutes / buildSpeakerRoutes / buildUpdateRoutes ------------
//
// Each is gated on `parentPublic` alone — whether the parent cmsPages page
// (schedule/speakers/updates) is itself classified public, which already
// folds in the feature flag (classifyPage's `publishable`). See the
// "parent page classification" section below for the visible:false case
// this is specifically about.

test('buildSessionRoutes lists a published session and drops a draft one', () => {
  const sessions = [
    { id: 'keynote', visible: true },
    { id: 'draft-session', visible: false },
  ];
  const routes = buildSessionRoutes({ sessions, parentPublic: true });
  assert.deepEqual(routes, [{ id: 'keynote', path: '/schedule/keynote' }]);
});

test('buildSessionRoutes lists nothing while the parent page is not public', () => {
  const sessions = [{ id: 'keynote', visible: true }];
  const routes = buildSessionRoutes({ sessions, parentPublic: false });
  assert.deepEqual(routes, []);
});

test('buildSessionRoutes drops the reserved id "mine" — App.jsx routes /schedule/mine to the personal schedule', () => {
  const sessions = [
    { id: 'keynote', visible: true },
    { id: 'mine', visible: true },
  ];
  const routes = buildSessionRoutes({ sessions, parentPublic: true });
  assert.deepEqual(routes, [{ id: 'keynote', path: '/schedule/keynote' }]);
});

test('buildSpeakerRoutes lists an approved speaker by slug', () => {
  const speakers = [{ slug: 'rae-okonkwo' }];
  const routes = buildSpeakerRoutes({ speakers, parentPublic: true });
  assert.deepEqual(routes, [{ id: 'rae-okonkwo', path: '/speakers/rae-okonkwo' }]);
});

test('buildSpeakerRoutes lists nothing while the parent page is not public', () => {
  const speakers = [{ slug: 'rae-okonkwo' }];
  const routes = buildSpeakerRoutes({ speakers, parentPublic: false });
  assert.deepEqual(routes, []);
});

test('buildSpeakerRoutes drops a projection entry with no slug rather than emit a broken URL', () => {
  const speakers = [{ slug: 'rae-okonkwo' }, { firstName: 'No Slug' }];
  const routes = buildSpeakerRoutes({ speakers, parentPublic: true });
  assert.deepEqual(routes, [{ id: 'rae-okonkwo', path: '/speakers/rae-okonkwo' }]);
});

test('buildUpdateRoutes lists a published update and drops a draft one', () => {
  const updates = [
    { id: 'week-one', visible: true },
    { id: 'draft-update', visible: false },
  ];
  const routes = buildUpdateRoutes({ updates, parentPublic: true });
  assert.deepEqual(routes, [{ id: 'week-one', path: '/updates/week-one' }]);
});

test('buildUpdateRoutes lists nothing while the parent page is not public', () => {
  const updates = [{ id: 'week-one', visible: true }];
  const routes = buildUpdateRoutes({ updates, parentPublic: false });
  assert.deepEqual(routes, []);
});

test('the sitemap includes published session, speaker, and update detail routes', () => {
  const xml = buildSitemapXml({
    publicUrl: PUBLIC_URL,
    pages: PAGES,
    features: { ...FEATURES, updates: true },
    sessions: [{ id: 'keynote', visible: true }, { id: 'draft', visible: false }],
    speakers: [{ slug: 'rae-okonkwo' }],
    updates: [{ id: 'week-one', visible: true }, { id: 'draft-update', visible: false }],
  });
  assert.match(xml, /<loc>https:\/\/example\.org\/schedule\/keynote<\/loc>/);
  assert.match(xml, /<loc>https:\/\/example\.org\/speakers\/rae-okonkwo<\/loc>/);
  assert.match(xml, /<loc>https:\/\/example\.org\/updates\/week-one<\/loc>/);
  assert.doesNotMatch(xml, /\/schedule\/draft</);
  assert.doesNotMatch(xml, /\/updates\/draft-update</);
});

test('the sitemap never lists a session whose id is the reserved "mine"', () => {
  const xml = buildSitemapXml({
    publicUrl: PUBLIC_URL,
    pages: PAGES,
    features: FEATURES,
    sessions: [{ id: 'keynote', visible: true }, { id: 'mine', visible: true }],
  });
  assert.match(xml, /\/schedule\/keynote</);
  assert.doesNotMatch(xml, /\/schedule\/mine</);
});

// --- parent page classification gates the detail families -------------------

test('a session detail route is excluded once its parent schedule page is hidden, even with the feature on', () => {
  const hiddenSchedule = PAGES.map((p) => (p.id === 'schedule' ? { ...p, visible: false } : p));
  const xml = buildSitemapXml({
    publicUrl: PUBLIC_URL,
    pages: hiddenSchedule,
    features: FEATURES,
    sessions: [{ id: 'keynote', visible: true }],
  });
  assert.doesNotMatch(xml, /\/schedule\/keynote</);
  // robots.txt agrees: the whole /schedule subtree is disallowed, so the
  // sitemap must never contradict that by listing a page under it.
  const robots = buildRobotsTxt({ publicUrl: PUBLIC_URL, pages: hiddenSchedule, features: FEATURES });
  assert.match(robots, /^Disallow: \/schedule\/\*$/m);
});

test('a speaker detail route is excluded once its parent speakers page is hidden, even with the feature on', () => {
  const hiddenSpeakers = PAGES.map((p) => (p.id === 'speakers' ? { ...p, visible: false } : p));
  const xml = buildSitemapXml({
    publicUrl: PUBLIC_URL,
    pages: hiddenSpeakers,
    features: FEATURES,
    speakers: [{ slug: 'rae-okonkwo' }],
  });
  assert.doesNotMatch(xml, /\/speakers\/rae-okonkwo</);
});

test('an update detail route is excluded once its parent updates page is hidden, even with the feature on', () => {
  const hiddenUpdates = PAGES.map((p) => (p.id === 'updates' ? { ...p, visible: false } : p));
  const xml = buildSitemapXml({
    publicUrl: PUBLIC_URL,
    pages: hiddenUpdates,
    features: { ...FEATURES, updates: true },
    updates: [{ id: 'week-one', visible: true }],
  });
  assert.doesNotMatch(xml, /\/updates\/week-one</);
});

test('a session detail route is still listed once the schedule page is visible and its feature is on', () => {
  const xml = buildSitemapXml({
    publicUrl: PUBLIC_URL,
    pages: PAGES,
    features: FEATURES,
    sessions: [{ id: 'keynote', visible: true }],
  });
  assert.match(xml, /\/schedule\/keynote</);
});

// --- buildWebManifest ---------------------------------------------------------

test('the manifest carries the event name, short name, and tagline', () => {
  const manifest = buildWebManifest({
    event: { name: 'Harborlight Summit', shortName: 'HARBOR', tagline: 'A three-day event.' },
    theme: {},
  });
  assert.equal(manifest.name, 'Harborlight Summit');
  assert.equal(manifest.short_name, 'HARBOR');
  assert.equal(manifest.description, 'A three-day event.');
  assert.equal(manifest.display, 'standalone');
});

test('start_url and scope are manifest-relative, not origin-root — the manifest resolves them against its own URL', () => {
  const manifest = buildWebManifest({ event: { name: 'x', shortName: 'x' }, theme: {} });
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  // Never origin-root: that breaks the moment the manifest is not served
  // from the domain root, which the demo (/eventrunner/demo/) never is.
  assert.notEqual(manifest.start_url, '/');
  assert.notEqual(manifest.scope, '/');
});

test('the manifest lists exactly the two live PNG app icons, as manifest-relative paths for purpose any', () => {
  const manifest = buildWebManifest({ event: { name: 'x', shortName: 'x' }, theme: {} });
  assert.deepEqual(manifest.icons, [
    { src: 'app-icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: 'app-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  ]);
  for (const icon of manifest.icons) {
    assert.equal(icon.src.startsWith('/'), false, `${icon.src} must not be origin-root-relative`);
    assert.doesNotMatch(icon.src, /\.svg$/);
  }
});

/**
 * The manifest half of Chrome's install check: a name, a start URL, an
 * app display mode, no redirect to a store app, and a 192 and a 512 PNG
 * icon whose purpose includes `any`. The e2e installability spec asks the
 * browser itself; this pins the shape for every input the builder takes.
 */
function assertInstallableShape(manifest) {
  assert.ok(manifest.name || manifest.short_name);
  assert.equal(typeof manifest.start_url, 'string');
  assert.ok(['fullscreen', 'standalone', 'minimal-ui'].includes(manifest.display));
  assert.notEqual(manifest.prefer_related_applications, true);
  for (const size of [192, 512]) {
    const icon = manifest.icons.find((candidate) => candidate.sizes.split(' ').includes(`${size}x${size}`));
    assert.ok(icon, `a ${size} icon`);
    assert.equal(icon.type, 'image/png');
    assert.ok(icon.purpose.split(' ').includes('any'), `the ${size} icon's purpose includes any`);
  }
}

test('the manifest has the shape the browser install check needs, configured or not', () => {
  assertInstallableShape(buildWebManifest({ event: {}, theme: {} }));
  assertInstallableShape(buildWebManifest({
    event: { name: 'Harborlight Summit', shortName: 'HARBOR', tagline: 'Three days.' },
    theme: { colors: { primary: 'rgb(20, 40, 60)' } },
  }));
});

test('theme_color and background_color are set only when the event has configured them', () => {
  const unconfigured = buildWebManifest({ event: { name: 'x', shortName: 'x' }, theme: {} });
  assert.equal('theme_color' in unconfigured, false);
  assert.equal('background_color' in unconfigured, false);

  const configured = buildWebManifest({
    event: { name: 'x', shortName: 'x' },
    theme: { colors: { primary: 'rgb(20, 40, 60)', surface: 'rgb(250, 250, 250)' } },
  });
  assert.equal(configured.theme_color, 'rgb(20, 40, 60)');
  assert.equal(configured.background_color, 'rgb(250, 250, 250)');
});

test('a missing event name and short name still produce a valid, event-neutral manifest', () => {
  const manifest = buildWebManifest({ event: {}, theme: {} });
  assert.equal(manifest.name, 'Event site');
  assert.equal(manifest.short_name, 'Event');
  assert.equal('description' in manifest, false);
});

// --- the checked-in fallback manifest (apps/web/public/manifest.webmanifest) -

test('the checked-in fallback manifest matches the neutral shape buildWebManifest produces, with committed icons', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const fallbackPath = path.join(__dirname, '..', '..', 'apps', 'web', 'public', 'manifest.webmanifest');
  const { icons, ...fallback } = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
  const { icons: liveIcons, ...neutral } = buildWebManifest({ event: {}, theme: {} });
  assert.deepEqual(fallback, neutral);
  // The dev server and a hand deploy have no appIcon function, so the
  // fallback names the placeholder files that ship beside it, the same
  // sizes the live manifest lists.
  assert.deepEqual(icons.map((icon) => icon.sizes), liveIcons.map((icon) => icon.sizes));
  for (const icon of icons) {
    assert.ok(fs.existsSync(path.join(path.dirname(fallbackPath), icon.src)), `${icon.src} is committed`);
  }
});

// --- buildSiteArtifacts -------------------------------------------------------

test('buildSiteArtifacts produces all three files from one read', () => {
  const { sitemapXml, robotsTxt, manifest } = buildSiteArtifacts({
    event: { name: 'Harborlight Summit', shortName: 'HARBOR' },
    features: FEATURES,
    theme: {},
    pages: PAGES,
    publicUrl: PUBLIC_URL,
  });
  assert.match(sitemapXml, /<urlset/);
  assert.match(robotsTxt, /User-agent: \*/);
  assert.equal(manifest.name, 'Harborlight Summit');
});

test('while the coming-soon page shows, the sitemap lists only the home page', () => {
  const args = { event: { name: 'Harborlight Summit' }, features: FEATURES, theme: {}, pages: PAGES, publicUrl: PUBLIC_URL };
  const open = buildSiteArtifacts(args).sitemapXml.match(/<loc>[^<]+<\/loc>/g);
  assert.ok(open.length > 1, 'the open site lists more than its home page');
  const comingSoon = buildSiteArtifacts({ ...args, comingSoon: true }).sitemapXml.match(/<loc>[^<]+<\/loc>/g);
  assert.deepEqual(comingSoon, ['<loc>https://example.org/</loc>']);
});


test('sponsor profile routes require a visible record and a public parent', () => {
  const organizations = [{ id: 'beacon', visible: true }, { id: 'draft', visible: false }, { id: 'unset' }, { visible: true }];
  assert.deepEqual(buildSponsorRoutes({ organizations, parentPublic: true }), [{ id: 'beacon', path: '/sponsors/beacon' }]);
  for (const page of [
    { id: 'sponsors', path: '/sponsors', visible: false, systemPage: true },
  ]) {
    const routes = collectPublicRoutes({ pages: [page], features: { sponsors: true }, organizations });
    assert.equal(routes.some((route) => route.path === '/sponsors/beacon'), false);
  }
  assert.deepEqual(buildSponsorRoutes({ organizations, parentPublic: false }), []);
  const page = { id: 'sponsors', path: '/sponsors', visible: true, systemPage: true };
  assert.ok(collectPublicRoutes({ pages: [page], features: { sponsors: true }, organizations }).some((route) => route.path === '/sponsors/beacon'));
  assert.equal(collectPublicRoutes({ pages: [page], features: { sponsors: false }, organizations }).length, 0);
});


test('site artifacts refuse legacy pitch page collisions before deployment', () => {
  for (const path of ['/pitch', '/pitch/guidelines']) {
    for (const visible of [true, false]) {
      const pages = [...PAGES, page({ id: 'legacy-pitch', path, visible })];
      assert.throws(() => buildSiteArtifacts({ publicUrl: PUBLIC_URL, pages, features: FEATURES }), /Session pitch route collision: Rename the CMS page paths/);
    }
  }
  assert.doesNotThrow(() => buildSiteArtifacts({ publicUrl: PUBLIC_URL, pages: [...PAGES, page({ path: '/pitching' })], features: FEATURES }));
});

test('an organization site lists its front page, whatever the conference home page record says', () => {
  const features = { ...FEATURES, events: true };
  const hidden = PAGES.map((entry) => entry.id === 'home' ? { ...entry, visible: false } : entry);
  for (const pages of [PAGES, hidden, PAGES.filter((entry) => entry.id !== 'home')]) {
    const { sitemapXml, robotsTxt } = buildSiteArtifacts({ publicUrl: PUBLIC_URL, pages, features });
    assert.equal(sitemapXml.split(`<loc>${PUBLIC_URL}/</loc>`).length, 2);
    assert.doesNotMatch(robotsTxt, /Disallow: \/\$/);
  }
  assert.match(buildSiteArtifacts({ publicUrl: PUBLIC_URL, pages: hidden, features: FEATURES }).robotsTxt, /Disallow: \/\$/);
});

test('an organization site lists no conference page, whatever the features of the conference say', () => {
  const all = { ...FEATURES, schedule: true, speakers: true, sponsors: true, updates: true };
  const paths = (features) => [...buildSitemapXml({
    publicUrl: PUBLIC_URL, pages: PAGES, features, sessions: [{ id: 's-1', visible: true }], speakers: [{ slug: 'rae' }],
    organizations: [{ id: 'acme', visible: true }], updates: [{ id: 'u-1', visible: true }],
  }).matchAll(/<loc>([^<?]+)/g)].map(([, url]) => url.slice(PUBLIC_URL.length));
  for (const path of ['/schedule', '/schedule/s-1', '/speakers/rae', '/sponsors/acme', '/updates/u-1']) assert.ok(paths(all).includes(path), path);
  const small = paths({ ...all, events: true });
  assert.deepEqual(small.filter((path) => /^\/(schedule|speakers|sponsors|attendees)/.test(path)), []);
  assert.ok(small.includes('/updates/u-1'));
  assert.deepEqual(paths({ ...all, events: true, updates: false }).filter((path) => path.startsWith('/updates')), []);
});

test('small event pages join the sitemap only with the events feature on', () => {
  const events = [
    { id: 'webinar', visible: true, cancelled: false, linkUrl: null },
    { id: 'cancelled', visible: true, cancelled: true, linkUrl: null },
    { id: 'elsewhere', visible: true, cancelled: false, linkUrl: 'https://example.com/e/1' },
    { id: 'hidden', visible: false, cancelled: false, linkUrl: null },
  ];
  const sitemap = (features, extra) => buildSitemapXml({ publicUrl: PUBLIC_URL, pages: PAGES, features, ...extra });
  assert.equal(sitemap(FEATURES, { events }), sitemap(FEATURES, {}));
  const on = sitemap({ ...FEATURES, events: true }, { events });
  assert.deepEqual([...on.matchAll(/<loc>[^<]*(\/events[^<]*)<\/loc>/g)].map(([, path]) => path), ['/events', '/events/webinar']);
  assert.ok(!sitemap({ ...FEATURES, events: true }, { events, comingSoon: true }).includes('/events'));
});

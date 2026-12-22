'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  defaultPages, buildSeedContent, placeholderBlock, LEGAL_PAGE_IDS, OBSOLETE_CONTENT_IDS, REPLACED_CONTENT_IDS,
  internals: { CONFIG_SEEDS },
} = require('./seed.cjs');
const { CONFIG_SEED_KEYS } = require('shared/seedCount');
const { pageHeading } = require('shared/page');
const { buildConfigDocs } = require('./answers.cjs');
const { validatePageDoc } = require('../../functions/src/cms/pages.cjs');
const { BLOCK_TYPES } = require('shared/blockTypes');
const { RESERVED_PATH_SEGMENTS } = require('shared/routing');
const {
  demoEvent, DEMO_ANSWERS, DEMO_ORGANIZATIONS, DEMO_SPEAKERS, DEMO_PAGE_EXTRA_CONTENT,
} = require('./demo-event.cjs');

const TIER_A = { publicUrl: 'https://example.org', ticketingProvider: 'none', emailProvider: 'console' };

/**
 * The demo fixture's identity phrases — event, venue, city,
 * operator, sponsors, and speakers — come from `demo-event.cjs`. The
 * named organizational context is protected explicitly too. Match complete institution
 * names: a neutral instruction mentioning "information" must not be
 * mistaken for the named NC News & Information Summit.
 */
function demoFixtureProperNouns() {
  const phrases = [
    DEMO_ANSWERS.event.name,
    DEMO_ANSWERS.event.venue.name,
    DEMO_ANSWERS.event.venue.city,
    DEMO_ANSWERS.event.legal.operatorName,
    'Catherine Komp',
    ...DEMO_ORGANIZATIONS.map((org) => org.name),
    ...DEMO_SPEAKERS.flatMap((speaker) => [speaker.firstName, speaker.lastName, speaker.organization]),
  ];
  return [...new Set(phrases
    .map((phrase) => String(phrase).replace(/\[Demo\]/gi, '').trim().toLowerCase())
    .filter((phrase) => phrase.length >= 3))];
}

function isNonEmptyDescription(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function configDocs(overrides = {}) {
  const built = buildConfigDocs({
    answers: {
      adminEmails: ['ops@example.org'],
      event: {
        name: 'Test Gathering',
        shortName: 'TEST',
        timezone: 'UTC',
        sender: { email: 'hello@example.org' },
        legal: {
          operatorName: 'Test Operator',
          supportEmail: 'support@example.org',
          conductEmail: 'conduct@example.org',
        },
        venue: { name: 'Test Hall', addressLine1: '1 Test Way', city: 'Testville', region: 'TS', postalCode: '00000', country: 'US' },
        ...overrides.event,
      },
    },
    tierA: { ...TIER_A, ...overrides.tierA },
    now: () => 0,
  });
  assert.equal(built.ok, true, built.errors.join('; '));
  return built.docs;
}

test('the fifteen default pages are seeded, with the six system pages marked', () => {
  const pages = defaultPages();
  assert.deepEqual(
    pages.map((p) => p.id),
    [
      'home', 'schedule', 'speakers', 'sponsors', 'travel', 'faq', 'conduct', 'contact',
      'privacy', 'terms', 'attendees', 'updates', 'recap', 'guidelines', 'city_guide',
    ],
  );
  assert.deepEqual(
    pages.filter((p) => p.systemPage).map((p) => p.id),
    ['home', 'schedule', 'speakers', 'sponsors', 'attendees', 'updates'],
  );
});

test('every seeded label is short enough to sit on one navigation row', () => {
  // The header nav and the footer page list both print `label`, all fifteen
  // of them, on one row. The old labels ("Frequently asked questions",
  // "Terms of service") wrapped the header on a phone. Twelve characters is
  // the widest label that fits, which "City guide" and "Guidelines" both
  // sit inside; the number exists so a new seeded page cannot quietly
  // reintroduce the problem.
  for (const page of defaultPages()) {
    assert.ok(
      page.label.length <= 12,
      `page "${page.id}" has a ${page.label.length}-character nav label: "${page.label}"`,
    );
  }
});

test('the four pages whose short label reads oddly as a heading state their full title', () => {
  const byId = new Map(defaultPages().map((p) => [p.id, p]));
  assert.deepEqual(
    [...byId.values()].filter((p) => p.title !== undefined).map((p) => p.id),
    ['faq', 'conduct', 'privacy', 'terms'],
  );
  assert.equal(pageHeading(byId.get('faq')), 'Frequently asked questions');
  assert.equal(pageHeading(byId.get('conduct')), 'Code of conduct');
  assert.equal(pageHeading(byId.get('privacy')), 'Privacy policy');
  assert.equal(pageHeading(byId.get('terms')), 'Terms of service');
  // Every other page names itself once: the label IS the heading.
  for (const page of byId.values()) {
    if (page.title !== undefined) continue;
    assert.equal(pageHeading(page), page.label, `page "${page.id}" should be headed by its label`);
  }
});

test('shortening the labels moved no page path and no section id', () => {
  // A label is copy. A path is an address a reader may have bookmarked and
  // a section id is the key every cmsContent block is filed under, so
  // neither may travel with a rename.
  const paths = Object.fromEntries(defaultPages().map((p) => [p.id, p.path]));
  assert.deepEqual(paths, {
    home: '/', schedule: '/schedule', speakers: '/speakers', sponsors: '/sponsors',
    travel: '/travel', faq: '/faq', conduct: '/conduct', contact: '/contact',
    privacy: '/privacy', terms: '/terms', attendees: '/attendees', updates: '/updates',
    recap: '/recap', guidelines: '/guidelines', city_guide: '/city-guide',
  });
});

test('no seeded section is hidden or revealed by the shortened labels', () => {
  // ContentPage hides a section whose heading repeats the page's own
  // (isTitleRepeatingSection). Two of its three clauses read the label and
  // the heading, so a rename could silently hide a section of real content
  // or expose a stand-in one. Nothing in the seed matches by name at all —
  // every stand-in section is matched by its `_intro`/`_header` id — so the
  // set is unchanged, and this pins that.
  for (const page of defaultPages()) {
    for (const section of page.sections) {
      assert.notEqual(
        section.label, page.label,
        `section "${section.id}" is hidden by matching its page's nav label`,
      );
      assert.notEqual(
        section.label, pageHeading(page),
        `section "${section.id}" is hidden by matching its page's heading`,
      );
    }
  }
  const standIns = defaultPages().flatMap((page) =>
    page.sections.filter((s) => /_intro$|_header$/.test(s.id)).map((s) => s.id));
  assert.deepEqual(standIns, [
    'travel_header', 'faq_intro', 'conduct_intro', 'contact_intro',
    'privacy_intro', 'terms_intro', 'guidelines_intro', 'city_guide_intro',
  ]);
});

test('every page a SystemPage route asks for is actually seeded', () => {
  // The gap this test exists to close: attendees and updates render through
  // SystemPage — which reads the page's template, layout, and section slots
  // — but had no seeded document, so they were the only system pages an
  // operator could not open in the admin Pages list and shape. A route that
  // names a page id and finds nothing renders the default layout forever,
  // silently, with no way to change it.
  const webPages = path.resolve(__dirname, '..', '..', 'apps', 'web', 'src', 'pages');
  const asked = new Set();
  for (const file of fs.readdirSync(webPages)) {
    if (!file.endsWith('.jsx') || file.includes('.test.')) continue;
    const source = fs.readFileSync(path.join(webPages, file), 'utf8');
    for (const match of source.matchAll(/<SystemPage\s+pageId=(?:"([^"]+)"|\{\[([^\]]+)\]\})/g)) {
      // A page may offer several keys to try in order (Home tries 'home'
      // then '/'); the FIRST is the document id a seed has to provide.
      const key = match[1] ?? match[2].split(',')[0].trim().replace(/^['"]|['"]$/g, '');
      if (key.startsWith('/')) continue;
      asked.add(key);
    }
  }
  assert.ok(asked.size >= 6, `expected to find the SystemPage routes, found ${[...asked]}`);
  const seeded = new Set(defaultPages().map((page) => page.id));
  for (const id of [...asked].sort()) {
    assert.ok(seeded.has(id), `apps/web renders <SystemPage pageId="${id}"> but no seed creates it`);
  }
});

test('a seeded system page sits at the path its React route is mounted at', () => {
  const routes = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'apps', 'web', 'src', 'routes.jsx'),
    'utf8',
  );
  for (const page of defaultPages()) {
    if (!page.systemPage || page.path === '/') continue;
    assert.match(
      routes,
      new RegExp(`pageRoute\\('${page.path.slice(1)}',`),
      `${page.id} seeds ${page.path} but the route registry mounts no such route`,
    );
  }
});

test('every seeded page passes the REAL validatePageDoc from the admin endpoint', () => {
  for (const page of defaultPages()) {
    const verdict = validatePageDoc(page);
    assert.equal(verdict.ok, true, `${page.id}: ${verdict.errors.join('; ')}`);
  }
});

test('generic pages sit at root-level paths that are not reserved (issue #52)', () => {
  for (const page of defaultPages()) {
    if (page.systemPage) continue;
    const segments = page.path.slice(1).split('/');
    assert.equal(segments.length, 1, `${page.id} should be one root-level segment`);
    assert.equal(
      RESERVED_PATH_SEGMENTS.includes(segments[0]),
      false,
      `${page.id} claims the reserved segment ${segments[0]}`,
    );
  }
});

test('page ids, paths, orders, and section ids are unique — cmsContent is keyed section__field globally', () => {
  const pages = defaultPages();
  const ids = pages.map((p) => p.id);
  const paths = pages.map((p) => p.path);
  const orders = pages.map((p) => p.order);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(paths).size, paths.length);
  assert.equal(
    new Set(orders).size,
    orders.length,
    'two pages sharing an order would collide in the admin Pages list — a sibling page seeded at the same base order is a real risk here',
  );
  const sectionIds = pages.flatMap((p) => p.sections.map((s) => s.id));
  assert.equal(
    new Set(sectionIds).size,
    sectionIds.length,
    'two pages sharing a section id would share their content docs',
  );
});

test('the travel page seeds variable-length lists with no items (§5.3)', () => {
  const travel = defaultPages().find((p) => p.id === 'travel');
  for (const id of ['travel_lodging', 'travel_transit', 'travel_shuttle', 'travel_local']) {
    const section = travel.sections.find((s) => s.id === id);
    assert.ok(section, `${id} missing`);
    assert.deepEqual(section.defaultBlocks, [], `${id} must seed empty so it renders nothing`);
    assert.ok(section.maxBlocks >= 20, `${id} must accept a variable number of entries`);
  }
});

test('no content doc is seeded for an empty travel list section', () => {
  const docs = configDocs();
  const content = buildSeedContent({ pages: defaultPages(), docs, tierA: TIER_A });
  const listSections = ['travel_lodging', 'travel_transit', 'travel_shuttle', 'travel_local'];
  for (const doc of content) {
    assert.equal(listSections.includes(doc.section), false, `${doc.id} would render a placeholder hotel`);
  }
});

test('the recap and guidelines pages seed no default blocks (issue: seed a recap page and a guidelines page)', () => {
  // Same shape as the travel page's variable-length lists (§5.3): every
  // section carries a description that instructs the operator, and NO
  // seeded content, so the page renders the site's empty state until an
  // operator adds something. Neither page may carry event-specific copy.
  const pages = defaultPages();
  for (const id of ['recap', 'guidelines']) {
    const page = pages.find((p) => p.id === id);
    assert.ok(page, `${id} page missing from defaultPages()`);
    assert.equal(page.systemPage, false, `${id} is a generic content page, not a system route`);
    assert.ok(page.sections.length > 0, `${id} should describe at least one section`);
    for (const section of page.sections) {
      assert.deepEqual(section.defaultBlocks, [], `${id}.${section.id} must seed empty so it renders nothing`);
      assert.ok(isNonEmptyDescription(section.description), `${id}.${section.id} needs a placeholder description`);
    }
  }
});

test('a fresh site seeds the recap, guidelines and city guide pages hidden', () => {
  // A launch rehearsal found all three in the navigation of a site that
  // had written none of them: two empty pages and a recap of an event that
  // had not happened. The operator turns each one on when it has content.
  const pages = defaultPages();
  const hidden = pages.filter((page) => page.visible === false).map((page) => page.id);
  assert.deepEqual(hidden.sort(), ['city_guide', 'guidelines', 'recap']);
  for (const page of pages) {
    assert.equal(typeof page.visible, 'boolean', `${page.id} states its visibility`);
  }
});

test('the sponsors page seeds an empty Sponsorship packages section (issue 193)', () => {
  // The gap table asks for a package section on the sponsors page. It seeds
  // empty, like recap and guidelines, so the page draws nothing extra until
  // an operator adds a package, and no placeholder ever reaches a visitor.
  const sponsors = defaultPages().find((page) => page.id === 'sponsors');
  assert.deepEqual(sponsors.sections.map((section) => section.id), ['sponsor_packages']);
  const [packages] = sponsors.sections;
  assert.equal(packages.label, 'Sponsorship packages');
  assert.deepEqual(packages.allowedBlocks, []);
  assert.deepEqual(packages.defaultBlocks, []);
  assert.ok(isNonEmptyDescription(packages.description));
  assert.equal(packages.slot, undefined, 'it sits in the main slot, after the logo wall');
  const content = buildSeedContent({ pages: defaultPages(), docs: configDocs(), tierA: TIER_A });
  assert.equal(content.some((doc) => doc.section === 'sponsor_packages'), false);
});

test('no content doc is seeded for the recap or guidelines pages', () => {
  const docs = configDocs();
  const content = buildSeedContent({ pages: defaultPages(), docs, tierA: TIER_A });
  for (const doc of content) {
    assert.ok(
      !doc.section.startsWith('recap_') && !doc.section.startsWith('guidelines_'),
      `${doc.id} would render placeholder copy on a page that must ship empty`,
    );
  }
});

test('the city guide page has an intro section, then three empty variable-length sections (issue: seed a city guide page)', () => {
  // Same shape as the travel page's variable-length lists (§5.3), and the
  // same shape recap and guidelines already established: every section
  // carries a description that instructs the operator, and NO seeded
  // content, so the page renders the site's empty state until an operator
  // adds something. The page may not carry copy about any city.
  const page = defaultPages().find((p) => p.id === 'city_guide');
  assert.ok(page, 'city_guide page missing from defaultPages()');
  assert.equal(page.systemPage, false, 'city_guide is a generic content page, not a system route');
  assert.deepEqual(
    page.sections.map((s) => s.id),
    ['city_guide_intro', 'city_guide_eat', 'city_guide_see', 'city_guide_around'],
  );
  for (const section of page.sections) {
    assert.deepEqual(section.defaultBlocks, [], `city_guide.${section.id} must seed empty so it renders nothing`);
    assert.ok(isNonEmptyDescription(section.description), `city_guide.${section.id} needs a placeholder description`);
  }
  const [intro, ...contentSections] = page.sections;
  for (const section of contentSections) {
    assert.ok(section.maxBlocks >= 20, `city_guide.${section.id} must accept a variable number of entries`);
    assert.deepEqual(
      section.allowedBlocks,
      [],
      `city_guide.${section.id} should allow all block types`,
    );
  }
  assert.deepEqual(intro.allowedBlocks, [], 'city_guide_intro should allow all block types');
});

test('the city guide page\'s first section is the intro, ahead of its three content sections', () => {
  // ContentPage.jsx renders a page's own first section (`baseSections[0]`,
  // independent of any active filter) with an sr-only heading and leaves it
  // out of the section index, on the assumption that it repeats the page
  // title (faq_intro, conduct_intro, contact_intro, and guidelines_intro
  // already rely on this). Without a leading intro section here, "Places to
  // eat" — real content, not a repeated title — would silently lose its
  // visible heading and its section-index entry.
  const page = defaultPages().find((p) => p.id === 'city_guide');
  assert.equal(page.sections[0].id, 'city_guide_intro', 'city_guide_intro must be the first section');
  assert.deepEqual(
    page.sections.slice(1).map((s) => s.id),
    ['city_guide_eat', 'city_guide_see', 'city_guide_around'],
    'the three content sections must follow the intro, in this order',
  );
});

test('no content doc is seeded for the city guide page', () => {
  const docs = configDocs();
  const content = buildSeedContent({ pages: defaultPages(), docs, tierA: TIER_A });
  for (const doc of content) {
    assert.equal(
      doc.section.startsWith('city_guide_'),
      false,
      `${doc.id} would render placeholder copy on a page that must ship empty`,
    );
  }
});

test('no demo fixture copy leaks into the shared seed', () => {
  // The shared seed (defaultPages() and what buildSeedContent() renders
  // from it) ships to every real deployment, so none of it may carry the
  // demo fixture's event, venue, city, operator, sponsor, or
  // speaker names — the same way it may never carry a real one. This is
  // checked against the derived list (demoFixtureProperNouns above), not a
  // hand-typed one, so a renamed or added fixture entity is covered
  // automatically rather than needing this test updated by hand.
  const docs = configDocs();
  const content = buildSeedContent({ pages: defaultPages(), docs, tierA: TIER_A });
  const haystack = `${JSON.stringify(defaultPages())} ${JSON.stringify(content)}`.toLowerCase();
  for (const word of demoFixtureProperNouns()) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\b`);
    assert.equal(re.test(haystack), false, `the shared seed mentions the demo fixture's "${word}"`);
  }
});

test('every DEMO_PAGE_EXTRA_CONTENT entry targets a real section, an allowed block type, and stays within maxBlocks', () => {
  const sectionsById = new Map();
  for (const page of demoEvent().pages) {
    for (const section of page.sections) {
      sectionsById.set(section.id, section);
    }
  }
  const countBySection = new Map();
  for (const doc of DEMO_PAGE_EXTRA_CONTENT) {
    const section = sectionsById.get(doc.section);
    assert.ok(section, `${doc.id}: section "${doc.section}" does not exist in demoEvent().pages`);
    assert.ok(
      section.allowedBlocks.length === 0 || section.allowedBlocks.includes(doc.blockType),
      `${doc.id}: blockType "${doc.blockType}" is not allowed on section "${doc.section}" (allows ${section.allowedBlocks.join(', ')})`,
    );
    countBySection.set(doc.section, (countBySection.get(doc.section) ?? 0) + 1);
  }
  for (const [sectionId, count] of countBySection) {
    const section = sectionsById.get(sectionId);
    assert.ok(
      count <= section.maxBlocks,
      `section "${sectionId}" has ${count} DEMO_PAGE_EXTRA_CONTENT entries, over its maxBlocks of ${section.maxBlocks}`,
    );
  }
});

test('every seeded block carries seeded + seededAt and a unique id', () => {
  const docs = configDocs();
  const content = buildSeedContent({ pages: defaultPages(), docs, tierA: TIER_A, seededAt: 'T0' });
  assert.ok(content.length > 0);
  const ids = content.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const doc of content) {
    assert.equal(doc.seeded, true, `${doc.id} missing the seeded flag`);
    assert.equal(doc.seededAt, 'T0');
    assert.equal(doc.id, `${doc.section}__${doc.field}`);
    assert.ok(BLOCK_TYPES[doc.blockType], `${doc.id} has unknown block type ${doc.blockType}`);
  }
});

test('a seeded block exists for every defaultBlocks entry on a non-legal page', () => {
  const docs = configDocs();
  const pages = defaultPages();
  const content = new Map(buildSeedContent({ pages, docs, tierA: TIER_A }).map((d) => [d.id, d]));
  for (const page of pages) {
    if (LEGAL_PAGE_IDS.includes(page.id)) continue;
    for (const section of page.sections) {
      for (const def of section.defaultBlocks) {
        assert.ok(content.has(`${section.id}__${def.field}`), `${section.id}__${def.field} not seeded`);
      }
    }
  }
});

test('dates and venue come from config, so they are right the moment init runs (§5.4)', () => {
  const docs = configDocs();
  const content = new Map(buildSeedContent({ pages: defaultPages(), docs, tierA: TIER_A }).map((d) => [d.id, d]));
  assert.equal(content.get('hero__title').value, 'Test Gathering');
  assert.equal(content.get('travel_venue__venue_name').value, 'Test Hall');
  assert.match(content.get('travel_venue__venue_address').value, /1 Test Way, Testville, TS 00000 US/);
  assert.equal(content.get('stats__attendees').value, '0', 'stats seed as zeros with real labels');
  assert.equal(content.get('footer__contact_link').url, 'mailto:support@example.org');
});

// M7 issue 8: the registration action is configuration, not content. A
// seeded cta block had to invent a destination to be a valid block, and the
// one it invented pointed at example.org — the dead button the issue exists
// to remove. The hero still ALLOWS a cta, so an editor can add their own.
test('the hero seeds no registration action of its own (M7 issue 8)', () => {
  const home = defaultPages().find((page) => page.id === 'home');
  const hero = home.sections.find((section) => section.id === 'hero');
  assert.ok(hero.allowedBlocks.includes('cta'), 'an editor can still add an action');
  assert.deepEqual(
    hero.defaultBlocks.filter((def) => def.blockType === 'cta'),
    [],
  );
  const content = buildSeedContent({ pages: defaultPages(), docs: configDocs(), tierA: TIER_A });
  assert.equal(content.some((doc) => doc.section === 'hero' && doc.blockType === 'cta'), false);
});

// M7 issue 9 and #234: the key facts group. A fact or a stat opens a card
// and the list items after it are that card's lines. The seed opens three
// cards on FACTS — a term and a description, no evidence fields — and keeps
// the stat in the allowed list for a figure that is evidence.
test('a new site shows what is on now and next (issue 2379)', () => {
  assert.equal(defaultPages().find((page) => page.id === 'home').showNow, true);
});

test('the home page seeds a key facts section built from fact blocks', () => {
  const home = defaultPages().find((page) => page.id === 'home');
  const info = home.sections.find((section) => section.id === 'info');
  assert.ok(info, 'the home page seeds an info section');
  assert.deepEqual(info.allowedBlocks, ['fact', 'stat', 'list_item']);
  assert.deepEqual(
    info.defaultBlocks.map((def) => [def.field, def.blockType]),
    [
      ['when', 'fact'],
      ['where', 'fact'],
      ['where_transit', 'list_item'],
      ['who', 'fact'],
    ],
    'three facts open three cards, and the transit line follows the venue',
  );
  assert.equal(
    info.defaultBlocks.filter((def) => def.blockType === 'stat').length,
    0,
    'no seeded card asks an operator to invent evidence for a place or a date',
  );
  const content = new Map(
    buildSeedContent({ pages: defaultPages(), docs: configDocs(), tierA: TIER_A }).map((d) => [d.id, d]),
  );
  // Seeded in the order the cards read in, so the positional grouping the
  // renderer applies is the one an editor sees in the admin.
  assert.deepEqual(
    info.defaultBlocks.map((def) => content.get(`info__${def.field}`).order),
    [0, 1, 2, 3],
  );
  // The dates and the venue come from configuration, correct the moment
  // init runs; a fact carries no source, no takeaway, no alt text.
  const when = content.get('info__when');
  assert.equal(when.label, 'When');
  const { eventDateRange } = require('./seed.cjs').internals;
  assert.equal(
    when.value,
    eventDateRange(configDocs().event) || '[Replace] The dates the event runs.',
    'the dates are seeded from config/event.days, or the instruction to state them',
  );
  const where = content.get('info__where');
  assert.equal(where.label, 'Where');
  assert.equal(where.value, configDocs().event.venue.name);
  for (const doc of [when, where, content.get('info__who')]) {
    for (const evidence of ['takeaway', 'description', 'source', 'alt']) {
      assert.equal(evidence in doc, false, `${doc.id} carries no ${evidence}`);
    }
  }
  // The audience is the operator's own sentence, so it is an instruction.
  const who = content.get('info__who');
  assert.equal(who.label, 'Who');
  assert.match(who.value, /\[Replace\]/);
});

test('the seeded date range reads as one range in the event’s own dates', () => {
  const { eventDateRange } = require('./seed.cjs').internals;
  assert.equal(eventDateRange({ days: [] }), null);
  // The same shapes the home page writes live (apps/web/src/lib/eventTime.js
  // eventDateRangeLabel), so the stored fact and the shown one agree.
  assert.equal(eventDateRange({ days: [{ date: '2026-10-14' }] }), 'October 14, 2026');
  assert.equal(
    eventDateRange({ days: [{ date: '2026-10-16' }, { date: '2026-10-14' }, { date: '2026-10-15' }] }),
    'October 14–16, 2026',
  );
  assert.equal(
    eventDateRange({ days: [{ date: '2026-09-30' }, { date: '2026-10-02' }] }),
    'September 30 – October 2, 2026',
  );
  assert.equal(
    eventDateRange({ days: [{ date: '2026-12-31' }, { date: '2027-01-02' }] }),
    'December 31, 2026 – January 2, 2027',
  );
});

// M7 issue 10: the sponsor strip. The section is the operator's own switch
// for it — deleting it turns the strip off without turning the sponsors
// feature off everywhere — so the seed has to create it. The organizations
// themselves are never seeded here: they live in the Organizations list.
test('the home page seeds a sponsors section holding one line above the wall', () => {
  const home = defaultPages().find((page) => page.id === 'home');
  const sponsors = home.sections.find((section) => section.id === 'sponsors');
  assert.ok(sponsors, 'the home page seeds a sponsors section');
  assert.deepEqual(sponsors.allowedBlocks, ['text']);
  assert.deepEqual(
    sponsors.defaultBlocks.map((def) => [def.field, def.blockType]),
    [['lede', 'text']],
  );
  const content = new Map(
    buildSeedContent({ pages: defaultPages(), docs: configDocs(), tierA: TIER_A }).map((d) => [d.id, d]),
  );
  assert.match(content.get('sponsors__lede').value, /\[Replace\]/);
});

test('placeholder copy is a [Replace] instruction, never another event copy', () => {
  const docs = configDocs();
  const content = buildSeedContent({ pages: defaultPages(), docs, tierA: TIER_A });
  const placeholderish = content.filter(
    // Config-derived blocks are correct as seeded, so they carry no
    // [Replace] marker by design (§5.4).
    (d) => !['hero__title', 'stats__attendees', 'stats__sessions', 'info__when', 'info__where'].includes(d.id) &&
      !d.section.startsWith('privacy_') && !d.section.startsWith('terms_') &&
      !d.id.startsWith('travel_venue__venue_name') && !d.id.startsWith('travel_venue__venue_address') &&
      !d.id.startsWith('footer__') && !d.id.startsWith('contact_channels__'),
  );
  assert.ok(placeholderish.length > 0);
  for (const doc of placeholderish) {
    const text = JSON.stringify(doc);
    assert.match(text, /\[Replace\]/, `${doc.id} carries no [Replace] marker`);
  }
});

test('placeholderBlock covers every block type in the registry', () => {
  for (const [id, def] of Object.entries(BLOCK_TYPES)) {
    const fields = placeholderBlock(id, 'A description.');
    for (const field of def.fields) {
      if (!field.required) continue;
      assert.ok(field.id in fields, `${id} placeholder is missing required field ${field.id}`);
    }
  }
});

test('every replacement is a block this release seeds, and every predecessor is obsolete', () => {
  // The upgrade rule (scripts/lib/write.cjs withholdUpgradeSeeds) only means
  // something when the replacement is really seeded and the predecessor is
  // really on the removal list; a map entry that names neither would
  // silently protect nothing.
  const seededIds = new Set(
    buildSeedContent({ pages: defaultPages(), docs: configDocs(), tierA: TIER_A }).map((doc) => doc.id),
  );
  assert.ok(Object.keys(REPLACED_CONTENT_IDS).length > 0);
  for (const [replacement, predecessors] of Object.entries(REPLACED_CONTENT_IDS)) {
    assert.ok(seededIds.has(replacement), `${replacement} is seeded by this release`);
    assert.ok(predecessors.length > 0, `${replacement} names what it replaces`);
    for (const predecessor of predecessors) {
      assert.ok(OBSOLETE_CONTENT_IDS.includes(predecessor), `${predecessor} is on the obsolete list`);
      assert.equal(seededIds.has(predecessor), false, `${predecessor} is no longer seeded`);
    }
  }
});

test('shared/seed names exactly the blocks init builds from the settings', () => {
  assert.deepEqual([...CONFIG_SEED_KEYS].sort(), Object.keys(CONFIG_SEEDS).sort());
});

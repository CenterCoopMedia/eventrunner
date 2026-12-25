'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { emitAll, emitScheduleData, emitEventConfig, internals } = require('./emit.cjs');
const { demoSnapshot, demoEvent } = require('./demo-event.cjs');
const { validatePageDoc } = require('../../functions/src/cms/pages.cjs');
const { organizationSlugError, validateOrganizationFields } = require('../../functions/src/cms/organizations.cjs');
const { validateTimelineFields } = require('../../functions/src/cms/timeline.cjs');
const {
  speakerDisplayName,
  buildPublicSpeaker,
  validateSpeaker,
  PUBLIC_SPEAKER_FIELDS,
} = require('shared/speaker');

const GENERATED_DIR = path.resolve(__dirname, '..', '..', 'apps', 'web', 'src', 'generated');

test('the committed snapshot is exactly what the demo fixture generates', () => {
  // This is the §8.6 hygiene gate in unit-test form: it catches a stale
  // snapshot AND a snapshot overwritten with anything other than demo
  // data, with no credentials and no emulator.
  const files = emitAll(demoSnapshot());
  for (const [name, contents] of Object.entries(files)) {
    const committed = fs.readFileSync(path.join(GENERATED_DIR, name), 'utf8');
    assert.equal(
      contents,
      committed,
      `apps/web/src/generated/${name} is stale — regenerate with: node scripts/generate-content.cjs --demo`,
    );
  }
});

test('generation is deterministic across runs', () => {
  assert.deepEqual(emitAll(demoSnapshot()), emitAll(demoSnapshot()));
});

test('generation does not depend on the order docs come back from Firestore', () => {
  const base = demoSnapshot();
  const shuffled = {
    ...base,
    pages: [...base.pages].reverse(),
    content: [...base.content].reverse(),
    sessions: [...base.sessions].reverse(),
    organizations: [...base.organizations].reverse(),
    timeline: [...base.timeline].reverse(),
    speakers: [...base.speakers].reverse(),
  };
  assert.deepEqual(emitAll(shuffled), emitAll(base));
});

test('publish bookkeeping is stripped, and seeded is kept', () => {
  // Published by the seed's own actor: the flag stays. A doc another actor
  // published loses it, which the test below holds.
  const base = demoSnapshot();
  const noisy = {
    ...base,
    content: base.content.map((doc) => ({
      ...doc,
      revision: 7,
      status: 'clean',
      publishedAt: new Date(0),
      publishedBy: 'init-event-script',
      basedOnRevision: 6,
    })),
  };
  const out = emitAll(noisy)['siteContent.js'];
  assert.doesNotMatch(out, /revision|publishedAt|publishedBy|basedOnRevision|seededAt/);
  assert.match(out, /seeded: true/);
});

test('a flagged block another actor published loses its seeded flag in the snapshot', () => {
  // The public site reads `seeded` to show sample-content chips and to keep
  // the home page's When fact live; a deployment from before the CMS cleared
  // the flag on edit holds edited blocks that still carry it, and who
  // published decides (adversarial review, 2026-09-24).
  const base = demoSnapshot();
  const [first, second] = base.content;
  const out = emitAll({
    ...base,
    content: [
      { ...first, seeded: true, publishedBy: 'init-event-script' },
      { ...second, seeded: true, publishedBy: 'admin-uid' },
    ],
  })['siteContent.js'];
  const block = (id) => out.slice(out.indexOf(`${id}: {`), out.indexOf('\n  },', out.indexOf(`${id}: {`)));
  assert.match(block(first.id), /seeded: true/);
  assert.doesNotMatch(block(second.id), /seeded/);
  assert.doesNotMatch(out, /publishedBy/);
});

test('a page goes out without what only the page editor reads', () => {
  const pages = demoSnapshot().pages;
  const editorOnly = ['description', 'allowedBlocks', 'maxBlocks', 'reorderable', 'defaultBlocks'];
  const section = pages.flatMap((page) => page.sections ?? []).find((each) => editorOnly.every((field) => field in each));
  assert.ok(section, 'the snapshot still holds the fields for the editor');
  const out = emitAll({ ...demoSnapshot(), pages: [{ ...pages[0], description: 'What the page is for.', sections: [{ ...section, hideLabel: true }] }] })['pagesData.js'];
  assert.doesNotMatch(out, /allowedBlocks|maxBlocks|reorderable|defaultBlocks/);
  assert.equal(out.match(/description:/g).length, 1, 'the page keeps its own description');
  assert.match(out, new RegExp(`id: '${section.id}',\\n\\s+label: `));
  assert.match(out, /hideLabel: true/);
});

test('a session carries its recording link into the generated snapshot', () => {
  // The emitter is a DENYLIST (STRIPPED_FIELDS), so a new session field
  // reaches the bundle by default rather than by being listed. That is the
  // right default and it is also invisible: nothing here would fail if
  // `recordingUrl` were added to the strip list by accident, and the only
  // symptom would be a link that renders in the admin preview and vanishes
  // on the built site. So the seam is pinned.
  const base = demoSnapshot();
  const [first, ...rest] = base.sessions;
  const out = emitScheduleData({
    sessions: [{ ...first, recordingUrl: 'https://video.example.org/watch?v=demo' }, ...rest],
  });
  assert.match(out, /recordingUrl: 'https:\/\/video\.example\.org\/watch\?v=demo'/);
});

test('config/bootstrap is never emitted into the bundle', () => {
  const files = emitAll(demoSnapshot());
  const all = Object.values(files).join('\n');
  assert.doesNotMatch(all, /adminEmails/);
  assert.doesNotMatch(all, /staffEmails/);
  assert.doesNotMatch(all, /demo-admin@example\.org/);
});

test('theme.css carries the palette as RGB triples, and the fonts it names ship in the repo', () => {
  const css = emitAll(demoSnapshot())['theme.css'];
  assert.match(css, /--brand-primary-rgb: \d+ \d+ \d+;/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{6}/, 'hex belongs in config/theme, triples in the stylesheet');
  for (const file of css.matchAll(/url\('\/fonts\/([^']+)'\)/g)) {
    const fontPath = path.resolve(__dirname, '..', '..', 'apps', 'web', 'public', 'fonts', file[1]);
    assert.ok(fs.existsSync(fontPath), `${file[1]} is referenced but not in the repo`);
  }
});

test('the historical demo is one Friday with eight selected sessions and 25 speakers', () => {
  const demo = demoEvent();
  assert.deepEqual(demo.config.event.days, [{ id: 'day-1', label: 'Friday', date: '2026-03-27', startTime: '08:00', endTime: '16:30' }]);
  const dayIds = new Set(demo.sessions.map((s) => s.dayId));
  for (const day of demo.config.event.days) {
    assert.ok(dayIds.has(day.id), `no demo session on ${day.id}`);
  }
  assert.equal(demo.sessions.filter((session) => session.type !== 'break').length, 8);
  assert.equal(demo.speakers.length, 25);
  assert.equal(demo.organizations.length, 4);
});

test('every demo page is valid and historical public names match the approved selection', () => {
  const demo = demoEvent();
  for (const page of demo.pages) {
    const { seeded, ...contract } = page;
    assert.equal(validatePageDoc(contract).ok, true, `${page.id} is not a valid page doc`);
  }
  const names = [
    // Canonical speakers hold firstName/lastName, never a joined `name`
    // string (ADR 0001, decision 8) — the display name is derived, here as everywhere.
    ...demo.speakers.map((s) => speakerDisplayName(s)),
    ...demo.organizations.map((o) => o.name),
    demo.config.event.name,
    demo.config.event.legal.operatorName,
  ];
  assert.deepEqual(names, [
    'Alex Mahadevan', 'Lisa Sorg', 'Dr. Siobahn Day Grady', 'Ricky Leung',
    'Brooks Fuller', 'Tyler Daye', 'Kyle Ingram', 'Olivia McCall',
    'Korie Dean', 'Rachel Keith', 'Corinne Saunders', 'Beth Soja',
    'Ely Portillo', 'Patricia Ortiz', 'Alvaro Gurdián', 'Brandon Kingdollar', 'Christina Piaia',
    'Antionette Kerr', 'Derwin Montgomery', 'Aminah Ghaffar-Fulp',
    'Iain Christie', 'Alicia Bell', 'Chris Rudisill', 'Audrey Nielsen', 'Diara J. Townes',
    'NC Local', 'NC Open Government Coalition', 'WUNC', 'The Assembly',
    'NC News & Information Summit', 'EventRunner historical demo',
  ]);
  assert.equal(demo.config.features.attendeeDirectory, false);
  assert.equal(demo.config.event.registration.externalUrl, null);
  for (const speaker of demo.speakers) {
    assert.equal(speaker.email, null);
    assert.equal(speaker.headshotPath, null);
  }
});

test('every demo organization passes the field checks an admin save applies (issue 192)', () => {
  // The demo is seeded, never saved through the editor, so nothing else
  // would notice a fixture sponsor the organization seam would refuse. Every
  // field is checked, the three profile fields included.
  for (const organization of demoEvent().organizations) {
    const { id, ...fields } = organization;
    const verdict = validateOrganizationFields(fields, fields);
    assert.equal(verdict.ok, true, `${id}: ${JSON.stringify(verdict.errors)}`);
    assert.deepEqual(verdict.fields, fields, `${id} is stored exactly as the seam would store it`);
    // Its id is its page address (#193), so it has to be one.
    assert.equal(organizationSlugError(id), null, `${id} is not a page address`);
  }
});

test('the historical demo invents no chronology and synthetic timeline records still validate (issue 194)', () => {
  assert.deepEqual(demoEvent().timeline, []);
  const timeline = [
    { id: 'test-first', year: 2024, title: 'First synthetic edition', description: 'Test fixture only.', visible: true },
    { id: 'test-second', year: 2025, title: 'Second synthetic edition', description: null, visible: true },
  ];
  for (const entry of timeline) {
    const { id, visible, ...fields } = entry;
    assert.equal(visible, true, `${id} is shown`);
    const verdict = validateTimelineFields(fields, fields);
    assert.equal(verdict.ok, true, `${id}: ${JSON.stringify(verdict.errors)}`);
    assert.deepEqual(verdict.fields, fields, `${id} is stored exactly as the seam would store it`);
  }
});

test('the timeline snapshot lists the published entries oldest first, without bookkeeping (issue 194)', () => {
  const { 'timelineData.js': timelineData } = emitAll({
    ...demoSnapshot(),
    timeline: [
      { id: 'b', year: 2025, title: 'Second', description: null, visible: true, revision: 2, status: 'clean' },
      { id: 'a', year: 2023, title: 'First', description: 'One.', visible: true, revision: 1, seededAt: 'T0' },
      { id: 'c', year: 2025, title: 'Also second', description: null, visible: true },
    ],
  });
  const body = timelineData.slice(timelineData.indexOf('export const'));
  assert.ok(body.indexOf("id: 'a'") < body.indexOf("id: 'b'"));
  assert.ok(body.indexOf("id: 'b'") < body.indexOf("id: 'c'"));
  assert.doesNotMatch(body, /revision|status|seededAt/);
  assert.match(timelineData, /export default timelineData;/);
});

test('the historical partners page preserves roles without offering sponsorship packages (issue 193)', () => {
  const demo = demoEvent();
  const sponsors = demo.pages.find((page) => page.id === 'sponsors');
  const { seeded, ...contract } = sponsors;
  assert.equal(seeded, true);
  assert.equal(validatePageDoc(contract).ok, true);
  const packages = demo.content.filter((doc) => doc.section === 'sponsor_packages');
  assert.deepEqual(packages, []);
  assert.equal(sponsors.label, 'Partners');
  assert.equal(sponsors.sections.some((section) => section.id === 'sponsor_packages'), false);
  assert.deepEqual(demo.organizations.map(({ name, tier }) => [name, tier]), [
    ['NC Local', 'Co-producers'], ['NC Open Government Coalition', 'Co-producers'],
    ['WUNC', 'Lunch broadcast participant'], ['The Assembly', 'Afterparty sponsor'],
  ]);
});

test('demo speakers are canonical documents, and the bundle ships only their projection', () => {
  // The seeder writes demo.speakers into `speakers/{id}`, so they must be
  // valid canonical records (ADR 0001, decision 8) — and demoSnapshot must run them
  // through the same projection the onSpeakerWritten trigger runs, or the
  // committed bundle would carry fields `speakers_public` never holds.
  const demo = demoEvent();
  for (const speaker of demo.speakers) {
    const { id, seeded, uid, inviteToken, approvedAt, ...editable } = speaker;
    assert.equal(validateSpeaker(editable).ok, true, `${id} is not a valid speaker payload`);
    assert.equal(uid, null, 'a seeded speaker holds no account link');
    assert.equal(inviteToken, null);
  }

  const emitted = demoSnapshot().speakers;
  for (const speaker of emitted) {
    assert.deepEqual(
      Object.keys(speaker).sort(),
      ['id', ...PUBLIC_SPEAKER_FIELDS].sort(),
      'the bundle must carry exactly the public projection',
    );
  }
  const source = emitted.map(({ id, ...rest }) => rest);
  assert.deepEqual(source, demo.speakers.map((s) => buildPublicSpeaker(s)));
});

test('line terminators from real-world copy do not break the generated module', () => {
  // A Windows-authored paste reaches Firestore with CRLF. Left raw inside
  // a single-quoted literal it is a syntax error — a build break produced
  // by an editor's newline convention.
  const base = demoSnapshot();
  const noisy = {
    ...base,
    content: [
      { ...base.content[0], id: 'crlf__block', value: 'line one\r\nline two\rline three u2028' },
    ],
  };
  const out = emitAll(noisy)['siteContent.js'];
  assert.doesNotMatch(out, /\r/, 'no raw CR may reach the emitted literal');
  const literal = /value: ('.*')/.exec(out)[1];
  assert.equal(eval(`(${literal})`), 'line one\r\nline two\rline three u2028');
});

test('jsValue escapes quotes and backslashes rather than emitting broken JS', () => {
  const literal = internals.jsValue({ value: "it's a \\ backslash" });
  assert.equal(literal.includes("\\'"), true);
  // Evaluating the emitted literal is the assertion: it must parse back
  // to the value it was built from.
  assert.deepEqual(eval(`(${literal})`), { value: "it's a \\ backslash" });
});


test('the furnished demo schedule keeps its count and references consistent', () => {
  const demo = demoEvent();
  const sessions = new Map(demo.sessions.map((session) => [session.id, session]));
  const speakers = new Set(demo.speakers.map((speaker) => speaker.id));
  const places = new Set(demo.config.event.venue.places.map((place) => place.id));
  const count = demo.sessions.filter((session) => session.type !== 'break' && !session.parentId).length;
  assert.equal(count, 8);
  assert.equal(demo.content.some((doc) => doc.section === 'stats'), false, 'no unsupported historical statistics');
  for (const session of demo.sessions) {
    const day = demo.config.event.days.find((entry) => entry.id === session.dayId);
    assert.ok(day, session.id);
    assert.ok(session.startTime >= day.startTime && session.endTime <= day.endTime, session.id);
    assert.ok(session.startTime < session.endTime, session.id);
    for (const speakerId of session.speakerIds) assert.ok(speakers.has(speakerId), session.id);
    if (session.placeId) assert.ok(places.has(session.placeId), session.id);
    if (session.parentId) {
      const parent = sessions.get(session.parentId);
      assert.ok(parent, session.id);
      assert.equal(session.dayId, parent.dayId);
      assert.ok(session.startTime >= parent.startTime && session.endTime <= parent.endTime);
    }
  }
  for (const speaker of demo.speakers) {
    assert.ok(demo.sessions.some((session) => session.speakerIds.includes(speaker.id)), speaker.id);
  }
  assert.equal(demo.config.event.venue.map, null, 'no inferred historical floor plan');
});

test('the theme snapshot preserves deployment palette and density overrides for runtime resolution', () => {
  const { demoSnapshot } = require('./demo-event.cjs');
  const snapshot = demoSnapshot();
  const js = emitEventConfig(snapshot);
  const vm = require('node:vm');
  const context = {};
  vm.runInNewContext(js.replace(/export const /g, 'var ').replace(/export default eventConfig;/, ''), context);
  assert.deepEqual(JSON.parse(JSON.stringify(context.theme.tokens)), snapshot.theme.tokens);
  assert.equal(context.theme.density, 'comfortable');
});

test('features ship the flags only, without the document bookkeeping, issue 2061', () => {
  const { demoSnapshot } = require('./demo-event.cjs');
  const snapshot = demoSnapshot();
  snapshot.features = { ...snapshot.features, updates: true, updatedAt: { _seconds: 1, _nanoseconds: 0 }, updatedBy: 'admin@example.test', seeded: true };
  const js = emitEventConfig(snapshot);
  const vm = require('node:vm');
  const context = {};
  vm.runInNewContext(js.replace(/export const /g, 'var ').replace(/export default eventConfig;/, ''), context);
  assert.equal(context.features.updates, true);
  for (const key of ['updatedAt', 'updatedBy', 'seeded']) assert.equal(Object.hasOwn(context.features, key), false, key);
});

test('the theme snapshot carries the logo placement choices, issue 1167', () => {
  const { demoSnapshot } = require('./demo-event.cjs');
  const snapshot = demoSnapshot();
  snapshot.theme = { ...snapshot.theme, headerLogo: 'logo', footerLogo: false, heroLogo: 'above', logoAlt: 'Summit logo', headlineAccentWords: 'Harbor Valley', headlineAccentOwnLine: true };
  const js = emitEventConfig(snapshot);
  const vm = require('node:vm');
  const context = {};
  vm.runInNewContext(js.replace(/export const /g, 'var ').replace(/export default eventConfig;/, ''), context);
  assert.equal(context.theme.headerLogo, 'logo');
  assert.equal(context.theme.footerLogo, false);
  assert.equal(context.theme.heroLogo, 'above');
  assert.equal(context.theme.logoAlt, 'Summit logo');
  assert.equal(context.theme.headlineAccentWords, 'Harbor Valley');
  assert.equal(context.theme.headlineAccentOwnLine, true);
});

test('scheduleData.js carries the speakers page shelf: the count and how many have a photo (issue 615)', () => {
  const out = emitScheduleData({
    sessions: [],
    speakers: [
      { id: 'b', displayName: 'Bea', headshotPath: 'speakers/bea.jpg' },
      { id: 'a2', displayName: 'Ann', headshotPath: '' },
      { id: 'a1', displayName: 'Ann' },
      { id: 'c', displayName: 'Cy', headshotPath: 'speakers/cy.jpg' },
      { id: 'd', displayName: 'Dee', headshotPath: 'speakers/dee.jpg' },
    ],
  });
  assert.match(out, /export const speakerShelf = \{\s*count: 5,\s*photos: 3,/);
  assert.match(emitScheduleData({ sessions: [] }), /export const speakerShelf = \{\s*count: 0,\s*photos: 0,\s*pronouns: false,\s*credit: false,\s*links: false,?\s*\};/);
});

test('scheduleData.js says which lines most speaker pages draw, for the outline drawn before the speaker is known (issue 1907)', () => {
  const out = emitScheduleData({
    sessions: [],
    speakers: [
      { id: 'a', displayName: 'Ann', pronouns: 'she/her', organization: 'Gazette', socialHandles: { Bluesky: '@ann' } },
      { id: 'b', displayName: 'Bo', pronouns: ' ', jobTitle: 'Editor' },
      { id: 'c', displayName: 'Cy', pronouns: 'they/them', socialHandles: {} },
    ],
  });
  assert.match(out, /pronouns: true,\s*credit: true,\s*links: false,?\s*\};/);
});

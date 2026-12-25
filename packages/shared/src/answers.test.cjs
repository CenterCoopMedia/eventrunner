'use strict';

// The CLI's own suite (scripts/lib/answers.test.cjs) covers the answer
// rules through the seed wrapper. This file covers what the shared module
// adds: the injected theme base, and that it loads without the scripts tree.
const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLinearTime } = require('../../../scripts/lib/linear-time.cjs');
const { buildConfigDocs, mergeTheme, buildEvent, buildFeatures } = require('./answers.cjs');

const tierA = { emailProvider: 'console', ticketingProvider: 'none', publicUrl: 'https://example.org' };

test('buildConfigDocs refuses a call without a theme base', () => {
  assert.throws(() => buildConfigDocs({ answers: {}, tierA }), /baseTheme/);
  assert.throws(() => buildConfigDocs({ answers: {}, tierA, baseTheme: null }), /baseTheme/);
});

test('buildConfigDocs overlays the answers on the injected theme base', () => {
  const baseTheme = { colors: { a: 1, b: 2 }, fonts: {}, logos: { primary: 'x' }, placeholderLogos: ['primary'] };
  const theme = mergeTheme(baseTheme, { colors: { b: 3 } });
  assert.deepEqual(theme.colors, { a: 1, b: 3 });
  assert.deepEqual(baseTheme.colors, { a: 1, b: 2 }, 'the base is not changed');
});

test('buildConfigDocs reports a missing operator without throwing', () => {
  const result = buildConfigDocs({ answers: {}, tierA, baseTheme: { colors: {}, fonts: {}, logos: {}, placeholderLogos: [] } });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.startsWith('adminEmails:')));
});

// CodeQL on #581: the module is a shared library now, and the console will
// pass it strings from strangers.
const { parseEmailList, internals } = require('./answers.cjs');

test('email lists are checked without backtracking on hostile input', async () => {
  await assertLinearTime('hostile email list', (n) => `!@!.${'!.'.repeat(n)}@`, (hostile) => {
    assert.ok(parseEmailList(hostile) instanceof Error);
    const result = buildConfigDocs({
      answers: { adminEmails: [hostile] },
      tierA,
      baseTheme: { colors: {}, fonts: {}, logos: {}, placeholderLogos: [] },
    });
    assert.ok(result.errors.some((e) => e.startsWith('adminEmails:') && e.includes('is not an email address')));
  }, 2500);
  // The same addresses are still accepted.
  assert.deepEqual(parseEmailList('A@Example.org, b@sub.example.org'), ['a@example.org', 'b@sub.example.org']);
});

test('setPath refuses a prototype key in the path', () => {
  for (const path of ['__proto__.polluted', 'event.constructor.prototype.polluted', 'event.__proto__']) {
    assert.throws(() => internals.setPath({}, path, 'x'), /not allowed/);
  }
  assert.equal({}.polluted, undefined);
  const target = {};
  internals.setPath(target, 'event.venue.name', 'Hall');
  assert.deepEqual(target, { event: { venue: { name: 'Hall' } } });
});


test('new sites enable features that need no setup and keep explicit off values', () => {
  const keys = ['badges', 'liveUpdates', 'changeRequests'];
  const overrides = Object.fromEntries(keys.map((key) => [key, false]));
  for (const key of keys) {
    assert.equal(buildFeatures().features[key], true, key);
    assert.equal(buildFeatures(overrides).features[key], false, key);
  }
  assert.equal(buildFeatures().features.updates, false);
});

test('only a new conference without ticket sales starts with registration on its own site', () => {
  const place = (ticketingProvider, answers = {}) => buildEvent({ answers, tierA: { ticketingProvider } }).registration.registerAt;
  assert.equal(place('none'), 'site');
  for (const provider of ['stripe', 'eventbrite', 'manual', undefined]) assert.equal(place(provider), null, String(provider));
  assert.equal(place('none', { event: { registration: { externalUrl: 'https://register.example.org' } } }), null);
  assert.equal(place('none', { event: { registration: { registerAt: 'none' } } }), 'none');
  assert.equal(place('none', { organizer: { name: 'Example News' } }), null);
});

test('a new site starts with the email about requests to attend on, unless the answers turn it off', () => {
  const emails = (registration) => buildEvent({ answers: { event: { registration } }, tierA: { ticketingProvider: 'none' } }).registration.requestEmails;
  assert.equal(emails({}), true);
  assert.equal(emails({ requestEmails: false }), false);
});

test('only a new Stripe configuration defaults to automatic ticket approval', () => {
  assert.equal(buildFeatures({}, { ticketingProvider: 'stripe' }).features.autoApproveTicketHolders, true);
  for (const ticketingProvider of ['manual', 'eventbrite', 'none']) {
    assert.equal(buildFeatures({}, { ticketingProvider }).features.autoApproveTicketHolders, false);
  }
  assert.equal(buildFeatures({ autoApproveTicketHolders: false }, { ticketingProvider: 'stripe' })
    .features.autoApproveTicketHolders, false);
});

// ADR 0011 section 1: free-text custom badges start off on a new site, and
// an explicit answer is kept.
test('new sites start with custom badges off', () => {
  assert.equal(buildFeatures().features.customBadges, false);
  assert.equal(buildFeatures({ customBadges: true }).features.customBadges, true);
});

// Issue #506: a new site starts with the attendee feed off, and an explicit
// answer is kept.
test('new sites start with the attendee feed off', () => {
  assert.equal(buildFeatures().features.socialFeed, false);
  assert.equal(buildFeatures({ socialFeed: true }).features.socialFeed, true);
});

test('new sites leave field performance monitoring to the runtime default', () => {
  assert.equal(Object.hasOwn(buildFeatures().features, 'coreWebVitals'), false);
  assert.equal(buildFeatures({ coreWebVitals: true }).features.coreWebVitals, true);
});

test('a fresh client can explicitly disable field performance monitoring', () => {
  assert.equal(buildFeatures({ coreWebVitals: false }).features.coreWebVitals, false);
});

const ORGANIZATION = Object.freeze({
  adminEmails: ['ops@example.org'],
  organizer: { name: 'Example Press Club', summary: 'We train reporters.', website: 'https://club.example.org/' },
  event: {
    timezone: 'America/New_York',
    sender: { email: 'hello@example.org' },
    legal: { operatorName: 'Example Press Club', supportEmail: 'hello@example.org' },
  },
});
const build = (answers) => buildConfigDocs({ answers, tierA: {}, baseTheme: { placeholderLogos: [] } });
const answerErrors = (answers) => build(answers).errors.filter((error) => !error.startsWith('config/theme'));

test('an organizer makes an organization site: settings from the profile, no days, small events on', () => {
  assert.deepEqual(answerErrors(ORGANIZATION), []);
  const { docs } = build(ORGANIZATION);
  assert.equal(docs.organizer.name, 'Example Press Club');
  assert.equal(docs.event.name, 'Example Press Club');
  assert.equal(docs.event.shortName, 'Example Press Club');
  assert.deepEqual(docs.event.days, []);
  assert.equal(docs.event.seo.description, 'We train reporters.');
  assert.equal(docs.event.seo.organizerUrl, 'https://club.example.org/');
  assert.deepEqual(Object.keys(docs.features).filter((key) => docs.features[key]).sort(), ['changeRequests', 'events']);
});

test('an organization site refuses a conference, a second name and small events off', () => {
  const answers = {
    ...ORGANIZATION,
    event: { ...ORGANIZATION.event, name: 'Summit', days: [{ id: 'day-1', date: '2027-05-13', startTime: '09:00', endTime: '17:00' }] },
    features: { events: false },
  };
  assert.deepEqual(answerErrors(answers).map((error) => error.split(':')[0]), ['event.name', 'event.days', 'features.events']);
});

test('a blank organizer summary gives the site a description from its name', () => {
  const { docs } = build({ ...ORGANIZATION, organizer: { name: 'Example Press Club', summary: '  ' } });
  assert.equal(docs.event.seo.description, 'Events from Example Press Club.');
});

test('the shared profile rules apply to the organizer, and a conference has no profile document', () => {
  assert.deepEqual(answerErrors({ ...ORGANIZATION, organizer: { name: 'Club', phone: '1' } }), ['config/organizer: phone: unknown field']);
  assert.equal('organizer' in build({ ...ORGANIZATION, organizer: undefined }).docs, false);
});

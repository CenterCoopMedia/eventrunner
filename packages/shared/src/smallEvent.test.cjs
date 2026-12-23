'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SMALL_EVENT_FIELDS, hasEventPage, isEventsPath, smallEventSlugError, smallEventPublishErrors, smallEventSignupState,
  takesOnlineSignups,
  validateSmallEventFields,
} = require('./smallEvent.cjs');

const EVENT = Object.freeze({
  title: 'Records requests that get answers',
  startsAt: '2027-01-12T18:00:00.000Z',
  endsAt: '2027-01-12T19:00:00.000Z',
  timezone: 'America/New_York',
  format: 'online',
});
const errorsOf = (fields) => validateSmallEventFields({ ...EVENT, ...fields }).errors;

test('a draft needs only a title, and every field is stored', () => {
  const verdict = validateSmallEventFields({ title: ' Workshop ', subtitle: ' ' });
  assert.equal(verdict.ok, true);
  assert.deepEqual(Object.keys(verdict.fields).sort(), [...SMALL_EVENT_FIELDS].sort());
  assert.equal(verdict.fields.title, 'Workshop');
  assert.equal(verdict.fields.subtitle, null);
  assert.deepEqual(verdict.fields.people, []);
  assert.equal(verdict.fields.cancelled, false);
  assert.deepEqual(validateSmallEventFields({}).errors, ['title: enter a title']);
  assert.deepEqual(validateSmallEventFields({ title: 7 }).errors, ['title: must be text']);
});

test('the field set is closed at every level', () => {
  assert.deepEqual(errorsOf({ meetingUrl: 'https://example.org/meet' }), ['meetingUrl: unknown field']);
  assert.deepEqual(errorsOf({ people: [{ name: 'Ada', email: 'x' }] }), ['people[0].email: unknown field']);
  assert.deepEqual(
    errorsOf({ people: [{ name: 'Ada', links: [{ label: 'Site', url: 'https://example.org', note: 'x' }] }] }),
    ['people[0].links[0].note: unknown field'],
  );
});

test('start and end are canonical instants in order', () => {
  assert.deepEqual(errorsOf({ startsAt: '2027-01-12T13:00' }), ['startsAt: enter a date and time']);
  assert.deepEqual(errorsOf({ endsAt: EVENT.startsAt }), ['endsAt: must be after the start']);
  assert.deepEqual(errorsOf({ timezone: 'Mars/Base' }), ['timezone: choose a time zone']);
  assert.deepEqual(errorsOf({ format: 'phone' }), ['format: must be one of: online, in_person, hybrid']);
});

test('people keep safe links and library photos only', () => {
  const { fields } = validateSmallEventFields({
    ...EVENT,
    people: [{ name: ' Ada ', bio: 'One\r\nTwo', photo: 'cms-images/ada/ada.webp', links: [{ label: 'Site', url: 'https://EXAMPLE.org' }] }],
  });
  assert.deepEqual(fields.people, [{
    name: 'Ada', role: null, organization: null, bio: 'One\nTwo', photo: 'cms-images/ada/ada.webp',
    links: [{ label: 'Site', url: 'https://example.org/' }],
  }]);
  assert.deepEqual(errorsOf({ people: [{ name: 'Ada', links: [{ label: 'x', url: 'javascript:alert(1)' }] }] }),
    ['people[0].links[0].url: must start with http:// or https://']);
  assert.deepEqual(errorsOf({ people: [{ name: 'Ada', photo: 'profile-photos/u1/a.png' }] }),
    ['people[0].photo: choose an image from the media library']);
  assert.deepEqual(errorsOf({ people: [{}] }), ['people[0].name: enter a name']);
});

test('co-organizers have a name, a safe link and a library logo, and none is stored as null', () => {
  const { fields } = validateSmallEventFields({
    ...EVENT, coOrganizers: [{ name: ' Example Library ', website: ' https://LIBRARY.example.org ', logo: 'cms-images/l/logo.webp' }, { name: 'Example College', website: '' }],
  });
  assert.deepEqual(fields.coOrganizers, [
    { name: 'Example Library', website: 'https://library.example.org/', logo: 'cms-images/l/logo.webp' },
    { name: 'Example College', website: null, logo: null },
  ]);
  for (const none of [undefined, null, []]) assert.equal(validateSmallEventFields({ ...EVENT, coOrganizers: none }).fields.coOrganizers, null);
  assert.deepEqual(errorsOf({ coOrganizers: [{ website: 'javascript:alert(1)', logo: 'profile-photos/u1/a.png', email: 'x' }] }), [
    'coOrganizers[0].email: unknown field',
    'coOrganizers[0].name: enter a name',
    'coOrganizers[0].website: must start with http:// or https://',
    'coOrganizers[0].logo: choose an image from the media library',
  ]);
  assert.deepEqual(errorsOf({ coOrganizers: Array(7).fill({ name: 'A' }) }), ['coOrganizers: list up to 6 organizations']);
  assert.deepEqual(errorsOf({ coOrganizers: ['A'] }), ['coOrganizers[0]: must be an organization']);
});

test('an event can link to a page elsewhere and can be a flagship', () => {
  const { fields } = validateSmallEventFields({ ...EVENT, linkUrl: ' https://EXAMPLE.org/summit ', flagship: true });
  assert.equal(fields.linkUrl, 'https://example.org/summit');
  assert.equal(fields.flagship, true);
  const plain = validateSmallEventFields(EVENT).fields;
  assert.deepEqual([plain.linkUrl, plain.flagship], [null, false]);
  assert.deepEqual(errorsOf({ linkUrl: 'javascript:alert(1)' }), ['linkUrl: must start with http:// or https://']);
  assert.deepEqual(errorsOf({ linkUrl: 7 }), ['linkUrl: must start with http:// or https://']);
  assert.deepEqual(errorsOf({ flagship: 'yes' }), ['flagship: must be a boolean']);
});

test('an event color is six hex digits, or none', () => {
  const hash = '#';
  assert.equal(validateSmallEventFields({ ...EVENT, color: ` ${hash}1A2B3C ` }).fields.color, `${hash}1a2b3c`);
  for (const none of [undefined, null, '']) assert.equal(validateSmallEventFields({ ...EVENT, color: none }).fields.color, null);
  for (const bad of ['red', `${hash}abc`, `${hash}1a2b3c;x`, 7]) {
    assert.deepEqual(errorsOf({ color: bad }), ['color: enter a color as # and six digits']);
  }
});

test('a venue address on several lines is stored on one', () => {
  const stored = (venueAddress) => validateSmallEventFields({ ...EVENT, venueAddress }).fields?.venueAddress;
  assert.equal(stored('1 Normal Avenue\r\n\n Montclair, NJ 07043 \n'), '1 Normal Avenue, Montclair, NJ 07043');
  assert.equal(stored('1 Normal Avenue,\nMontclair'), '1 Normal Avenue, Montclair');
  assert.equal(stored(' \n '), null);
  assert.deepEqual(errorsOf({ venueAddress: 'a\tb' }), ['venueAddress: use plain text on one line']);
  assert.deepEqual(errorsOf({ venueAddress: 7 }), ['venueAddress: must be text']);
  assert.deepEqual(errorsOf({ venueName: 'Hall\nRoom 2' }), ['venueName: use plain text on one line']);
});

test('sign-up for an event that people join online needs a meeting link', () => {
  const online = { signup: true, format: 'online', linkUrl: null, cancelled: false };
  assert.equal(takesOnlineSignups(online), true);
  assert.equal(takesOnlineSignups({ ...online, format: 'hybrid' }), true);
  for (const more of [{ signup: false }, { format: 'in_person' }, { format: null }, { linkUrl: 'https://example.org/' }, { cancelled: true }]) {
    assert.equal(takesOnlineSignups({ ...online, ...more }), false, JSON.stringify(more));
  }
  assert.equal(takesOnlineSignups(null), false);
});

test('publishing names what a visitor would miss', () => {
  assert.deepEqual(smallEventPublishErrors(EVENT), []);
  assert.deepEqual(smallEventPublishErrors({ title: 'x' }).map((error) => error.split(':')[0]),
    ['startsAt', 'endsAt', 'timezone', 'format']);
  assert.deepEqual(smallEventPublishErrors({ ...EVENT, format: 'hybrid' }), ['venueName: enter where the event takes place']);
  assert.deepEqual(smallEventPublishErrors({ ...EVENT, image: 'cms-images/a/a.webp' }), ['alt: describe the image']);
});

test('a page address is lowercase words joined by hyphens', () => {
  assert.equal(smallEventSlugError('records-requests-2027'), null);
  for (const slug of ['', 'Records', 'a--b', '-a', 'a/b', 'x'.repeat(81), null]) assert.match(smallEventSlugError(slug), /^slug: /);
});

test('an event hosted elsewhere has no page here, and a label is trimmed', () => {
  const { fields } = validateSmallEventFields({ ...EVENT, eventType: ' Webinar ', linkUrl: 'https://example.org/e/1' });
  assert.equal(fields.eventType, 'Webinar');
  assert.equal(hasEventPage({ ...fields, visible: true }), false);
  assert.equal(hasEventPage({ ...EVENT, visible: true }), true);
  assert.equal(hasEventPage(EVENT), false);
});

test('the event list owns /events and the addresses below it only', () => {
  assert.deepEqual(['/events', '/events/a', '/events-2027', '/eventsx', '/', null].map(isEventsPath),
    [true, true, false, false, false, false]);
});

test('capacity is a whole number, and sign-up needs a page here', () => {
  assert.equal(validateSmallEventFields({ ...EVENT, capacity: 20 }).fields.capacity, 20);
  assert.equal(validateSmallEventFields(EVENT).fields.capacity, null);
  for (const capacity of [0, 1.5, '20', 100_001]) assert.match(errorsOf({ capacity })[0], /^capacity: /, String(capacity));
  assert.match(smallEventPublishErrors({ ...EVENT, signup: true, linkUrl: 'https://example.org/' })[0], /^signup: /);
});

test('sign-up is open until the event is full, cancelled or over', () => {
  const live = { ...EVENT, visible: true, signup: true, capacity: 2, cancelled: false };
  const before = Date.parse(EVENT.startsAt) - 1;
  assert.equal(smallEventSignupState(live, 1, before), 'open');
  assert.equal(smallEventSignupState(live, 2, before), 'full');
  assert.equal(smallEventSignupState({ ...live, capacity: null }, 5000, before), 'open');
  assert.equal(smallEventSignupState(live, 0, Date.parse(EVENT.startsAt) + 1), 'open');
  assert.equal(smallEventSignupState(live, 0, Date.parse(EVENT.endsAt)), 'closed');
  assert.equal(smallEventSignupState({ ...live, cancelled: true }, 2, before), 'closed');
  for (const event of [null, { ...live, visible: false }, { ...live, signup: false }, { ...live, linkUrl: 'https://example.org/' }]) {
    assert.equal(smallEventSignupState(event, 0, before), null);
  }
});

test('a small event keeps Spanish text for its title, subtitle, type and description (issue 2440)', () => {
  const { validateSmallEventFields } = require('./smallEvent.cjs');
  const assert = require('node:assert/strict');
  const ok = validateSmallEventFields({ title: 'Budget clinic', translations: { es: { title: ' Taller de presupuestos ', subtitle: '', eventType: 'Taller', description: '<p>Leemos.</p>' } } });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.fields.translations, { es: { title: 'Taller de presupuestos', eventType: 'Taller', description: '<p>Leemos.</p>' } });
  assert.deepEqual(validateSmallEventFields({ title: 'Budget clinic' }).fields.translations, { es: {} });
  const bad = validateSmallEventFields({ title: 'Budget clinic', translations: { fr: {}, es: { venueName: 'Sala', title: 'x'.repeat(121) } } });
  assert.deepEqual(bad.errors, ['translations.fr: unknown field', 'translations.es.venueName: unknown field', 'translations.es.title: use 120 characters or fewer']);
});

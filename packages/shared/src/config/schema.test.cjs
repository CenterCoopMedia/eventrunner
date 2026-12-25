'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLinearTime } = require('../../../../scripts/lib/linear-time.cjs');
const {
  validateEventConfig,
  validateTheme,
  validateBadgesConfig,
  validateFeatures,
  MAX_SOCIAL_LABEL_LENGTH,
  MAX_SPEAKER_RESOURCE_LABEL_LENGTH,
  MAX_MILESTONES,
  MAX_MILESTONE_LABEL_LENGTH,
  MAX_REGISTRATION_GOAL,
} = require('./schema.cjs');
const { MAX_TOTAL_BADGES } = require('../badges.cjs');
const { internals: speakerInternals } = require('../speaker.cjs');

const VALID_EVENT = {
  name: 'Demo Summit',
  shortName: 'DEMO27',
  timezone: 'America/Chicago',
  days: [
    { id: 'day-1', date: '2027-06-10', startTime: '09:00', endTime: '17:00' },
    { id: 'day-2', date: '2027-06-11', startTime: '09:00', endTime: '16:00' },
  ],
  registration: { opensAt: '2027-02-01T09:00', closesAt: '2027-06-01T00:00:00' },
  sender: { email: 'hello@demo-summit.org', name: 'Demo Summit', replyTo: null },
};

test('validateEventConfig accepts a valid config', () => {
  const result = validateEventConfig(VALID_EVENT);
  assert.deepEqual(result, { ok: true, errors: [] });
});

test('validates the footer page group and permits automatic or empty selections', () => {
  for (const pageIds of [null, [], ['home', 'help']]) {
    assert.equal(validateEventConfig({ ...VALID_EVENT, footerPageGroup: { pageIds, heading: 'Explore' } }).ok, true);
  }
  const invalid = validateEventConfig({ ...VALID_EVENT, footerPageGroup: { pageIds: ['home', 'home'], heading: {} } });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.some((error) => error.startsWith('footerPageGroup.pageIds:')));
  assert.ok(invalid.errors.some((error) => error.startsWith('footerPageGroup.heading:')));
});

test('validateEventConfig rejects per-field problems with named errors', () => {
  const result = validateEventConfig({
    name: '',
    shortName: 42,
    timezone: 'Not/AZone',
    days: [
      { id: 'day-1', date: '2027-6-10', startTime: '09:00', endTime: '17:00' },
      { id: 'day-1', date: '2027-06-11', startTime: '17:00', endTime: '09:00' },
    ],
    registration: { opensAt: '2027-06-01', closesAt: 'soon' },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.startsWith('name:')));
  assert.ok(result.errors.some((e) => e.startsWith('shortName:')));
  assert.ok(result.errors.some((e) => e.startsWith('timezone:')));
  assert.ok(result.errors.some((e) => e.includes('days[0].date')));
  assert.ok(result.errors.some((e) => e.includes('duplicate day id')));
  assert.ok(result.errors.some((e) => e.includes('startTime must be before endTime')));
  assert.ok(result.errors.some((e) => e.includes('registration.opensAt')));
  assert.ok(result.errors.some((e) => e.includes('registration.closesAt')));
});

test('validateEventConfig: opensAt must precede closesAt; nulls allowed', () => {
  const bad = validateEventConfig({
    ...VALID_EVENT,
    registration: { opensAt: '2027-06-01T00:00', closesAt: '2027-02-01T09:00' },
  });
  assert.ok(bad.errors.some((e) => e.includes('opensAt must be before closesAt')));
  const nulls = validateEventConfig({
    ...VALID_EVENT,
    registration: { opensAt: null, closesAt: null },
  });
  assert.equal(nulls.ok, true);
});

// THE REGISTRATION ACTION (M7 issue 8). The destination is the field the
// manual ticket provider already reads, so these cases are the shapes a
// deployment actually arrives in: nothing configured, a provider's https
// link with a label, and the two ways an operator can get it wrong.
test('validateEventConfig: the registration action is optional and nullable', () => {
  const absent = validateEventConfig({ ...VALID_EVENT, registration: { opensAt: null, closesAt: null } });
  assert.equal(absent.ok, true);
  const nulls = validateEventConfig({
    ...VALID_EVENT,
    registration: { opensAt: null, closesAt: null, externalUrl: null, actionLabel: null },
  });
  assert.equal(nulls.ok, true);
});

test('validateEventConfig: the registration action accepts an https destination and a label', () => {
  // The shape the manual ticket provider reads for its own registration
  // email (functions/src/ticketing/providers/manual.cjs) — one destination,
  // shared by that email and by the control the site draws.
  const result = validateEventConfig({
    ...VALID_EVENT,
    registration: {
      opensAt: null,
      closesAt: null,
      externalUrl: 'https://register.example.org/summit',
      actionLabel: 'Register',
    },
  });
  assert.deepEqual(result, { ok: true, errors: [] });
});

test('validateEventConfig: the registration destination must be an https URL', () => {
  for (const url of [
    'http://register.example.org',
    'javascript:alert(1)',
    'register.example.org',
    '   ',
    42,
  ]) {
    const result = validateEventConfig({
      ...VALID_EVENT,
      registration: { opensAt: null, closesAt: null, externalUrl: url },
    });
    assert.equal(result.ok, false, `expected ${JSON.stringify(url)} to be refused`);
    assert.ok(result.errors.some((e) => e.includes('registration.externalUrl')));
  }
});

// Codex review of the configured registration action (P2): `new
// URL('https:register.example.org').protocol` is 'https:' — the WHATWG
// parser reads a special scheme with no `//` as a relative reference — so
// the protocol test alone passed a string that is not an absolute URL at
// all. Stored and put in an `href`, it resolves against the page it sits
// on: a reader clicking Register lands on /register.example.org on the
// event's own domain, not on the registration form. The authority form is
// required, the same way shared/urlSafety already requires it of every
// other link that leaves the site.
test('validateEventConfig: a registration destination with no authority is refused', () => {
  for (const url of ['https:register.example.org', 'https:/register.example.org']) {
    const result = validateEventConfig({
      ...VALID_EVENT,
      registration: { opensAt: null, closesAt: null, externalUrl: url },
    });
    assert.equal(result.ok, false, `expected ${JSON.stringify(url)} to be refused`);
    assert.ok(result.errors.some((e) => e.includes('registration.externalUrl')));
  }
});

test('validateEventConfig: a stored registration label is never empty', () => {
  const result = validateEventConfig({
    ...VALID_EVENT,
    registration: { opensAt: null, closesAt: null, externalUrl: 'https://register.example.org', actionLabel: '   ' },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('registration.actionLabel')));
});

test('validateEventConfig: where people register is a known place, and another site needs its link', () => {
  const errors = (registration) => validateEventConfig({ ...VALID_EVENT, registration }).errors;
  for (const registerAt of [undefined, null, 'site', 'none']) assert.deepEqual(errors({ registerAt }), []);
  assert.deepEqual(errors({ registerAt: 'link', externalUrl: 'https://register.example.org' }), []);
  for (const requestEmails of [undefined, null, true, false]) assert.deepEqual(errors({ requestEmails }), []);
  assert.match(errors({ requestEmails: 'yes' })[0], /^registration\.requestEmails: must be true, false or null/);
  assert.match(errors({ registerAt: 'link' })[0], /^registration\.externalUrl: add the link/);
  assert.match(errors({ registerAt: 'email' })[0], /^registration\.registerAt: must be site, link, none or null/);
});

test('validateEventConfig applies the ticket button label and style limits', () => {
  const validate = (settings) => validateEventConfig({
    ...VALID_EVENT,
    registration: { ...VALID_EVENT.registration, ...settings },
  });
  assert.equal(validate({ ticketButtonLabel: 'x'.repeat(30), ticketButtonStyle: 'outline' }).ok, true);
  assert.equal(validate({ ticketButtonLabel: null, ticketButtonStyle: 'primary' }).ok, true);
  for (const label of [' ', 'x'.repeat(31), 'Two\nlines', 12]) {
    assert.ok(validate({ ticketButtonLabel: label }).errors.some((error) => error.startsWith('registration.ticketButtonLabel:')));
  }
  assert.ok(validate({ ticketButtonStyle: 'other' }).errors.some((error) => error.startsWith('registration.ticketButtonStyle:')));
  assert.equal(validate({
    ticketButtonStyle: 'surface-alt', ticketButtonSize: 'large', ticketButtonCorners: 'square', ticketButtonAlign: 'center',
  }).ok, true);
  assert.equal(validate({ ticketButtonSize: null, ticketButtonCorners: null, ticketButtonAlign: null }).ok, true);
  for (const [key, value] of [['ticketButtonSize', 'huge'], ['ticketButtonCorners', 'pill'], ['ticketButtonAlign', 'left'], ['ticketButtonAlign', 3]]) {
    assert.ok(validate({ [key]: value }).errors.some((error) => error.startsWith(`registration.${key}:`)), key);
  }
});

test('validateEventConfig keeps days in time order and allows two parts of one date, issue 1994', () => {
  const days = (...rows) => validateEventConfig({
    ...VALID_EVENT,
    days: rows.map(([date, startTime, endTime], i) => ({ id: `day-${i + 1}`, date, startTime, endTime })),
  });

  // The client's three entries: an evening, a main day, then that day's evening event.
  assert.deepEqual(days(
    ['2027-03-11', '18:00', '21:00'],
    ['2027-03-12', '08:30', '17:00'],
    ['2027-03-12', '17:30', '19:30'],
  ).errors, []);
  // Back to back on one date is fine: the second starts as the first ends.
  assert.equal(days(['2027-03-12', '08:30', '17:00'], ['2027-03-12', '17:00', '19:30']).ok, true);

  assert.deepEqual(days(['2027-06-11', '09:00', '16:00'], ['2027-06-10', '09:00', '17:00']).errors,
    ['days[1].date: Day 2 is dated before Day 1. List the days in date order.']);
  assert.deepEqual(days(['2027-03-12', '08:30', '17:00'], ['2027-03-12', '16:00', '19:30']).errors,
    ['days[1].startTime: Day 2 starts before Day 1 ends on the same date. Start it at 5:00 PM or later, or give it a later date.']);
  // A time that is not a string is refused as a time, not thrown on.
  const odd = validateEventConfig({ ...VALID_EVENT, days: [
    { id: 'day-1', date: '2027-03-12', startTime: '08:30', endTime: ['17:00'] },
    { id: 'day-2', date: '2027-03-12', startTime: '16:00', endTime: '19:30' },
  ] });
  assert.deepEqual(odd.errors, ['days[0].endTime: must match HH:MM']);
  // Out of order on one date is the same refusal: the evening listed first.
  assert.equal(days(['2027-03-12', '17:30', '19:30'], ['2027-03-12', '08:30', '17:00']).errors[0].startsWith('days[1].startTime:'), true);
});

test('validateEventConfig rejects calendar dates Date.UTC would silently normalize', () => {
  // 2027-02-30 does not exist; Date.UTC(2027, 1, 30) rolls it forward into
  // March instead of throwing, so the schema must round-trip the components
  // itself rather than trust the format regex alone.
  const result = validateEventConfig({
    ...VALID_EVENT,
    days: [{ id: 'day-1', date: '2027-02-30', startTime: '09:00', endTime: '17:00' }],
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('days[0].date')));

  // A real leap day is still accepted.
  const leapDay = validateEventConfig({
    ...VALID_EVENT,
    days: [{ id: 'day-1', date: '2028-02-29', startTime: '09:00', endTime: '17:00' }],
  });
  assert.equal(leapDay.ok, true);

  // Feb 29 in a non-leap year does not exist.
  const nonLeapDay = validateEventConfig({
    ...VALID_EVENT,
    days: [{ id: 'day-1', date: '2027-02-29', startTime: '09:00', endTime: '17:00' }],
  });
  assert.equal(nonLeapDay.ok, false);
});

// Tracks: the event's concurrent lines (design brief §4.6).

test('validateEventConfig accepts an event with no tracks, and one with tracks', () => {
  assert.equal(validateEventConfig(VALID_EVENT).ok, true);
  const withTracks = validateEventConfig({
    ...VALID_EVENT,
    tracks: [{ letter: 'A', name: 'Practice' }, { letter: 'B', name: 'Sustainability' }],
  });
  assert.deepEqual(withTracks, { ok: true, errors: [] });
});

test('validateEventConfig names every problem with a track', () => {
  const result = validateEventConfig({
    ...VALID_EVENT,
    tracks: [
      { letter: 'AB', name: 'Two letters' },
      { letter: 'a', name: 'Lowercase' },
      { letter: 'B', name: '   ' },
      { letter: 'C', name: 'Fine', colour: 'red' },
      { letter: 'C', name: 'Duplicate letter' },
      'not an object',
    ],
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.startsWith('tracks[0].letter:')));
  assert.ok(result.errors.some((e) => e.startsWith('tracks[1].letter:')));
  assert.ok(result.errors.some((e) => e === 'tracks[2].name: must be a nonempty string'));
  assert.ok(result.errors.some((e) => e === 'tracks[3].colour: unknown track field'));
  assert.ok(result.errors.some((e) => e.includes('duplicate track letter "C"')));
  assert.ok(result.errors.some((e) => e === 'tracks[5]: must be an object'));
});

test('validateEventConfig rejects a tracks value that is not an array', () => {
  const result = validateEventConfig({ ...VALID_EVENT, tracks: { A: 'Practice' } });
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes('tracks: must be an array'));
});

// The movement model: venue.places and venue.movements (shared/venue.cjs).

test('validateEventConfig accepts a venue with no recorded movement at all', () => {
  // The starting state of every deployment: a venue nobody has walked yet
  // records nothing, and the schedule then states no movement. That is an
  // honest venue, not an incomplete one.
  assert.equal(validateEventConfig({ ...VALID_EVENT, venue: { name: 'Hall' } }).ok, true);
  assert.equal(
    validateEventConfig({ ...VALID_EVENT, venue: { places: [], movements: [] } }).ok,
    true,
  );
});

test('validateEventConfig accepts null or https:// venue.onlineUrl and rejects unsafe values', () => {
  assert.deepEqual(
    validateEventConfig({ ...VALID_EVENT, venue: { onlineUrl: 'https://watch.example.org/summit' } }),
    { ok: true, errors: [] },
  );
  assert.deepEqual(
    validateEventConfig({ ...VALID_EVENT, venue: { onlineUrl: null } }),
    { ok: true, errors: [] },
  );
  for (const bad of ['http://watch.example.org', 'javascript:alert(1)', 'https:watch.example.org', '', 42]) {
    const result = validateEventConfig({ ...VALID_EVENT, venue: { onlineUrl: bad } });
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.ok(result.errors.some((e) => e.startsWith('venue.onlineUrl:')), JSON.stringify(result.errors));
  }
});

test('validateEventConfig accepts places and the one-way movements between them', () => {
  const result = validateEventConfig({
    ...VALID_EVENT,
    venue: {
      name: 'Hall',
      places: [
        { id: 'main-hall', name: 'Main hall', floor: 'Ground floor' },
        { id: 'room-a', name: 'Room A' },
      ],
      movements: [
        { from: 'main-hall', to: 'room-a', walkingMinutes: 4, accessibleRoute: 'Lift, then left.' },
        // The same pair the other way round is a DIFFERENT record, and both
        // are welcome: down two flights is not up two flights.
        { from: 'room-a', to: 'main-hall', walkingMinutes: 3 },
      ],
    },
  });
  assert.deepEqual(result, { ok: true, errors: [] });
});

test('validateEventConfig names every problem with a place', () => {
  const result = validateEventConfig({
    ...VALID_EVENT,
    venue: {
      places: [
        { id: 'Main Hall', name: 'Main hall' },
        { id: 'room-a', name: '   ' },
        { id: 'room-b', name: 'Room B', capacity: 90 },
        { id: 'room-b', name: 'Room B again' },
        { id: 'room-c', name: 'Room C', floor: '' },
        'not an object',
      ],
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.startsWith('venue.places[0].id:')));
  assert.ok(result.errors.some((e) => e === 'venue.places[1].name: must be a nonempty string'));
  assert.ok(result.errors.some((e) => e === 'venue.places[2].capacity: unknown place field'));
  assert.ok(result.errors.some((e) => e.includes('duplicate place id "room-b"')));
  assert.ok(
    result.errors.some((e) => e === 'venue.places[4].floor: must be null or a nonempty string'),
  );
  assert.ok(result.errors.some((e) => e === 'venue.places[5]: must be an object'));
});

test('validateEventConfig refuses a movement naming a place the venue does not define', () => {
  // The error this shape invites: a room is renamed, its id changes, and
  // the routes pointing at it become sentences about a room that no longer
  // exists. A renderer meeting that has nothing to say and no way to say
  // why, so the save is where it has to be caught.
  const result = validateEventConfig({
    ...VALID_EVENT,
    venue: {
      places: [{ id: 'room-a', name: 'Room A' }],
      movements: [{ from: 'room-a', to: 'room-z', walkingMinutes: 2 }],
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('"room-z" is not one of this venue\'s places')));
});

test('validateEventConfig names every problem with a movement', () => {
  const result = validateEventConfig({
    ...VALID_EVENT,
    venue: {
      places: [
        { id: 'room-a', name: 'Room A' },
        { id: 'room-b', name: 'Room B' },
      ],
      movements: [
        { from: 'room-a', to: 'room-a', walkingMinutes: 1 },
        { from: 'room-a', to: 'room-b', walkingMinutes: 600 },
        { from: 'room-a', to: 'room-b', walkingMinutes: 2 },
        { from: 'room-b', to: 'room-a', walkingMinutes: 2.5 },
        { from: 'room-b', to: 'room-a', walkingMinutes: 2, accessibleRoute: '  ' },
        { from: 'room-a', to: 'room-b', walkingMinutes: 1, stairs: true },
        'not an object',
      ],
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e === 'venue.movements[0].to: choose a different destination'));
  assert.ok(result.errors.some((e) => e.startsWith('venue.movements[1].walkingMinutes:')));
  // One direction stated twice is two answers to one question.
  assert.ok(result.errors.some((e) => e === 'venue.movements[2].to: this one-way route is already recorded'));
  assert.ok(result.errors.some((e) => e.startsWith('venue.movements[3].walkingMinutes:')));
  assert.ok(
    result.errors.some(
      (e) => e === 'venue.movements[4].accessibleRoute: must be null or a nonempty string',
    ),
  );
  assert.ok(result.errors.some((e) => e === 'venue.movements[5].stairs: unknown movement field'));
  assert.ok(result.errors.some((e) => e === 'venue.movements[6]: must be an object'));
});

test('validateEventConfig accepts a zero-minute walk and refuses a negative one', () => {
  const build = (walkingMinutes) => ({
    ...VALID_EVENT,
    venue: {
      places: [
        { id: 'room-a', name: 'Room A' },
        { id: 'room-b', name: 'Room B' },
      ],
      movements: [{ from: 'room-a', to: 'room-b', walkingMinutes }],
    },
  });
  // Some rooms are across the corridor, and "0 min walk" is a real answer.
  assert.equal(validateEventConfig(build(0)).ok, true);
  assert.equal(validateEventConfig(build(-1)).ok, false);
});

test('validateEventConfig rejects places or movements that are not arrays', () => {
  const result = validateEventConfig({
    ...VALID_EVENT,
    venue: { places: { 'room-a': 'Room A' }, movements: 'none' },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes('venue.places: must be an array'));
  assert.ok(result.errors.includes('venue.movements: must be an array'));
});

// The uploaded venue map: venue.map (shared/venue.cjs).
const MAP_PLACES = Object.freeze([
  { id: 'main-hall', name: 'Main hall' },
  { id: 'room-a', name: 'Room A' },
]);

test('validateEventConfig accepts a map with alt text, with or without markers', () => {
  const withMap = (map) => validateEventConfig({
    ...VALID_EVENT,
    venue: { places: MAP_PLACES, map },
  });
  // A venue with no map at all, which is every deployment until someone
  // uploads one.
  assert.equal(validateEventConfig({ ...VALID_EVENT, venue: { places: MAP_PLACES } }).ok, true);
  assert.equal(withMap(null).ok, true);
  // An uploaded picture nobody has placed a room on yet is still a map.
  assert.equal(withMap({ image: 'cms-images/a/plan.png', alt: 'A floor plan.' }).ok, true);
  assert.equal(withMap({
    image: 'cms-images/a/plan.png',
    alt: 'A floor plan.',
    markers: [
      { placeId: 'main-hall', x: 0, y: 100 },
      { placeId: 'room-a', x: 12.5, y: 40 },
    ],
  }).ok, true);
});

test('validateEventConfig refuses a map image with no alt text', () => {
  // The image renders for the readers who can see it and states nothing at
  // all to the ones who cannot, which is the failure this field exists to
  // stop. Refused at the save, where somebody can still type the sentence.
  for (const alt of [undefined, null, '', '   ', 42]) {
    const result = validateEventConfig({
      ...VALID_EVENT,
      venue: { places: MAP_PLACES, map: { image: 'cms-images/a/plan.png', alt } },
    });
    assert.equal(result.ok, false, `alt ${JSON.stringify(alt)}`);
    assert.ok(result.errors.some((e) => e.startsWith('venue.map.alt:')));
  }
  // Only the media library's own namespaces. A profile photo is owner bound
  // and session materials are closed to public reads; neither is a picture
  // an operator picked out of the library.
  for (const image of ['profile-photos/abc/photo.png', 'session-materials/a/deck.png', 'plan.png']) {
    const result = validateEventConfig({
      ...VALID_EVENT,
      venue: { places: MAP_PLACES, map: { image, alt: 'A floor plan.' } },
    });
    assert.equal(result.ok, false, image);
    assert.ok(result.errors.some((e) => e.startsWith('venue.map.image:')), image);
  }
  // Both library namespaces are accepted: branding carries the seeded
  // placeholders, cms-images everything an operator uploads.
  for (const image of ['cms-images/a/plan.png', 'branding/plan.svg']) {
    const result = validateEventConfig({
      ...VALID_EVENT,
      venue: { places: MAP_PLACES, map: { image, alt: 'A floor plan.' } },
    });
    assert.equal(result.ok, true, `${image}: ${result.errors.join('; ')}`);
  }
  // A URL in the image field renders as a broken image on the public page,
  // because the app builds a Storage URL from the stored path.
  for (const image of ['https://example.org/plan.png', '/plan.png', '../plan.png']) {
    const result = validateEventConfig({
      ...VALID_EVENT,
      venue: { places: MAP_PLACES, map: { image, alt: 'A floor plan.' } },
    });
    assert.equal(result.ok, false, image);
    assert.ok(result.errors.some((e) => e.startsWith('venue.map.image:')));
  }
  // Alt text with no image is a description of nothing.
  const orphan = validateEventConfig({
    ...VALID_EVENT,
    venue: { places: MAP_PLACES, map: { alt: 'A floor plan.' } },
  });
  assert.equal(orphan.ok, false);
  assert.ok(orphan.errors.some((e) => e.startsWith('venue.map.image:')));
});

test('validateEventConfig refuses a marker outside the image or off the places list', () => {
  const result = validateEventConfig({
    ...VALID_EVENT,
    venue: {
      places: MAP_PLACES,
      map: {
        image: 'cms-images/a/plan.png',
        alt: 'A floor plan.',
        markers: [
          { placeId: 'room-z', x: 10, y: 10 },
          { placeId: 'room-a', x: 101, y: 10 },
          { placeId: 'room-a', x: 10, y: -1 },
          { placeId: 'main-hall', x: '10', y: 10 },
          { placeId: 'main-hall', x: 10, y: 10, label: 'Hall' },
          'main-hall',
        ],
      },
    },
  });
  assert.equal(result.ok, false);
  // Named, the same way a movement naming an undefined place is named: the
  // operator renamed a room and the marker is now pointing at nothing.
  assert.ok(result.errors.some((e) => e.includes('"room-z" is not one of this venue\'s places')));
  assert.ok(result.errors.some((e) => e.startsWith('venue.map.markers[1].x:')));
  assert.ok(result.errors.some((e) => e.startsWith('venue.map.markers[2].y:')));
  assert.ok(result.errors.some((e) => e.startsWith('venue.map.markers[3].x:')));
  assert.ok(result.errors.some((e) => e === 'venue.map.markers[4].label: unknown marker field'));
  assert.ok(result.errors.some((e) => e === 'venue.map.markers[5]: must be an object'));
});

test('validateEventConfig refuses two markers for one room, and a malformed map', () => {
  const duplicate = validateEventConfig({
    ...VALID_EVENT,
    venue: {
      places: MAP_PLACES,
      map: {
        image: 'cms-images/a/plan.png',
        alt: 'A floor plan.',
        markers: [
          { placeId: 'room-a', x: 10, y: 10 },
          { placeId: 'room-a', x: 50, y: 50 },
        ],
      },
    },
  });
  assert.equal(duplicate.ok, false);
  assert.ok(duplicate.errors.some((e) => e.startsWith('venue.map.markers[1].placeId:')));

  const shapes = validateEventConfig({
    ...VALID_EVENT,
    venue: { places: MAP_PLACES, map: ['plan.png'] },
  });
  assert.equal(shapes.ok, false);
  assert.ok(shapes.errors.includes('venue.map: must be an object or null'));

  const markers = validateEventConfig({
    ...VALID_EVENT,
    venue: {
      places: MAP_PLACES,
      map: { image: 'cms-images/a/plan.png', alt: 'A floor plan.', markers: 'room-a' },
    },
  });
  assert.equal(markers.ok, false);
  assert.ok(markers.errors.includes('venue.map.markers: must be an array'));

  const unknown = validateEventConfig({
    ...VALID_EVENT,
    venue: {
      places: MAP_PLACES,
      map: { image: 'cms-images/a/plan.png', alt: 'A floor plan.', legend: 'Level one' },
    },
  });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.errors.includes('venue.map.legend: unknown map field'));

  const placed = validateEventConfig({
    ...VALID_EVENT,
    venue: {
      places: MAP_PLACES,
      map: { image: 'cms-images/a/plan.png', alt: 'A floor plan.', caption: 'Level one', credit: 'Venue staff' },
    },
  });
  assert.equal(placed.ok, true, JSON.stringify(placed.errors));

  const long = validateEventConfig({
    ...VALID_EVENT,
    venue: {
      places: MAP_PLACES,
      map: { image: 'cms-images/a/plan.png', alt: 'A floor plan.', caption: 'c'.repeat(501), credit: 'x'.repeat(161) },
    },
  });
  assert.ok(long.errors.includes('venue.map.caption: use at most 500 characters.'));
  assert.ok(long.errors.includes('venue.map.credit: use at most 160 characters.'));
});

test('validateEventConfig: tagline must be a string when present, but is optional', () => {
  assert.equal(validateEventConfig({ ...VALID_EVENT, tagline: 'A gathering' }).ok, true);
  assert.equal(validateEventConfig({ ...VALID_EVENT, tagline: undefined }).ok, true);

  for (const tagline of [{ unexpected: 'object' }, 42, ['a'], false]) {
    const result = validateEventConfig({ ...VALID_EVENT, tagline });
    assert.equal(result.ok, false, JSON.stringify(tagline));
    assert.ok(result.errors.some((e) => e.startsWith('tagline:')));
  }
});

test('validateEventConfig requires a usable sender (the OTP From address)', () => {
  for (const sender of [undefined, null, 'x', []]) {
    const result = validateEventConfig({ ...VALID_EVENT, sender });
    assert.equal(result.ok, false, JSON.stringify(sender));
    assert.ok(result.errors.some((e) => e.startsWith('sender: must be an object')));
  }
  for (const email of [undefined, '', 'not-an-email', 'a@b']) {
    const result = validateEventConfig({ ...VALID_EVENT, sender: { email } });
    assert.equal(result.ok, false, JSON.stringify(email));
    assert.ok(result.errors.some((e) => e.startsWith('sender.email:')));
  }
  const bad = validateEventConfig({
    ...VALID_EVENT,
    sender: { email: 'a@b.org', name: '', replyTo: 'nope' },
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.startsWith('sender.name:')));
  assert.ok(bad.errors.some((e) => e.startsWith('sender.replyTo:')));

  // name/replyTo are optional; the stored verification pair is tolerated
  // (the panel path rejects it earlier, but stored docs carry it).
  const minimal = validateEventConfig({
    ...VALID_EVENT,
    sender: { email: 'a@b.org', domainVerified: true, domainVerifiedAt: null },
  });
  assert.deepEqual(minimal, { ok: true, errors: [] });
});

test('validateEventConfig refuses a long hostile address in linear time', async () => {
  // A dot-heavy domain that fails at its last character. The previous
  // address pattern backtracked over every dot and took over a minute at
  // the larger size.
  await assertLinearTime('hostile sender address', (n) => `!@!.${'!.'.repeat(n)} `, (hostile) => {
    const result = validateEventConfig({
      ...VALID_EVENT,
      sender: { email: hostile, replyTo: hostile },
      legal: { supportEmail: hostile, conductEmail: hostile },
    });
    for (const prefix of ['sender.email:', 'sender.replyTo:', 'legal.supportEmail:', 'legal.conductEmail:']) {
      assert.ok(result.errors.some((e) => e.startsWith(prefix)), prefix);
    }
  }, 10000);
});

// THE LEGAL BLOCK. The shapes a deployment arrives in: the
// block init seeds, the block the admin form sends (nulls for blanks), and
// no block at all.
const SEEDED_LEGAL = Object.freeze({
  operatorName: 'Example Operator',
  postalAddressHtml: '<p>Example Operator<br>1 Example Street</p>',
  supportEmail: 'support@example.org',
  conductEmail: 'conduct@example.org',
  reviewRequired: true,
});

test('validateEventConfig accepts the seeded legal block, a cleared one, and none', () => {
  assert.deepEqual(validateEventConfig({ ...VALID_EVENT, legal: SEEDED_LEGAL }), { ok: true, errors: [] });
  const cleared = validateEventConfig({
    ...VALID_EVENT,
    legal: { operatorName: null, supportEmail: null, conductEmail: null, reviewRequired: false },
  });
  assert.deepEqual(cleared, { ok: true, errors: [] });
  // Init seeds an empty string for an address nobody answered.
  const unanswered = validateEventConfig({
    ...VALID_EVENT,
    legal: { operatorName: '', supportEmail: '', conductEmail: '' },
  });
  assert.deepEqual(unanswered, { ok: true, errors: [] });
  assert.equal(validateEventConfig({ ...VALID_EVENT, legal: null }).ok, true);
  assert.equal(validateEventConfig({ ...VALID_EVENT, legal: undefined }).ok, true);
});

test('validateEventConfig names every problem with the legal block', () => {
  const result = validateEventConfig({
    ...VALID_EVENT,
    legal: {
      operatorName: 42,
      postalAddressHtml: ['<p>x</p>'],
      supportEmail: 'support at example',
      conductEmail: 7,
      reviewRequired: 'no',
      privacyUrl: 'https://example.org/privacy',
    },
  });
  assert.equal(result.ok, false);
  for (const prefix of [
    'legal.operatorName: must be null or a string',
    'legal.postalAddressHtml: must be null or a string',
    'legal.supportEmail: must be null or an email address',
    'legal.conductEmail: must be null or an email address',
    'legal.reviewRequired: must be a boolean',
    'legal.privacyUrl: unknown legal field',
  ]) {
    assert.ok(result.errors.some((e) => e.startsWith(prefix)), prefix);
  }
  for (const legal of ['x', ['a'], 3]) {
    const bad = validateEventConfig({ ...VALID_EVENT, legal });
    assert.ok(bad.errors.includes('legal: must be an object or null'), JSON.stringify(legal));
  }
});

// THE SOCIAL BLOCK: the accounts the site footer and the
// email footer list, and a hashtag.
test('validateEventConfig accepts social accounts with and without a handle, and none', () => {
  const result = validateEventConfig({
    ...VALID_EVENT,
    social: {
      hashtag: '#EventName',
      handles: [
        { platform: 'Mastodon', handle: '@eventname', url: 'https://example.org/@eventname' },
        { platform: 'Video', url: 'http://example.org/channel' },
        { platform: 'Newsletter', handle: null, url: 'https://example.org/news' },
      ],
    },
  });
  assert.deepEqual(result, { ok: true, errors: [] });
  // The seeded block, and no block at all.
  for (const social of [{ hashtag: null, handles: [] }, {}, null, undefined]) {
    assert.equal(validateEventConfig({ ...VALID_EVENT, social }).ok, true, JSON.stringify(social));
  }
});

test('validateEventConfig refuses a handle whose link is not a safe absolute link', () => {
  for (const url of [
    'javascript:alert(1)',
    'data:text/html,hi',
    'mailto:events@example.org',
    '/about',
    '//example.org/@eventname',
    // A special scheme with no slashes resolves against the event's own page.
    'https:example.org/@eventname',
    'example.org/@eventname',
    '',
    null,
    42,
  ]) {
    const result = validateEventConfig({
      ...VALID_EVENT,
      social: { handles: [{ platform: 'Mastodon', url }] },
    });
    assert.equal(result.ok, false, JSON.stringify(url));
    assert.ok(
      result.errors.some((e) =>
        e.startsWith('social.handles[0].url: must be an absolute http:// or https:// link')),
      JSON.stringify(url),
    );
  }
});

test('validateEventConfig names every other problem with a social account', () => {
  const long = 'x'.repeat(41);
  const result = validateEventConfig({
    ...VALID_EVENT,
    social: {
      handles: [
        { platform: '  ', url: 'https://example.org/a' },
        { platform: long, handle: long, url: 'https://example.org/b' },
        { platform: 'Mastodon', handle: '', url: 'https://example.org/c', icon: 'm' },
        'https://example.org/d',
        { platform: 'Mastodon', url: 'https://EXAMPLE.org/c' },
      ],
    },
  });
  assert.equal(result.ok, false);
  for (const prefix of [
    'social.handles[0].platform: must be a nonempty string',
    'social.handles[1].platform: must be at most 40 characters',
    'social.handles[1].handle: must be at most 40 characters',
    'social.handles[2].handle: must be null or a nonempty string',
    'social.handles[2].icon: unknown handle field',
    'social.handles[3]: must be an object',
    // The same account twice, compared on the parsed link.
    'social.handles[4].url: this Mastodon account is already listed',
  ]) {
    assert.ok(result.errors.some((e) => e.startsWith(prefix)), prefix);
  }
  // Exactly the limit is fine.
  const edge = validateEventConfig({
    ...VALID_EVENT,
    social: {
      handles: [{ platform: 'x'.repeat(40), handle: 'y'.repeat(40), url: 'https://example.org' }],
    },
  });
  assert.equal(edge.ok, true);
});

test('an event social label is capped at the length a speaker social label is', () => {
  assert.equal(MAX_SOCIAL_LABEL_LENGTH, speakerInternals.MAX_SOCIAL_LABEL_LENGTH);
});

test('validateEventConfig refuses a malformed social block and hashtag by name', () => {
  const result = validateEventConfig({
    ...VALID_EVENT,
    social: { hashtag: 'Event Name', handles: { platform: 'Mastodon' }, feed: true },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.startsWith('social.hashtag: must be null or one word')));
  assert.ok(result.errors.includes('social.handles: must be an array'));
  assert.ok(result.errors.includes('social.feed: unknown social field'));
  for (const hashtag of ['', 7]) {
    const bad = validateEventConfig({ ...VALID_EVENT, social: { hashtag } });
    assert.ok(bad.errors.some((e) => e.startsWith('social.hashtag:')), JSON.stringify(hashtag));
  }
  for (const social of ['x', [], 3]) {
    const bad = validateEventConfig({ ...VALID_EVENT, social });
    assert.ok(bad.errors.includes('social: must be an object or null'), JSON.stringify(social));
  }
});

test('validateEventConfig accepts an optional speaker slide template link', () => {
  const configured = validateEventConfig({
    ...VALID_EVENT,
    speakerResources: {
      slideTemplate: {
        label: 'Presentation template',
        url: 'https://slides.example.org/template',
      },
    },
  });
  assert.deepEqual(configured, { ok: true, errors: [] });

  for (const speakerResources of [undefined, null, {}, { slideTemplate: null }]) {
    assert.equal(
      validateEventConfig({ ...VALID_EVENT, speakerResources }).ok,
      true,
      JSON.stringify(speakerResources),
    );
  }
});

test('validateEventConfig names unsafe or malformed speaker resource fields', () => {
  const result = validateEventConfig({
    ...VALID_EVENT,
    speakerResources: {
      slideTemplate: {
        label: 'x'.repeat(MAX_SPEAKER_RESOURCE_LABEL_LENGTH + 1),
        url: 'javascript:alert(1)',
        icon: 'slides',
      },
      privateNotes: true,
    },
  });
  assert.equal(result.ok, false);
  for (const prefix of [
    'speakerResources.privateNotes: unknown speaker resource field',
    `speakerResources.slideTemplate.label: must be at most ${MAX_SPEAKER_RESOURCE_LABEL_LENGTH} characters`,
    'speakerResources.slideTemplate.url: must be an absolute http:// or https:// link',
    'speakerResources.slideTemplate.icon: unknown resource link field',
  ]) {
    assert.ok(result.errors.some((error) => error.startsWith(prefix)), prefix);
  }

  for (const speakerResources of ['x', [], { slideTemplate: [] }]) {
    assert.equal(
      validateEventConfig({ ...VALID_EVENT, speakerResources }).ok,
      false,
      JSON.stringify(speakerResources),
    );
  }
});

// A conference's co-organizers take the small event's checks (#2389).
test('validateEventConfig checks co-organizers as a small event does', () => {
  for (const coOrganizers of [undefined, null, [], [{ name: 'Example Library', website: 'https://library.example.org/' }]]) {
    assert.deepEqual(validateEventConfig({ ...VALID_EVENT, coOrganizers }), { ok: true, errors: [] }, JSON.stringify(coOrganizers));
  }
  assert.deepEqual(validateEventConfig({ ...VALID_EVENT, coOrganizers: [{ name: '', role: 'Owner' }] }).errors, [
    'coOrganizers[0].role: unknown field',
    'coOrganizers[0].name: enter a name',
  ]);
  assert.deepEqual(validateEventConfig({ ...VALID_EVENT, coOrganizers: Array.from({ length: 7 }, () => ({ name: 'A' })) }).errors, [
    'coOrganizers: list up to 6 organizations',
  ]);
});

// THE HOME PAGE DURING AND AFTER THE EVENT (issue #1731).
test('validateEventConfig accepts home page links and text, and names each bad field', () => {
  for (const homePage of [
    undefined, null, {},
    { liveUrl: null, recapUrl: null, recapLabel: null, nextDates: null },
    { liveUrl: 'https://video.example.org/live', recapUrl: '/recap', recapLabel: 'Watch the recordings', nextDates: 'October 14–16, 2027' },
    { recapUrl: '/recap', recapLabel: 'Watch the recordings', recapLabelEs: 'Ver las grabaciones', nextDates: 'October 14–16, 2027', nextDatesEs: '14–16 de octubre de 2027' },
  ]) {
    assert.deepEqual(validateEventConfig({ ...VALID_EVENT, homePage }), { ok: true, errors: [] }, JSON.stringify(homePage));
  }
  assert.deepEqual(validateEventConfig({ ...VALID_EVENT, homePage: [] }).errors, ['homePage: must be an object or null']);
  for (const url of ['javascript:alert(1)', '//example.org', 'http://example.org', 'recap', '#top', '']) {
    for (const key of ['liveUrl', 'recapUrl']) {
      assert.deepEqual(
        validateEventConfig({ ...VALID_EVENT, homePage: { [key]: url } }).errors,
        [`homePage.${key}: must be a page on this site, such as /recap, or an https:// link`], url,
      );
    }
  }
  assert.deepEqual(
    validateEventConfig({ ...VALID_EVENT, homePage: { recapLabel: ' ', nextDates: 'x'.repeat(81), note: 1 } }).errors,
    [
      'homePage.note: unknown home page field',
      'homePage.recapLabel: must be a single line of 1 to 80 characters',
      'homePage.nextDates: must be a single line of 1 to 80 characters',
    ],
  );
});

test('validateEventConfig takes a countdown deadline with both a name and a time, or none', () => {
  const errorsFor = (deadline) => validateEventConfig({ ...VALID_EVENT, homePage: { deadline } }).errors;
  const label = 'Early-bird price ends';
  const at = '2027-03-01T23:59:00Z';
  const NAME = 'homePage.deadline.label: name the deadline in a single line of 1 to 80 characters';
  const TIME = 'homePage.deadline.at: give the deadline a date and a time';
  for (const deadline of [undefined, null, { label, at }]) assert.deepEqual(errorsFor(deadline), []);
  for (const labelEs of [undefined, null, 'Termina el precio anticipado']) assert.deepEqual(errorsFor({ label, labelEs, at }), []);
  for (const labelEs of [' ', 'x'.repeat(81), 'a\nb', 1]) {
    assert.deepEqual(errorsFor({ label, labelEs, at }), ['homePage.deadline.labelEs: must be a single line of 1 to 80 characters']);
  }
  assert.deepEqual(errorsFor({ labelEs: 'Termina el precio anticipado', at }), [NAME]);
  assert.deepEqual(errorsFor({ at }), [NAME]);
  assert.deepEqual(errorsFor({ label: 'x'.repeat(81), at }), [NAME]);
  for (const bad of [undefined, '2027-03-01', '2027-02-30T10:00:00Z', '2027-03-01T23:59']) assert.deepEqual(errorsFor({ label, at: bad }), [TIME]);
  assert.deepEqual(errorsFor({ label, at, url: '/' }), ['homePage.deadline.url: unknown deadline field']);
  assert.deepEqual(errorsFor([]), ['homePage.deadline: must be an object or null']);
});

// THE MILESTONES AND THE GOAL (issue #180).
test('validateEventConfig accepts dated milestones, none, and a cleared list', () => {
  const milestones = [
    { label: 'Call for proposals closes', date: '2027-03-01' },
    { label: 'Programme announced', date: '2027-04-15' },
  ];
  for (const value of [milestones, [], null, undefined]) {
    const result = validateEventConfig({ ...VALID_EVENT, milestones: value });
    assert.deepEqual(result, { ok: true, errors: [] }, JSON.stringify(value));
  }
  const full = Array.from({ length: MAX_MILESTONES }, (_, i) => ({
    label: `Milestone ${i + 1}`,
    date: '2027-01-01',
  }));
  assert.equal(validateEventConfig({ ...VALID_EVENT, milestones: full }).ok, true);
  assert.equal(MAX_MILESTONES, 20);
  assert.equal(MAX_MILESTONE_LABEL_LENGTH, 80);
});

test('validateEventConfig names every problem with the milestones, each by field', () => {
  const refused = (milestones) => validateEventConfig({ ...VALID_EVENT, milestones }).errors;

  assert.deepEqual(refused('2027-03-01'), ['milestones: must be an array or null']);
  assert.deepEqual(refused({ label: 'x', date: '2027-03-01' }), ['milestones: must be an array or null']);
  const tooMany = Array.from({ length: MAX_MILESTONES + 1 }, () => ({ label: 'Due', date: '2027-01-01' }));
  assert.deepEqual(refused(tooMany), ['milestones: must list at most 20 milestones, got 21']);
  assert.deepEqual(refused([{ label: 'Due', date: '2027-01-01', note: 'private' }]), [
    'milestones[0].note: unknown milestone field',
  ]);
  assert.deepEqual(refused([{ label: '   ', date: '2027-01-01' }]), ['milestones[0].label: must be a nonempty string']);
  assert.deepEqual(refused([{ date: '2027-01-01' }]), ['milestones[0].label: must be a nonempty string']);
  assert.deepEqual(refused([{ label: 'x'.repeat(81), date: '2027-01-01' }]), [
    'milestones[0].label: must be at most 80 characters',
  ]);
  // Eighty characters is the limit, not past it; surrounding space does not count.
  assert.deepEqual(refused([{ label: ` ${'x'.repeat(80)} `, date: '2027-01-01' }]), []);
  assert.deepEqual(refused([{ label: 'Due', date: '2026-02-30' }]), [
    'milestones[0].date: must match YYYY-MM-DD and name a real calendar date',
  ]);
  assert.deepEqual(refused([{ label: 'Due', date: '' }, 'soon']), [
    'milestones[0].date: must match YYYY-MM-DD and name a real calendar date',
    'milestones[1]: must be an object',
  ]);
});

test('validateEventConfig accepts a whole-number registration goal or none, and names anything else', () => {
  const withGoal = (goal) => validateEventConfig({
    ...VALID_EVENT,
    registration: { ...VALID_EVENT.registration, goal },
  });
  for (const goal of [1, 500, MAX_REGISTRATION_GOAL, null, undefined]) {
    assert.deepEqual(withGoal(goal), { ok: true, errors: [] }, String(goal));
  }
  for (const goal of [0, -3, 1.5, '500', MAX_REGISTRATION_GOAL + 1, Number.NaN, true]) {
    const result = withGoal(goal);
    assert.equal(result.ok, false, String(goal));
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /^registration\.goal: must be null or a whole number from 1 to 1000000/);
  }
});

test('validateEventConfig never throws on garbage', () => {
  assert.equal(validateEventConfig(null).ok, false);
  assert.equal(validateEventConfig('x').ok, false);
  assert.equal(validateEventConfig({}).ok, false);
});

test('validateTheme enforces hex colors', () => {
  // The theme validator's own test is the one place hex strings are data.
  /* eslint-disable no-restricted-syntax */
  assert.equal(validateTheme({ colors: { primary: '#336699', ink: '#123' } }).ok, true);
  const bad = validateTheme({ colors: { primary: 'teal', accent: '#12345' } });
  /* eslint-enable no-restricted-syntax */
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('theme.colors.primary')));
  assert.ok(bad.errors.some((e) => e.includes('theme.colors.accent')));
  assert.equal(validateTheme(null).ok, false);
  assert.equal(validateTheme({}).ok, false);
});

test('validateTheme accepts Young Serif for any font role', () => {
  /* eslint-disable no-restricted-syntax */
  const colors = { primary: '#336699' };
  /* eslint-enable no-restricted-syntax */
  const fonts = { heading: 'young-serif', body: 'young-serif', data: 'young-serif', mono: 'young-serif' };
  assert.deepEqual(validateTheme({ colors, fonts }), { ok: true, errors: [] });
  const bad = validateTheme({ colors, fonts: { heading: 'young-serif-bold' } });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.startsWith('theme.fonts.heading: must be a bundled font set id')));
});

test('validateTheme accepts a site navigation placement, and rejects a stranger', () => {
  // Where the navigation sits is a SITE setting: a reader who meets a top
  // nav on one page and a rail on the next has been handed two sites.
  const base = { colors: {} };
  assert.equal(validateTheme({ ...base, navPlacement: 'side' }).ok, true);
  assert.equal(validateTheme({ ...base, navPlacement: 'top' }).ok, true);
  // Absent is a real answer — it leaves the placement to whatever a page
  // document already stored, and then to the top.
  assert.equal(validateTheme(base).ok, true);
  const { ok, errors } = validateTheme({ ...base, navPlacement: 'floating' });
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('theme.navPlacement:') && e.includes('"floating"')));
});

test('validateTheme accepts owner motif art for the three rendered slots only', () => {
  const base = { colors: {} };
  const art = { 'empty-state': 'branding/a1/cat.png', divider: 'branding/a2/vine.svg', 'nameplate-mark': 'branding/a3/mark.png' };
  assert.equal(validateTheme({ ...base, motifArt: art }).ok, true);
  assert.equal(validateTheme({ ...base, motifArt: {} }).ok, true);
  const bad = validateTheme({ ...base, motifArt: { 'section-mark': 'branding/a4/x.png', divider: '' } });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.includes('theme.motifArt.section-mark: unknown motif slot'));
  assert.ok(bad.errors.includes('theme.motifArt.divider: must be a nonempty storage path'));
  assert.ok(validateTheme({ ...base, motifArt: ['x'] }).errors.includes('theme.motifArt: must be an object'));
});

test('validateTheme accepts the header logo choice, footer switch and logo description, issue 1167', () => {
  const base = { colors: {} };
  for (const headerLogo of ['name', 'logo', 'both']) {
    assert.equal(validateTheme({ ...base, headerLogo }).ok, true);
  }
  assert.equal(validateTheme({ ...base, footerLogo: false, logoAlt: 'Summit logo' }).ok, true);
  // Blank is a stored answer: the event name describes the logo.
  assert.equal(validateTheme({ ...base, logoAlt: '' }).ok, true);
  for (const heroLogo of ['off', 'above', 'instead']) {
    assert.equal(validateTheme({ ...base, heroLogo }).ok, true);
  }
  assert.ok(validateTheme({ ...base, heroLogo: 'behind' }).errors.some((e) => e.startsWith('theme.heroLogo:')));
  for (const heroLayout of ['split', 'image', 'banner', 'stacked']) {
    assert.equal(validateTheme({ ...base, heroLayout, heroFade: 0 }).ok, true);
  }
  assert.equal(validateTheme({ ...base, heroFade: 100 }).ok, true);
  assert.ok(validateTheme({ ...base, heroLayout: 'side' }).errors.some((e) => e.startsWith('theme.heroLayout:')));
  for (const heroFade of [-1, 101, 12.5, '50']) {
    assert.ok(validateTheme({ ...base, heroFade }).errors.some((e) => e.startsWith('theme.heroFade:')));
  }
  // Anything else reads as the split hero at the coming-soon page's fade.
  const { resolveHeroLayout } = require('../themeAppearance.cjs');
  assert.deepEqual(resolveHeroLayout({ heroLayout: 'image', heroFade: 0 }), { layout: 'image', fade: 0 });
  assert.deepEqual(resolveHeroLayout({ heroLayout: 'side', heroFade: 101 }), { layout: 'split', fade: 50 });
  assert.deepEqual(resolveHeroLayout(null), { layout: 'split', fade: 50 });
  const { ok, errors } = validateTheme({
    ...base, headerLogo: 'banner', footerLogo: 'yes', logoAlt: ' padded',
  });
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('theme.headerLogo:') && e.includes('"banner"')));
  assert.ok(errors.some((e) => e.startsWith('theme.footerLogo:')));
  assert.ok(errors.some((e) => e.startsWith('theme.logoAlt:')));
  assert.ok(validateTheme({ ...base, logoAlt: 'x'.repeat(151) }).errors.some((e) => e.startsWith('theme.logoAlt:')));
});

test('validateTheme accepts the nameplate mark, ticket band and photo style, and names a stranger', () => {
  const base = { colors: {} };
  assert.equal(validateTheme({ ...base, nameplateMark: true, sectionBand: 'tickets', imageTreatment: 'halftone' }).ok, true);
  assert.equal(validateTheme({ ...base, nameplateMark: false, sectionBand: 'none', imageTreatment: 'none' }).ok, true);
  const { ok, errors } = validateTheme({ ...base, nameplateMark: 'yes', sectionBand: 'hero', imageTreatment: 'sepia' });
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('theme.nameplateMark:')));
  assert.ok(errors.some((e) => e.startsWith('theme.sectionBand:') && e.includes('"hero"')));
  assert.ok(errors.some((e) => e.startsWith('theme.imageTreatment:') && e.includes('"sepia"')));
});

test('validateTheme accepts the site style fields and the new page backgrounds, and names a stranger', () => {
  const base = { colors: {} };
  const chosen = { movement: 'gentle', loadingScreen: 'logo', cards: 'soft-shadow', buttons: 'offset', headlineAccent: 'handwritten' };
  assert.equal(validateTheme({ ...base, ...chosen }).ok, true);
  for (const texture of ['flat', 'paper', 'parchment', 'grid']) assert.equal(validateTheme({ ...base, texture }).ok, true);
  const { ok, errors } = validateTheme({ ...base, movement: 'wild', loadingScreen: true, cards: 'tilted', buttons: 'round', headlineAccent: 'script', texture: 'linen' });
  assert.equal(ok, false);
  for (const field of ['movement', 'loadingScreen', 'cards', 'buttons', 'headlineAccent', 'texture']) {
    assert.ok(errors.some((e) => e.startsWith(`theme.${field}:`)), field);
  }
});

test('validateTheme takes the handwritten words as trimmed plain text of bounded length', () => {
  const base = { colors: {} };
  assert.equal(validateTheme({ ...base, headlineAccentWords: 'Harbor Valley' }).ok, true);
  assert.equal(validateTheme({ ...base, headlineAccentWords: '' }).ok, true);
  for (const bad of [42, ' Harbor Valley', 'x'.repeat(81)]) {
    const { ok, errors } = validateTheme({ ...base, headlineAccentWords: bad });
    assert.equal(ok, false, String(bad));
    assert.ok(errors.some((e) => e.startsWith('theme.headlineAccentWords:')));
  }
  assert.equal(validateTheme({ ...base, headlineAccentOwnLine: false }).ok, true);
  const { ok, errors } = validateTheme({ ...base, headlineAccentOwnLine: 'yes' });
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('theme.headlineAccentOwnLine:')));
});

test('validateTheme takes each look switch as true or false only', () => {
  const base = { colors: {} };
  const on = { ...base, hideHeroMark: true, fullWidthHeadlines: true, motifMotion: true, setDividers: true, avatarMotion: true, grayscalePortraits: true };
  assert.equal(validateTheme(on).ok, true);
  assert.equal(validateTheme({ ...base, hideHeroMark: false, fullWidthHeadlines: false, motifMotion: false, setDividers: false, avatarMotion: false, grayscalePortraits: false }).ok, true);
  const { ok, errors } = validateTheme({ ...base, hideHeroMark: 'yes', fullWidthHeadlines: 1, motifMotion: 'on', setDividers: 'true', avatarMotion: 'yes', grayscalePortraits: 'yes' });
  assert.equal(ok, false);
  for (const field of ['hideHeroMark', 'fullWidthHeadlines', 'motifMotion', 'setDividers', 'avatarMotion', 'grayscalePortraits']) {
    assert.ok(errors.some((e) => e.startsWith(`theme.${field}:`)), field);
  }
});

test('a site draws the phone header it has until its theme names another (issue 2055)', () => {
  const { THEME_PHONE_HEADERS, resolvePhoneHeader } = require('../themeAppearance.cjs');
  for (const theme of [undefined, {}, { phoneHeader: 'four-rows' }]) {
    assert.equal(resolvePhoneHeader(theme, true), 'classic');
    assert.equal(resolvePhoneHeader(theme, false), 'classic');
  }
  assert.equal(resolvePhoneHeader({ phoneHeader: 'auto' }, true), 'two-rows');
  assert.equal(resolvePhoneHeader({ phoneHeader: 'auto' }, false), 'row-tickets');
  // A named layout wins over the languages.
  assert.equal(resolvePhoneHeader({ phoneHeader: 'row' }, true), 'row');
  for (const phoneHeader of THEME_PHONE_HEADERS) assert.equal(validateTheme({ colors: {}, phoneHeader }).ok, true);
  assert.ok(validateTheme({ colors: {}, phoneHeader: 'four-rows' }).errors.some((e) => e.startsWith('theme.phoneHeader:')));
});

test('a site draws the plain home page until its theme names another look (issue 2055)', () => {
  const { THEME_HOME_LOOKS, resolveHomeLook, resolveHomeForm, resolveRoomView, isRunningOrder, siteLookInUse } = require('../themeAppearance.cjs');
  for (const theme of [undefined, {}, { homeLook: 'plain' }, { homeLook: 'sideways' }]) {
    assert.equal(resolveHomeLook(theme), 'plain');
    assert.equal(siteLookInUse(theme), false, 'a plain site does not download the look stylesheet');
  }
  assert.equal(resolveHomeLook({ homeLook: 'centered' }), 'centered');
  assert.equal(resolveHomeLook({ homeLook: 'left' }), 'left');
  // Gallery, Listings, Playbill and Mosaic each have one arrangement of their own, for both card
  // looks (issue 550). The room view follows the schedule's own choice, not the
  // home page's.
  for (const homeLook of THEME_HOME_LOOKS) {
    for (const [preset, form, view] of [['gallery', 'wall-label', 'floor-plan'], ['listings', 'lower-third', 'listings'], ['playbill', 'title-page', null], ['mosaic', 'tiles', null], ['civic', null, null]]) {
      const theme = { preset, homeLook };
      if (form) assert.equal(resolveHomeLook(theme), homeLook === 'plain' ? 'plain' : form === 'title-page' ? 'centered' : 'left');
      assert.equal(resolveHomeForm(theme), homeLook === 'plain' ? null : form);
      assert.equal(resolveRoomView(theme), null);
      assert.equal(resolveRoomView({ ...theme, scheduleLayout: 'cards' }), view);
      assert.equal(isRunningOrder(theme), false);
      assert.equal(isRunningOrder({ ...theme, scheduleLayout: 'cards' }), preset === 'playbill');
    }
  }
  assert.equal(siteLookInUse({ homeLook: 'centered' }), true);
  assert.equal(siteLookInUse({ homeLook: 'left' }), true);
  for (const homeLook of THEME_HOME_LOOKS) assert.equal(validateTheme({ colors: {}, homeLook }).ok, true);
  assert.ok(validateTheme({ colors: {}, homeLook: 'sideways' }).errors.some((e) => e.startsWith('theme.homeLook:')));
});

test('the person stand-in is the initial unless a site picks a known drawn style', () => {
  const { resolveAvatarStyle } = require('../themeAppearance.cjs');
  assert.equal(resolveAvatarStyle({}), 'none');
  assert.equal(resolveAvatarStyle(undefined), 'none');
  assert.equal(resolveAvatarStyle({ avatarStyle: 'bloom' }), 'none');
  for (const style of ['none', 'blocks', 'doodles']) {
    assert.equal(resolveAvatarStyle({ avatarStyle: style }), style);
    assert.equal(validateTheme({ colors: {}, avatarStyle: style }).ok, true);
  }
  const { ok, errors } = validateTheme({ colors: {}, avatarStyle: 'bloom' });
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('theme.avatarStyle:') && e.includes('"bloom"')));
});

test('validateTheme accepts a house admin scheme or the brand colour, and names a stranger', () => {
  /* eslint-disable no-restricted-syntax */
  const base = { colors: { primary: '#336699' } };
  /* eslint-enable no-restricted-syntax */
  assert.equal(validateTheme({ ...base, adminScheme: 'brand' }).ok, true);
  assert.equal(validateTheme({ ...base, adminScheme: 'forest' }).ok, true);
  // Optional: a document that says nothing follows the brand colour.
  assert.equal(validateTheme(base).ok, true);
  const { ok, errors } = validateTheme({ ...base, adminScheme: 'purple' });
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('theme.adminScheme:') && e.includes('"purple"')));
});

test('validateTheme accepts the four headers and names an unknown one', () => {
  /* eslint-disable no-restricted-syntax */
  const colors = { primary: '#336699' };
  /* eslint-enable no-restricted-syntax */
  for (const header of ['standard', 'masthead', 'compact', 'minimal']) {
    assert.equal(validateTheme({ colors, header }).ok, true, header);
  }
  // Absent is fine: a document from before the field existed still saves.
  assert.equal(validateTheme({ colors }).ok, true);
  const bad = validateTheme({ colors, header: 'letterpress' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.startsWith('theme.header:')));
});

test('validateBadgesConfig enforces unique ids and positive maxPicks', () => {
  const good = validateBadgesConfig({
    categories: [
      { id: 'craft', label: 'Craft', maxPicks: 3, badges: [{ id: 'b1' }, { id: 'b2' }] },
      { id: 'fun', label: 'Fun', maxPicks: 1, badges: [{ id: 'b3' }] },
    ],
  });
  assert.deepEqual(good, { ok: true, errors: [] });

  const bad = validateBadgesConfig({
    categories: [
      { id: 'craft', maxPicks: 0, badges: [{ id: 'b1' }, { id: 'b1' }] },
      { id: 'craft', maxPicks: 1.5, badges: [{ id: 'b1' }] },
    ],
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('duplicate category id')));
  assert.ok(bad.errors.some((e) => e.includes('duplicate badge id')));
  assert.ok(bad.errors.filter((e) => e.includes('maxPicks')).length >= 2);
  assert.equal(validateBadgesConfig(null).ok, false);
});

test('validateBadgesConfig requires an array for an optional custom badge blocklist', () => {
  assert.equal(validateBadgesConfig({ categories: [] }).ok, true);
  for (const customBadgeBlockList of [[], ['testword', 'café', '']]) {
    assert.equal(validateBadgesConfig({ categories: [], customBadgeBlockList }).ok, true);
  }
  for (const customBadgeBlockList of ['testword', null, false, {}]) {
    const result = validateBadgesConfig({ categories: [], customBadgeBlockList });
    assert.equal(result.ok, false);
    assert.ok(result.errors.includes('badges.customBadgeBlockList: must be an array'));
  }
});

test('validateBadgesConfig accepts an optional custom badge policy version string', () => {
  for (const customBadgePolicyVersion of [undefined, null, '1', '2026-12-01']) {
    assert.equal(validateBadgesConfig({ categories: [], customBadgePolicyVersion }).ok, true);
  }
  for (const customBadgePolicyVersion of ['', '   ', 3, 'v'.repeat(65), {}]) {
    const result = validateBadgesConfig({ categories: [], customBadgePolicyVersion });
    assert.equal(result.ok, false, String(customBadgePolicyVersion));
  }
});

test('validateBadgesConfig rejects non-string custom badge blocklist entries', () => {
  const result = validateBadgesConfig({
    categories: [],
    customBadgeBlockList: ['testword', 42, null],
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, [
    'badges.customBadgeBlockList[1]: must be a string',
    'badges.customBadgeBlockList[2]: must be a string',
  ]);
});

test('validateBadgesConfig rejects a config whose maximum selectable total exceeds MAX_TOTAL_BADGES', () => {
  // One category alone over the cap.
  const oneCategoryOver = validateBadgesConfig({
    categories: [
      {
        id: 'craft',
        label: 'Craft',
        maxPicks: MAX_TOTAL_BADGES + 1,
        badges: Array.from({ length: MAX_TOTAL_BADGES + 1 }, (_, i) => ({ id: `b${i}` })),
      },
    ],
  });
  assert.equal(oneCategoryOver.ok, false);
  assert.ok(oneCategoryOver.errors.some((e) => e.startsWith('badges:') && e.includes('platform limit')));
  // The badge settings page shows these words under its categories (issue 2616).
  assert.ok(oneCategoryOver.errors.includes(
    `badges: An attendee could choose ${MAX_TOTAL_BADGES + 1} badges across all categories, over the platform limit of ${MAX_TOTAL_BADGES}. Lower the max picks of one or more categories.`,
  ));

  // Several categories individually fine, but summing past the cap.
  const summedOver = validateBadgesConfig({
    categories: [
      {
        id: 'craft',
        maxPicks: MAX_TOTAL_BADGES - 5,
        badges: Array.from({ length: MAX_TOTAL_BADGES - 5 }, (_, i) => ({ id: `craft-${i}` })),
      },
      {
        id: 'fun',
        maxPicks: 10,
        badges: Array.from({ length: 10 }, (_, i) => ({ id: `fun-${i}` })),
      },
    ],
  });
  assert.equal(summedOver.ok, false);
  assert.ok(summedOver.errors.some((e) => e.startsWith('badges:')));

  // Exactly at the cap is allowed.
  const atCap = validateBadgesConfig({
    categories: [
      {
        id: 'craft',
        maxPicks: MAX_TOTAL_BADGES,
        badges: Array.from({ length: MAX_TOTAL_BADGES }, (_, i) => ({ id: `b${i}` })),
      },
    ],
  });
  assert.equal(atCap.ok, true);

  // A generous maxPicks bounded by a small badge list does not count against
  // the cap at its face value — only the number an attendee could actually
  // select does.
  const generousCapSmallList = validateBadgesConfig({
    categories: [
      { id: 'craft', maxPicks: 1000, badges: [{ id: 'b1' }, { id: 'b2' }] },
    ],
  });
  assert.equal(generousCapSmallList.ok, true);
});

test('validateFeatures: booleans only, unknown keys rejected', () => {
  assert.equal(validateFeatures({
    schedule: true,
    badges: false,
    webmcpPublic: true,
    webmcpAdmin: true,
  }).ok, true);
  const bad = validateFeatures({ schedule: 'yes', broadcasts: true });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('features.schedule')));
  assert.ok(bad.errors.some((e) => e.includes('features.broadcasts: unknown feature key')));
  assert.equal(validateFeatures(null).ok, false);
  assert.equal(validateFeatures([]).ok, false);
});

// Issue #188: the change request flag is a known key, and a boolean only.
test('validateFeatures: calendar sync requires the schedule, bookmarks and file fallback', () => {
  const enabled = { schedule: true, sessionBookmarks: true, icsExport: true, calendarSync: true };
  assert.equal(validateFeatures(enabled).ok, true);
  for (const key of ['schedule', 'sessionBookmarks', 'icsExport']) {
    for (const value of [false, undefined]) {
      const features = { ...enabled, [key]: value };
      if (value === undefined) delete features[key];
      const result = validateFeatures(features);
      assert.equal(result.ok, false, `${key}=${value}`);
      assert.match(result.errors.join('\n'), /features.calendarSync: enable/);
    }
  }
  assert.equal(validateFeatures({ calendarSync: false }).ok, true);
});

test('validateFeatures: changeRequests is a known boolean flag', () => {
  assert.equal(validateFeatures({ changeRequests: true }).ok, true);
  assert.equal(validateFeatures({ changeRequests: false }).ok, true);
  const bad = validateFeatures({ changeRequests: 'true' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('features.changeRequests: must be a boolean')));
});

test('the light view switch and its page list are validated', () => {
  assert.equal(validateFeatures({ lightView: true }).ok, true);
  assert.ok(validateFeatures({ lightView: 'true' }).errors.some((e) => e.includes('features.lightView: must be a boolean')));
  for (const lightViewPageIds of [undefined, null, [], ['travel', 'faq']]) {
    assert.equal(validateEventConfig({ ...VALID_EVENT, lightViewPageIds }).ok, true);
  }
  for (const lightViewPageIds of [['faq', 'faq'], ['a/b'], 'faq']) {
    assert.ok(validateEventConfig({ ...VALID_EVENT, lightViewPageIds }).errors.some((e) => e.startsWith('lightViewPageIds:')));
  }
});

// Issue #506: the attendee feed flag is a known boolean key. Before it, the
// validator refused { socialFeed: true } as an unknown key.
test('validateFeatures: socialFeed is a known boolean flag', () => {
  assert.equal(validateFeatures({ socialFeed: true }).ok, true);
  assert.equal(validateFeatures({ socialFeed: false }).ok, true);
  const bad = validateFeatures({ socialFeed: 'true' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('features.socialFeed: must be a boolean')));
});

test('validateFeatures: coreWebVitals is a known boolean flag', () => {
  assert.equal(validateFeatures({ coreWebVitals: true }).ok, true);
  assert.equal(validateFeatures({ coreWebVitals: false }).ok, true);
  const bad = validateFeatures({ coreWebVitals: 'true' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('features.coreWebVitals: must be a boolean')));
});

test('historicalDemo is an optional boolean in deployed event configuration', () => {
  for (const historicalDemo of [true, false, undefined]) {
    assert.equal(validateEventConfig({ ...VALID_EVENT, historicalDemo }).ok, true);
  }
  for (const historicalDemo of ['true', 1, null, {}]) {
    const verdict = validateEventConfig({ ...VALID_EVENT, historicalDemo });
    assert.equal(verdict.ok, false);
    assert.ok(verdict.errors.includes('historicalDemo: must be a boolean or absent'));
  }
});

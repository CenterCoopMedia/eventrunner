'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getEventPhase } = require('./lifecycle.cjs');

test('the lifecycle package entry shares the canonical clock in both module formats', async () => {
  const esm = await import('shared/config/lifecycle');
  const cjs = require('shared/config/lifecycle');
  assert.equal(esm.getEventPhase, getEventPhase);
  assert.equal(cjs.getEventPhase, getEventPhase);
});

// Fixture event in America/Chicago (UTC-6 winter / UTC-5 summer). All
// config timestamps are event-local naive ISO.
const FIXTURE = {
  name: 'Demo Summit',
  timezone: 'America/Chicago',
  announcedAt: '2027-01-01T00:00',
  archivedAt: null,
  registration: {
    opensAt: '2027-02-01T09:00',
    closesAt: '2027-06-01T00:00',
  },
  days: [
    { id: 'day-1', date: '2027-06-10', startTime: '09:00', endTime: '17:00' },
    { id: 'day-2', date: '2027-06-11', startTime: '09:00', endTime: '16:00' },
  ],
};

function withOverrides(overrides) {
  return { ...FIXTURE, ...overrides };
}

test('getEventPhase full table against fixture instants', () => {
  const cases = [
    // [UTC instant, expected phase]
    ['2026-12-31T12:00:00Z', 'draft'],            // local Dec 31 06:00, before announcedAt
    ['2027-01-01T05:59:00Z', 'draft'],            // local 2026-12-31T23:59, one minute before
    ['2027-01-01T06:00:00Z', 'announced'],        // local exactly 2027-01-01T00:00; reg not open yet
    ['2027-01-15T12:00:00Z', 'announced'],        // announced, before opensAt
    ['2027-02-01T15:00:00Z', 'registration_open'],// local Feb 1 09:00, exact open boundary
    ['2027-03-15T12:00:00Z', 'registration_open'],
    ['2027-06-05T12:00:00Z', 'registration_closed'], // after closesAt, before day 1
    ['2027-06-10T13:59:00Z', 'registration_closed'], // local 08:59, one minute before doors
    ['2027-06-10T14:00:00Z', 'in_progress'],      // local Jun 10 09:00 exact start
    ['2027-06-11T20:00:00Z', 'in_progress'],      // local Jun 11 15:00
    ['2027-06-11T21:00:00Z', 'in_progress'],      // local exactly 16:00 = last endTime (not yet past)
    ['2027-06-11T21:01:00Z', 'ended'],            // one minute after last endTime
    ['2027-07-01T00:00:00Z', 'ended'],
  ];
  for (const [instant, expected] of cases) {
    assert.equal(getEventPhase(FIXTURE, new Date(instant)), expected, instant);
  }
});

test('archived wins over everything once archivedAt passes', () => {
  const config = withOverrides({ archivedAt: '2027-07-01T00:00' });
  assert.equal(getEventPhase(config, new Date('2027-08-01T12:00:00Z')), 'archived');
  // before archivedAt the normal table applies
  assert.equal(getEventPhase(config, new Date('2027-06-20T12:00:00Z')), 'ended');
  // archived beats draft too (order matters — archived is row 1)
  const archivedDraft = withOverrides({ archivedAt: '2027-07-01T00:00', announcedAt: null });
  assert.equal(getEventPhase(archivedDraft, new Date('2027-08-01T12:00:00Z')), 'archived');
});

test('announcedAt null means draft even during the event days', () => {
  const config = withOverrides({ announcedAt: null });
  assert.equal(getEventPhase(config, new Date('2027-06-10T15:00:00Z')), 'draft');
});

test('archivedAt null means never archived', () => {
  assert.equal(getEventPhase(FIXTURE, new Date('2099-01-01T00:00:00Z')), 'ended');
});

test('opensAt null means registration is open from announcement', () => {
  const config = withOverrides({ registration: { opensAt: null, closesAt: '2027-06-01T00:00' } });
  assert.equal(getEventPhase(config, new Date('2027-01-15T12:00:00Z')), 'registration_open');
});

test('closesAt null means registration never closes on a clock', () => {
  const config = withOverrides({ registration: { opensAt: '2027-02-01T09:00', closesAt: null } });
  assert.equal(getEventPhase(config, new Date('2027-06-09T12:00:00Z')), 'registration_open');
  // but the event days still take precedence once they start
  assert.equal(getEventPhase(config, new Date('2027-06-10T15:00:00Z')), 'in_progress');
  assert.equal(getEventPhase(config, new Date('2027-07-01T12:00:00Z')), 'ended');
});

test('empty days[] can never be ended or in_progress', () => {
  const config = withOverrides({ days: [] });
  // during what would have been the event, registration already closed
  assert.equal(getEventPhase(config, new Date('2027-06-10T15:00:00Z')), 'registration_closed');
  const openForever = withOverrides({ days: [], registration: { opensAt: null, closesAt: null } });
  assert.equal(getEventPhase(openForever, new Date('2099-01-01T00:00:00Z')), 'registration_open');
});

test('out-of-order days[] still yields correct in_progress/ended boundaries', () => {
  const config = withOverrides({
    days: [
      { id: 'day-2', date: '2027-06-11', startTime: '09:00', endTime: '16:00' },
      { id: 'day-1', date: '2027-06-10', startTime: '09:00', endTime: '17:00' },
    ],
  });
  // Local Jun 10 09:00 — event start, even though day-1 is listed last.
  assert.equal(getEventPhase(config, new Date('2027-06-10T14:00:00Z')), 'in_progress');
  // Local Jun 11 16:01 — past the chronologically-last endTime.
  assert.equal(getEventPhase(config, new Date('2027-06-11T21:01:00Z')), 'ended');
  // Local Jun 10 15:00 — mid-event, must not read as ended.
  assert.equal(getEventPhase(config, new Date('2027-06-10T20:00:00Z')), 'in_progress');
});

test('malformed days are treated as empty (degrade, never throw)', () => {
  const config = withOverrides({
    days: [{ id: 'day-1', date: '2027-06-10', startTime: '9am', endTime: '17:00' }],
  });
  assert.equal(getEventPhase(config, new Date('2027-06-10T15:00:00Z')), 'registration_closed');
  const dateOnly = withOverrides({ days: 'not-an-array' });
  assert.equal(getEventPhase(dateOnly, new Date('2027-06-10T15:00:00Z')), 'registration_closed');
});

test('missing or invalid timezone fails closed into draft', () => {
  assert.equal(getEventPhase(withOverrides({ timezone: undefined }), new Date()), 'draft');
  assert.equal(getEventPhase(withOverrides({ timezone: 'Not/AZone' }), new Date()), 'draft');
  assert.equal(getEventPhase(null), 'draft');
  assert.equal(getEventPhase(undefined), 'draft');
  assert.equal(getEventPhase({}), 'draft');
});

test('mixed precision timestamps are truncated to the minute on both sides', () => {
  // announcedAt carries seconds; comparison must not let ":30" skew the
  // minute boundary (truncated, the phase flips at 00:00 local exactly).
  const config = withOverrides({ announcedAt: '2027-01-01T00:00:30' });
  assert.equal(getEventPhase(config, new Date('2027-01-01T06:00:10Z')), 'announced');
  // malformed timestamp is treated as null (draft)
  const malformed = withOverrides({ announcedAt: '2027-01-01' });
  assert.equal(getEventPhase(malformed, new Date('2027-06-01T00:00:00Z')), 'draft');
});

test('registrationClosed: the closing date ends public registration, also on the event days and before an announced date', () => {
  const { registrationClosed } = require('./lifecycle.cjs');
  const closed = (instant, overrides) => registrationClosed(withOverrides(overrides), new Date(instant));
  // The fixture closes at local June 1 00:00.
  assert.equal(closed('2027-06-01T04:59:00Z'), false);
  assert.equal(closed('2027-06-01T05:00:00Z'), true);
  assert.equal(closed('2027-06-10T15:00:00Z'), true, 'while the event runs');
  assert.equal(closed('2027-06-01T05:00:00Z', { announcedAt: null }), true, 'no announced date');
  assert.equal(closed('2027-01-15T12:00:00Z'), false, 'before registration opens');
  const noDate = { registration: { opensAt: null, closesAt: null } };
  assert.equal(closed('2027-06-10T15:00:00Z', noDate), false, 'an event with no closing date sells on its days');
  assert.equal(closed('2027-06-20T12:00:00Z', noDate), true, 'after the event');
  assert.equal(closed('2027-03-01T12:00:00Z', { ...noDate, archivedAt: '2027-02-01T00:00' }), true, 'archived');
  for (const event of [null, undefined, {}]) assert.equal(registrationClosed(event), false);
});

test('registration that closed stays closed on the night the clocks change', () => {
  const { registrationClosed } = require('./lifecycle.cjs');
  const states = (timezone, closesAt, instants) => instants.map((at) => registrationClosed({ timezone, registration: { closesAt } }, new Date(at)));
  // 1:30 comes at 05:30Z and again at 06:30Z. The clock reads 1:00 at 06:00Z.
  assert.deepEqual(states('America/New_York', '2026-11-01T01:30', ['2026-11-01T05:29:00Z', '2026-11-01T05:30:00Z', '2026-11-01T06:00:00Z', '2026-11-01T06:30:00Z']), [false, true, true, true]);
  assert.deepEqual(states('Europe/London', '2026-10-25T01:30', [
    '2026-10-25T00:29:00Z', '2026-10-25T00:30:00Z', '2026-10-25T01:00:00Z', '2026-10-25T01:30:00Z',
  ]), [false, true, true, true]);
  assert.deepEqual(states('Australia/Lord_Howe', '2026-04-05T01:45', [
    '2026-04-04T14:44:00Z', '2026-04-04T14:45:00Z', '2026-04-04T15:00:00Z', '2026-04-04T15:15:00Z',
  ]), [false, true, true, true]);
  // The clock goes from 2:00 to 3:00, so 2:30 never comes.
  assert.deepEqual(states('America/New_York', '2026-03-08T02:30', ['2026-03-08T06:59:00Z', '2026-03-08T07:00:00Z']), [false, true]);
});

test('a site takes no people from the day it deleted its accounts until it has a later event', () => {
  const { accountsDeletedOn, accountsDeletedSentence } = require('./lifecycle.cjs');
  const site = (days, on = '2027-10-21') => ({ days: days.map((date) => ({ date })), accountsDeletedOn: on });
  assert.equal(accountsDeletedOn(site(['2026-10-20', '2026-10-21'])), '2027-10-21');
  assert.equal(accountsDeletedOn(site(['2026-10-20', '2028-10-19'])), null);
  assert.equal(accountsDeletedOn(site([])), '2027-10-21');
  for (const event of [null, {}, site(['2026-10-21'], null), site(['2026-10-21'], 'soon'), site(['2026-10-21'], '2027-99-99')]) assert.equal(accountsDeletedOn(event), null);
  assert.equal(accountsDeletedSentence('2027-10-21'), 'This event is over, and the accounts were deleted on October 21, 2027.');
  assert.equal(accountsDeletedSentence('2027-10-21', 'es'), 'Este evento terminó y las cuentas se eliminaron el 21 de octubre de 2027.');
});

test('a conference ends at the midnight after its last day, on its own clock', () => {
  const { conferenceEnd, conferenceDeletionSince, signupDeletionSince, deletionDue } = require('./dataDeletion.cjs');
  const end = (timezone, ...days) => conferenceEnd({ timezone, days: days.map((date) => ({ date })) })?.endsAt;
  assert.equal(end('America/New_York', '2027-03-12', '2027-03-11'), '2027-03-13T05:00:00.000Z');
  // Cuba goes back to 00:00 at 01:00 on this day, so midnight comes twice, and in Beirut spring skips it.
  assert.equal(end('America/Havana', '2026-10-31'), '2026-11-01T05:00:00.000Z');
  assert.equal(end('Asia/Beirut', '2027-03-27'), '2027-03-27T22:00:00.000Z');
  for (const event of [null, { timezone: 'UTC', days: [] }, { timezone: 'UTC', days: [{ date: '2027-03-12' }, {}] }, { timezone: 'Nowhere', days: [{ date: '2027-03-12' }] }]) {
    assert.equal(conferenceEnd(event), null);
  }
  assert.equal(deletionDue('2027-03-13T05:00:00.000Z', 'America/New_York').on, '2028-03-12');
  assert.deepEqual([undefined, 'soon', '2027-01-01T00:00:00.000Z'].map((conferenceDeletionSince_) => conferenceDeletionSince({ conferenceDeletionSince: conferenceDeletionSince_ })), [null, null, Date.UTC(2027, 0, 1)]);
  assert.deepEqual([undefined, 'soon', '2027-01-01T00:00:00.000Z'].map((since) => signupDeletionSince({ signupDeletionSince: since })), [null, null, Date.UTC(2027, 0, 1)]);
  assert.equal(signupDeletionSince({ conferenceDeletionSince: '2027-01-01T00:00:00.000Z' }), null);
});

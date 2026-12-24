'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compareStartTimes, isSessionPast, isDayPast, nowInZone, sessionClockMinutes } = require('./time.cjs');

const CONFIG = {
  timezone: 'America/Chicago',
  days: [
    { id: 'day-1', date: '2027-06-10', startTime: '09:00', endTime: '17:00' },
    { id: 'day-2', date: '2027-06-11', startTime: '09:00', endTime: '16:00' },
  ],
};

// Local 2027-06-10T12:00 in America/Chicago (CDT, UTC-5).
const MID_DAY_1 = new Date('2027-06-10T17:00:00Z');

// 9:00 AM to the given end on day-1, unless the case says otherwise.
const past = (endTime, now = MID_DAY_1, rest = {}) =>
  isSessionPast(CONFIG, { dayId: 'day-1', startTime: '09:00', endTime, ...rest }, now);

test('isSessionPast reads every stored clock shape', () => {
  for (const [ended, later] of [
    ['10:00', '15:00'], // the shape the session editor saves
    ['10:00 AM', '3:00 PM'],
    ['2027-06-10T10:00', '2027-06-10T15:00:00'],
  ]) {
    assert.equal(past(ended), true, ended);
    assert.equal(past(later), false, later);
  }
});

test('isSessionPast uses the assigned day, not the date inside a stored datetime', () => {
  const noonOn = (date) => new Date(`${date}T17:00:00Z`);
  for (const storedDate of ['2027-06-09', '2027-06-10', '2027-06-11']) {
    const session = { startTime: `${storedDate}T09:00`, endTime: `${storedDate}T10:00` };
    const at = (date) => past(session.endTime, noonOn(date), session);
    assert.deepEqual([at('2027-06-09'), at('2027-06-10'), at('2027-06-11')], [false, true, true], storedDate);
  }
});

test('isSessionPast: a session that ends after midnight is past on the next day', () => {
  const late = { startTime: '23:30' };
  // 00:15 on day-1 itself is before the session starts.
  assert.equal(past('00:15', MID_DAY_1, late), false);
  // Local 23:45 on day-1, then 00:16 on the next day.
  assert.equal(past('00:15', new Date('2027-06-11T04:45:00Z'), late), false);
  assert.equal(past('00:15', new Date('2027-06-11T05:16:00Z'), late), true);
});

test('isSessionPast: a session ending 17:00 is past from 17:01', () => {
  assert.equal(past('17:00', new Date('2027-06-10T22:00:33Z')), false);
  assert.equal(past('17:00', new Date('2027-06-10T22:01:00Z')), true);
});

test('isSessionPast refuses a day that is not configured', () => {
  for (const dayId of ['day-9', undefined]) {
    for (const endTime of ['10:00', '10:00 AM', '2027-06-10T10:00']) {
      assert.equal(past(endTime, MID_DAY_1, { dayId }), false, `${dayId} ${endTime}`);
    }
  }
});

test('isSessionPast refuses a start or end time it cannot read', () => {
  const longAfter = new Date('2027-07-01T00:00:00Z');
  for (const bad of [
    '10 o clock', '', null, undefined, 1000,
    '9:30', '24:00', '10:60', // not a 24-hour HH:MM
    '12:99 AM', '0:30 AM', '13:00 PM',
    '2027-06-10', // a date with no clock
    '2027-06-10T09:00garbage', '2027-06-10T25:00', '2027-06-10T09:99',
    '2027-13-10T09:00', '2027-06-32T09:00', '2027-06-10T09:00:99',
  ]) {
    assert.equal(past(bad, longAfter), false, `end ${bad}`);
    assert.equal(past('10:00', longAfter, { startTime: bad }), false, `start ${bad}`);
  }
});

test('isDayPast: minute-precision boundary — past strictly after endTime', () => {
  // day-1 ends 17:00 local. Local 17:00:33 truncates to 17:00 — not past.
  assert.equal(isDayPast(CONFIG, 'day-1', new Date('2027-06-10T22:00:33Z')), false);
  // From 17:01 the day is past.
  assert.equal(isDayPast(CONFIG, 'day-1', new Date('2027-06-10T22:01:00Z')), true);
  // Mid-day is not past; unknown dayId fails closed.
  assert.equal(isDayPast(CONFIG, 'day-1', MID_DAY_1), false);
  assert.equal(isDayPast(CONFIG, 'day-9', new Date('2027-07-01T00:00:00Z')), false);
});

test('isSessionPast refuses a missing config, time zone or session', () => {
  const session = { dayId: 'day-1', startTime: '09:00', endTime: '10:00' };
  assert.equal(isSessionPast(null, session, MID_DAY_1), false);
  assert.equal(isSessionPast({ days: CONFIG.days }, session, MID_DAY_1), false);
  assert.equal(isSessionPast({ ...CONFIG, timezone: 'Nowhere/Zone' }, session, MID_DAY_1), false);
  assert.equal(isSessionPast(CONFIG, null, MID_DAY_1), false);
});

test('nowInZone produces a full naive ISO string in the requested zone', () => {
  const s = nowInZone('UTC', new Date('2027-06-10T17:04:05Z'));
  assert.equal(s, '2027-06-10T17:04:05');
  const chicago = nowInZone('America/Chicago', new Date('2027-06-10T17:04:05Z'));
  assert.equal(chicago, '2027-06-10T12:04:05');
});

test('sessionClockMinutes reads 24-hour, legacy 12-hour and ISO datetime clocks', () => {
  assert.equal(sessionClockMinutes('09:30'), 570);
  assert.equal(sessionClockMinutes('9:30 AM'), 570);
  assert.equal(sessionClockMinutes('12 PM'), 720);
  assert.equal(sessionClockMinutes('12:15 AM'), 15);
  assert.equal(sessionClockMinutes('2027-06-10T14:05:00'), 845);
  assert.equal(sessionClockMinutes('9:30'), null);
  assert.equal(sessionClockMinutes(undefined), null);
});

test('compareStartTimes orders mixed stored clocks by the time, with no start first', () => {
  const starts = ['1:00 PM', '10:00', '2027-06-09T11:30:00', '9:00 AM', undefined, '09:30'];
  assert.deepEqual(
    starts.map((startTime) => ({ startTime })).sort(compareStartTimes).map((session) => session.startTime),
    [undefined, '9:00 AM', '09:30', '10:00', '2027-06-09T11:30:00', '1:00 PM'],
  );
});

test('openDayAt turns the day at 4:00 AM, so an evening past midnight is still its own day', () => {
  const { openDayAt } = require('./zoneClock.cjs');
  const days = [
    { id: 'one', date: '2027-05-13', startTime: '09:00', endTime: '17:00' },
    { id: 'party', date: '2027-05-13', startTime: '19:00', endTime: '23:30' },
    { id: 'two', date: '2027-05-14', startTime: '09:00', endTime: '17:00' },
  ];
  const at = (local) => { const { id, current } = openDayAt(local, days); return [id, current]; };
  assert.deepEqual(at('2027-05-12T20:00:00'), ['one', false]);
  assert.deepEqual(at('2027-05-13T03:59:59'), ['one', false]);
  assert.deepEqual(at('2027-05-13T04:00:00'), ['one', true]);
  assert.deepEqual(at('2027-05-13T17:00:00'), ['party', true]);
  assert.deepEqual(at('2027-05-14T00:30:00'), ['party', true]);
  assert.deepEqual(at('2027-05-14T04:00:00'), ['two', true]);
  assert.deepEqual(at('2027-05-15T03:59:59'), ['two', true]);
  assert.deepEqual(at('2027-05-15T04:00:00'), ['two', false]);
  assert.deepEqual(openDayAt('2027-05-15T04:00', []), { opens: '2027-05-15', id: null, current: false });
});

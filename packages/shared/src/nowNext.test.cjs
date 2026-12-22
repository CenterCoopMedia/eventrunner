'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { nowAndNext } = require('./nowNext.cjs');

const EVENT = {
  timezone: 'America/New_York',
  days: [{ id: 'one', date: '2026-10-15' }, { id: 'two', date: '2026-10-16' }],
};
const session = (id, startTime, endTime, more) => ({ id, dayId: 'one', startTime, endTime, ...more });
const SESSIONS = [
  session('b', '10:00', '10:45', { order: 2 }),
  session('a', '10:00 AM', '11:00', { order: 1 }),
  session('talk', '10:15', '10:30', { parentId: 'a' }),
  session('off', '10:00', '11:00', { cancelled: true }),
  session('off-next', '11:00', '12:00', { cancelled: true }),
  session('d', '11:15', '12:00'),
  session('c', '11:15', '12:00'),
  session('e', '13:00', '14:00'),
  session('night', '23:30', '00:15'),
  session('unset', '', ''),
  session('tomorrow', '09:00', '10:00', { dayId: 'two' }),
];
// New York is four hours behind UTC in October.
const at = (time, sessions = SESSIONS) => {
  const found = nowAndNext(EVENT, sessions, new Date(`2026-10-${time}:00-04:00`));
  return found && [found.now, found.next].map((list) => list.map(({ id }) => id).join());
};

test('lists what runs and what starts together next, without cancelled sessions and talks in a block', () => {
  assert.deepEqual(at('15T10:20'), ['a,b', 'c,d']);
  assert.deepEqual(at('15T10:45'), ['a', 'c,d'], 'a session is over at its end minute');
  assert.deepEqual(at('15T11:05'), ['', 'c,d'], 'a gap keeps what is next');
  assert.deepEqual(at('15T11:15'), ['c,d', 'e'], 'a session is on from its start minute');
  assert.deepEqual(at('15T08:00'), ['', 'a,b']);
});

test('lists a session on its own when its stored parent is on another day or inside a block', () => {
  assert.deepEqual(at('15T10:20', [
    session('block', '10:00', '11:00'),
    session('talk', '10:00', '11:00', { parentId: 'block' }),
    session('deep', '10:00', '11:00', { parentId: 'talk' }),
    session('far', '10:00', '11:00', { parentId: 'tomorrow' }),
    session('tomorrow', '09:00', '10:00', { dayId: 'two' }),
  ]), ['block,deep,far', '']);
});

test('keeps to the event day, and to a session that passes midnight', () => {
  assert.deepEqual(at('15T23:45'), ['night', '']);
  assert.deepEqual(at('16T00:05'), ['night', 'tomorrow']);
  assert.equal(at('16T10:00'), null, 'nothing is left');
  assert.equal(at('15T12:00', [SESSIONS.at(-1)]), null, 'only tomorrow is left');
  assert.equal(at('15T12:00', []), null);
});

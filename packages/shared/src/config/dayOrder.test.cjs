'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { eventDaysInDateOrder } = require('./dayOrder.cjs');

test('eventDaysInDateOrder sorts by date and start time, and leaves a list it cannot read as given', () => {
  const fri = { id: 'fri', date: '2027-02-07', startTime: '09:00' };
  const sat = { id: 'sat', date: '2027-02-06', startTime: '09:00' };
  const evening = { id: 'eve', date: '2027-02-06', startTime: '18:00' };
  assert.deepEqual(eventDaysInDateOrder([fri, evening, sat]).map((day) => day.id), ['sat', 'eve', 'fri']);
  const inOrder = [sat, evening, fri];
  assert.equal(eventDaysInDateOrder(inOrder), inOrder, 'a list already in order is the same list');
  const unreadable = [{ ...fri, date: '20277-02-07' }, sat];
  assert.equal(eventDaysInDateOrder(unreadable), unreadable);
  assert.equal(eventDaysInDateOrder([{ ...fri, startTime: '9' }, sat])[0].id, 'fri');
  assert.equal(eventDaysInDateOrder(null), null);
  // A date that is not on the calendar is left for validation, as validateEventConfig names it.
  const notOnCalendar = [{ ...fri, date: '2027-02-30' }, sat];
  assert.equal(eventDaysInDateOrder(notOnCalendar), notOnCalendar);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ticketDaysText } = require('./ticketDays.cjs');

const DAYS = [
  { id: 'thu', date: '2027-05-13', label: 'Workshops' }, { id: 'fri', date: '2027-05-14', label: 'Main day' },
  { id: 'party', date: '2027-05-14', label: 'Evening' }, { id: 'sat', date: '2027-05-15', label: 'Main day' },
];

test('the days of a ticket read in event order, in both languages', () => {
  assert.equal(ticketDaysText(['sat', 'thu'], DAYS), 'Thursday, May 13 and Saturday, May 15');
  assert.equal(ticketDaysText(['sat'], DAYS, 'es'), 'sábado 15 de mayo');
  assert.equal(ticketDaysText(['thu', 'sat'], DAYS, 'es'), 'jueves 13 de mayo y sábado 15 de mayo');
});

test('two event days on one date are told apart by their label', () => {
  assert.equal(ticketDaysText(['thu', 'party', 'sat'], DAYS), 'Thursday, May 13; Friday, May 14 (Evening) and Saturday, May 15');
});

test('a day that is not on the event is left out', () => {
  assert.equal(ticketDaysText(['gone'], DAYS), '');
  assert.equal(ticketDaysText(['gone'], undefined), '');
});

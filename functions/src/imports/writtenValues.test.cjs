'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { splitName, splitTimeRange } = require('./writtenValues.cjs');

test('a degree after a name is not a first name', () => {
  assert.deepEqual(splitName('Ada Lovelace, M.A.'), { firstName: 'Ada', lastName: 'Lovelace, M.A.' });
  assert.deepEqual(splitName('Lovelace, Ada, PhD'), { firstName: 'Ada', lastName: 'Lovelace, PhD' });
  assert.deepEqual(splitName('Ada Lovelace, MPH'), { firstName: 'Ada', lastName: 'Lovelace, MPH' });
  assert.deepEqual(splitName('Ada Lovelace, PharmD'), { firstName: 'Ada', lastName: 'Lovelace, PharmD' });
  assert.deepEqual(splitName('KING LOVELACE, ADA'), { firstName: 'ADA', lastName: 'KING LOVELACE' });
  assert.deepEqual(splitName('Lovelace, Ada'), { firstName: 'Ada', lastName: 'Lovelace' });
});

test('one mark serves both ends of a zero-padded range', () => {
  assert.deepEqual(splitTimeRange('01:00 - 02:00 PM'), { start: '01:00 PM', end: '02:00 PM' });
  assert.deepEqual(splitTimeRange('07:30 - 10:00 PM'), { start: '07:30 PM', end: '10:00 PM' });
  assert.deepEqual(splitTimeRange('09:15 - 10:00 AM'), { start: '09:15 AM', end: '10:00 AM' });
  assert.deepEqual(splitTimeRange('01:00 - 2:00 PM'), { start: '01:00', end: '2:00 PM' });
});

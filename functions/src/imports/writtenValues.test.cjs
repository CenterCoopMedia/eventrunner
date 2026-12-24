'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { splitName, splitTimeRange } = require('./writtenValues.cjs');

test('a degree after a name is not a first name', () => {
  assert.deepEqual(splitName('Ada Lovelace, M.A.'), { firstName: 'Ada', lastName: 'Lovelace, M.A.' });
  assert.deepEqual(splitName('Lovelace, Ada, PhD'), { firstName: 'Ada', lastName: 'Lovelace, PhD' });
  assert.deepEqual(splitName('Lovelace, Ada'), { firstName: 'Ada', lastName: 'Lovelace' });
});

test('one mark serves both ends of a zero-padded range', () => {
  assert.deepEqual(splitTimeRange('01:00 - 02:00 PM'), { start: '01:00 PM', end: '02:00 PM' });
  assert.deepEqual(splitTimeRange('01:00 - 2:00 PM'), { start: '01:00', end: '2:00 PM' });
});

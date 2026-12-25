'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { splitName, splitTimeRange } = require('./writtenValues.cjs');

test('a degree after a name is not a first name', () => {
  assert.deepEqual(splitName('Ada Lovelace, M.A.'), { firstName: 'Ada', lastName: 'Lovelace, M.A.' });
  assert.deepEqual(splitName('Ada Lovelace, B.A.'), { firstName: 'Ada', lastName: 'Lovelace, B.A.' });
  assert.deepEqual(splitName('Lovelace, Ada, B.S.'), { firstName: 'Ada', lastName: 'Lovelace, B.S.' });
  assert.deepEqual(splitName('Lovelace, Ada, PhD'), { firstName: 'Ada', lastName: 'Lovelace, PhD' });
  assert.deepEqual(splitName('Lovelace, Ada, PhD, MPH'), { firstName: 'Ada', lastName: 'Lovelace, PhD, MPH' });
  assert.deepEqual(splitName('Ada Lovelace, PhD, MPH'), { firstName: 'Ada', lastName: 'Lovelace, PhD, MPH' });
  assert.deepEqual(splitName('Ada Lovelace, MPH'), { firstName: 'Ada', lastName: 'Lovelace, MPH' });
  assert.deepEqual(splitName('Ada Lovelace, PharmD'), { firstName: 'Ada', lastName: 'Lovelace, PharmD' });
  for (const degree of ['DrPH', 'DPhil', 'M. D.', 'Ph. D.', 'RN-BC', 'MDiv', 'EdM', 'MArch']) assert.equal(splitName(`Ada Lovelace, ${degree}`).firstName, 'Ada');
  assert.deepEqual(splitName('KING LOVELACE, ADA'), { firstName: 'ADA', lastName: 'KING LOVELACE' });
  assert.deepEqual(splitName('Lovelace, Ada'), { firstName: 'Ada', lastName: 'Lovelace' });
});

test('initials and a short given name after a surname are not a degree', () => {
  assert.deepEqual(splitName('Salinger, J.D.'), { firstName: 'J.D.', lastName: 'Salinger' });
  assert.deepEqual(splitName('Le Guin, U.K.'), { firstName: 'U.K.', lastName: 'Le Guin' });
  assert.deepEqual(splitName('Chen, Ma'), { firstName: 'Ma', lastName: 'Chen' });
  assert.deepEqual(splitName('Lovelace, PhD'), { firstName: 'Lovelace,', lastName: 'PhD' });
  assert.deepEqual(splitName('Ada Lovelace, M.P.H.'), { firstName: 'Ada', lastName: 'Lovelace, M.P.H.' });
});

test('a title and one name are a title and a last name', () => {
  assert.deepEqual(splitName('Dr. Lovelace'), { firstName: 'Dr.', lastName: 'Lovelace' });
  assert.deepEqual(splitName('Lovelace'), { firstName: 'Lovelace', lastName: '' });
});

test('one mark serves both ends of a zero-padded range', () => {
  assert.deepEqual(splitTimeRange('01:00 - 02:00 PM'), { start: '01:00 PM', end: '02:00 PM' });
  assert.deepEqual(splitTimeRange('07:30 - 10:00 PM'), { start: '07:30 PM', end: '10:00 PM' });
  assert.deepEqual(splitTimeRange('09:15 - 10:00 AM'), { start: '09:15 AM', end: '10:00 AM' });
  assert.deepEqual(splitTimeRange('01:00 - 2:00 PM'), { start: '01:00', end: '2:00 PM' });
});

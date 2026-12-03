'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { mergeOpenedFields } = require('./confirmation.cjs');

test('mergeOpenedFields reads the opened and stored records through view, so a filled default is no conflict', () => {
  const view = (row) => ({ ...row, audience: row.audience ?? 'everyone' });
  const fields = mergeOpenedFields({
    sent: { message: 'Hi', audience: 'speakers' },
    expected: { message: 'Hi' },
    stored: { message: 'Hi', audience: 'everyone' },
    view,
  });
  assert.deepEqual(fields, { message: 'Hi', audience: 'speakers' });
});

test('mergeOpenedFields with missing create writes the sent fields, without undefined ones, when the stored record is missing', () => {
  const fields = mergeOpenedFields({
    sent: { title: 'New', note: undefined }, expected: { title: 'Old' }, stored: null, missing: 'create',
  });
  assert.deepEqual(fields, { title: 'New' });
  assert.ok(!('note' in fields));
});

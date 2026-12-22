'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sessionCancelled, sessionPlainTitle } = require('./sessionCancelled.cjs');

test('only the stored value true cancels a session', () => {
  assert.equal(sessionCancelled({ cancelled: true }), true);
  for (const session of [null, undefined, {}, { cancelled: null }, { cancelled: false }, { cancelled: 'true' }, { cancelled: 1 }]) {
    assert.equal(sessionCancelled(session), false);
  }
});

test('a plain title says cancelled in the language it is shown in', () => {
  assert.equal(sessionPlainTitle({ title: 'Panel' }), 'Panel');
  assert.equal(sessionPlainTitle({ title: 'Panel', cancelled: true }), 'Cancelled: Panel');
  assert.equal(sessionPlainTitle({ title: 'Panel', cancelled: true, publicLanguage: 'es' }), 'Cancelada: Panel');
  assert.equal(sessionPlainTitle({ title: 'Panel', cancelled: true }, { title: 'Mesa', language: 'es' }), 'Cancelada: Mesa');
  assert.equal(sessionPlainTitle({ cancelled: true }), '');
});

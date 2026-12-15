'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { countsAsSeeded } = require('./seedCount.cjs');

test('a seeded block counts unless the settings filled it', () => {
  // Filled from the settings: the seed's on purpose.
  assert.equal(countsAsSeeded({ seeded: true, section: 'info', field: 'when', blockType: 'fact', value: 'June 1–2' }), false);
  // Built from the settings but still an instruction.
  assert.equal(countsAsSeeded({ seeded: true, section: 'stats', field: 'attendees', blockType: 'stat', value: '0' }), true);
  // Copied from a template: real text, still seeded until an edit is published.
  assert.equal(countsAsSeeded({ seeded: true, section: 'faq', field: 'wifi', question: 'Is there wifi?' }), true);
  assert.equal(countsAsSeeded({ section: 'faq', field: 'wifi', question: '[Replace] Ask it.' }), false);
  // Built from the settings, but with the fallback address: no address set yet.
  assert.equal(countsAsSeeded({ seeded: true, section: 'footer', field: 'contact_link', url: 'mailto:support@example.org' }), true);
  assert.equal(countsAsSeeded({ seeded: true, section: 'footer', field: 'contact_link', url: 'mailto:help@event.test' }), false);
  assert.equal(countsAsSeeded(null), false);
});

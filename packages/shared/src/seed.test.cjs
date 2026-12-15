'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { SEED_ACTOR, countsAsSeeded, isSeedOwned, isStarterContent, publicContentDoc } = require('./seed.cjs');

test('a flagged document written by the seed, or by nobody recorded, is the seed’s', () => {
  assert.equal(isSeedOwned({ seeded: true }), true);
  assert.equal(isSeedOwned({ seeded: true, publishedBy: SEED_ACTOR.uid }), true);
  assert.equal(isSeedOwned({ seeded: true, updatedBy: SEED_ACTOR.email, status: 'clean' }), true);
});

test('a document any other actor wrote is the client’s, whatever its flag says', () => {
  // The write path once carried `seeded: true` through an edit (adversarial
  // review, 2026-09-24); a deployment from then still holds such documents.
  assert.equal(isSeedOwned({ seeded: true, publishedBy: 'admin-uid' }), false);
  assert.equal(isSeedOwned({ seeded: true, updatedBy: 'editor@example.org' }), false);
  assert.equal(isSeedOwned({ seeded: false }), false);
  assert.equal(isSeedOwned({ value: 'Client copy' }), false);
  assert.equal(isSeedOwned(null), false);
});

test('the public copy states ownership by that rule and drops the writer bookkeeping', () => {
  const seed = publicContentDoc({ id: 'a', value: 'x', seeded: true, publishedBy: SEED_ACTOR.uid });
  assert.deepEqual(seed, { id: 'a', value: 'x', seeded: true });
  const edited = publicContentDoc({ id: 'a', value: 'y', seeded: true, publishedBy: 'admin-uid', updatedBy: 'e@x.org' });
  assert.deepEqual(edited, { id: 'a', value: 'y' });
  const plain = publicContentDoc({ id: 'a', value: 'z' });
  assert.deepEqual(plain, { id: 'a', value: 'z' });
});

test('a block still holding starter text is starter content; a filled one is not', () => {
  assert.equal(isStarterContent({ blockType: 'text', value: '[Replace] Venue name.' }), true);
  assert.equal(isStarterContent({ blockType: 'richtext', value: '<p>[Replace] What happens.</p>' }), true);
  assert.equal(isStarterContent({ blockType: 'stat', value: '0', label: 'attendees expected', seeded: true }), true);
  assert.equal(isStarterContent({ blockType: 'stat', value: '0', label: 'tickets left' }), false);
  assert.equal(isStarterContent({ blockType: 'text', value: 'The Grand Hall' }), false);
  assert.equal(isStarterContent({ blockType: 'text', value: 'Hall', section: '[Replace]' }), false);
  assert.equal(isStarterContent(null), false);
});

test('publicContentDoc drops a switched-off section and keeps only its id', () => {
  const page = publicContentDoc({ id: 'travel', sections: [{ id: 'a' }, { id: 'map', label: 'Venue map', visible: false }] });
  assert.deepEqual(page.sections, [{ id: 'a' }]);
  assert.deepEqual(page.sectionsOff, ['map']);
  assert.equal('sectionsOff' in publicContentDoc({ id: 'p', sections: [{ id: 'a' }] }), false);
});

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

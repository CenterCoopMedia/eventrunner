'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { REVIEW_MARKER, UNREVIEWED_SENTENCE, withSettings } = require('./settingsContent.cjs');
const { countsAsSeeded } = require('./seedCount.cjs');

const event = { name: 'New name', venue: { name: 'New hall', addressLine1: '1 Main Street', city: 'Example City' }, legal: { reviewRequired: false } };

test('a seeded name and venue read the settings, and an edited one reads as written', () => {
  const title = { section: 'hero', field: 'title', value: 'Old name', seeded: true };
  assert.equal(withSettings(title, event).value, 'New name');
  assert.equal(withSettings({ ...title, seeded: undefined }, event).value, 'Old name');
  assert.equal(withSettings(title, undefined).value, 'Old name');
  const where = { section: 'info', field: 'where', value: 'Old hall', note: 'Old street', seeded: true };
  assert.deepEqual(withSettings(where, event), { ...where, value: 'New hall', note: '1 Main Street, Example City' });
  assert.equal(withSettings(where, { venue: { name: 'New hall' } }).note, undefined);
  assert.equal(withSettings(where, {}).value, 'Old hall');
});

test('an approved legal page no longer says it was not reviewed, also in a clause the client edited', () => {
  const clause = { section: 'privacy_intro', field: 'summary', value: `<p>Ours. ${UNREVIEWED_SENTENCE} ${REVIEW_MARKER}</p>` };
  assert.equal(withSettings(clause, event).value, '<p>Ours.</p>');
  assert.equal(withSettings(clause, { legal: { reviewRequired: true } }).value, clause.value);
  assert.equal(withSettings(clause, {}).value, clause.value);
  const spanish = { ...clause, translations: { es: { value: `<p>Nuestra. ${REVIEW_MARKER}</p>` } } };
  assert.equal(withSettings(spanish, event).translations.es.value, '<p>Nuestra.</p>');
});

test('the placeholder step counts a venue block by what the settings make visitors see', () => {
  const address = { section: 'travel_venue', field: 'venue_address', value: '1 Main Street', seeded: true };
  assert.equal(countsAsSeeded(address, { venue: { name: 'New hall' } }), true);
  assert.equal(countsAsSeeded({ ...address, value: '[Replace] Street address of the venue.' }, event), false);
});

test('the placeholder step leaves a finished legal clause to the legal step', () => {
  const clause = { section: 'terms_accounts', field: 'eligibility', value: `<p>Text. ${REVIEW_MARKER}</p>`, seeded: true };
  assert.equal(countsAsSeeded(clause), false);
  assert.equal(countsAsSeeded({ ...clause, value: '<p>[Replace] State the rules.</p>' }), true);
});

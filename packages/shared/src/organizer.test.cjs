'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { eventEmailConsent, organizedByLine, organizerName, validateOrganizer } = require('./organizer.cjs');
const { siteCoOrganizers } = require('./siteCoOrganizers.cjs');

const errorsOf = (fields) => validateOrganizer({ name: 'Example Press Club', ...fields }).errors;

test('a profile needs only a name and is stored in one shape', () => {
  assert.deepEqual(validateOrganizer({ name: ' Example Press Club ', website: 'https://EXAMPLE.org' }).organizer, {
    name: 'Example Press Club', logo: null, summary: null, description: null,
    website: 'https://example.org/', links: [], contactEmail: null,
  });
  assert.deepEqual(validateOrganizer({}).errors, ['name: enter a name']);
  assert.deepEqual(validateOrganizer({ name: 7 }).errors, ['name: must be text']);
  assert.equal(validateOrganizer(null).ok, false);
});

test('the profile is public, so an unknown field is refused', () => {
  assert.deepEqual(errorsOf({ phone: '555-0100' }), ['phone: unknown field']);
});

test('links, logo and email are checked', () => {
  assert.deepEqual(errorsOf({ website: 'javascript:alert(1)' }), ['website: must start with http:// or https://']);
  assert.deepEqual(errorsOf({ links: [{ label: 'Site', url: '' }] }), ['links[0].url: must start with http:// or https://']);
  assert.deepEqual(errorsOf({ logo: 'profile-photos/u1/a.png' }), ['logo: choose an image from the media library']);
  assert.deepEqual(errorsOf({ contactEmail: 'a@example.org, b@example.org' }), ['contactEmail: enter one email address']);
});

test('the words a person agrees to name the sender and the way out, in both languages', () => {
  assert.equal(eventEmailConsent('Example Press Club'), 'Send me emails from Example Press Club about its events. I can unsubscribe at any time.');
  assert.match(eventEmailConsent('Example Press Club', 'es'), /^Quiero recibir correos de Example Press Club .*dejar de recibirlos/);
});

test('the profile names the organizer, and the site does where there is no profile', () => {
  const event = { name: 'Example Summit', legal: { operatorName: 'Example Summit LLC' } };
  assert.equal(organizerName({ organizer: { name: 'Example Press Club' }, event }), 'Example Press Club');
  assert.equal(organizerName({ organizer: null, event }), 'Example Summit');
});

test('the credit names the organizer first and is blank for an event of one organization', () => {
  const config = { organizer: { name: 'Example Press Club' } };
  const co = (...names) => ({ coOrganizers: names.map((name) => ({ name })) });
  assert.equal(organizedByLine(config, co('Example Library')), 'Organized by Example Press Club and Example Library');
  assert.equal(organizedByLine(config, co('Example Library', 'Example College')), 'Organized by Example Press Club, Example Library and Example College');
  assert.equal(organizedByLine(config, co('Example Library', 'Imagen'), 'es'), 'Organizado por Example Press Club, Example Library e Imagen');
  for (const none of [{}, { coOrganizers: null }, { coOrganizers: [] }]) assert.equal(organizedByLine(config, none), '');
});

test('a site that runs small events does not use a conference list left in its settings', () => {
  const coOrganizers = [{ name: 'Example Library' }];
  assert.deepEqual(siteCoOrganizers({ event: { coOrganizers }, features: {} }), coOrganizers);
  assert.deepEqual(siteCoOrganizers({ event: { coOrganizers }, features: { events: true } }), []);
  for (const event of [null, {}, { coOrganizers: null }]) assert.deepEqual(siteCoOrganizers({ event }), []);
});

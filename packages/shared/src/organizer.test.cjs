'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CONFERENCE_EVENT_ID, validateOrganizer } = require('./organizer.cjs');
const { smallEventSlugError } = require('./smallEvent.cjs');

const errorsOf = (fields) => validateOrganizer({ name: 'Example Press Club', ...fields }).errors;

test('a profile needs only a name and is stored in one shape', () => {
  assert.deepEqual(validateOrganizer({ name: ' Example Press Club ', website: 'https://EXAMPLE.org' }).organizer, {
    name: 'Example Press Club', logo: null, summary: null, description: null,
    website: 'https://example.org/', links: [], contactEmail: null, conferenceFlagship: false,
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

test('the conference can be a flagship, and no small event can take its id', () => {
  assert.equal(validateOrganizer({ name: 'Club', conferenceFlagship: true }).organizer.conferenceFlagship, true);
  assert.deepEqual(errorsOf({ conferenceFlagship: 'yes' }), ['conferenceFlagship: must be a boolean']);
  assert.match(smallEventSlugError(CONFERENCE_EVENT_ID), /^slug: /);
});

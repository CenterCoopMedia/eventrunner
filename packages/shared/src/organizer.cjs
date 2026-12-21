'use strict';

/**
 * The organizer profile, `config/organizer`: who runs the events on this site.
 * The document is public in full, so its field set is closed. It says nothing about how a page lays the profile out.
 */

const { isBareEmailAddress } = require('./email.cjs');
const { readImage, readLinks, readText, readUrl } = require('./smallEvent.cjs');

const ORGANIZER_LIMITS = Object.freeze({
  name: 120,
  summary: 200,
  description: 3000,
  contactEmail: 254,
});

const ORGANIZER_FIELDS = Object.freeze([
  'name', 'logo', 'summary', 'description', 'website', 'links', 'contactEmail', 'conferenceFlagship',
]);

/**
 * This site's own conference on the event list. An underscore is never in a
 * small event's page address, so the two cannot be the same id.
 */
const CONFERENCE_EVENT_ID = '_conference';

/**
 * Check and normalize a whole profile, with the readers small events use.
 *
 * `conferenceFlagship` gives this site's conference the mark that a small
 * event carries as its own `flagship` field. The conference has no such record.
 *
 * @param {object} organizer
 * @returns {{ ok: boolean, errors: string[], organizer?: object }}
 */
function validateOrganizer(organizer) {
  if (!organizer || typeof organizer !== 'object' || Array.isArray(organizer)) {
    return { ok: false, errors: ['organizer: must be an object'] };
  }
  const errors = [];
  for (const key of Object.keys(organizer)) {
    if (!ORGANIZER_FIELDS.includes(key)) errors.push(`${key}: unknown field`);
  }
  const text = (key, lines = false) => readText(organizer[key], { at: key, max: ORGANIZER_LIMITS[key], lines, errors });

  const name = text('name');
  if (!name && !errors.some((error) => error.startsWith('name:'))) errors.push('name: enter a name');
  const out = {
    name,
    logo: readImage(organizer.logo, { at: 'logo', errors }),
    summary: text('summary'),
    description: text('description', true),
    website: (organizer.website ?? '') === '' ? null : readUrl(organizer.website, { at: 'website', errors }),
    links: readLinks(organizer.links, { at: 'links', errors }),
    contactEmail: text('contactEmail'),
    conferenceFlagship: organizer.conferenceFlagship ?? false,
  };
  if (out.contactEmail && !isBareEmailAddress(out.contactEmail)) errors.push('contactEmail: enter one email address');
  if (typeof out.conferenceFlagship !== 'boolean') errors.push('conferenceFlagship: must be a boolean');
  return errors.length > 0 ? { ok: false, errors } : { ok: true, errors, organizer: out };
}

module.exports = { ORGANIZER_LIMITS, CONFERENCE_EVENT_ID, validateOrganizer };

'use strict';

/**
 * The organizer profile, `config/organizer`: who runs the events on this site.
 * The document is public in full, so its field set is closed. It says nothing
 * about how a page lays the profile out.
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
  'name', 'logo', 'summary', 'description', 'website', 'links', 'contactEmail',
]);

/**
 * Check and normalize a whole profile, with the readers small events use.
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
  };
  if (out.contactEmail && !isBareEmailAddress(out.contactEmail)) errors.push('contactEmail: enter one email address');
  return errors.length > 0 ? { ok: false, errors } : { ok: true, errors, organizer: out };
}

/**
 * What `config/event` takes from the profile on an organization site, where
 * it holds only the site's settings (ADR 0012). Emails, page titles and the
 * web manifest read the site's name there.
 */
function organizerSiteSettings({ name, summary, website }) {
  return {
    name,
    seo: { description: summary || `Events from ${name}.`, organizerName: name, organizerUrl: website ?? null },
  };
}

/**
 * The name visitors know the organizer by, on the pages and in the emails of
 * small events. The site's own name can be that of a conference.
 *
 * @param {{ organizer?: { name?: string }|null, event?: { name?: string }|null }} config
 */
function organizerName({ organizer, event }) {
  return organizer?.name || event?.name || '';
}

/**
 * "Organized by A, B and C" for an event with co-organizers, the site's own
 * organizer first. Blank for an event that one organization runs, where the
 * page and the emails already carry its name.
 *
 * @param {{ organizer?: object|null, event?: object|null }} config
 * @param {{ coOrganizers?: Array<{ name: string }>|null }} smallEvent
 */
function organizedByLine(config, smallEvent, language = 'en') {
  return organizedBy(organizerName(config), smallEvent.coOrganizers, language);
}

/**
 * "Organized by A, B and C": `ownName` first, then each co-organizer. Blank
 * when the list is empty, so a site run by one organization keeps its text.
 * A conference passes its operator's name (#2389).
 *
 * @param {string} ownName
 * @param {Array<{ name: string }>|null|undefined} coOrganizers
 */
function organizedBy(ownName, coOrganizers, language = 'en') {
  const others = coOrganizers ?? [];
  if (others.length === 0) return '';
  const names = [ownName, ...others.map(({ name }) => name)].filter(Boolean);
  // en-GB puts no comma before "and", as the rest of the site's text.
  const list = new Intl.ListFormat(language === 'es' ? 'es' : 'en-GB').format(names);
  return language === 'es' ? `Organizado por ${list}` : `Organized by ${list}`;
}

/**
 * The co-organizers a conference's settings list (#2389). A site that runs
 * small events credits them on each event instead (#2388), so a list left in
 * its settings from before it turned small events on is not used.
 *
 * @param {{ event?: object|null, features?: object|null }} config
 * @returns {Array<{ name: string, website?: string|null, logo?: string|null }>}
 */
function siteCoOrganizers(config) {
  if (config?.features?.events === true) return [];
  const list = config?.event?.coOrganizers;
  return Array.isArray(list) ? list : [];
}

/**
 * The words a person agrees to when they ask for event emails (#2212). The
 * form shows this sentence and the server stores it with the confirmation.
 */
function eventEmailConsent(name, language = 'en') {
  return language === 'es'
    ? `Quiero recibir correos de ${name} sobre sus eventos. Puedo dejar de recibirlos en cualquier momento.`
    : `Send me emails from ${name} about its events. I can unsubscribe at any time.`;
}

module.exports = { ORGANIZER_FIELDS, ORGANIZER_LIMITS, eventEmailConsent, organizedBy, organizedByLine, organizerName, organizerSiteSettings, siteCoOrganizers, validateOrganizer };

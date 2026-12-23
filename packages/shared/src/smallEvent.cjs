'use strict';

/**
 * A small event: a webinar, workshop or training with one page.
 * It is a `cmsEvents` document whose id is its page address.
 *
 * THE FIELD SET IS CLOSED. Publishing copies every field of the draft to a
 * document anyone can read, so a key outside SMALL_EVENT_FIELDS is refused.
 * The meeting link and the sign-ups never belong here; they are private
 * records that only functions write.
 *
 * TWO CHECKS. `validateSmallEventFields` runs on every save and accepts an
 * unfinished draft: a title is the only required field, because staff fill
 * the rest in over several steps. `smallEventPublishErrors` runs before a
 * publish and names what a visitor would miss.
 *
 * `linkUrl` is for an event whose page is elsewhere, such as a conference
 * site or an older ticket page: the event list links there instead of to a
 * page here. `flagship` gives an event the large place in the list. Several
 * events may carry it, so a past conference keeps its place when the next
 * one is announced.
 *
 * `signup` shows the sign-up form, and `capacity` is the number of places,
 * or null for no limit. `smallEventSignupState` is the one reading of them.
 *
 * `coOrganizers` names the other organizations that run the event, or is null.
 * It is a public credit only: the site's organizer alone sends the emails,
 * holds the sign-ups and has access to the admin.
 *
 * Start and end are instants (UTC ISO strings), which sort and compare as
 * text. `timezone` is the clock the event is announced on. The editor turns
 * a wall time into an instant with `resolveEventDateTime`, which is where a
 * time that a daylight-saving change skips or repeats is settled.
 */

const { isKnownTimeZone } = require('./eventDateTime.cjs');
const { safeUrlHref } = require('./urlSafety.cjs');
const { isMediaLibraryPath, storageObjectPath } = require('./venueFields.cjs');

const SMALL_EVENTS_COLLECTION = 'cmsEvents';

/** The event list. Each event's page is one segment below it. */
const EVENTS_PATH = '/events';

const EVENT_FORMATS = Object.freeze(['online', 'in_person', 'hybrid']);

const SMALL_EVENT_FIELDS = Object.freeze([
  'title', 'subtitle', 'image', 'alt', 'startsAt', 'endsAt', 'timezone', 'format',
  'venueName', 'venueAddress', 'description', 'people', 'cancelled',
  'linkUrl', 'flagship', 'eventType', 'color', 'signup', 'capacity', 'coOrganizers', 'translations',
]);
// The fields a small event may give in Spanish (#2440), under translations.es.
const SPANISH_FIELDS = Object.freeze(['title', 'subtitle', 'eventType', 'description']);
const PERSON_FIELDS = Object.freeze(['name', 'role', 'organization', 'bio', 'photo', 'links']);
const CO_ORGANIZER_FIELDS = Object.freeze(['name', 'website', 'logo']);
const LINK_FIELDS = Object.freeze(['label', 'url']);

const SMALL_EVENT_LIMITS = Object.freeze({
  slug: 80,
  title: 120,
  subtitle: 200,
  eventType: 40,
  alt: 240,
  venueName: 120,
  venueAddress: 300,
  description: 20_000,
  people: 20,
  coOrganizers: 6,
  name: 120,
  role: 120,
  organization: 120,
  bio: 2000,
  links: 6,
  label: 40,
  url: 2000,
  capacity: 100_000,
});

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COLOR_RE = /^#[0-9a-f]{6}$/;
const CONTROL_CHARACTER = /\p{Cc}/u;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The refusal for a page address that cannot be one, or null. The address is
 * the document id, so it is fixed once the event is saved: links that people
 * have shared keep working.
 */
function smallEventSlugError(slug) {
  return typeof slug === 'string' && slug.length <= SMALL_EVENT_LIMITS.slug && SLUG_RE.test(slug)
    ? null
    : `slug: use lowercase letters, digits, and single hyphens, up to ${SMALL_EVENT_LIMITS.slug} characters`;
}

/** Lines of text as one line: a venue address is often pasted on two. */
function joinLines(value) {
  return typeof value === 'string'
    ? value.split(/[\r\n]+/).map((part, index, parts) => (index < parts.length - 1 ? part.trim().replace(/,$/, '') : part.trim())).filter(Boolean).join(', ')
    : value;
}

/** Optional text, trimmed, blank as null. `lines` allows line breaks. */
function readText(value, { at, max, lines = false, errors }) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    errors.push(`${at}: must be text`);
    return null;
  }
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (text.length > max) errors.push(`${at}: use ${max} characters or fewer`);
  else if (CONTROL_CHARACTER.test(lines ? text.replaceAll('\n', '') : text)) {
    errors.push(lines ? `${at}: use plain text` : `${at}: use plain text on one line`);
  }
  return text || null;
}

function readImage(value, { at, errors }) {
  if (value === undefined || value === null || value === '') return null;
  const path = storageObjectPath(value);
  if (path && isMediaLibraryPath(path) && !CONTROL_CHARACTER.test(path) && !path.includes('\\')) return path;
  errors.push(`${at}: choose an image from the media library`);
  return null;
}

function readInstant(value, { at, errors }) {
  if (value === undefined || value === null || value === '') return null;
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  // Only the canonical form is stored, so two instants compare as text.
  if (Number.isFinite(time) && new Date(time).toISOString() === value) return value;
  errors.push(`${at}: enter a date and time`);
  return null;
}

function unknownKeys(value, known, at, errors) {
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) errors.push(`${at}${key}: unknown field`);
  }
}

/** A web address, or null after an error. */
function readUrl(value, { at, errors }) {
  const href = safeUrlHref(typeof value === 'string' ? value.trim() : '');
  if (href && href.length <= SMALL_EVENT_LIMITS.url) return href;
  errors.push(`${at}: must start with http:// or https://`);
  return null;
}

function readLinks(value, { at, errors }) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > SMALL_EVENT_LIMITS.links) {
    errors.push(`${at}: list up to ${SMALL_EVENT_LIMITS.links} links`);
    return [];
  }
  return value.map((link, index) => {
    const here = `${at}[${index}]`;
    if (!isPlainObject(link)) {
      errors.push(`${here}: must be a link`);
      return null;
    }
    unknownKeys(link, LINK_FIELDS, `${here}.`, errors);
    const label = readText(link.label, { at: `${here}.label`, max: SMALL_EVENT_LIMITS.label, errors });
    if (!label) errors.push(`${here}.label: enter a label`);
    return { label, url: readUrl(link.url, { at: `${here}.url`, errors }) };
  });
}

/** The people who lead the event, stored on it. */
function readPeople(value, errors) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > SMALL_EVENT_LIMITS.people) {
    errors.push(`people: list up to ${SMALL_EVENT_LIMITS.people} people`);
    return [];
  }
  return value.map((person, index) => {
    const at = `people[${index}]`;
    if (!isPlainObject(person)) {
      errors.push(`${at}: must be a person`);
      return null;
    }
    unknownKeys(person, PERSON_FIELDS, `${at}.`, errors);
    const line = (key) => readText(person[key], { at: `${at}.${key}`, max: SMALL_EVENT_LIMITS[key], errors });
    const name = line('name');
    if (!name) errors.push(`${at}.name: enter a name`);
    return {
      name,
      role: line('role'),
      organization: line('organization'),
      bio: readText(person.bio, { at: `${at}.bio`, max: SMALL_EVENT_LIMITS.bio, lines: true, errors }),
      photo: readImage(person.photo, { at: `${at}.photo`, errors }),
      links: readLinks(person.links, { at: `${at}.links`, errors }),
    };
  });
}

/** The other organizations that run the event, or null for none. */
function readCoOrganizers(value, errors) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length > SMALL_EVENT_LIMITS.coOrganizers) {
    errors.push(`coOrganizers: list up to ${SMALL_EVENT_LIMITS.coOrganizers} organizations`);
    return null;
  }
  const list = value.map((entry, index) => {
    const at = `coOrganizers[${index}]`;
    if (!isPlainObject(entry)) {
      errors.push(`${at}: must be an organization`);
      return null;
    }
    unknownKeys(entry, CO_ORGANIZER_FIELDS, `${at}.`, errors);
    const name = readText(entry.name, { at: `${at}.name`, max: SMALL_EVENT_LIMITS.name, errors });
    if (!name) errors.push(`${at}.name: enter a name`);
    return {
      name,
      website: (entry.website ?? '') === '' ? null : readUrl(entry.website, { at: `${at}.website`, errors }),
      logo: readImage(entry.logo, { at: `${at}.logo`, errors }),
    };
  });
  return list.length > 0 ? list : null;
}

/**
 * Check and normalize one event's fields. The caller has already sanitized
 * `description`, which is rich text; this module only measures it.
 *
 * @param {object} fields the merged fields as they will be stored
 * @returns {{ ok: true, fields: object } | { ok: false, errors: string[] }}
 */
/** translations.es: Spanish for the text fields, each optional, read like its English field. */
function readTranslations(value, errors) {
  if (value === undefined || value === null) return { es: {} };
  if (!isPlainObject(value)) { errors.push('translations: must be an object'); return { es: {} }; }
  unknownKeys(value, ['es'], 'translations.', errors);
  const spanish = value.es ?? {};
  if (!isPlainObject(spanish)) { errors.push('translations.es: must be an object'); return { es: {} }; }
  unknownKeys(spanish, SPANISH_FIELDS, 'translations.es.', errors);
  const out = {};
  for (const field of SPANISH_FIELDS) {
    const at = `translations.es.${field}`;
    if (field === 'description') {
      const text = spanish.description ?? null;
      if (text !== null && typeof text !== 'string') errors.push(`${at}: must be text`);
      else if (text && text.length > SMALL_EVENT_LIMITS.description) errors.push(`${at}: use ${SMALL_EVENT_LIMITS.description} characters or fewer`);
      else if (text) out.description = text;
      continue;
    }
    const text = readText(spanish[field], { at, max: SMALL_EVENT_LIMITS[field], errors });
    if (text) out[field] = text;
  }
  return { es: out };
}

function validateSmallEventFields(fields) {
  const errors = [];
  const source = isPlainObject(fields) ? fields : {};
  unknownKeys(source, SMALL_EVENT_FIELDS, '', errors);
  const line = (key) => readText(source[key], { at: key, max: SMALL_EVENT_LIMITS[key], errors });

  const title = line('title');
  if (!title && !errors.some((error) => error.startsWith('title:'))) errors.push('title: enter a title');

  const image = readImage(source.image, { at: 'image', errors });
  const startsAt = readInstant(source.startsAt, { at: 'startsAt', errors });
  const endsAt = readInstant(source.endsAt, { at: 'endsAt', errors });
  if (startsAt && endsAt && endsAt <= startsAt) errors.push('endsAt: must be after the start');

  const timezone = source.timezone ?? null;
  if (timezone !== null && !isKnownTimeZone(timezone)) errors.push('timezone: choose a time zone');
  const format = source.format ?? null;
  if (format !== null && !EVENT_FORMATS.includes(format)) errors.push(`format: must be one of: ${EVENT_FORMATS.join(', ')}`);

  const description = source.description ?? null;
  if (description !== null && typeof description !== 'string') errors.push('description: must be text');
  else if (description && description.length > SMALL_EVENT_LIMITS.description) {
    errors.push(`description: use ${SMALL_EVENT_LIMITS.description} characters or fewer`);
  }
  const color = typeof source.color === 'string' ? source.color.trim().toLowerCase() || null : source.color ?? null;
  if (color !== null && !COLOR_RE.test(color)) errors.push('color: enter a color as # and six digits');
  const flag = (key) => {
    const value = source[key] ?? false;
    if (typeof value !== 'boolean') errors.push(`${key}: must be a boolean`);
    return value;
  };

  const capacity = source.capacity ?? null;
  if (capacity !== null && !(Number.isSafeInteger(capacity) && capacity >= 1 && capacity <= SMALL_EVENT_LIMITS.capacity)) {
    errors.push('capacity: enter a whole number of 1 or more, or leave it empty for no limit');
  }

  const out = {
    title,
    subtitle: line('subtitle'),
    image,
    alt: image ? line('alt') : null,
    startsAt,
    endsAt,
    timezone,
    format,
    venueName: line('venueName'),
    venueAddress: readText(joinLines(source.venueAddress), { at: 'venueAddress', max: SMALL_EVENT_LIMITS.venueAddress, errors }),
    description: description || null,
    people: readPeople(source.people, errors),
    cancelled: flag('cancelled'),
    linkUrl: (source.linkUrl ?? '') === '' ? null : readUrl(source.linkUrl, { at: 'linkUrl', errors }),
    flagship: flag('flagship'),
    eventType: line('eventType'),
    color,
    signup: flag('signup'),
    capacity,
    coOrganizers: readCoOrganizers(source.coOrganizers, errors),
    translations: readTranslations(source.translations, errors),
  };
  return errors.length > 0 ? { ok: false, errors } : { ok: true, fields: out };
}

/**
 * What an event still needs before a visitor can use its page.
 *
 * @param {object} event stored draft fields
 * @returns {string[]}
 */
function smallEventPublishErrors(event) {
  const errors = [];
  if (!event?.startsAt) errors.push('startsAt: enter when the event starts');
  if (!event?.endsAt) errors.push('endsAt: enter when the event ends');
  if (!event?.timezone) errors.push('timezone: choose a time zone');
  if (!event?.format) errors.push('format: choose online, in person or both');
  if (['in_person', 'hybrid'].includes(event?.format) && !event.venueName) {
    errors.push('venueName: enter where the event takes place');
  }
  if (event?.signup && event.linkUrl) errors.push('signup: turn off sign-up, because this event links to a page elsewhere');
  if (event?.image && !event.alt) errors.push('alt: describe the image');
  return errors;
}

/**
 * Whether people who sign up join online here, so staff must store a meeting
 * link: it goes out by email. A cancelled event takes no sign-ups.
 */
function takesOnlineSignups(event) {
  return event?.signup === true && ['online', 'hybrid'].includes(event.format) && !event.linkUrl && event.cancelled !== true;
}

/** Whether a page address is the event list or below it. */
function isEventsPath(path) {
  return path === EVENTS_PATH || String(path ?? '').startsWith(`${EVENTS_PATH}/`);
}

/**
 * Whether a live event has its own page here. A cancelled event keeps its
 * page, which says so; only the list and the sitemap leave it out.
 */
function hasEventPage(event) {
  return event?.visible === true && !event.linkUrl;
}

/**
 * Whether a visitor can sign up now. People can sign up until the event ends,
 * so a late guest still gets the meeting link.
 *
 * @param {object|null} event the published record
 * @param {number} registered people signed up now
 * @param {number} nowMs
 * @returns {'open'|'full'|'closed'|null} null when the event takes no sign-ups
 */
function smallEventSignupState(event, registered, nowMs) {
  if (event?.visible !== true || event.signup !== true || event.linkUrl) return null;
  if (event.cancelled || nowMs >= Date.parse(event.endsAt)) return 'closed';
  return event.capacity !== null && registered >= event.capacity ? 'full' : 'open';
}

module.exports = {
  SMALL_EVENTS_COLLECTION,
  EVENTS_PATH,
  SMALL_EVENT_FIELDS,
  SMALL_EVENT_LIMITS,
  EVENT_FORMATS,
  smallEventSlugError,
  validateSmallEventFields,
  smallEventPublishErrors,
  isEventsPath,
  hasEventPage,
  // The field readers that the organizer profile shares (organizer.cjs).
  joinLines,
  takesOnlineSignups,
  readText,
  readImage,
  readUrl,
  readLinks,
  readCoOrganizers,
  smallEventSignupState,
};

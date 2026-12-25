// cmsEvents helpers for the event list and editor (#685): the rows, the form
// and its checks. The rules are the server's own (shared/smallEvent), so a
// field names its problem before the save does.
import { joinLines, smallEventPublishErrors, smallEventSlugError, takesOnlineSignups, validateSmallEventFields } from 'shared/smallEvent';
import { generateSlug } from 'shared/slug';
import { coOrganizerRows, coOrganizersPayload } from './coOrganizerRows.js';
import { recordStateOf } from './recordState.js';

const FIELDS = [
  'title', 'subtitle', 'image', 'alt', 'startsAt', 'endsAt', 'timezone', 'format', 'venueName', 'venueAddress',
  'description', 'people', 'cancelled', 'linkUrl', 'eventType', 'color',
  'signup', 'capacity', 'coOrganizers',
];
const HOUR = 3_600_000;

export const isOver = (event, now = Date.now()) => Date.parse(event?.endsAt ?? '') <= now;

/**
 * Whether people sign up for an event they join online: as it is on the site,
 * where a saved draft does not stop sign-ups, or as `edited` would publish it.
 * Nobody signs up for an event that is hidden from the site.
 */
export const needsMeetingLink = (live, edited) => [live, edited]
  .some((event) => event?.visible !== false && takesOnlineSignups(event) && !isOver(event));

/**
 * One row per event: the events ahead soonest first, then those with no date,
 * then the past ones, latest first.
 */
export function mergeSmallEventRevisions(liveDocs, draftDocs, now = Date.now()) {
  const liveById = new Map((liveDocs ?? []).map((doc) => [doc.id, doc]));
  const draftById = new Map((draftDocs ?? []).map((doc) => [doc.id, doc]));
  const group = ({ current }) => (isOver(current, now) ? 2 : current.startsAt ? 0 : 1);
  const time = ({ current }) => Date.parse(current.startsAt ?? '') || 0;
  return [...new Set([...liveById.keys(), ...draftById.keys()])]
    .map((id) => {
      const live = liveById.get(id) ?? null;
      const draft = draftById.get(id) ?? null;
      return { id, live, draft, current: draft ?? live, state: recordStateOf({ live, draft }) };
    })
    .sort((a, b) => group(a) - group(b) || (group(a) === 2 ? time(b) - time(a) : time(a) - time(b)) || a.id.localeCompare(b.id));
}

/** The form of a stored event, or of a new one in the site's time zone. */
export function smallEventForm(event, timezone = '') {
  const text = Object.fromEntries(FIELDS.map((key) => [key, event?.[key] ?? '']));
  return {
    ...text,
    startsAt: event?.startsAt ?? null,
    endsAt: event?.endsAt ?? null,
    timezone: event?.timezone ?? timezone,
    format: event?.format ?? 'online',
    people: (event?.people ?? []).map((person) => ({
      name: person.name ?? '', role: person.role ?? '', organization: person.organization ?? '', bio: person.bio ?? '',
      photo: person.photo ?? '', links: (person.links ?? []).map(({ label, url }) => ({ label: label ?? '', url: url ?? '' })),
    })),
    coOrganizers: coOrganizerRows(event?.coOrganizers),
    cancelled: event?.cancelled === true,
    signup: event?.signup === true,
    capacity: String(event?.capacity ?? ''),
    visible: event?.visible !== false,
    translations: { es: { ...(event?.translations?.es ?? {}) } },
  };
}

/** The Spanish text a save sends: only the fields that have words (#2440). */
function spanishFields(translations) {
  const spanish = translations?.es ?? {};
  return { es: Object.fromEntries(Object.entries(spanish).filter(([, value]) => typeof value === 'string' && value.trim() !== '')) };
}

/**
 * The form of a new event made from a stored one, for the workshop that runs
 * every month. It has no date, so nobody publishes the old one by mistake.
 */
export function copiedEventForm(event) {
  return { ...smallEventForm(event), startsAt: null, endsAt: null, cancelled: false, visible: true };
}

/** The address for a title: `clinic`, or `clinic-2` when that one is `taken`. */
export function slugFor(title, taken = new Set()) {
  const base = generateSlug(title).slice(0, 80).replace(/-$/, '');
  if (!taken.has(base)) return base;
  const short = base.slice(0, 76).replace(/-$/, '');
  let number = 2;
  while (taken.has(`${short}-${number}`)) number += 1;
  return `${short}-${number}`;
}

/** The fields a save sends, as the server stores them. A blank one is null. */
export function smallEventFields(form) {
  const blank = (value) => (value === '' ? null : value);
  const blanks = (entry) => Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, blank(value)]));
  return {
    ...Object.fromEntries(FIELDS.map((key) => [key, blank(form[key])])),
    venueAddress: blank(joinLines(form.venueAddress)),
    alt: form.image ? blank(form.alt) : null,
    // Text that is no whole number goes as it is, and the check names it.
    capacity: /^\d+$/.test(form.capacity.trim()) ? Number(form.capacity) : blank(form.capacity.trim()),
    people: form.people.map((person) => ({
      ...blanks(person),
      links: person.links,
    })),
    coOrganizers: coOrganizersPayload(form.coOrganizers),
    translations: spanishFields(form.translations),
  };
}

/** The form's fields that differ. A picture and its description go together. */
export function changedSmallEventFields(next, previous) {
  const changed = new Set(Object.keys(next).filter((key) => JSON.stringify(next[key]) !== JSON.stringify(previous[key])));
  if (changed.has('image') || changed.has('alt')) ['image', 'alt'].forEach((key) => changed.add(key));
  return changed;
}

/**
 * Move the end with the start, or put it an hour later when it has none. A date
 * input gives no value, or the year 202, while a year is typed. So a start that
 * goes blank leaves the event's `length` on the form for the one that follows.
 */
export function withStart(form, startsAt) {
  const start = Date.parse(startsAt ?? '');
  const length = form.startsAt ? Date.parse(form.endsAt ?? '') - Date.parse(form.startsAt) : form.length;
  if (!Number.isFinite(start)) return { ...form, startsAt, length };
  const next = { ...form, startsAt, length: undefined };
  if (form.endsAt && !(length > 0)) return next;
  return { ...next, endsAt: new Date(start + (length > 0 ? length : HOUR)).toISOString() };
}

/** An end chosen while the start is blank stays where it is when the start comes back. */
export const withEnd = (form, endsAt) => ({ ...form, endsAt, length: undefined });

/** Server words, `title: enter a title`, as a map of field to sentence. */
export function errorMap(errors) {
  const map = new Map();
  for (const error of errors) {
    const at = error.indexOf(': ');
    const field = error.slice(0, at);
    const words = error.slice(at + 2);
    if (!map.has(field)) map.set(field, `${words[0].toUpperCase()}${words.slice(1)}.`);
  }
  return map;
}

/**
 * What stops this save, by field. `slug` is checked for a new event only,
 * and publishing asks for more than a draft does.
 */
export function smallEventFormErrors(form, { slug = null, taken = () => false, publish = false } = {}) {
  const fields = smallEventFields(form);
  const verdict = validateSmallEventFields(fields);
  const errors = [...(verdict.ok ? [] : verdict.errors), ...(publish ? smallEventPublishErrors(fields) : [])];
  if (slug !== null) {
    const refusal = slug ? smallEventSlugError(slug) : 'slug: enter a page address';
    if (refusal) errors.push(refusal);
    else if (taken(slug)) errors.push('slug: another event already uses this address');
  }
  return errorMap(errors);
}

// Pages that let anyone in. A Zoom registration page is meant to be public, so it is not one.
const JOIN_PAGES = [
  ['zoom.us', /^\/(?:j|my|s|w)\/./i],
  ['meet.google.com', /^\/./],
  ['teams.microsoft.com', /^\/(?:l\/meetup-join|meet)\/./],
  ['teams.live.com', /^\/meet\/./],
];
const parsed = (html) => new DOMParser().parseFromString(html || '', 'text/html').body;

const withScheme = (text) => (/^https?:\/\//i.test(text) ? text : `https://${text}`);

/** The address in one word when it joins a meeting, as it is written, or null. */
function joinLink(word) {
  const start = word.search(/https?:\/\//i);
  const text = word.slice(Math.max(start, 0)).replace(/[.,;:!?\]]+$/, '');
  try {
    const { hostname, pathname } = new URL(withScheme(text));
    return JOIN_PAGES.some(([host, path]) => (hostname === host || hostname.endsWith(`.${host}`)) && path.test(pathname)) ? text : null;
  } catch {
    return null;
  }
}
const joinLinksIn = (text) => (text.match(/[^\s<>"'()]+/g) ?? []).map(joinLink).filter(Boolean);
const isLink = (link) => (text) => withScheme(text) === link;

/** Each run of text by itself, so the end of one paragraph never joins the start of the next. */
function textNodesOf(body) {
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  return nodes;
}

/** The first Zoom, Google Meet or Teams meeting link in a public text, or null. */
export function meetingLinkIn(html) {
  if (!html) return null;
  const body = parsed(html);
  const [link] = [...[...body.querySelectorAll('a[href]')].flatMap((anchor) => joinLinksIn(anchor.getAttribute('href'))), ...textNodesOf(body).flatMap((node) => joinLinksIn(node.data))];
  return link ? withScheme(link) : null;
}

/** The text without that one meeting link. The words of a link stay; an address shown as text goes. */
export function withoutMeetingLink(html, link) {
  const body = parsed(html);
  for (const anchor of body.querySelectorAll('a[href]')) {
    if (joinLinksIn(anchor.getAttribute('href')).some(isLink(link))) anchor.replaceWith(...anchor.childNodes);
  }
  body.normalize();
  for (const node of textNodesOf(body)) {
    for (const text of joinLinksIn(node.data).filter(isLink(link))) node.data = node.data.replace(text, '');
  }
  for (const block of body.querySelectorAll('p, li')) if (!block.textContent.trim() && !block.querySelector('img, br')) block.remove();
  return body.innerHTML;
}

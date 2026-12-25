'use strict';

/**
 * The light event view, `/low-bandwidth` (issues #336, #578).
 *
 * One HTML document with the schedule, the venue, the speakers and the pages
 * an editor picked, for a reader whose connection cannot load the app. It
 * asks for no script, image, font or stylesheet file.
 *
 * PUBLISHED CONTENT ONLY. The Admin SDK bypasses firestore.rules, so every
 * query here asks for what the rules let a signed-out reader have
 * (`visible == true`, or the `speakers_public` projection) and names the
 * fields it wants. Nothing is read first and filtered later, and no caller
 * identity or query parameter widens the result.
 *
 * LIVE OR NOTHING. Every request reads Firestore and the answer is
 * `no-store`. A read that fails gives the unavailable page: old room and
 * safety text must never pass for current text. For the same reason this
 * does not use the cached loader in core/config.cjs, which also reads the
 * providers and bootstrap documents.
 */

const { gzip } = require('node:zlib');
const { promisify } = require('node:util');
const sanitizeHtml = require('sanitize-html');
const { hasHiddenHeading, isPublicPage, isSectionShown, needsLegalReview, pageHeading } = require('shared/page');
const { LIGHT_VIEW_PATH, SYSTEM_PAGE_ROUTES, firstPathSegment, isReservedPathSegment, systemPageIdForPath } = require('shared/routing');
const { internalRoutePath, withContentLanguage } = require('shared/languageUrls');
const {
  contentLanguages, resolveContentVariant, selectContentLanguage,
} = require('shared/contentLanguages');
const { resolveDisplayVariant } = require('shared/builtInSpanish');
const { dayLabel } = require('shared/dayLabel');
const { isStarterContent, isStarterText, publicContentDoc } = require('shared/seed');
const { RICH_TEXT_ALLOWED_TAGS, RICH_TEXT_DROP_WITH_CONTENT_TAGS } = require('shared/richText');
const { partsIn, isCalendarDate, isKnownTimeZone, resolveEventDateTime } = require('shared/eventDateTime');
const { sessionClockMinutes } = require('shared/time');
const { sessionCancelled } = require('shared/sessionCancelled');
const { nowAndNext } = require('shared/nowNext');
const { getEventPhase } = require('shared/config/lifecycle');
const { withSettings } = require('shared/settingsContent');
const { resolveMovement, resolveVenuePlaces, sessionRoom, venuePlace } = require('shared/venue');
const { venueAddress } = require('shared/venueFields');
const { safeUrlHref } = require('shared/urlSafety');
const { joinEventPath } = require('shared/config/publicPath');
const { methodNotAllowed } = require('../core/errors.cjs');
const { requestedContentLanguage } = require('../core/http.cjs');
const { readComingSoon } = require('../cms/launch.cjs');
const { internals: { groupSessionsByDay, formatSessionTime } } = require('../schedule/pdf.cjs');
const { internals: { escapeHtml } } = require('./og.cjs');

const gzipAsync = promisify(gzip);

/** The compressed size the page may not pass (issue #577). */
const MAX_COMPRESSED_BYTES = 50 * 1024;
const MAX_SESSIONS = 1000;
const MAX_SPEAKERS = 2000;
const MAX_PAGES = 200;
const MAX_BLOCKS = 500;
/** Firestore takes at most this many values in one `in` filter. */
const IN_FILTER_LIMIT = 30;

const EVENT_FIELDS = ['name', 'timezone', 'days', 'announcedAt', 'archivedAt', 'tracks', 'venue', 'contentLanguages', 'legal.reviewRequired', 'lightViewPageIds'];
const FEATURE_FIELDS = ['lightView', ...Object.values(SYSTEM_PAGE_ROUTES).map(({ feature }) => feature).filter(Boolean),
  'publicAttendeeProfiles'];
// `description` is not drawn. resolveContentVariant needs it to tell a complete
// translation from a partial one.
const SESSION_FIELDS = [
  'title', 'description', 'dayId', 'startTime', 'endTime', 'order', 'location', 'placeId', 'track', 'parentId', 'speakerIds',
  'translations', 'publishedAt', 'cancelled',
];
const SPEAKER_FIELDS = ['displayName', 'jobTitle', 'organization'];
const PAGE_FIELDS = ['label', 'title', 'path', 'url', 'systemPage', 'visible', 'sections', 'translations', 'publishedAt', 'showNow'];
// publicContentDoc reads the writer fields to tell the seed's text from an
// organizer's, then removes them.
const BLOCK_FIELDS = [
  'publishedBy', 'publishedByUid', 'updatedBy',
  'blockType', 'section', 'field', 'order', 'seeded', 'translations', 'publishedAt',
  'value', 'label', 'note', 'text', 'heading', 'alt', 'caption', 'address', 'useEventVenue', 'url', 'buttonLabel',
  'buttonUrl', 'takeaway', 'description', 'source', 'attribution', 'question', 'answer', 'group', 'name', 'price',
  'benefits',
];

/** Reserved routes with no page document that a signed-out reader can open. */
const ANONYMOUS_ROUTES = new Set(['/tickets', '/pitch']);

const text = (value) => (typeof value === 'string' ? value.trim() : '');

// ------------------------------------------------------------------- reads

/** Every document of a bounded query, or an error when there are more. */
async function readAll(query, limit, name) {
  const snap = await query.limit(limit + 1).get();
  if (snap.docs.length > limit) throw new Error(`The light view reads at most ${limit} ${name}.`);
  return snap.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
}

/**
 * The two configuration documents and the launch state. Null when the view
 * is off or the site still shows its coming-soon page.
 */
async function readSettings(db) {
  const config = db.collection('config');
  const [[eventSnap], [featuresSnap], comingSoon] = await Promise.all([
    db.getAll(config.doc('event'), { fieldMask: EVENT_FIELDS }),
    db.getAll(config.doc('features'), { fieldMask: FEATURE_FIELDS }),
    readComingSoon(db),
  ]);
  const features = featuresSnap.exists ? featuresSnap.data() : {};
  if (features.lightView !== true || comingSoon) return null;
  if (!eventSnap.exists) throw new Error('config/event does not exist.');
  return { event: eventSnap.data(), features };
}

/** A stored session clock as HH:MM. Older sessions hold "9:00 AM" or a full ISO datetime. */
function clock24(value) {
  const minutes = sessionClockMinutes(value);
  if (minutes === null) return null;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

async function readContent({ db, event, features }) {
  const pages = await readAll(
    db.collection('cmsPages').where('visible', '==', true).select(...PAGE_FIELDS), MAX_PAGES, 'pages',
  );
  const byId = new Map(pages.map((page) => [page.id, page]));
  const shows = (id) => isPublicPage(byId.get(id), features);

  const picked = (Array.isArray(event.lightViewPageIds) ? event.lightViewPageIds : [])
    .map((id) => byId.get(id))
    .filter((page) => isPublicPage(page, features))
    .map((page) => ({ ...page, sections: (Array.isArray(page.sections) ? page.sections : []).filter(isSectionShown) }));
  const sectionIds = [...new Set(picked.flatMap((page) => page.sections.map((section) => section?.id)).filter(text))];

  const blockReads = [];
  for (let at = 0; at < sectionIds.length; at += IN_FILTER_LIMIT) {
    blockReads.push(readAll(
      db.collection('cmsContent').where('visible', '==', true)
        .where('section', 'in', sectionIds.slice(at, at + IN_FILTER_LIMIT)).select(...BLOCK_FIELDS),
      MAX_BLOCKS, 'content blocks',
    ));
  }
  const showSchedule = shows('schedule');
  const showSpeakers = shows('speakers');
  const [sessions, speakers, ...blockGroups] = await Promise.all([
    showSchedule
      ? readAll(db.collection('cmsSchedule').where('visible', '==', true).select(...SESSION_FIELDS), MAX_SESSIONS, 'sessions')
      : [],
    showSchedule || showSpeakers
      ? readAll(db.collection('speakers_public').select(...SPEAKER_FIELDS), MAX_SPEAKERS, 'speakers')
      : [],
    ...blockReads,
  ]);
  return {
    pages, picked, speakers,
    sessions: sessions.map((session) => ({
      ...session, startTime: clock24(session.startTime), endTime: clock24(session.endTime),
    })),
    showSchedule, showSpeakers,
    blocks: blockGroups.flat().map((doc) => withSettings(publicContentDoc(doc), event)).filter((block) => !isStarterContent(block)),
  };
}

// ------------------------------------------------------------------- links

/**
 * Turns a stored link into an address a signed-out reader can open, or ''.
 * A link to a hidden page, a switched-off feature or a signed-in area comes
 * back empty, and its words are then drawn as plain text.
 */
function linkResolver({ pages, features, urlOf }) {
  const open = new Set(pages
    .filter((page) => page.systemPage !== true && isPublicPage(page, features) && internalRoutePath(page.path))
    .map((page) => page.path));
  const byId = new Map(pages.map((page) => [page.id, page]));
  function opens(path) {
    if (path === '/' || path === LIGHT_VIEW_PATH || ANONYMOUS_ROUTES.has(path)) return true;
    if (path === '/schedule/mine') return false;
    const systemId = systemPageIdForPath(path);
    if (systemId === 'attendees' && features.publicAttendeeProfiles !== true) return false;
    if (systemId) return isPublicPage(byId.get(systemId), features);
    return !isReservedPathSegment(firstPathSegment(path)) && open.has(path);
  }
  return (value) => {
    const href = text(value);
    const path = internalRoutePath(href);
    if (path) return opens(path) ? urlOf(href) : '';
    if (/^(?:mailto|tel):/i.test(href)) return href;
    return safeUrlHref(href);
  };
}

// ------------------------------------------------------------------ markup

/** Escaped text that keeps its line breaks. */
const lines = (value) => escapeHtml(value).replace(/\r?\n/g, '<br>');

const paragraph = (value) => (text(value) ? `<p>${lines(text(value))}</p>` : '');

function anchor(href, label) {
  return href ? `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>` : escapeHtml(label);
}

/** The attribute for words that are not in the page's language, so a screen reader says them right. */
const langAttr = (language, pageLanguage) => (language === pageLanguage ? '' : ` lang="${language}"`);

/** Escaped words, marked when they are in another language than the text around them. */
const words = (value, lang) => (lang ? `<span${lang}>${lines(value)}</span>` : lines(value));

/** Sanitized rich text with its headings set below the page's own. */
function richText(value, resolveLink) {
  if (!text(value)) return '';
  return sanitizeHtml(value, {
    allowedTags: [...RICH_TEXT_ALLOWED_TAGS, 'h5', 'h6'],
    allowedAttributes: { a: ['href'] },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    nonTextTags: RICH_TEXT_DROP_WITH_CONTENT_TAGS,
    transformTags: {
      a: (_tag, { href }) => {
        const target = resolveLink(href);
        return { tagName: 'a', attribs: target ? { href: target } : {} };
      },
      h2: 'h4',
      h3: 'h5',
      h4: 'h6',
    },
  });
}

/** One block as text, or '' for a block that is only a picture or a feed. */
function blockHtml(block, { resolveLink, venue }) {
  switch (block.blockType) {
    case 'text': return paragraph(block.value);
    case 'richtext': return richText(block.value, resolveLink);
    case 'map': return paragraph([text(block.label), text(block.address) || (block.useEventVenue === true ? venueAddress(venue) : '')]
      .filter(Boolean).join(': '));
    case 'cta':
    case 'link_group': return text(block.label) ? `<p>${anchor(resolveLink(block.url), text(block.label))}</p>` : '';
    case 'banner': return `${text(block.heading) ? `<h4>${escapeHtml(text(block.heading))}</h4>` : ''}${paragraph(block.text)}${
      text(block.buttonLabel) ? `<p>${anchor(resolveLink(block.buttonUrl), text(block.buttonLabel))}</p>` : ''}`;
    case 'stat': return paragraph([[text(block.value), text(block.label)].filter(Boolean).join(' '), text(block.takeaway),
      text(block.description), text(block.source)].filter(Boolean).join('\n'));
    case 'fact': return text(block.label) && text(block.value)
      ? `<p><b${block.labelLanguage ? ` lang="${block.labelLanguage}"` : ''}>${escapeHtml(text(block.label))}:</b> ${escapeHtml(text(block.value))}${
        text(block.note) ? `<br>${escapeHtml(text(block.note))}` : ''}</p>` : '';
    case 'quote': return text(block.text)
      ? `<blockquote>${paragraph(block.text)}${paragraph(block.attribution)}</blockquote>` : '';
    case 'faq_item': return `<h4>${escapeHtml(text(block.question))}</h4>${richText(block.answer, resolveLink)}`;
    case 'sponsor_package': return `<h4>${escapeHtml(text(block.name))}</h4>${paragraph(block.price)}${
      richText(block.benefits, resolveLink)}`;
    default: return '';
  }
}

/** `variants` are resolveContentVariant results: each block with the language it is in. */
function blocksHtml(variants, { language: pageLanguage, ...context }) {
  let html = '';
  let list = '';
  const flush = () => { if (list) html += `<ul>${list}</ul>`; list = ''; };
  for (const { value: block, language } of variants) {
    const lang = langAttr(language, pageLanguage);
    if (block.blockType === 'list_item') {
      if (text(block.text)) list += `<li${lang}>${escapeHtml(text(block.text))}</li>`;
      continue;
    }
    flush();
    if (block.blockType === 'image') {
      // A picture often is the parking map or the floor plan, so its words stay.
      html += `<p>${context.t('Picture:', 'Imagen:')} ${words([text(block.alt), text(block.caption)].filter(Boolean).join(' '), lang)}</p>`;
      continue;
    }
    const inner = blockHtml(block, context);
    html += lang && inner ? `<div${lang}>${inner}</div>` : inner;
  }
  flush();
  return html;
}

/** The zone's short name, such as EDT. It is the same in both languages, as on the full site. */
const zoneName = (timeZone, instant) => partsIn(timeZone, instant, { timeZoneName: 'short' }).timeZoneName;

/**
 * A session's hours with the zone they are in. A time the event's zone does
 * not have (an unknown zone, a skipped hour when clocks change) is "to be
 * announced", as it is on the full schedule.
 */
function sessionHours(day, session, timeZone, t) {
  const instantOf = (date, time) => {
    const at = resolveEventDateTime(date, time, timeZone);
    return at.instant ?? at.candidates?.[0].instant ?? null;
  };
  const start = instantOf(day.date, session.startTime);
  if (!start) return t('Time to be announced', 'Hora por anunciar');
  const zoneOf = (instant) => zoneName(timeZone, instant);
  // Spanish uses the 24-hour clock, as the full schedule does.
  const clock = (...times) => t(formatSessionTime({ startTime: times[0], endTime: times[1] }),
    times.map((time) => time.replace(/^0/, '')).join('–'));
  let end = instantOf(day.date, session.endTime);
  if (end && end <= start) {
    const next = new Date(`${day.date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    end = instantOf(next.toISOString().slice(0, 10), session.endTime);
  }
  if (!end) return `${clock(session.startTime)} ${zoneOf(start)}`;
  const [from, to] = [zoneOf(start), zoneOf(end)];
  return from === to
    ? `${clock(session.startTime, session.endTime)} ${to}`
    : `${clock(session.startTime)} ${from}–${clock(session.endTime)} ${to}`;
}

function dayDate(day, locale) {
  if (!isCalendarDate(day?.date)) return '';
  return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
    .format(new Date(`${day.date}T00:00:00Z`));
}

/** Draws one session as a list item, with the talks inside it. */
function sessionItem({ event, speakers, language, t }) {
  const names = new Map(speakers.map((speaker) => [speaker.id, text(speaker.displayName)]));
  const tracks = new Map((Array.isArray(event.tracks) ? event.tracks : [])
    .map((track) => [text(track?.letter).toUpperCase(), text(track?.name)]).filter(([letter, name]) => letter && name));

  return function item(day, session, children) {
    const variant = resolveContentVariant(session, 'session', language, event);
    const title = text(variant.value.title);
    const cancelled = sessionCancelled(session);
    const struck = (html) => (cancelled ? `<s>${html}</s>` : html);
    const letter = text(session.track).toUpperCase();
    const place = venuePlace(event, session.placeId);
    const room = sessionRoom(event, session);
    const details = [
      room,
      place?.floor && !room.endsWith(`, ${place.floor.trim()}`) ? place.floor : '',
      tracks.has(letter) ? `${letter} · ${tracks.get(letter)}` : '',
    ].filter(Boolean).join(', ');
    const people = (Array.isArray(session.speakerIds) ? session.speakerIds : []).map((id) => names.get(id)).filter(Boolean).join(', ');
    return `<li><b${title ? langAttr(variant.language, language) : ''}>${
      struck(escapeHtml(title || t('Untitled session', 'Sesión sin título')))}</b>${
      cancelled ? ` <b>${escapeHtml(t('Cancelled', 'Cancelada'))}</b>` : ''}<br>${escapeHtml(sessionHours(day, session, event.timezone, t))}${
      details ? `<br>${escapeHtml(details)}` : ''}${
      people ? `<br>${escapeHtml(`${t('Speakers', 'Ponentes')}: ${people}`)}` : ''}${
      children.length ? `<ul>${children.map((child) => item(day, child, [])).join('')}</ul>` : ''}</li>`;
  };
}

/**
 * What is on now and next, as on the home page (issue #2379): only with that
 * page's switch on, and only while the event runs. The page states the time
 * that it was read, so an old copy does not pass for the present.
 */
function nowHtml({ event, sessions, pages, readAt, t, ...context }) {
  if (pages.find((page) => page.id === 'home')?.showNow !== true || getEventPhase(event, readAt) !== 'in_progress') return '';
  const found = nowAndNext(event, sessions, readAt);
  if (!found) return '';
  const item = sessionItem({ event, t, ...context });
  const part = (title, list, none) => `<h3>${title}</h3>${list.length
    ? `<ul>${list.map((session) => item(event.days.find((day) => day.id === session.dayId), session, [])).join('')}</ul>` : paragraph(none)}`;
  return part(t('On now', 'En curso'), found.now, t('No session is on right now.', 'No hay ninguna sesión en este momento.'))
    + part(t('Next', 'A continuación'), found.next, t('No more sessions start today.', 'Hoy no empieza ninguna otra sesión.'));
}

function scheduleHtml({ event, sessions, speakers, language, locale, t }) {
  const item = sessionItem({ event, speakers, language, t });
  const days = groupSessionsByDay(sessions, event.days).map(({ day, sessions: daySessions }) => {
    // One level of nesting, as on the full schedule (apps/web scheduleGrid.js).
    const byId = new Map(daySessions.map((session) => [session.id, session]));
    const parentOf = (session) => {
      const parent = session.parentId === session.id ? null : byId.get(session.parentId);
      return parent && !(byId.has(parent.parentId) && parent.parentId !== parent.id) ? parent : null;
    };
    const date = dayDate(day, locale);
    // A day labelled "Friday" is already named by "Friday, March 27, 2026".
    const label = date.toLowerCase().startsWith(text(day.label).toLowerCase()) ? '' : dayLabel(text(day.label), language);
    const heading = [label, date].filter(Boolean).join(' · ') || day.id;
    const entries = daySessions.filter((session) => !parentOf(session))
      .map((session) => item(day, session, daySessions.filter((child) => parentOf(child) === session)));
    return `<h3>${escapeHtml(heading)}</h3>${entries.length ? `<ul>${entries.join('')}</ul>`
      : paragraph(t('No sessions are announced for this day.', 'No hay sesiones anunciadas para este día.'))}`;
  });
  const zone = isKnownTimeZone(event.timezone)
    ? t(`All times are event time (${event.timezone}).`, `Todas las horas son la hora del evento (${event.timezone}).`)
    : t('The event has no valid time zone yet, so its times are not shown.',
      'El evento aún no tiene una zona horaria válida, por lo que no se muestran las horas.');
  return paragraph(zone) + (days.join('')
    || paragraph(t('The event days are not announced yet.', 'Los días del evento aún no se han anunciado.')));
}

function locationHtml({ event, t }) {
  const venue = event.venue && typeof event.venue === 'object' ? event.venue : {};
  const address = [venue.addressLine1, venue.city].some((part) => text(part) && !isStarterText(part)) ? venueAddress(venue) : '';
  const name = isStarterText(venue.name) ? '' : text(venue.name);
  const rooms = resolveVenuePlaces(event)
    .map((place) => `<li>${escapeHtml([place.name, place.floor].filter(Boolean).join(', '))}</li>`).join('');
  const moves = (Array.isArray(venue.movements) ? venue.movements : [])
    .map((move) => resolveMovement(event, move?.from, move?.to)).filter(Boolean)
    .map((move) => `<li>${escapeHtml(t(
      `${move.from.name} to ${move.to.name}: ${move.walkingMinutes} min walk.`,
      `De ${move.from.name} a ${move.to.name}: ${move.walkingMinutes} min a pie.`,
    ))}${move.accessibleRoute ? ` ${escapeHtml(`${t('Step-free route:', 'Ruta sin escalones:')} ${move.accessibleRoute}`)}` : ''}</li>`)
    .join('');
  return [
    name ? `<p><b>${escapeHtml(name)}</b></p>` : '',
    paragraph(address),
    rooms ? `<h3>${t('Rooms', 'Salas')}</h3><ul>${rooms}</ul>` : '',
    moves ? `<h3>${t('Getting between rooms', 'Cómo ir de una sala a otra')}</h3><ul>${moves}</ul>` : '',
  ].join('');
}

function speakersHtml(speakers, locale) {
  const rows = speakers.filter((speaker) => text(speaker.displayName))
    .sort((a, b) => text(a.displayName).localeCompare(text(b.displayName), locale))
    .map((speaker) => {
      const role = [text(speaker.jobTitle), text(speaker.organization)].filter(Boolean).join(', ');
      return `<li><b>${escapeHtml(text(speaker.displayName))}</b>${role ? `<br>${escapeHtml(role)}` : ''}</li>`;
    });
  return rows.length ? `<ul>${rows.join('')}</ul>` : '';
}

function pageHtml(page, { blocks, event, language, ...context }) {
  return page.sections.map((section) => {
    const body = blocksHtml(blocks.filter((block) => block.section === section.id)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((block) => resolveDisplayVariant(block, 'block', language, event)), { ...context, language });
    if (!body) return '';
    const variant = resolveDisplayVariant(section, 'section', language, event);
    const label = text(variant.value.label);
    return `${label && !isStarterText(label) && !hasHiddenHeading(section, page) ? `<h3${langAttr(variant.language, language)}>${escapeHtml(label)}</h3>` : ''}${body}`;
  }).join('');
}

/** An instant on the event's clock, or in UTC when the event has no valid zone. */
function clockLabel(instant, timeZone, locale) {
  const zone = isKnownTimeZone(timeZone) ? timeZone : 'UTC';
  return `${new Intl.DateTimeFormat(locale, {
    timeZone: zone, year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(instant)} ${zoneName(zone, instant)}`;
}

/** The newest publish time the content states, or null when none does. */
function newestPublication(...groups) {
  const times = groups.flat().map(({ publishedAt }) => {
    const date = typeof publishedAt?.toDate === 'function' ? publishedAt.toDate() : publishedAt;
    return date instanceof Date ? date.getTime() : NaN;
  }).filter(Number.isFinite);
  return times.length ? new Date(times.reduce((a, b) => Math.max(a, b))) : null;
}

// The browser's own colors, which it sets for light, dark and high contrast.
const STYLE = `:root{color-scheme:light dark}
body{margin:0 auto;max-width:70rem;padding:1rem;font:1rem/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText;overflow-wrap:anywhere}
a{color:LinkText}a:focus-visible{outline:3px solid Highlight;outline-offset:2px}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.25rem 0 .5rem}h1{font-size:1.6rem;margin-top:0}h2{font-size:1.35rem;border-top:1px solid GrayText;padding-top:1rem}h3{font-size:1.15rem}h4,h5,h6{font-size:1rem}
p{margin:.5rem 0}ul,ol{padding-left:1.25rem}li{margin:.6rem 0}
nav ul{list-style:none;padding:0;margin:.5rem 0;display:flex;flex-wrap:wrap;gap:0 1.25rem}nav li{margin:0}nav a{display:inline-block;padding:.4rem 0}
blockquote{margin:.5rem 0;padding-left:1rem;border-left:3px solid GrayText}pre{white-space:pre-wrap}`;

// The page carries its own policy, because Hosting's header for every path
// replaces the one this function sends. A browser enforces both.
// `frame-ancestors` works only in a header, and Hosting's header has it.
const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

function documentHtml({ language, title, body, canonical = '' }) {
  return `<!doctype html>
<html lang="${language}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>${
  canonical ? `<link rel="canonical" href="${escapeHtml(canonical)}">` : ''}<link rel="icon" href="data:,"><style>${STYLE}</style></head>
<body>${body}</body></html>`;
}

/**
 * The page. `omitSpeakers` and `omitPages` replace those parts with links to
 * the full site, for an event too large for the size limit.
 */
function renderLightView({ event, features, content, publicBase, language, readAt, omitSpeakers = false, omitPages = false }) {
  const spanish = language === 'es';
  const t = (en, es) => (spanish ? es : en);
  const locale = spanish ? 'es' : 'en-US';
  // The language stays in every link while the reader's choice is not the default.
  const inLanguage = (path) => (language === contentLanguages(event).default ? path : withContentLanguage(path, language));
  const url = (path) => joinEventPath(publicBase, inLanguage(path));
  const resolveLink = linkResolver({ pages: content.pages, features, urlOf: url });
  const context = { resolveLink, venue: event.venue ?? {}, t };
  /** A page's name as HTML. */
  const nameOf = (page) => {
    const variant = resolveDisplayVariant(page, 'page', language, event);
    const heading = pageHeading(variant.value);
    return heading ? words(heading, langAttr(variant.language, language)) : escapeHtml(page.id);
  };
  const onFullSite = (path, label) => `<p>${anchor(url(path), label)}</p>`;

  const legalNotice = t(
    'This page is an unreviewed template. It has not been reviewed by the organizer’s legal counsel and does not yet state their policy.',
    'Esta página es una plantilla sin revisar. El equipo legal de la organización no la ha revisado y todavía no expresa su política.',
  );

  // Each title is HTML.
  const sections = [];
  const add = (id, title, html) => { if (html) sections.push({ id, title, html }); };
  if (content.showSchedule) {
    add('now', t('Now and next', 'Ahora y después'), nowHtml({ ...content, event, language, readAt, t }));
    add('schedule', t('Schedule', 'Programa'), scheduleHtml({ ...content, event, language, locale, t })
      + onFullSite('/schedule', t('Session descriptions on the full site', 'Descripciones de las sesiones en el sitio completo')));
  }
  add('location', t('Location', 'Lugar'), locationHtml({ event, t }));
  if (content.showSpeakers && content.speakers.length) {
    add('speakers', t('Speakers', 'Ponentes'), (omitSpeakers ? '' : speakersHtml(content.speakers, locale))
      + onFullSite('/speakers', t('Speakers on the full site', 'Ponentes en el sitio completo')));
  }
  content.picked.forEach((page, index) => {
    const path = page.systemPage === true ? SYSTEM_PAGE_ROUTES[page.id]?.to : internalRoutePath(page.path);
    if (!path) return;
    const label = nameOf(page);
    add(`page-${index + 1}`, label, (omitPages ? '' : (needsLegalReview(page, event) ? paragraph(legalNotice) : '') + pageHtml(page, { ...context, blocks: content.blocks, event, language }))
      + `<p><a href="${escapeHtml(url(path))}">${label} ${t('on the full site', 'en el sitio completo')}</a></p>`);
  });

  const eventName = text(event.name) || t('Event', 'Evento');
  const published = newestPublication(content.sessions, content.picked, content.blocks);
  const refresh = `<p>${anchor(url(LIGHT_VIEW_PATH), t('Read this page again', 'Volver a leer esta página'))}</p>`;
  const other = contentLanguages(event).available.find((one) => one !== language);
  const body = `<header><h1>${escapeHtml(eventName)}</h1>${
    paragraph(t(`Light version. Read from the event site on ${clockLabel(readAt, event.timezone, locale)}. This page does not update by itself.`,
      `Versión ligera. Leída del sitio del evento el ${clockLabel(readAt, event.timezone, locale)}. Esta página no se actualiza sola.`))}${
    published ? paragraph(t(`Newest change shown here: ${clockLabel(published, event.timezone, locale)}.`,
      `Cambio más reciente que aparece aquí: ${clockLabel(published, event.timezone, locale)}.`)) : ''}${refresh}
<nav aria-label="${t('On this page', 'En esta página')}"><ul>${
    sections.map(({ id, title }) => `<li><a href="#${id}">${title}</a></li>`).join('')}<li>${
    anchor(url('/'), t('Full site', 'Sitio completo'))}</li>${
    other ? `<li><a lang="${other}" href="${escapeHtml(joinEventPath(publicBase, `${LIGHT_VIEW_PATH}?lang=${other}`))}">${
      other === 'es' ? 'Español' : 'English'}</a></li>` : ''}</ul></nav></header>
<main>${sections.map(({ id, title, html }) => `<section aria-labelledby="${id}"><h2 id="${id}">${title}</h2>${html}</section>`).join('\n')}</main>
<footer>${refresh}</footer>`;
  return documentHtml({
    language,
    title: `${t('Light version', 'Versión ligera')} · ${eventName}`,
    canonical: url(LIGHT_VIEW_PATH),
    body,
  });
}

/** A page with no event content: the view is off, or its reads failed. */
function messageHtml({ title, body, publicBase, retry = false }) {
  return documentHtml({
    language: 'en',
    title,
    body: `<main><h1>${escapeHtml(title)}</h1>${paragraph(body)}${
      retry && publicBase ? `<p>${anchor(joinEventPath(publicBase, LIGHT_VIEW_PATH), 'Try again')}</p>` : ''}${
      publicBase ? `<p>${anchor(publicBase, 'Full site')}</p>` : ''}</main>`,
  });
}

// -------------------------------------------------------------------- http

/** Whether the request takes a gzip body. The client-host router asks for identity. */
function acceptsGzip(req) {
  return /(?:^|,)\s*gzip\s*(?:;\s*q=(?!0(?:\.0*)?\s*(?:,|$))[^,]*)?(?:,|$)/i.test(String(req.headers?.['accept-encoding'] ?? ''));
}

/**
 * @param {{ db: FirebaseFirestore.Firestore, getPublicBase: () => string|null,
 *           now?: () => number, log?: Pick<Console, 'error'> }} deps
 */
function createLightViewHandler({ db, getPublicBase, now = Date.now, log = console }) {
  return async function lightView(req, res) {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex');
    if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed(res, ['GET', 'HEAD']);

    async function send(status, html, compressed) {
      res.status(status);
      res.set('Content-Type', 'text/html; charset=utf-8');
      res.set('Content-Security-Policy', `${PAGE_POLICY}; frame-ancestors 'none'`);
      res.set('Vary', 'Accept-Encoding');
      // Hosting sends a function's body as it comes, so the page compresses itself.
      if (!acceptsGzip(req)) return res.send(html);
      res.set('Content-Encoding', 'gzip');
      return res.send(compressed ?? await gzipAsync(html));
    }

    let publicBase = null;
    try {
      publicBase = getPublicBase();
      if (!publicBase) throw new Error('A public URL is required.');
      const readAt = new Date(now());
      const settings = await readSettings(db);
      if (!settings) {
        return await send(404, messageHtml({
          title: 'No light version', body: 'This event does not have a light version of its site.', publicBase,
        }));
      }
      const content = await readContent({ db, ...settings });
      const language = selectContentLanguage(settings.event, requestedContentLanguage(req));
      // Largest optional part first. The schedule and the location always stay.
      for (const omit of [{}, { omitSpeakers: true }, { omitSpeakers: true, omitPages: true }]) {
        const html = renderLightView({ ...settings, content, publicBase, language, readAt, ...omit });
        const compressed = await gzipAsync(html);
        if (compressed.length > MAX_COMPRESSED_BYTES) continue;
        res.set('Content-Language', language);
        return await send(200, html, compressed);
      }
      throw new Error(`The light view is over ${MAX_COMPRESSED_BYTES} compressed bytes with only the schedule and location.`);
    } catch (err) {
      log.error('lightView failed', err);
      return send(503, messageHtml({
        title: 'Event information is unavailable',
        body: 'The current event information could not be read, so none is shown here. Try again, or ask event staff.',
        publicBase,
        retry: true,
      }));
    }
  };
}

/** Deployable export: lightView (public GET). */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { withEventCors } = require('../core/http.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  return {
    // Every request reads the schedule, so the cap bounds what a flood costs.
    lightView: onRequest({ region, maxInstances: 10 }, withEventCors(async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { eventPublicAddress, getTierA } = require('../core/config.cjs');
      await createLightViewHandler({
        db: getDb(),
        getPublicBase: () => eventPublicAddress(getTierA().publicUrl).publicBase,
      })(req, res);
    }, ['GET', 'HEAD'])),
  };
}

module.exports = {
  createLightViewHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: { MAX_COMPRESSED_BYTES, MAX_SESSIONS, EVENT_FIELDS, FEATURE_FIELDS, renderLightView },
};

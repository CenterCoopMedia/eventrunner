'use strict';

/**
 * What every email about a small event shares: its words for the time and
 * place, its links, its calendar file, and the send itself.
 *
 * WHAT A PERSON WAS TOLD. A sign-up's `told` names the last news its holder
 * got: `cancelled`, or a phase, a hash of the time and the place, and a hash
 * of the joining details. `newsKey` is that value for the event as it is now,
 * so a sign-up whose `told` differs is one that events/notices.cjs looks at.
 * Text edits are not news. New joining notes are news only when the organizer
 * chose to email them, because a corrected spelling and a new passcode look
 * the same here.
 */

const crypto = require('node:crypto');
const { eventPageUrl } = require('../core/config.cjs');
const { contentLanguages, resolveEventText } = require('shared/contentLanguages');
const { escapeIcsText, toIcsUtc, icsDocument } = require('shared/ics');
const { organizedByLine, organizerName } = require('shared/organizer');

// Below a reserved address, so no page that a client made can be there.
const CANCEL_PATH = '/tickets/cancel-signup';
const WORDS = Object.freeze({
  en: { online: 'Online', to: 'to', join: 'Join online' },
  es: { online: 'En línea', to: 'a', join: 'Participar en línea' },
});

/** What the email log calls each email. The event's title is public; the rest of the email is private. */
const LOG_NAMES = Object.freeze({
  'event.signup_confirmation': 'Event sign-up',
  'event.reminder': 'Event reminder',
  'event.changed': 'Event change',
  'event.cancelled': 'Event cancelled',
});

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const hashOf = (value) => crypto.createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex').slice(0, 32);

/** The part of the news that a publish can change: when, where, and whether it is on. */
function eventNews({ cancelled, startsAt, endsAt, timezone, format, venueName, venueAddress }) {
  return cancelled ? 'cancelled' : hashOf([startsAt, endsAt, timezone, format, venueName ?? null, venueAddress ?? null]);
}

/** The part of the news that a save of the joining details can change: the link, and the last notes that were to be emailed. */
function meetingNews(meeting) {
  const joinUrl = meeting?.joinUrl ?? null;
  return hashOf(meeting?.emailedNotes ? [joinUrl, meeting.emailedNotes] : joinUrl);
}

/**
 * @returns {string} what somebody who has all the news about the event was
 *   told. The reminders run once an hour, so `soon` starts two hours before:
 *   that email leaves one to two hours before the start.
 */
function newsKey(event, meeting, nowMs) {
  if (event.cancelled) return 'cancelled';
  const left = Date.parse(event.startsAt) - nowMs;
  const phase = left > DAY_MS ? 'planned' : left > 2 * HOUR_MS ? 'day' : 'soon';
  return `${phase}:${eventNews(event)}:${meetingNews(meeting)}`;
}

/** The start and end on the event's own clock, with the zone named once. */
function eventWhen(event, language = 'en') {
  const locale = language === 'es' ? 'es-US' : 'en-US';
  const format = (options) => new Intl.DateTimeFormat(locale, { timeZone: event.timezone, ...options });
  const day = format({ weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const time = format({ hour: 'numeric', minute: '2-digit' });
  const timeWithZone = format({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  const [start, end] = [new Date(event.startsAt), new Date(event.endsAt)];
  const { to } = WORDS[language];
  const sameDay = day.format(start) === day.format(end);
  return `${day.format(start)}, ${time.format(start)} ${to} ${sameDay ? '' : `${day.format(end)}, `}${timeWithZone.format(end)}`
    .replace(/\s/g, ' ');
}

/**
 * The same time in the parts a designed email sets apart: the date block, one
 * line beside it, and the date and the hours of a ticket. An event that ends
 * on another day keeps its whole time in one line.
 */
function eventDateParts(event, language) {
  const { monthAndDay } = require('../email/render.cjs');
  const locale = language === 'es' ? 'es-US' : 'en-US';
  const format = (options) => new Intl.DateTimeFormat(locale, { timeZone: event.timezone, ...options });
  const [start, end] = [new Date(event.startsAt), new Date(event.endsAt)];
  const { month, day } = monthAndDay(start, event.timezone, language);
  const date = format({ weekday: 'long', month: 'long', day: 'numeric' });
  // Spanish weekdays are lowercase, and these lines start with one.
  const capital = (words) => words[0].toLocaleUpperCase(locale) + words.slice(1);
  if (date.format(start) !== date.format(end)) {
    const when = capital(eventWhen(event, language));
    return { event_month: month, event_day: day, event_line: when, event_date: when, event_hours: '' };
  }
  const clock = format({ hour: 'numeric', minute: '2-digit' });
  const half = (at) => clock.formatToParts(at).find((part) => part.type === 'dayPeriod')?.value;
  const from = half(start) === half(end)
    ? clock.formatToParts(start).filter((part) => part.type !== 'dayPeriod').map((part) => part.value).join('').trim()
    : clock.format(start);
  const to = format({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(end);
  const hours = `${from} ${WORDS[language].to} ${to}`.replace(/\s/g, ' ');
  const weekday = format({ weekday: 'long' }).format(start);
  return {
    event_month: month,
    event_day: day,
    event_line: `${capital(weekday)}, ${hours}`,
    event_date: capital(date.format(start)),
    event_hours: hours,
  };
}

/** The start of an event at most a day away: "today at 2:00 PM EST". */
function eventStart(event, language, nowMs) {
  const locale = language === 'es' ? 'es-US' : 'en-US';
  const format = (options) => new Intl.DateTimeFormat(locale, { timeZone: event.timezone, ...options });
  const start = new Date(event.startsAt);
  const day = format({ dateStyle: 'short' });
  const today = day.format(start) === day.format(new Date(nowMs));
  const time = format({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(start).replace(/\s/g, ' ');
  if (language === 'es') return `${today ? 'hoy' : 'mañana'} a ${/^1:/.test(time) ? 'la' : 'las'} ${time}`;
  return `${today ? 'today' : 'tomorrow'} at ${time}`;
}

/** The venue, "Online", or both. */
function eventWhere(event, language = 'en') {
  const venue = [event.venueName, event.venueAddress].filter(Boolean).join(', ').replace(/\s*\n\s*/g, ', ');
  const { online } = WORDS[language];
  if (event.format === 'online') return online;
  return event.format === 'hybrid' ? `${venue}. ${online}` : venue;
}

/**
 * The link that cancels one sign-up, or null when the site has no address.
 * Its page opens in the language of the email.
 */
function cancelUrl(config, signupId, cancelToken, language = 'en') {
  const url = eventPageUrl(config, CANCEL_PATH);
  return url && `${url}?${new URLSearchParams({ s: signupId, t: cancelToken, ...(language === 'es' ? { lang: 'es' } : {}) })}`;
}

/** The event's page. With no language in the link, the browser's saved choice decides. */
function pageUrl(config, eventId, language) {
  const url = eventPageUrl(config, `/events/${eventId}`);
  return url && contentLanguages(config?.event).available.length > 1 ? `${url}?lang=${language}` : url;
}

/** The joining details that people may get: none in person, where stored ones are left from before (the editor hides them). */
const joining = (event, meeting) => (event.format === 'in_person' ? null : meeting);

/**
 * One event as a calendar file. The UID comes from the event's whole address,
 * because two sites can share a host, so a calendar app replaces its entry
 * when a later file arrives. SEQUENCE must rise from file to file, and the
 * minute of sending does.
 */
function eventIcs({ config, eventId, event, meeting, language = 'en', now }) {
  const url = eventPageUrl(config, `/events/${eventId}`);
  const page = pageUrl(config, eventId, language);
  const { joinUrl, joinNotes } = joining(event, meeting) ?? {};
  const organizers = organizedByLine(config, event, language);
  const details = event.cancelled ? [organizers, page] : [event.subtitle, organizers, joinUrl && `${WORDS[language].join}: ${joinUrl}`, joinNotes, page];
  return icsDocument(event.title, [
    'BEGIN:VEVENT',
    `UID:event-${crypto.createHash('sha256').update(url, 'utf8').digest('hex').slice(0, 32)}@${new URL(url).host}`,
    `DTSTAMP:${toIcsUtc(now)}`,
    `SEQUENCE:${Math.floor(now.getTime() / 60_000)}`,
    `STATUS:${event.cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    `DTSTART:${toIcsUtc(new Date(event.startsAt))}`,
    `DTEND:${toIcsUtc(new Date(event.endsAt))}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
    `LOCATION:${escapeIcsText(eventWhere(event, language))}`,
    `DESCRIPTION:${escapeIcsText(details.filter(Boolean).join('\n'))}`,
    `URL:${page}`,
    'END:VEVENT',
  ]);
}

/** The calendar file as an attachment for the send path. */
function icsAttachment(options) {
  return {
    filename: `${options.eventId}.ics`,
    contentType: 'text/calendar',
    content: Buffer.from(eventIcs(options), 'utf8').toString('base64'),
  };
}

/**
 * The values of the head and foot of an email that the organizer of small
 * events sends. They name the organizer, never the site's conference, whose
 * dates and hall would read as a second date and place. The site's logo and
 * picture stay only where the site is the organizer's own, or where an
 * organizer chose them for email. The event's own picture comes first.
 *
 * @param {object} config
 * @param {{ title?: string, picture?: object|null }} [event]
 */
function organizerFrame(config, { title, picture = null } = {}) {
  const { pictureTokens } = require('../email/images.cjs');
  const organization = organizerName(config);
  const ownSite = organization === config?.event?.name;
  return {
    event_name: title ?? organization,
    brand_name: organization,
    event_details: '',
    operator_name: organization,
    ...(ownSite || config?.email?.logo ? {} : { logo_url: '' }),
    ...pictureTokens(config, picture ?? (ownSite || config?.email?.headerImage ? config?.emailPicture : null)),
  };
}

/** The head and foot of an email about one event, with the event's own picture. */
async function frameTokens(config, event, getBucket = () => require('../core/storage.cjs').getBucket()) {
  const { loadEventPicture } = require('../email/images.cjs');
  return organizerFrame(config, { title: event.title, picture: await loadEventPicture({ config, event, getBucket }) });
}

/** The template values that describe the event. */
function eventTokens({ config, eventId, event, meeting, language = 'en', nowMs }) {
  return {
    event_title: event.title,
    event_when: eventWhen(event, language),
    event_start: eventStart(event, language, nowMs),
    event_where: eventWhere(event, language),
    // Blank unless other organizations run the event too.
    event_organizers: organizedByLine(config, event, language),
    ...eventDateParts(event, language),
    event_url: pageUrl(config, eventId, language),
    join_url: joining(event, meeting)?.joinUrl || '',
    join_notes: joining(event, meeting)?.joinNotes || '',
  };
}

/** Why this site cannot email people about its events, or null when it can. */
function eventEmailProblem(config) {
  if (!require('../email/stream.cjs').transactionalStream(config).ok) return 'transactional-stream';
  return eventPageUrl(config, CANCEL_PATH) ? null : 'no-site-url';
}

/**
 * Email one person about the event they signed up for.
 *
 * @param {{ sendEmail: Function, canAttach: boolean, config: object, log: Console, getBucket?: () => object }} deps
 * @param {{ templateId: string, onceKey: string, signupId: string, signup: object,
 *           event: object, meeting: object|null, nowMs: number }} email
 * @param {object} [sendOptions] passed to the email core
 * @returns {Promise<object|null>} the email core's result, or null when this
 *   site cannot send it: no address of its own, or no usable mail stream
 */
async function sendEventEmail({ sendEmail, canAttach, config, log, getBucket }, email, sendOptions) {
  const { renderAttendeeTemplate } = require('../email/attendeeTemplates.cjs');
  const { requestLanguage } = require('../email/attendeeLanguage.cjs');
  const { getDefaultTemplate } = require('../email/templates.cjs');
  const { transactionalStream } = require('../email/stream.cjs');
  const { templateId, onceKey, signupId, signup, meeting, nowMs } = email;
  const problem = eventEmailProblem(config);
  if (problem) {
    log.error('event email cannot be sent', { reason: problem });
    return null;
  }
  const channel = transactionalStream(config);
  const language = requestLanguage(config?.event, signup.language);
  // The event's own words in the email's language; a Spanish field left empty keeps the English one.
  const event = { ...email.event, ...resolveEventText(email.event, language, config?.event).value };
  const cancel = cancelUrl(config, signupId, signup.cancelToken, language);
  const about = { config, eventId: signup.eventId, event, language, meeting, nowMs };
  const rendered = renderAttendeeTemplate({
    template: getDefaultTemplate(templateId), override: null, config, language, now: () => new Date(nowMs),
    tokenValues: { ...await frameTokens(config, event, getBucket), ...eventTokens(about), cancel_url: cancel },
  });
  return sendEmail({
    to: signup.email,
    from: eventEmailFrom(config),
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    tag: templateId,
    source: 'event-signup',
    onceKey,
    storeRendered: rendered.storeRendered,
    logSubject: `${LOG_NAMES[templateId]}: ${email.event.title}`,
    hasLegalFooterHtml: rendered.hasLegalFooterHtml,
    hasLegalFooterText: rendered.hasLegalFooterText,
    ...(canAttach ? { attachments: [icsAttachment({ ...about, now: new Date(nowMs) })] } : {}),
    ...(channel.stream ? { messageStream: channel.stream } : {}),
  }, sendOptions);
}

/** The From address of an email about one event: the site's sender, under the name of the organizer. */
function eventEmailFrom(config) {
  return { email: config?.event?.sender?.email, name: organizerName(config) };
}

module.exports = { CANCEL_PATH, eventNews, meetingNews, newsKey, eventWhen, eventWhere, cancelUrl, eventIcs, icsAttachment, organizerFrame, frameTokens, eventTokens, eventEmailFrom, eventEmailProblem, sendEventEmail };

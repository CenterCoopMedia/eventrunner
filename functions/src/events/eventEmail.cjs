'use strict';

/**
 * What every email about a small event shares: its words for the time and
 * place, its links and its calendar file.
 */

const crypto = require('node:crypto');
const { eventPageUrl } = require('../core/config.cjs');
const { escapeIcsText, toIcsUtc, icsDocument } = require('shared/ics');

// Below a reserved address, so no page that a client made can be there.
const CANCEL_PATH = '/tickets/cancel-signup';
const WORDS = Object.freeze({
  en: { online: 'Online', to: 'to', join: 'Join online' },
  es: { online: 'En línea', to: 'a', join: 'Participar en línea' },
});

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

/** The venue, "Online", or both. */
function eventWhere(event, language = 'en') {
  const venue = [event.venueName, event.venueAddress].filter(Boolean).join(', ').replace(/\s*\n\s*/g, ', ');
  const { online } = WORDS[language];
  if (event.format === 'online') return online;
  return event.format === 'hybrid' ? `${venue}. ${online}` : venue;
}

/** The link that cancels one sign-up, or null when the site has no address. */
function cancelUrl(config, signupId, cancelToken) {
  const url = eventPageUrl(config, CANCEL_PATH);
  return url && `${url}?${new URLSearchParams({ s: signupId, t: cancelToken })}`;
}

/**
 * One event as a calendar file. The UID comes from the event's whole address,
 * because two sites can share a host, so a calendar app replaces its entry when a later file arrives.
 */
function eventIcs({ config, eventId, event, meeting, language = 'en', now }) {
  const url = eventPageUrl(config, `/events/${eventId}`);
  const joinUrl = event.format === 'in_person' ? null : meeting?.joinUrl;
  const details = [event.subtitle, joinUrl && `${WORDS[language].join}: ${joinUrl}`, meeting?.joinNotes, url].filter(Boolean);
  return icsDocument(event.title, [
    'BEGIN:VEVENT',
    `UID:event-${crypto.createHash('sha256').update(url, 'utf8').digest('hex').slice(0, 32)}@${new URL(url).host}`,
    `DTSTAMP:${toIcsUtc(now)}`,
    `DTSTART:${toIcsUtc(new Date(event.startsAt))}`,
    `DTEND:${toIcsUtc(new Date(event.endsAt))}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
    `LOCATION:${escapeIcsText(eventWhere(event, language))}`,
    `DESCRIPTION:${escapeIcsText(details.join('\n'))}`,
    `URL:${url}`,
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

/** The template values that describe the event. */
function eventTokens({ config, eventId, event, meeting, language = 'en' }) {
  return {
    event_title: event.title,
    event_when: eventWhen(event, language),
    event_where: eventWhere(event, language),
    event_url: eventPageUrl(config, `/events/${eventId}`),
    join_url: (event.format !== 'in_person' && meeting?.joinUrl) || '',
    join_notes: meeting?.joinNotes || '',
  };
}

module.exports = { CANCEL_PATH, eventWhen, eventWhere, cancelUrl, eventIcs, icsAttachment, eventTokens };

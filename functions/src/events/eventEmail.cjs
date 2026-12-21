'use strict';

/**
 * What every email about a small event shares: its words for the time and
 * place, its links, its calendar file, and the send itself.
 *
 * WHAT A PERSON WAS TOLD. A sign-up's `told` names the last news its holder
 * got by email: `cancelled`, or a phase and a hash of the time, the place and
 * how to join. `newsKey` is that value for the event as it is now, so a
 * sign-up whose `told` differs is one that still needs an email.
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

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** @returns {string} what somebody who has all the news about the event was told */
function newsKey(event, meeting, nowMs) {
  if (event.cancelled) return 'cancelled';
  const { startsAt, endsAt, timezone, format, venueName, venueAddress } = event;
  const joinUrl = format === 'in_person' ? null : meeting?.joinUrl;
  const details = JSON.stringify([
    startsAt, endsAt, timezone, format, venueName ?? null, venueAddress ?? null, joinUrl ?? null, meeting?.joinNotes ?? null,
  ]);
  const left = Date.parse(startsAt) - nowMs;
  const phase = left > DAY_MS ? 'planned' : left > HOUR_MS ? 'day' : 'hour';
  return `${phase}:${crypto.createHash('sha256').update(details, 'utf8').digest('hex').slice(0, 32)}`;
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
 * because two sites can share a host, so a calendar app replaces its entry
 * when a later file arrives. SEQUENCE must rise from file to file, and the
 * minute of sending does.
 */
function eventIcs({ config, eventId, event, meeting, language = 'en', now }) {
  const url = eventPageUrl(config, `/events/${eventId}`);
  const joinUrl = event.format === 'in_person' ? null : meeting?.joinUrl;
  const details = event.cancelled ? [url] : [event.subtitle, joinUrl && `${WORDS[language].join}: ${joinUrl}`, meeting?.joinNotes, url].filter(Boolean);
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

/**
 * Email one person about the event they signed up for.
 *
 * @param {{ sendEmail: Function, canAttach: boolean, config: object, log: Console }} deps
 * @param {{ templateId: string, onceKey: string, signupId: string, signup: object,
 *           event: object, meeting: object|null, nowMs: number }} email
 * @param {object} [sendOptions] passed to the email core
 * @returns {Promise<object|null>} the email core's result, or null when this
 *   site cannot send it: no address of its own, or no usable mail stream
 */
async function sendEventEmail({ sendEmail, canAttach, config, log }, email, sendOptions) {
  const { renderAttendeeTemplate } = require('../email/attendeeTemplates.cjs');
  const { attendeeLanguage } = require('../email/attendeeLanguage.cjs');
  const { getDefaultTemplate } = require('../email/templates.cjs');
  const { transactionalStream } = require('../email/stream.cjs');
  const { templateId, onceKey, signupId, signup, event, meeting, nowMs } = email;
  const channel = transactionalStream(config);
  const cancel = cancelUrl(config, signupId, signup.cancelToken);
  if (!channel.ok || !cancel) {
    log.error('event email cannot be sent', { reason: channel.ok ? 'no-site-url' : 'transactional-stream' });
    return null;
  }
  const about = { config, eventId: signup.eventId, event, language: attendeeLanguage(null, config?.event), meeting };
  const rendered = renderAttendeeTemplate({
    template: getDefaultTemplate(templateId), override: null, config, language: about.language, now: () => new Date(nowMs),
    tokenValues: { ...eventTokens(about), cancel_url: cancel },
  });
  return sendEmail({
    to: signup.email,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    tag: templateId,
    source: 'event-signup',
    onceKey,
    storeRendered: rendered.storeRendered,
    hasLegalFooterHtml: rendered.hasLegalFooterHtml,
    hasLegalFooterText: rendered.hasLegalFooterText,
    ...(canAttach ? { attachments: [icsAttachment({ ...about, now: new Date(nowMs) })] } : {}),
    ...(channel.stream ? { messageStream: channel.stream } : {}),
  }, sendOptions);
}

module.exports = { CANCEL_PATH, newsKey, eventWhen, eventWhere, cancelUrl, eventIcs, icsAttachment, eventTokens, sendEventEmail };

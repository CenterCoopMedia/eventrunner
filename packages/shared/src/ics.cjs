'use strict';

/**
 * iCalendar text (RFC 5545), shared by the browser's schedule export
 * (apps/web/src/utils/calendar.js), the private calendar address
 * (functions/src/schedule/calendarAddress.cjs) and the calendar file in
 * event email.
 */

const { resolveSessionInstants } = require('./time.cjs');
const { sessionCancelled, sessionPlainTitle } = require('./sessionCancelled.cjs');
const { sessionRoom } = require('./venue.cjs');

/**
 * Escape one TEXT value (§3.3.11). The backslash goes first, or the escapes
 * added for the other characters would be escaped again.
 *
 * @param {unknown} value
 * @returns {string}
 */
function escapeIcsText(value) {
  if (value == null) return '';
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

const textEncoder = new TextEncoder();

/**
 * Fold one content line to 75 octets (§3.1). The limit counts UTF-8 bytes,
 * so non-ASCII text folds earlier than its character count suggests. The
 * split runs on code points, so it never lands inside a character.
 *
 * @param {string} line
 * @returns {string}
 */
function foldIcsLine(line) {
  if (textEncoder.encode(line).length <= 75) return line;
  const chunks = [];
  let chunk = '';
  let chunkBytes = 0;
  // A continuation line starts with a space, which leaves 74 for content.
  let budget = 75;
  for (const char of line) {
    const charBytes = textEncoder.encode(char).length;
    if (chunkBytes + charBytes > budget && chunk.length > 0) {
      chunks.push(chunk);
      chunk = '';
      chunkBytes = 0;
      budget = 74;
    }
    chunk += char;
    chunkBytes += charBytes;
  }
  if (chunk.length > 0) chunks.push(chunk);
  return chunks.join('\r\n ');
}

/** UTC timestamp, "YYYYMMDDTHHMMSSZ". @param {Date} date */
function toIcsUtc(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * A whole calendar file around VEVENT lines that the caller has built.
 *
 * @param {string} productName @param {string[]} eventLines unfolded
 * @param {string[]} [calendarLines] unfolded properties of the calendar itself
 * @returns {string}
 */
function icsDocument(productName, eventLines, calendarLines = []) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//Event Runner//${escapeIcsText(productName)}//EN`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...calendarLines,
    ...eventLines,
    'END:VCALENDAR',
  ];
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

/**
 * One session's VEVENT lines (unfolded: icsDocument folds the whole
 * document). Null when the session's start cannot be resolved to an instant,
 * so a session with no time gets no entry instead of a wrong one.
 *
 * @param {object} eventConfig
 * @param {object} session
 * @param {{ now: Date, uid: string, url?: string }} entry `uid` identifies
 *   the entry to a calendar app; `url` is the session's own page
 * @returns {string[] | null}
 */
function sessionIcsLines(eventConfig, session, { now, uid, url }) {
  const { start, end } = resolveSessionInstants(eventConfig, session);
  if (!start) return null;

  const venue = eventConfig?.venue;
  const location = [sessionRoom(eventConfig, session), venue?.name, venue?.city].filter(Boolean).join(', ');
  const lines = [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${toIcsUtc(now)}`,
    `DTSTART:${toIcsUtc(start)}`,
  ];
  // An unresolvable end time is dropped rather than defaulted: a fabricated
  // end would misrepresent a session the CMS never gave a real duration.
  if (end) lines.push(`DTEND:${toIcsUtc(end)}`);
  // The language the caller resolved the session's text in, if it did.
  const language = session.publicLanguage === 'es' || session.publicLanguage === 'en'
    ? `;LANGUAGE=${session.publicLanguage}` : '';
  lines.push(`SUMMARY${language}:${escapeIcsText(sessionPlainTitle(session))}`);
  // A cancelled session keeps its entry (#2274). Some calendar apps ignore
  // STATUS, so the title says it as well. TRANSP frees the time.
  if (sessionCancelled(session)) lines.push('STATUS:CANCELLED', 'TRANSP:TRANSPARENT');
  // Google Calendar does not show URL, so the link is in the text as well.
  const description = [session.description, url].filter(Boolean).join('\n\n');
  if (description) lines.push(`DESCRIPTION${language}:${escapeIcsText(description)}`);
  if (location) lines.push(`LOCATION:${escapeIcsText(location)}`);
  if (url) lines.push(`URL:${url}`);
  lines.push('END:VEVENT');
  return lines;
}

module.exports = { escapeIcsText, foldIcsLine, toIcsUtc, icsDocument, sessionIcsLines };

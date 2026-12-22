'use strict';

/**
 * iCalendar text (RFC 5545), shared by the browser's schedule export
 * (apps/web/src/utils/calendar.js) and the calendar file in event email.
 */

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
 * @returns {string}
 */
function icsDocument(productName, eventLines) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//Event Runner//${escapeIcsText(productName)}//EN`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...eventLines,
    'END:VCALENDAR',
  ];
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

module.exports = { escapeIcsText, foldIcsLine, toIcsUtc, icsDocument };

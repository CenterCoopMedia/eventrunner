'use strict';

/**
 * Current wall-clock in an IANA timezone as a naive ISO string
 * ("YYYY-MM-DDTHH:MM:SS"), suitable for lexicographic moment compare
 * against other strings of the same shape in the same zone.
 *
 * eventDateTime.cjs `wallParts` reads the same parts. This module keeps its
 * own because it is in the public site's first paint (config/lifecycle.cjs)
 * and that one is not.
 *
 * @param {string} timezone - IANA zone, e.g. "America/New_York"
 * @param {Date} [now]
 * @returns {string}
 */
function nowInZone(timezone, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).formatToParts(now).reduce((acc, p) => {
    if (p.type !== 'literal') acc[p.type] = p.value;
    return acc;
  }, {});
  // Some ICU builds render midnight as "24" in hour12:false mode.
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return `${parts.year}-${parts.month}-${parts.day}T${hour}:${parts.minute}:${parts.second}`;
}

module.exports = { nowInZone };

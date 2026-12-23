'use strict';

/**
 * Event days in date and start-time order (#2481), so a day can move past
 * another one in a single save: each day keeps its id, and with it its
 * sessions and tickets. A list with an entry whose date or start time does
 * not parse is returned as given, so validation names the row as sent.
 * The admin page sorts before it sends and the server sorts again, so the
 * order saved and the order the page holds are the same.
 *
 * Its own module with no imports, not schema.cjs: the public site's first
 * bundle loads the schema and its date check, and only the settings page
 * and the server need this. An import from the first bundle would make it
 * export one more name, over its size budget.
 */

const HHMM_RE = /^\d{2}:\d{2}$/;

/** A real calendar date as YYYY-MM-DD, as validateEventConfig requires. */
function calendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function eventDaysInDateOrder(days) {
  if (!Array.isArray(days)) return days;
  const parsed = days.every((day) => day && typeof day === 'object'
    && calendarDate(day.date) && typeof day.startTime === 'string' && HHMM_RE.test(day.startTime));
  if (!parsed) return days;
  const sorted = days.slice().sort((a, b) => `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`));
  return sorted.every((day, i) => day === days[i]) ? days : sorted;
}

module.exports = { eventDaysInDateOrder };

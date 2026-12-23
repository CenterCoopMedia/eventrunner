'use strict';

/**
 * When the attendee data of an event is deleted (issue #675). Apart from
 * lifecycle.cjs, which is in the first download of every public page, because
 * only the admin panel and the server need these dates.
 */

const { isCalendarDate, resolveEventDateTime, splitEventDateTime } = require('../eventDateTime.cjs');
const { accountsDeletedOn } = require('./lifecycle.cjs');

/** How long after an event its attendee data stays (issue #675). One rule for every site. */
const RETENTION_DAYS = 365;

/** The local date and the instant RETENTION_DAYS after an event ended. */
function deletionDue(endsAt, timeZone) {
  const at = new Date(Date.parse(endsAt) + RETENTION_DAYS * 86_400_000);
  return { at, on: splitEventDateTime(at.toISOString(), timeZone).date };
}

/**
 * When a conference ends: the midnight after its last event day, on its own
 * clock. Null for a site with no event days, or when a day or the time zone
 * cannot be read, because one unreadable date could be the last one.
 *
 * @param {object} eventConfig
 * @returns {{ lastDay: string, endsAt: string }|null} endsAt is an ISO instant
 */
function conferenceEnd(eventConfig) {
  const days = Array.isArray(eventConfig?.days) ? eventConfig.days.map((day) => day?.date) : [];
  if (days.length === 0 || !days.every(isCalendarDate)) return null;
  const lastDay = [...days].sort().at(-1);
  const next = new Date(`${lastDay}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const midnight = resolveEventDateTime(next.toISOString().slice(0, 10), '00:00', eventConfig.timezone);
  if (midnight.status === 'invalid') return null;
  // Some zones change their clocks at midnight. The later reading never cuts the day short.
  const instant = midnight.instant ?? midnight.candidates?.[1].instant ?? new Date(next.getTime() - midnight.offsetBefore * 60_000);
  return { lastDay, endsAt: instant.toISOString() };
}

/**
 * When the deletion a year after a conference was turned on for this site
 * (`config/event.conferenceDeletionSince`), or null while it is off. The admin
 * panel cannot set it.
 *
 * @returns {number|null} milliseconds
 */
function conferenceDeletionSince(eventConfig) {
  const since = Date.parse(eventConfig?.conferenceDeletionSince);
  return Number.isFinite(since) ? since : null;
}

/**
 * Whether the site's team signs in with an emailed code on a read-only site.
 * It does on a site that deletes its attendee data after the event, because
 * the Owners download that data first, and not every Owner has a Google
 * account. A read-only demo sends no codes.
 */
function teamSignsInWhenClosed(eventConfig) {
  return conferenceDeletionSince(eventConfig) !== null || accountsDeletedOn(eventConfig) !== null;
}

module.exports = { teamSignsInWhenClosed, RETENTION_DAYS, conferenceEnd, conferenceDeletionSince, deletionDue };

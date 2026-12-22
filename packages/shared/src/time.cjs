'use strict';

/**
 * Event-timezone wall-clock helpers ("Session time helpers" row).
 *
 * Replaces the intentional ESM/CJS duplicate pair from the reference
 * implementation (frontend calendar utils + backend helpers) with one
 * config-driven implementation. Every function takes the event config as
 * input; nothing here knows any event's dates or timezone.
 *
 * A session's clock is always read on its assigned day (`dayId`), the day staff
 * see and edit. A date inside a stored datetime is never used.
 */

// The public site's first paint needs only nowInZone (config/lifecycle.cjs),
// so it lives in its own module and the rest of this one stays out of it.
const { nowInZone, zonedDateTime } = require('./zoneClock.cjs');

// The 12-hour clock shape older sessions hold:
// hour 1-12, optional minutes 00-59, AM/PM. Out-of-range values ("12:99 AM",
// "25:00 PM") are rejected rather than best-effort coerced.
const CLOCK_TIME_RE = /^(?:1[0-2]|[1-9])(?::[0-5]\d)?\s*(AM|PM)$/i;
// Strict full-ISO datetime: date + T + HH:MM with optional :SS, end-anchored
// so trailing garbage fails closed, with field ranges enforced (month 01-12,
// day 01-31, hour 00-23, minute/second 00-59). Date-only values are
// deliberately rejected (fail closed) — see module doc.
const ISO_DATETIME_RE =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;

/**
 * Look up a configured event day by its stable id.
 *
 * @param {{ days?: Array<{id: string, date: string}> }} eventConfig
 * @param {string} dayId
 * @returns {{id: string, date: string, startTime?: string, endTime?: string} | null}
 */
function getDay(eventConfig, dayId) {
  if (!eventConfig || !Array.isArray(eventConfig.days)) return null;
  return eventConfig.days.find((d) => d && d.id === dayId) || null;
}

/**
 * True when a configured day's endTime has passed on the event's wall clock.
 * Fails closed on an unknown dayId or a day missing date/endTime. Compared
 * at minute precision (like {@link isSessionPast}): a day ending 17:00 is
 * past starting 17:01.
 *
 * @param {{ timezone?: string, days?: Array<object> }} eventConfig
 * @param {string} dayId
 * @param {Date} [now]
 * @returns {boolean}
 */
function isDayPast(eventConfig, dayId, now = new Date()) {
  if (!eventConfig || typeof eventConfig.timezone !== 'string') return false;
  const day = getDay(eventConfig, dayId);
  if (!day || typeof day.date !== 'string' || typeof day.endTime !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date) || !/^\d{2}:\d{2}$/.test(day.endTime)) return false;
  return nowInZone(eventConfig.timezone, now).slice(0, 16) > `${day.date}T${day.endTime}`;
}

/** The current stored clock shape. Legacy rows may use a 12-hour clock or a full ISO datetime. */
const TIME_24H_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/**
 * Parse a stored 24-hour time, the shared legacy 12-hour grammar, or a full
 * ISO datetime to minutes after midnight. A number gives the server's
 * session checks and the admin's schedule warnings one canonical basis for
 * both validity and chronological comparison.
 */
function sessionClockMinutes(value) {
  if (typeof value !== 'string') return null;
  const clock = value.trim();
  if (TIME_24H_RE.test(clock)) {
    const [hour, minute] = clock.split(':').map(Number);
    return hour * 60 + minute;
  }
  // The date is not part of the clock; seconds, when present, are ignored.
  if (ISO_DATETIME_RE.test(clock)) {
    const [hour, minute] = clock.slice(11, 16).split(':').map(Number);
    return hour * 60 + minute;
  }
  if (!CLOCK_TIME_RE.test(clock)) return null;
  const match = clock.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  const period = match[3].toUpperCase();
  if (period === 'PM' && hour !== 12) hour += 12;
  if (period === 'AM' && hour === 12) hour = 0;
  return hour * 60 + minute;
}

/** "YYYY-MM-DD" one calendar day later, UTC-safe (no local-timezone DST). */
function rollDateForward(dateStr) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const next = new Date(Date.UTC(y, mo - 1, d + 1));
  return next.toISOString().slice(0, 10);
}

/**
 * A stored session time as "HH:MM". Older sessions hold "3:15 PM" or a full
 * datetime, which the save checks still accept (issue #2205); a datetime's
 * own date is not used, because `dayId` names the day. Anything else comes
 * back as it was. Compare and group sessions by this, never by the raw text.
 */
function clock24(value) {
  const minutes = sessionClockMinutes(value);
  if (minutes === null) return value;
  return [Math.floor(minutes / 60), minutes % 60].map((part) => String(part).padStart(2, '0')).join(':');
}

/** Orders two sessions by start time, in any stored clock shape. One with no start comes first. */
function compareStartTimes(a, b) {
  return String(clock24(a?.startTime) ?? '').localeCompare(String(clock24(b?.startTime) ?? ''));
}

/**
 * Resolve a session's start/end to real Date instants on the event's wall
 * clock: `{ start, end, startDate, endDate }` (the last two are the
 * event-local "YYYY-MM-DD" the instant falls on — `endDate` rolls forward a
 * calendar day for a midnight-crossing session). `start`/`startDate` are
 * null when the day or start time cannot be resolved; `end`/`endDate` are
 * null when only the end is missing or malformed. This is the one place
 * that resolves a session's wall clock to instants — display formatting
 * (apps/web lib/sessionTime.js) and calendar entries (ics.cjs) both build on it, so a
 * DST or midnight-rollover fix here reaches both.
 */
function resolveSessionInstants(eventConfig, session) {
  const timeZone = eventConfig?.timezone;
  const day = getDay(eventConfig, session?.dayId);
  if (!day || typeof timeZone !== 'string') {
    return { start: null, end: null, startDate: null, endDate: null };
  }

  const startTime = clock24(session.startTime);
  const endTime = clock24(session.endTime);
  const start = zonedDateTime(day.date, startTime, timeZone);
  if (!start) return { start: null, end: null, startDate: null, endDate: null };
  let end = zonedDateTime(day.date, endTime, timeZone);
  // A session ending after midnight ("23:30"–"00:15") resolves its wall
  // clock on the *next* calendar day — roll both the instant and the ISO
  // date forward one day so callers never see the session end before it
  // starts.
  let endDate = day.date;
  if (end && end <= start) {
    const rolled = zonedDateTime(rollDateForward(day.date), endTime, timeZone);
    if (rolled) {
      end = rolled;
      endDate = rollDateForward(day.date);
    }
  }
  return { start, end, startDate: day.date, endDate: end ? endDate : null };
}

/**
 * True when the session's end is before `now`, by the same day and clock the
 * schedule shows. This opens session materials to attendees, so it returns
 * false when the day is not configured or either time cannot be read. The
 * start is needed because it shows whether the end is after midnight.
 *
 * Whole minutes are compared: a session ending 17:00 is past from 17:01.
 *
 * @param {{ timezone?: string, days?: Array<object> }} eventConfig
 * @param {{ dayId?: string, startTime?: string, endTime?: string }} session
 * @param {Date} [now]
 * @returns {boolean}
 */
function isSessionPast(eventConfig, session, now = new Date()) {
  const { end } = resolveSessionInstants(eventConfig, session);
  if (!end) return false;
  return Math.floor(now.getTime() / 60_000) > Math.floor(end.getTime() / 60_000);
}

module.exports = {
  clock24,
  compareStartTimes,
  resolveSessionInstants,
  nowInZone,
  getDay,
  isSessionPast,
  isDayPast,
  CLOCK_TIME_RE,
  ISO_DATETIME_RE,
  sessionClockMinutes,
};

'use strict';

const DATE_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const TIME_24H_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

// A schedule reads one zone for every row, so the last zone's formatter is kept.
let lastZone;
let formatter;
function formatterFor(timezone) {
  if (!formatter || timezone !== lastZone) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hour12: false,
    });
    lastZone = timezone;
  }
  return formatter;
}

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
  const parts = formatterFor(timezone).formatToParts(now).reduce((acc, p) => {
    if (p.type !== 'literal') acc[p.type] = p.value;
    return acc;
  }, {});
  // Some ICU builds render midnight as "24" in hour12:false mode.
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return `${parts.year}-${parts.month}-${parts.day}T${hour}:${parts.minute}:${parts.second}`;
}

// The UTC-ms value whose fields equal `instant`'s wall clock in `timeZone`.
function wallClockAsUtcMs(instant, timeZone) {
  return Date.parse(`${nowInZone(timeZone, instant)}Z`);
}

/**
 * Resolve an event-local wall clock ("YYYY-MM-DD" + 24h "HH:MM") to the Date
 * instant it names in an IANA timezone. Returns null on any malformed input,
 * unknown zone, or a wall clock that does not exist in that zone — callers
 * render a "to be announced" state instead.
 *
 * Two-pass offset search so wall clocks on either side of a DST transition
 * resolve with the offset actually in force at that moment. A wall clock
 * inside a "spring forward" gap (e.g. 2:30 AM on the transition day in
 * America/New_York, where the clock jumps from 2:00 to 3:00) has no real
 * instant to resolve to — the search still returns *some* instant, but
 * rendering it back in the zone yields a different wall clock than the one
 * requested. Detect that mismatch and fail soft rather than silently
 * returning a session at the wrong time.
 *
 * Lifecycle boundaries use `preferEarlier` so a repeated wall clock takes
 * effect the first time it occurs.
 */
function zonedDateTime(dateStr, timeStr, timeZone, { preferEarlier = false } = {}) {
  if (typeof dateStr !== 'string' || !DATE_RE.test(dateStr)) return null;
  if (typeof timeStr !== 'string' || !TIME_24H_RE.test(timeStr)) return null;
  if (typeof timeZone !== 'string' || !timeZone) return null;

  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  const wallMs = Date.UTC(y, mo - 1, d, h, mi);
  // Date.UTC normalizes out-of-range components instead of rejecting them
  // (e.g. 2026-02-30 silently becomes March 2) — check the round trip so an
  // impossible calendar date fails soft here rather than resolving to a
  // different day than the one requested.
  const normalized = new Date(wallMs);
  if (
    normalized.getUTCFullYear() !== y ||
    normalized.getUTCMonth() !== mo - 1 ||
    normalized.getUTCDate() !== d
  ) {
    return null;
  }

  try {
    if (preferEarlier) {
      // Try the offset from the preceding date before trying the current offset.
      // Round-trip the result so a skipped minute still has no instant.
      const preceding = new Date(wallMs);
      preceding.setUTCDate(preceding.getUTCDate() - 1);
      const precedingOffset = wallClockAsUtcMs(preceding, timeZone) - preceding.getTime();
      const candidate = new Date(wallMs - precedingOffset);
      if (wallClockAsUtcMs(candidate, timeZone) === wallMs) return candidate;
    }
    // offset(t) = wallClockAsUtcMs(t) − t; find utc with utc + offset(utc) = wall.
    const guess = wallMs - (wallClockAsUtcMs(new Date(wallMs), timeZone) - wallMs);
    const utcMs = wallMs - (wallClockAsUtcMs(new Date(guess), timeZone) - guess);
    const resolved = new Date(utcMs);
    if (wallClockAsUtcMs(resolved, timeZone) !== wallMs) return null;
    return resolved;
  } catch {
    // Invalid IANA zone name in config — fail soft, never throw in render.
    return null;
  }
}

// An evening that runs past midnight counts as the day it started (#2454), so
// a new date opens at 4:00 AM on the event's clock: after the latest party and
// before the earliest doors.
const DAY_OPENS = '04:00';

/**
 * The event day a moment belongs to: the latest day that has opened, or the
 * first day before the event. So a one-day event admits a ticket once, also
 * after midnight or when a badge is collected the evening before.
 *
 * A day opens at DAY_OPENS, not at its start time, because people arrive
 * before the start; a day that starts earlier opens at its start. A second
 * day on one date (a main day and an evening event, #1994) opens when the day
 * before it ends. An event without days uses the calendar date.
 *
 * @param {string} local the moment on the event's clock, YYYY-MM-DDTHH:MM, with or without seconds
 * @param {Array<{ id?: string, date?: string, startTime?: string, endTime?: string }>} days in time order, each with a date
 * @returns {{ opens: string, id: string|null, current: boolean }} `opens`: when it opens, YYYY-MM-DDTHH:MM, or the date for an event without days. `current`: whether that day is under way, so no later date has opened
 */
function openDayAt(local, days) {
  const opened = days.map((day, i) => {
    const time = days[i - 1]?.date === day.date ? days[i - 1].endTime : day.startTime < DAY_OPENS ? day.startTime : DAY_OPENS;
    return { opens: `${day.date}T${time}`, id: day.id ?? null, date: day.date };
  });
  const day = opened.filter(({ opens }) => opens <= local).at(-1);
  if (!day) return { opens: opened[0]?.opens ?? local.slice(0, 10), id: opened[0]?.id ?? null, current: false };
  // Before DAY_OPENS the clock still belongs to the date before.
  const date = local.slice(0, 10);
  const running = local.slice(11, 16) < DAY_OPENS
    ? new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : date;
  return { opens: day.opens, id: day.id, current: running <= day.date };
}

module.exports = { nowInZone, openDayAt, wallClockAsUtcMs, zonedDateTime };

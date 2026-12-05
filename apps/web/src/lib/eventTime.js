// Event-timezone display helpers for schedule surfaces (issue #16).
//
// `shared/time` (packages/shared) owns the lifecycle clock: a 12-hour
// "3:15 PM" grammar plus naive-ISO lexicographic compares for embargo gates.
// Published cmsSchedule docs store 24-hour "HH:MM" wall-clock strings, which
// that grammar rejects by design — so display formatting lives here instead:
// resolve day date + wall clock to a real instant in the configured IANA
// zone, then let Intl render it back in that same zone. Nothing in this
// module knows any event's dates or timezone (event-neutrality);
// `getDay` is reused from the shared workspace package.
import { getDay } from 'shared/time';

const DATE_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const TIME_24H_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

// The default keeps the existing English display and wall-clock arithmetic.
const DISPLAY_LOCALE = 'en-US';

// Each display format keeps its last zone. A schedule usually renders one
// zone for every row, and switching events should not grow the cache.
function formatterForZone(locale, options) {
  let lastZone;
  let formatter;
  return (timeZone) => {
    if (!formatter || timeZone !== lastZone) {
      formatter = new Intl.DateTimeFormat(locale, { timeZone, ...options });
      lastZone = timeZone;
    }
    return formatter;
  };
}

const wallClockFormatter = formatterForZone(DISPLAY_LOCALE, {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const clockFormatter = formatterForZone(DISPLAY_LOCALE, {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const spanishClockFormatter = formatterForZone('es', { hour: 'numeric', minute: '2-digit' });
const datelineFormatter = formatterForZone(DISPLAY_LOCALE, {
  year: 'numeric', month: 'long', day: 'numeric',
});

function dateTimeFields(formatter, instant) {
  const fields = {};
  for (const { type, value } of formatter.formatToParts(instant)) {
    if (type !== 'literal') fields[type] = value;
  }
  return fields;
}

// The UTC-ms value whose fields equal `instant`'s wall clock in `timeZone`.
function wallClockAsUtcMs(instant, timeZone) {
  const p = dateTimeFields(wallClockFormatter(timeZone), instant);
  // Some ICU builds render midnight as "24" in hour12:false mode.
  const hour = p.hour === '24' ? '00' : p.hour;
  return Date.UTC(+p.year, +p.month - 1, +p.day, +hour, +p.minute, +p.second);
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
 */
export function zonedDateTime(dateStr, timeStr, timeZone) {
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

function clockParts(instant, timeZone) {
  const p = dateTimeFields(clockFormatter(timeZone), instant);
  return { clock: `${p.hour}:${p.minute}`, period: p.dayPeriod ?? '' };
}

/** Short zone name ("EDT", or "GMT+5:30" where no abbreviation exists). */
export function zoneLabel(timeZone, instant = new Date()) {
  try {
    return (
      new Intl.DateTimeFormat(DISPLAY_LOCALE, {
        timeZone,
        timeZoneName: 'short',
      })
        .formatToParts(instant)
        .find((part) => part.type === 'timeZoneName')?.value ?? null
    );
  } catch {
    return null;
  }
}

/**
 * Resolve a session's start/end to real Date instants on the event's wall
 * clock: `{ start, end, startDate, endDate }` (the last two are the
 * event-local "YYYY-MM-DD" the instant falls on — `endDate` rolls forward a
 * calendar day for a midnight-crossing session). `start`/`startDate` are
 * null when the day or start time cannot be resolved; `end`/`endDate` are
 * null when only the end is missing or malformed. This is the one place
 * that resolves a session's wall clock to instants — display formatting
 * (below) and calendar export (utils/calendar.js) both build on it, so a
 * DST or midnight-rollover fix here reaches both.
 */
export function resolveSessionInstants(eventConfig, session) {
  const timeZone = eventConfig?.timezone;
  const day = getDay(eventConfig, session?.dayId);
  if (!day || typeof timeZone !== 'string') {
    return { start: null, end: null, startDate: null, endDate: null };
  }

  const start = zonedDateTime(day.date, session.startTime, timeZone);
  if (!start) return { start: null, end: null, startDate: null, endDate: null };
  let end = zonedDateTime(day.date, session.endTime, timeZone);
  // A session ending after midnight ("23:30"–"00:15") resolves its wall
  // clock on the *next* calendar day — roll both the instant and the ISO
  // date forward one day so callers never see the session end before it
  // starts.
  let endDate = day.date;
  if (end && end <= start) {
    const rolled = zonedDateTime(rollDateForward(day.date), session.endTime, timeZone);
    if (rolled) {
      end = rolled;
      endDate = rollDateForward(day.date);
    }
  }
  return { start, end, startDate: day.date, endDate: end ? endDate : null };
}

/**
 * A session's time range on the event's wall clock, ready to render:
 * `{ startIso, startLabel, endIso, endLabel, zone, endZone }`; `zone` is
 * the start's and `endZone` the end's, which differ across a clock change. The shared AM/PM
 * period appears once, on the end ("9:30–10:00 AM"); ranges that cross
 * noon carry it on both sides ("11:30 AM–1:00 PM"). ISO strings are
 * event-local naive datetimes for <time dateTime>. Null when the session's
 * day or start time cannot be resolved; endIso/endLabel are null when only
 * the end is missing or malformed.
 */
export function formatSessionTimeRange(eventConfig, session, language) {
  const timeZone = eventConfig?.timezone;
  const { start, end, startDate, endDate } = resolveSessionInstants(eventConfig, session);
  if (!start) return null;

  if (language === 'es') {
    const clock = spanishClockFormatter(timeZone);
    return {
      startIso: `${startDate}T${session.startTime}`,
      startLabel: clock.format(start),
      endIso: end ? `${endDate}T${session.endTime}` : null,
      endLabel: end ? clock.format(end) : null,
      zone: zoneLabel(timeZone, start),
      endZone: end ? zoneLabel(timeZone, end) : null,
    };
  }

  const s = clockParts(start, timeZone);
  const e = end ? clockParts(end, timeZone) : null;
  const samePeriod = e !== null && s.period === e.period;

  return {
    startIso: `${startDate}T${session.startTime}`,
    startLabel: samePeriod ? s.clock : `${s.clock} ${s.period}`.trim(),
    endIso: end ? `${endDate}T${session.endTime}` : null,
    endLabel: e ? `${e.clock} ${e.period}`.trim() : null,
    zone: zoneLabel(timeZone, start),
    endZone: end ? zoneLabel(timeZone, end) : null,
  };
}

/**
 * A session's START on its own: `{ startIso, startLabel }`, with the AM/PM
 * always carried. Null where the session's day or start time cannot be
 * resolved.
 *
 * formatSessionTimeRange drops the period from the start of a range that
 * does not cross noon ("9:30–10:00 AM"), which is right for a range and
 * wrong for a time standing alone — a schedule-grid row header reading
 * "9:00" states half a time. Asking the same formatter for a range with no
 * end is what makes the period come back, so there is still one formatter
 * and one set of rules about how a time reads.
 *
 * @param {object} eventConfig
 * @param {object} session
 * @returns {{ startIso: string, startLabel: string }|null}
 */
export function formatSessionStart(eventConfig, session, language) {
  const range = formatSessionTimeRange(eventConfig, { ...session, endTime: null }, language);
  return range ? { startIso: range.startIso, startLabel: range.startLabel } : null;
}

/** "YYYY-MM-DD" one calendar day later, UTC-safe (no local-timezone DST). */
function rollDateForward(dateStr) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const next = new Date(Date.UTC(y, mo - 1, d + 1));
  return next.toISOString().slice(0, 10);
}

/**
 * Whether a string is a real calendar date, `YYYY-MM-DD`. The shape alone is
 * not enough: '2026-13-01' has the shape and makes an invalid Date, which
 * Intl throws on — and config/event is runtime data, so it may say anything.
 *
 * @param {unknown} date
 * @returns {boolean}
 */
export function isCalendarDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number);
  const instant = new Date(Date.UTC(y, m - 1, d));
  return instant.getUTCFullYear() === y && instant.getUTCMonth() === m - 1 && instant.getUTCDate() === d;
}

/**
 * The event's dates as one range, from config/event.days: "October 15, 2026",
 * "October 15–17, 2026", "October 30 – November 1, 2026" or "December 31,
 * 2026 – January 2, 2027". Null when no day carries a date.
 *
 * The days are calendar dates, not instants, so they are formatted as the
 * wall dates they are (in UTC, so no zone can move them). The seed writes the
 * same range into the home page's When fact (scripts/lib/seed.cjs
 * eventDateRange); this is what the page shows in its place while that fact
 * is still the seed's, so a changed date never leaves a stale fact.
 *
 * @param {object} eventConfig
 * @returns {string|null}
 */
export function eventDateRangeLabel(eventConfig, language) {
  if (language === 'es') return formatEventDateRange(eventConfig?.days, eventConfig?.timezone, language);
  const dates = (Array.isArray(eventConfig?.days) ? eventConfig.days : [])
    .map((day) => day?.date)
    .filter(isCalendarDate)
    .sort();
  if (dates.length === 0) return null;
  const first = new Date(`${dates[0]}T00:00:00Z`);
  const last = new Date(`${dates[dates.length - 1]}T00:00:00Z`);
  const full = new Intl.DateTimeFormat(DISPLAY_LOCALE, {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
  if (dates[0] === dates[dates.length - 1]) return full.format(first);
  const monthDay = new Intl.DateTimeFormat(DISPLAY_LOCALE, { month: 'long', day: 'numeric', timeZone: 'UTC' });
  const sameYear = first.getUTCFullYear() === last.getUTCFullYear();
  const sameMonth = sameYear && first.getUTCMonth() === last.getUTCMonth();
  if (sameMonth) return `${monthDay.format(first)}–${last.getUTCDate()}, ${last.getUTCFullYear()}`;
  return `${(sameYear ? monthDay : full).format(first)} – ${full.format(last)}`;
}

/**
 * A configured day's date as display copy ("Thursday, October 15"),
 * evaluated on the event's wall clock. Null when unresolvable.
 */
export function formatDayDate(day, timeZone, language) {
  const instant = zonedDateTime(day?.date, '12:00', timeZone);
  if (!instant) return null;
  return new Intl.DateTimeFormat(language === 'es' ? 'es' : DISPLAY_LOCALE, {
    timeZone,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(instant);
}

/** One wall-clock "HH:MM" as AP-style parts: { clock: '9:30', period: 'a.m.' }. */
function apClock(time) {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(String(time ?? '').trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = match[2];
  if (hour > 23 || Number(minute) > 59) return null;
  if (minute === '00' && hour === 12) return { clock: 'noon', period: '' };
  if (minute === '00' && hour === 0) return { clock: 'midnight', period: '' };
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return { clock: minute === '00' ? String(twelve) : `${twelve}:${minute}`, period: hour < 12 ? 'a.m.' : 'p.m.' };
}

/**
 * A configured day's hours as reading copy: "9 a.m. to 5 p.m.",
 * "9 to 11:30 a.m.", "10 a.m. to noon". Null when either time is not a
 * wall-clock "HH:MM".
 *
 * @param {string} startTime @param {string} endTime
 * @returns {string|null}
 */
export function formatDayHours(startTime, endTime, language) {
  const start = apClock(startTime);
  const end = apClock(endTime);
  if (!start || !end) return null;
  if (language === 'es') {
    const clock = (time) => String(time).trim().padStart(5, '0');
    return `${clock(startTime)} a ${clock(endTime)}`;
  }
  const startText = start.period && start.period === end.period ? start.clock : `${start.clock} ${start.period}`.trim();
  return `${startText} to ${`${end.clock} ${end.period}`.trim()}`;
}

/**
 * The event's own start instant — the earliest configured day's start time,
 * resolved in the event's timezone — or null when it cannot be resolved (no
 * timezone, or no valid days). This deliberately matches the lifecycle
 * clock's own `validDays` (packages/shared/src/config/lifecycle.cjs)
 * fail-CLOSED rule rather than filtering: ONE malformed day invalidates the
 * whole list, rather than being dropped from it. `getEventPhase` treats a
 * partially-malformed `days` the same way — a bad day can never move the
 * in_progress/ended boundary, so it must never move the countdown's target
 * either. A per-day filter here would let the countdown count down to a day
 * the lifecycle clock does not recognize as the event's start.
 *
 * `validDays` also requires every day to carry a valid `endTime`, even
 * though only `startTime` feeds this function's own answer: a day with no
 * `endTime` is one `getEventPhase` treats as absent entirely, so it can
 * never reach `in_progress` on its own clock. Skipping that check here
 * would let the countdown resolve a target `getEventPhase` does not
 * recognize — counting down to zero and sitting there, because the phase
 * it is waiting for never arrives.
 *
 * @param {object} eventConfig
 * @returns {Date | null}
 */
export function resolveEventStart(eventConfig) {
  const timeZone = eventConfig?.timezone;
  if (typeof timeZone !== 'string' || !timeZone) return null;
  const days = eventConfig?.days;
  if (!Array.isArray(days) || days.length === 0) return null;
  for (const day of days) {
    if (!day || typeof day !== 'object') return null;
    if (typeof day.date !== 'string' || !DATE_RE.test(day.date)) return null;
    if (typeof day.startTime !== 'string' || !TIME_24H_RE.test(day.startTime)) return null;
    if (typeof day.endTime !== 'string' || !TIME_24H_RE.test(day.endTime)) return null;
  }
  const [first] = days
    .slice()
    .sort((a, b) => `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`));
  return zonedDateTime(first.date, first.startTime, timeZone);
}

/**
 * Split a duration in milliseconds into days/hours/minutes/seconds for a
 * countdown display. Negative input clamps to zero throughout rather than
 * counting down past the target — a caller ticking on a timer can render
 * one more frame after the target passes before it re-reads the event
 * phase and switches away from the countdown, and that frame must never
 * read as a negative figure.
 *
 * @param {number} msRemaining
 * @returns {{ days: number, hours: number, minutes: number, seconds: number }}
 */
export function countdownParts(msRemaining) {
  const clamped = Number.isFinite(msRemaining) ? Math.max(0, msRemaining) : 0;
  return {
    days: Math.floor(clamped / 86_400_000),
    hours: Math.floor(clamped / 3_600_000) % 24,
    minutes: Math.floor(clamped / 60_000) % 60,
    seconds: Math.floor(clamped / 1000) % 60,
  };
}

/**
 * The configured days as one dateline for the masthead nameplate (design
 * brief §2.1): "October 14–16, 2026" within a month, "October 30 – November
 * 1, 2026" across one, "December 31, 2026 – January 1, 2027" across a year.
 *
 * Runtime config/event can deliver a malformed or empty `days` array, so
 * every unresolvable date is dropped and an empty result returns null — the
 * nameplate simply renders without its dateline rather than blanking the
 * shell that wraps every route.
 *
 * The en dash is the range dash (interface guidelines: Typography); the
 * spaced form is used where either side already carries a space, which is
 * the ordinary typographic rule for a range of multi-word endpoints.
 */
export function formatEventDateRange(days, timeZone, language) {
  const instants = (Array.isArray(days) ? days : [])
    .map((day) => zonedDateTime(day?.date, '12:00', timeZone))
    .filter(Boolean)
    .sort((a, b) => a - b);
  if (instants.length === 0) return null;

  const first = instants[0];
  const last = instants[instants.length - 1];
  if (language === 'es') {
    const date = new Intl.DateTimeFormat('es', { timeZone, dateStyle: 'long' });
    return date.formatRange(first, last);
  }
  const formatter = datelineFormatter(timeZone);
  const startParts = dateTimeFields(formatter, first);
  const endParts = dateTimeFields(formatter, last);

  const startFull = `${startParts.month} ${startParts.day}, ${startParts.year}`;
  if (first.getTime() === last.getTime()) return startFull;
  if (startParts.year !== endParts.year) {
    return `${startFull} – ${endParts.month} ${endParts.day}, ${endParts.year}`;
  }
  if (startParts.month !== endParts.month) {
    return `${startParts.month} ${startParts.day} – ${endParts.month} ${endParts.day}, ${endParts.year}`;
  }
  return `${startParts.month} ${startParts.day}–${endParts.day}, ${endParts.year}`;
}

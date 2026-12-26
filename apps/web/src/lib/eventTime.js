// Event-timezone display helpers for schedule surfaces (issue #16).
//
// `shared/time` (packages/shared) owns the lifecycle clock: a 12-hour
// "3:15 PM" grammar plus naive-ISO lexicographic compares for embargo gates.
// Published cmsSchedule docs store 24-hour "HH:MM" wall-clock strings, which
// that grammar rejects by design — so display formatting lives here instead:
// resolve day date + wall clock to a real instant in the configured IANA
// zone, then let Intl render it back in that same zone. Nothing in this
// module knows any event's dates or timezone (event-neutrality). A session's
// own times are in lib/sessionTime.js, which only schedule surfaces load.

import { nowInZone, openDayAt, zonedDateTime } from 'shared/zoneClock';
import { IS_DEMO } from './demoMode.js';

export { wallClockAsUtcMs, zonedDateTime } from 'shared/zoneClock';

const DATE_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const TIME_24H_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

// The default keeps the existing English display and wall-clock arithmetic.
export const DISPLAY_LOCALE = 'en-US';

// Each display format keeps its last zone. A schedule usually renders one
// zone for every row, and switching events should not grow the cache.
export function formatterForZone(locale, options) {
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

const datelineFormatter = formatterForZone(DISPLAY_LOCALE, {
  year: 'numeric', month: 'long', day: 'numeric',
});

export function dateTimeFields(formatter, instant) {
  const fields = {};
  for (const { type, value } of formatter.formatToParts(instant)) {
    if (type !== 'literal') fields[type] = value;
  }
  return fields;
}

/** The zone this device is set to. */
export const readerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * The line that names the zone where a reader has no switch. The demo's
 * saved HTML is drawn before the reader's zone is known, so there the line
 * is as tall as the switch that may replace it.
 */
export const zoneLine = IS_DEMO
  ? { className: 'mt-xs flex items-center font-data text-caption text-text-secondary', style: { minBlockSize: 'calc(2.75rem + 2px)' } }
  : { className: 'mt-2xs font-data text-caption text-text-secondary' };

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
 * The schedule's line about its times, for a reader with no switch: the zone's
 * full name with the short one after it, because "EDT" alone says little to a
 * visitor who does not know it. Null for a zone that cannot be read.
 */
export function zoneSentence(timeZone, instant, text) {
  const short = zoneLabel(timeZone, instant);
  if (!short) return null;
  const nameIn = (locale) => {
    const named = (timeZoneName) => new Intl.DateTimeFormat(locale, { timeZone, timeZoneName })
      .formatToParts(instant).find((part) => part.type === 'timeZoneName')?.value;
    const generic = named('longGeneric');
    // UTC and the like have no everyday name, only a full one.
    const name = !generic || generic.startsWith('GMT') ? named('long') : generic;
    return !name || name === short || name.startsWith('GMT') ? short : `${name} (${short})`;
  };
  return text(`All times are shown in ${nameIn(DISPLAY_LOCALE)}.`, `Zona horaria del programa: ${nameIn('es-US')}.`);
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
 * The deadline an organizer pointed the countdown at (config/event
 * homePage.deadline, issue #1739), or null once it has passed, so the
 * countdown goes back to the event's own start.
 *
 * @param {object} eventConfig
 * @param {Date} now
 * @param {string} [language] the page's language. A Spanish page shows the
 *   Spanish name when the organizer wrote one, else the same name as English.
 * @returns {{ label: string, at: Date } | null}
 */
export function openDeadline(eventConfig, now, language) {
  const { label, labelEs, at } = eventConfig?.homePage?.deadline ?? {};
  if (typeof label !== 'string' || !label.trim() || typeof at !== 'string') return null;
  const instant = new Date(at);
  return instant > now ? { label: (language === 'es' && labelEs) || label, at: instant } : null;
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

/**
 * The day the schedule opens on when the address names none: the day under way,
 * by the rule the door uses (shared/zoneClock openDayAt), so an evening past
 * midnight is still its own day. At any other time it is the first day.
 *
 * @param {{ id: string, date?: string, startTime?: string, endTime?: string }[]} days
 * @param {string | undefined} timezone
 * @param {Date} at
 * @returns {string | null}
 */
export function openingDayId(days, timezone, at) {
  const first = days[0]?.id ?? null;
  try {
    const day = openDayAt(nowInZone(timezone, at), days.filter(({ date }) => date));
    return day.current ? day.id : first;
  } catch {
    // A time zone nobody can read must not stop the page.
    return first;
  }
}

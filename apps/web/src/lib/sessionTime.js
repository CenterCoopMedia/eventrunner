// A session's own times on the event's wall clock: its instants, its range
// and its start. Only schedule and session surfaces load this module, so it
// stays out of the public first paint. The zone and date rules it builds on
// are in lib/eventTime.js. The stored clock grammar and the instants are the
// shared package's, which the save checks and the calendar address use too.
import { dayLabel } from 'shared/dayLabel';
import { clock24, compareStartTimes, resolveSessionInstants } from 'shared/time';
import { DISPLAY_LOCALE, dateTimeFields, formatDayHours, formatterForZone, zoneLabel } from './eventTime.js';

export { clock24, compareStartTimes, resolveSessionInstants };

const clockFormatter = formatterForZone(DISPLAY_LOCALE, {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const spanishClockFormatter = formatterForZone('es', { hour: 'numeric', minute: '2-digit' });

// Only a reader's own zone can put a session on another date than its day's
// head, so only that view names the weekday (issue #1733).
const weekdayFormatter = formatterForZone(DISPLAY_LOCALE, { weekday: 'short' });
const spanishWeekdayFormatter = formatterForZone('es', { weekday: 'short' });
const dateFormatter = formatterForZone('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });

/** The weekday to put before a time, or null while its date is `known`. */
function otherDay(instant, timeZone, known, language) {
  if (dateFormatter(timeZone).format(instant) === known) return null;
  return (language === 'es' ? spanishWeekdayFormatter : weekdayFormatter)(timeZone).format(instant);
}

function clockParts(instant, timeZone) {
  const p = dateTimeFields(clockFormatter(timeZone), instant);
  return { clock: `${p.hour}:${p.minute}`, period: p.dayPeriod ?? '' };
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
 *
 * With `eventConfig.displayTimezone` (lib/scheduleZone.js) the labels are on
 * that zone's clock and the ISO strings name the instant. A start on another
 * date than the session's day opens with its weekday ("Wed 11:30 PM"), and
 * so does an end on another date than its start.
 */
export function formatSessionTimeRange(eventConfig, session, language) {
  const timeZone = eventConfig?.timezone;
  const { start, end, startDate, endDate } = resolveSessionInstants(eventConfig, session);
  if (!start) return null;
  const shownZone = eventConfig.displayTimezone;
  if (shownZone) return rangeInZone(shownZone, { start, end, startDate }, language);

  if (language === 'es') {
    const clock = spanishClockFormatter(timeZone);
    return {
      startIso: `${startDate}T${clock24(session.startTime)}`,
      startLabel: clock.format(start),
      endIso: end ? `${endDate}T${clock24(session.endTime)}` : null,
      endLabel: end ? clock.format(end) : null,
      zone: zoneLabel(timeZone, start),
      endZone: end ? zoneLabel(timeZone, end) : null,
    };
  }

  const s = clockParts(start, timeZone);
  const e = end ? clockParts(end, timeZone) : null;
  const samePeriod = e !== null && s.period === e.period;

  return {
    startIso: `${startDate}T${clock24(session.startTime)}`,
    startLabel: samePeriod ? s.clock : `${s.clock} ${s.period}`.trim(),
    endIso: end ? `${endDate}T${clock24(session.endTime)}` : null,
    endLabel: e ? `${e.clock} ${e.period}`.trim() : null,
    zone: zoneLabel(timeZone, start),
    endZone: end ? zoneLabel(timeZone, end) : null,
  };
}

function rangeInZone(timeZone, { start, end, startDate }, language) {
  const startDay = otherDay(start, timeZone, startDate, language);
  const endDay = end ? otherDay(end, timeZone, dateFormatter(timeZone).format(start), language) : null;
  const clock = (instant) => {
    if (language === 'es') return { clock: spanishClockFormatter(timeZone).format(instant), period: '' };
    return clockParts(instant, timeZone);
  };
  const s = clock(start);
  const e = end ? clock(end) : null;
  const startZone = zoneLabel(timeZone, start);
  const endZone = end ? zoneLabel(timeZone, end) : null;
  // The reader's clocks can change inside a session. The zone after the
  // range is then the end's, and the start carries its own.
  const changes = Boolean(endZone) && endZone !== startZone;
  const shared = e && !changes && !endDay && s.period === e.period;
  const label = (...parts) => parts.filter(Boolean).join(' ');
  return {
    startIso: start.toISOString(),
    startDay,
    startLabel: label(startDay, s.clock, shared ? '' : s.period, changes ? startZone : ''),
    endIso: end ? end.toISOString() : null,
    endLabel: e ? label(endDay, e.clock, e.period) : null,
    zone: endZone ?? startZone,
    endZone,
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
 * @returns {{ startIso: string, startLabel: string, startDay?: string }|null}
 *   `startDay` is the weekday that opens `startLabel`, if one does.
 */
export function formatSessionStart(eventConfig, session, language) {
  const range = formatSessionTimeRange(eventConfig, { ...session, endTime: null }, language);
  return range ? { startIso: range.startIso, startLabel: range.startLabel, ...(range.startDay ? { startDay: range.startDay } : null) } : null;
}

/**
 * What a day is called on the public schedule: its label, with its hours
 * when another day has the same date (a main day and an evening event,
 * issue 1994), so two parts of one date read apart. A day with no label is
 * called by its hours.
 */
export function publicDayName(day, days, language) {
  const label = dayLabel(day?.label, language).trim();
  const shared = days.some((other) => other !== day && other?.date === day?.date);
  const hours = shared || !label ? formatDayHours(day?.startTime, day?.endTime, language) : null;
  return [label, hours].filter(Boolean).join(' · ');
}

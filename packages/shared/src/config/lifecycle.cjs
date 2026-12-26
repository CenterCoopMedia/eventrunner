'use strict';

/**
 * Event lifecycle clock.
 *
 * Replaces the reference implementation's hardcoded end-date boolean with a
 * pure, total function of (config, now). Two phases are editorial rather
 * than chronological — `announcedAt` and `archivedAt` are explicit admin-set
 * timestamps because dates alone cannot express "seeded but not public" or
 * "we are done with this site".
 *
 * All config timestamps (announcedAt, archivedAt, registration.opensAt /
 * closesAt, day boundaries) are naive event-local ISO strings, truncated to
 * "YYYY-MM-DDTHH:MM", so mixed second/no-second precision cannot skew a
 * boundary. A timestamp is compared as an instant; a day boundary is compared
 * lexicographically against {@link nowInZone} output.
 *
 * Totality: any malformed or missing field degrades safely — a malformed
 * timestamp is treated as null, unparseable days[] as empty, and a missing
 * or invalid timezone yields 'draft' (a broken config is never public by
 * accident). Nothing here throws.
 */

const { nowInZone, zonedDateTime } = require('../zoneClock.cjs');

// Full naive ISO datetime, minute precision or better.
const ISO_MINUTE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^\d{2}:\d{2}$/;

/**
 * Truncate a naive ISO datetime string to "YYYY-MM-DDTHH:MM", or return
 * null when the value is not a full ISO datetime (date-only and malformed
 * values are treated as absent, never lex-compared).
 *
 * @param {*} value
 * @returns {string | null}
 */
function toMinuteIso(value) {
  if (typeof value !== 'string') return null;
  if (!ISO_MINUTE_RE.test(value)) return null;
  return value.slice(0, 16);
}

function localMinute(timezone, now) {
  if (typeof timezone !== 'string' || !timezone) return null;
  try {
    return toMinuteIso(nowInZone(timezone, now));
  } catch {
    return null;
  }
}

// When the clocks go back, a date that has passed stays passed. A time
// skipped in the spring takes effect at the first later wall-clock minute.
function reached(local, timezone, now, nowLocal) {
  const instant = zonedDateTime(local.slice(0, 10), local.slice(11), timezone, { preferEarlier: true });
  return instant ? instant <= now : nowLocal >= local;
}

/**
 * Validated day list sorted chronologically (by date, then startTime) — or
 * [] when days is missing or any entry is malformed. Sorting here means the
 * in_progress/ended boundaries never depend on the config author keeping
 * days[] in date order (validateEventConfig rejects out-of-order days, but
 * this function must not assume the config was validated). Treating a
 * partially-malformed list as empty (rather than filtering) means a bad
 * first or last day can never move the in_progress/ended boundary; the
 * event just sits in a registration phase.
 *
 * @param {object} eventConfig
 * @returns {Array<{date: string, startTime: string, endTime: string}>}
 */
function validDays(eventConfig) {
  const days = eventConfig && eventConfig.days;
  if (!Array.isArray(days) || days.length === 0) return [];
  for (const d of days) {
    if (!d || typeof d !== 'object') return [];
    if (typeof d.date !== 'string' || !DATE_RE.test(d.date)) return [];
    if (typeof d.startTime !== 'string' || !HHMM_RE.test(d.startTime)) return [];
    if (typeof d.endTime !== 'string' || !HHMM_RE.test(d.endTime)) return [];
  }
  return days
    .slice()
    .sort((a, b) => `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`));
}

/**
 * Compute the event's lifecycle phase from config and an instant.
 *
 * Evaluation table, first match wins:
 * archived, draft, ended, in_progress, registration_open,
 * registration_closed, announced (fallback).
 *
 * Null semantics: announcedAt null ⇒ draft; archivedAt null ⇒ never
 * archived; registration.opensAt null ⇒ open from announcement;
 * closesAt null ⇒ never closes on a clock; empty (or unparseable) days[]
 * ⇒ never ended / in_progress.
 *
 * @param {object} eventConfig - config/event shape (§2.2)
 * @param {Date} [now]
 * @returns {'draft'|'announced'|'registration_open'|'registration_closed'|'in_progress'|'ended'|'archived'}
 */
function getEventPhase(eventConfig, now = new Date()) {
  if (!eventConfig || typeof eventConfig !== 'object') return 'draft';

  const { timezone } = eventConfig;
  const nowLocal = localMinute(timezone, now);
  // No usable clock ⇒ no boundary is decidable; fail closed into draft.
  if (!nowLocal) return 'draft';

  const archivedAt = toMinuteIso(eventConfig.archivedAt);
  if (archivedAt !== null && reached(archivedAt, timezone, now, nowLocal)) return 'archived';

  const announcedAt = toMinuteIso(eventConfig.announcedAt);
  if (announcedAt === null || !reached(announcedAt, timezone, now, nowLocal)) return 'draft';

  const days = validDays(eventConfig);
  if (days.length > 0) {
    const first = days[0];
    const last = days[days.length - 1];
    const eventStart = `${first.date}T${first.startTime}`;
    const eventEnd = `${last.date}T${last.endTime}`;
    if (nowLocal > eventEnd) return 'ended';
    if (nowLocal >= eventStart) return 'in_progress';
  }

  const registration =
    eventConfig.registration && typeof eventConfig.registration === 'object'
      ? eventConfig.registration
      : {};
  const opensAt = toMinuteIso(registration.opensAt);
  const closesAt = toMinuteIso(registration.closesAt);

  if (closesAt !== null && reached(closesAt, timezone, now, nowLocal)) return 'registration_closed';
  if (opensAt === null || reached(opensAt, timezone, now, nowLocal)) return 'registration_open';

  return 'announced';
}

/**
 * The day the site deleted its attendee accounts (`config/event.accountsDeletedOn`,
 * issue #675), or null while the site takes people. From that day on it stores
 * no new account, ticket or import. An event day on or after it means a new
 * event on the same site, so the site takes people again.
 *
 * @param {object} eventConfig
 * @returns {string|null} YYYY-MM-DD
 */
function accountsDeletedOn(eventConfig) {
  const on = eventConfig?.accountsDeletedOn;
  if (typeof on !== 'string' || !DATE_RE.test(on) || Number.isNaN(Date.parse(on))) return null;
  const days = Array.isArray(eventConfig.days) ? eventConfig.days : [];
  return days.some((day) => typeof day?.date === 'string' && DATE_RE.test(day.date) && day.date >= on) ? null : on;
}

/** What a person who tries to sign in after that day reads. */
function accountsDeletedSentence(on, language = 'en') {
  const day = new Intl.DateTimeFormat(language, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${on}T00:00:00Z`));
  return language === 'es'
    ? `Este evento terminó y las cuentas se eliminaron el ${day}.`
    : `This event is over, and the accounts were deleted on ${day}.`;
}

const ANSWERS_CLOSED_PHASES = Object.freeze(['registration_closed', 'in_progress', 'ended', 'archived']);

/** Whether attendees can no longer save answers to the registration questions (ADR 0008). */
function registrationAnswersClosed(eventConfig, now = new Date()) {
  return ANSWERS_CLOSED_PHASES.includes(getEventPhase(eventConfig, now));
}

/**
 * Whether the public can no longer register or start a ticket order: the
 * closing date has passed or the event is over. An operator can still issue
 * complimentary tickets.
 * An event with no closing date sells tickets on its own days too, which is why
 * this is not registrationAnswersClosed. The date also counts on a site with no
 * announced date, because visitors can use such a site.
 */
function registrationClosed(eventConfig, now = new Date()) {
  const phase = getEventPhase(eventConfig, now);
  if (['ended', 'archived', 'registration_closed'].includes(phase)) return true;
  const closesAt = toMinuteIso(eventConfig?.registration?.closesAt);
  if (!closesAt) return false;
  const nowLocal = localMinute(eventConfig.timezone, now);
  return nowLocal !== null && reached(closesAt, eventConfig.timezone, now, nowLocal);
}

module.exports = { getEventPhase, registrationAnswersClosed, registrationClosed, accountsDeletedOn, accountsDeletedSentence };

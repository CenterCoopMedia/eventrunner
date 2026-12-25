// The back issue (design brief §2.1, the device table).
//
// "An archival treatment for a past event or a past day. Reduce the palette
// to the archive tokens. Add the 'Back issue' folio. Remove live controls.
// NEVER HIDE THE CONTENT."
//
// This module answers one question — is this a back issue? — and answers it
// from the event's own clock. Two things make one:
//
//   a past day    the day's last minute is behind the reader, and so is its
//                 last session. Yesterday's programme is still the
//                 programme; it is simply not happening again.
//   an archived   the operator set `config/event.archivedAt` and it has
//   event         passed. `getEventPhase` (shared/config) is the one place
//                 that decides that, and it is the same decision the server
//                 makes, so the site and the seam cannot disagree.
//
// Both are computed on the EVENT's wall clock, never the reader's: a
// visitor in another timezone must see the same programme as a visitor
// standing in the hall.
import { getEventPhase } from 'shared/config/lifecycle';
import { sessionCancelled } from 'shared/sessionCancelled';
import { zonedDateTime } from './eventTime.js';
import { resolveSessionInstants } from './sessionTime.js';

/** The last minute of a day, or null where the day cannot be resolved. */
function dayEnd(day, timeZone) {
  const stated =
    typeof day?.endTime === 'string' ? zonedDateTime(day?.date, day.endTime, timeZone) : null;
  // A day with no stated end runs to midnight. Ending it any earlier would
  // file a programme as an archive while people were still in the room.
  return stated ?? zonedDateTime(day?.date, '23:59', timeZone);
}

/**
 * Has this day finished?
 *
 * A session may end after the day's stated end, such as an evening reception,
 * and the day lasts until that session is over, or has begun when it has no
 * end time. A cancelled session does not hold the day open.
 *
 * @param {object} day a config/event.days entry
 * @param {object} eventConfig
 * @param {Date} [now]
 * @param {object[]} [sessions] the schedule; sessions of other days are ignored
 * @returns {boolean}
 */
export function dayHasPassed(day, eventConfig, now = new Date(), sessions = []) {
  const end = dayEnd(day, eventConfig?.timezone);
  if (end === null || end.getTime() >= now.getTime()) return false;
  return !sessions.some((session) => {
    if (!session.visible || session.dayId !== day.id || sessionCancelled(session)) return false;
    const { start, end: over } = resolveSessionInstants(eventConfig, session);
    return (over ?? start) > now;
  });
}

/**
 * Has the whole event been archived?
 *
 * @param {object} eventConfig
 * @param {Date} [now]
 * @returns {boolean}
 */
export function eventIsArchived(eventConfig, now = new Date()) {
  return getEventPhase(eventConfig, now) === 'archived';
}

/**
 * Is this day a back issue — because it has passed, or because the whole
 * event has been archived?
 *
 * @param {object} day
 * @param {object} eventConfig
 * @param {Date} [now]
 * @param {object[]} [sessions] the schedule, as in {@link dayHasPassed}
 * @returns {boolean}
 */
export function isBackIssue(day, eventConfig, now = new Date(), sessions = []) {
  return eventIsArchived(eventConfig, now) || dayHasPassed(day, eventConfig, now, sessions);
}

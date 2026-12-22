'use strict';

/**
 * What is on now and what starts next, for the home page and the light
 * version (issue #2379). Both read the published schedule, so nobody enters
 * anything for it.
 */

const { sessionCancelled } = require('./sessionCancelled.cjs');
const { compareStartTimes, nowInZone, resolveSessionInstants } = require('./time.cjs');

/**
 * `now` holds the sessions that run at `at`, in start order. `next` holds the
 * sessions that start together at the next start time of the same day, on the
 * event's own calendar. A cancelled session is in neither. A talk inside a
 * block is not listed either: the schedule shows it under its block.
 *
 * @param {{ timezone?: string, days?: object[] }} eventConfig
 * @param {object[]} sessions
 * @param {Date} [at]
 * @returns {{ now: object[], next: object[] } | null} null when no session
 *   runs and none is left that day
 */
function nowAndNext(eventConfig, sessions, at = new Date()) {
  const now = [];
  let next = [];
  let nextStart = Infinity;
  const ids = new Set(sessions.map((session) => session.id));
  const ordered = sessions
    .filter((session) => !sessionCancelled(session) && !(session.parentId !== session.id && ids.has(session.parentId)))
    .sort((a, b) => compareStartTimes(a, b) || (a.order ?? 0) - (b.order ?? 0));
  for (const session of ordered) {
    const { start, end, startDate } = resolveSessionInstants(eventConfig, session);
    if (!start) continue;
    if (start <= at) {
      if (end && at < end) now.push(session);
    } else if (startDate === nowInZone(eventConfig.timezone, at).slice(0, 10) && +start <= nextStart) {
      if (+start < nextStart) next = [];
      nextStart = +start;
      next.push(session);
    }
  }
  return now.length || next.length ? { now, next } : null;
}

module.exports = { nowAndNext };

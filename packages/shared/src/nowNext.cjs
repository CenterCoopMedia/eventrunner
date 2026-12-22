'use strict';

/**
 * What is on now and what starts next, for the home page and the light
 * version (issue #2379). Both read the published schedule, so nobody enters
 * anything for it.
 */

const { sessionCancelled } = require('./sessionCancelled.cjs');
const { compareStartTimes, nowInZone, resolveSessionInstants } = require('./time.cjs');

/**
 * The sessions either list can hold: no cancelled one, and no talk inside a
 * block. As on the schedule (apps/web scheduleGrid.js), a block is on the
 * talk's own day and is not itself inside another one.
 */
function listedSessions(sessions) {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const blockOf = (session) => {
    const block = session.parentId === session.id ? null : byId.get(session.parentId);
    return block?.dayId === session.dayId ? block : null;
  };
  return sessions.filter((session) => {
    const block = blockOf(session);
    return !sessionCancelled(session) && !(block && !blockOf(block));
  });
}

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
  const ordered = listedSessions(sessions)
    .sort((a, b) => compareStartTimes(a, b) || (a.order ?? 0) - (b.order ?? 0)
      // The built copy and the live answer can list equal sessions in another order.
      || String(a.id).localeCompare(String(b.id)));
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

module.exports = { listedSessions, nowAndNext };

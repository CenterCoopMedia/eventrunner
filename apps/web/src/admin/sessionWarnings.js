// Schedule warnings for the session editor. They never stop a save: a
// plenary can run past the day's listed end, and a room can host a session
// inside its parent block. The editor names the conflict and lets the
// organizer decide.

function overlaps(a, b) {
  return a.startTime < b.endTime && b.startTime < a.endTime;
}

function nested(a, b) {
  return (a.parentId && a.parentId === b.id) || (b.parentId && b.parentId === a.id);
}

/**
 * Other sessions in the same room at an overlapping time on the same day.
 *
 * @param {{ id: string, dayId: string, startTime: string, endTime: string, placeId: string, parentId: string }} form
 * @param {Array<{ id: string, current?: object }>} rows every session row
 * @returns {Array<{ id: string, title: string, startTime: string, endTime: string }>}
 */
export function roomClashes(form, rows) {
  if (!form.placeId || !form.dayId || !form.startTime || !form.endTime || form.startTime >= form.endTime) return [];
  return rows
    .filter((row) => row.id !== form.id && row.current)
    .map((row) => ({ id: row.id, ...row.current }))
    .filter((other) => other.placeId === form.placeId && other.dayId === form.dayId
      && other.startTime && other.endTime && overlaps(form, other) && !nested(form, other))
    .map((other) => ({ id: other.id, title: other.title || 'Untitled session', startTime: other.startTime, endTime: other.endTime }));
}

/**
 * The day's listed end when the session ends after it, otherwise null.
 *
 * @param {{ dayId: string, endTime: string }} form
 * @param {Array<{ id: string, endTime?: string }>} days config/event days
 * @returns {string|null}
 */
export function endsAfterDay(form, days) {
  const day = days.find((candidate) => candidate.id === form.dayId);
  if (!day?.endTime || !form.endTime) return null;
  return form.endTime > day.endTime ? day.endTime : null;
}

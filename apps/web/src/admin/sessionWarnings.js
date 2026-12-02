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
 * Publishing this session publishes no other session, so each other
 * session's published and draft versions are both checked; `version` says
 * which one clashes when only one does.
 *
 * @param {{ id: string, dayId: string, startTime: string, endTime: string, placeId: string, parentId: string }} form
 * @param {Array<{ id: string, live?: object|null, draft?: object|null }>} rows every session row
 * @returns {Array<{ id: string, title: string, startTime: string, endTime: string, version: 'published'|'draft'|null }>}
 */
export function roomClashes(form, rows) {
  if (!form.placeId || !form.dayId || !form.startTime || !form.endTime || form.startTime >= form.endTime) return [];
  const clashesWith = (revision, id) => Boolean(revision) && revision.placeId === form.placeId && revision.dayId === form.dayId
    && revision.startTime && revision.endTime && overlaps(form, revision) && !nested(form, { id, ...revision });
  const found = [];
  for (const row of rows) {
    if (row.id === form.id) continue;
    const live = clashesWith(row.live, row.id);
    const draft = clashesWith(row.draft, row.id);
    if (!live && !draft) continue;
    const revision = draft ? row.draft : row.live;
    const version = live && draft ? null : live ? (row.draft ? 'published' : null) : (row.live ? 'draft' : null);
    found.push({ id: row.id, title: revision.title || 'Untitled session', startTime: revision.startTime, endTime: revision.endTime, version });
  }
  return found;
}

/**
 * The warning under Room: the clashes, or why they cannot be checked yet.
 * An empty string keeps the field's live region mounted with nothing to say.
 */
export function roomWarning(form, rows, { ready, error }) {
  if (!form.placeId) return '';
  if (!ready) {
    return error
      ? 'Other sessions could not be loaded, so a room clash cannot be checked. Reconnecting.'
      : 'Checking this room against other sessions…';
  }
  const clashes = roomClashes(form, rows);
  if (clashes.length === 0) return '';
  const named = clashes.map((other) => {
    const which = other.version === 'published' ? ' (published version)' : other.version === 'draft' ? ' (unpublished draft)' : '';
    return `“${other.title}”${which} is in this room from ${other.startTime} to ${other.endTime}.`;
  });
  return `${named.join(' ')} You can still save, but the sessions will list the same room at the same time.`;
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

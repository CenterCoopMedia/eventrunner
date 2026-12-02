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
 * session's published and draft versions are both checked. `version` names
 * the version when the two differ; each clashing version is listed.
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
    const add = (revision, version) => found.push({
      id: row.id, title: revision.title || 'Untitled session', startTime: revision.startTime, endTime: revision.endTime, version,
    });
    if (live && draft && row.live.startTime === row.draft.startTime && row.live.endTime === row.draft.endTime) {
      add(row.draft, null);
      continue;
    }
    if (live) add(row.live, row.draft ? 'published' : null);
    if (draft) add(row.draft, row.live ? 'draft' : null);
  }
  return found;
}

/**
 * The warning under Room: the clashes, or why they cannot be checked yet.
 * An empty string keeps the field's live region mounted with nothing to say.
 */
export function roomWarning(form, rows, { ready, error }) {
  if (!form.placeId) return '';
  // The listeners keep their last rows after a failure, so an error after
  // the first load still means the check can miss a recent change.
  if (!ready) {
    return error
      ? 'Other sessions could not be loaded, so a room clash cannot be checked. Reconnecting.'
      : 'Checking this room against other sessions…';
  }
  const named = roomClashes(form, rows).map((other) => {
    const which = other.version === 'published' ? ' (published version)' : other.version === 'draft' ? ' (unpublished draft)' : '';
    return `“${other.title}”${which} is in this room from ${other.startTime} to ${other.endTime}.`;
  });
  const notes = named.length ? [...named, 'You can still save, but the sessions will list the same room at the same time.'] : [];
  if (error) notes.push('Other sessions could not be refreshed, so this check may miss a recent change. Reconnecting.');
  return notes.join(' ');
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

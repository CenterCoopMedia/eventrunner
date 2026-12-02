// Schedule warnings for the session editor. They never stop a save: a
// plenary can run past the day's listed end, and a room can host a session
// inside its parent block. The editor names the conflict and lets the
// organizer decide.

import { sessionClockMinutes } from 'shared/time';

// Stored sessions may hold a legacy 12-hour clock or an ISO datetime, so
// times are compared as minutes after midnight, never as strings.
function span(revision) {
  const start = sessionClockMinutes(revision.startTime);
  const end = sessionClockMinutes(revision.endTime);
  return start !== null && end !== null && start < end ? [start, end] : null;
}

function overlaps([startA, endA], [startB, endB]) {
  return startA < endB && startB < endA;
}

function nested(a, b) {
  return (a.parentId && a.parentId === b.id) || (b.parentId && b.parentId === a.id);
}

/**
 * Other sessions in the same room at an overlapping time on the same day.
 * Publishing this session publishes no other session, so each other
 * session's published and draft versions are both checked. `version` names
 * the version when the two differ; each clashing version is listed. A draft
 * parent that is published along with this session is not checked (#1572).
 *
 * @param {{ id: string, dayId: string, startTime: string, endTime: string, placeId: string, parentId: string }} form
 * @param {Array<{ id: string, live?: object|null, draft?: object|null }>} rows every session row
 * @returns {Array<{ id: string, title: string, startTime: string, endTime: string, version: 'published'|'draft'|null }>}
 */
export function roomClashes(form, rows) {
  const formSpan = span(form);
  if (!form.placeId || !form.dayId || !formSpan) return [];
  const clashesWith = (revision, id) => {
    if (!revision || revision.placeId !== form.placeId || revision.dayId !== form.dayId) return false;
    const other = span(revision);
    return Boolean(other) && overlaps(formSpan, other) && !nested(form, { id, ...revision });
  };
  const found = [];
  for (const row of rows) {
    if (row.id === form.id) continue;
    const live = clashesWith(row.live, row.id);
    const draft = clashesWith(row.draft, row.id);
    const add = (revision, version) => found.push({
      id: row.id, title: revision.title || 'Untitled session', startTime: revision.startTime, endTime: revision.endTime, version,
    });
    // One entry only when the two versions read the same; a renamed or
    // retimed draft lists both, so the published name stays findable.
    if (live && draft && span(row.live).join() === span(row.draft).join()
      && (row.live.title || '') === (row.draft.title || '')) {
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
  const dayEnd = sessionClockMinutes(day?.endTime);
  const end = sessionClockMinutes(form.endTime);
  if (dayEnd === null || end === null) return null;
  return end > dayEnd ? day.endTime : null;
}

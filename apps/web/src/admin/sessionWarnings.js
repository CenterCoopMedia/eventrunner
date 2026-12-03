// Schedule warnings for the session editor. They never stop a save: a
// plenary can run past the day's listed end, and a room can host a session
// inside its parent block. The editor names the conflict and lets the
// organizer decide.

import { sessionClockMinutes } from 'shared/time';

const DAY = 24 * 60;

/**
 * A session's [start, end] in minutes after its day's midnight, or null
 * without a start and a distinct end. Stored sessions may hold a legacy
 * 12-hour clock or an ISO datetime, so times are compared as minutes, never
 * as strings. An end before the start is on the next day ("23:30"–"00:15"),
 * as the public schedule and the schedule grid read it.
 *
 * @param {{ startTime?: string, endTime?: string }} revision
 */
export function sessionSpan(revision) {
  const start = sessionClockMinutes(revision.startTime);
  const end = sessionClockMinutes(revision.endTime);
  if (start === null || end === null || end === start) return null;
  return [start, end > start ? end : end + DAY];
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
export function roomClashes(form, rows, places) {
  const room = roomKey(form, places);
  if (!room) return [];
  return clashes(form, rows, (revision) => roomKey(revision, places) === room);
}

/**
 * The room a session is in: its configured venue place, else the location
 * attendees see, else a place that is no longer configured, else none. The
 * schedule grid draws a column for each.
 *
 * @param {{ placeId?: string, location?: string }} session
 * @param {Array<{ id: string }>} [places] config/event venue places; a
 *   placeId that is not among them gives way to the location. Without the
 *   list, a placeId is taken as configured.
 */
export function roomKey(session, places) {
  const place = session.placeId ? `place:${session.placeId}` : null;
  if (place && (!places || places.some((candidate) => candidate.id === session.placeId))) return place;
  const location = String(session.location ?? '').trim();
  return location ? `location:${location}` : place;
}

/**
 * Other sessions at an overlapping time on the same day that name one of
 * this session's speakers, checked like `roomClashes`. A speaker in a block
 * and in a talk inside that block is not a clash. Each entry adds
 * `speakerIds`, the shared speakers in this session's order.
 *
 * @param {{ id: string, dayId: string, startTime: string, endTime: string, parentId: string, speakerIds?: string[] }} form
 * @param {Array<{ id: string, live?: object|null, draft?: object|null }>} rows every session row
 */
export function speakerClashes(form, rows) {
  const own = Array.isArray(form.speakerIds) ? form.speakerIds : [];
  if (own.length === 0) return [];
  const shared = (revision) => own.filter((id) => Array.isArray(revision.speakerIds) && revision.speakerIds.includes(id));
  return clashes(form, rows, (revision) => shared(revision).length > 0, (revision) => ({ speakerIds: shared(revision) }));
}

/**
 * Every clash of one session's stored version with the others: its room or
 * one of its speakers, for the list and the schedule grid.
 *
 * @param {{ id: string, current: object }} row
 * @param {Array<object>} rows every session row
 * @returns {{ room: Array<object>, speaker: Array<object> }}
 */
export function rowClashes(row, rows, places) {
  const form = { id: row.id, ...row.current };
  return { room: roomClashes(form, rows, places), speaker: speakerClashes(form, rows) };
}

function clashes(form, rows, matches, extra = () => ({})) {
  const formSpan = sessionSpan(form);
  if (!form.dayId || !formSpan) return [];
  const clashesWith = (revision, id) => {
    if (!revision || !matches(revision) || revision.dayId !== form.dayId) return false;
    const other = sessionSpan(revision);
    return Boolean(other) && overlaps(formSpan, other) && !nested(form, { id, ...revision });
  };
  const found = [];
  for (const row of rows) {
    if (row.id === form.id) continue;
    const live = clashesWith(row.live, row.id);
    const draft = clashesWith(row.draft, row.id);
    const add = (revision, version) => found.push({
      id: row.id, title: revision.title || 'Untitled session', startTime: revision.startTime, endTime: revision.endTime, version,
      ...extra(revision),
    });
    // One entry only when the two versions read the same; a renamed or
    // retimed draft lists both, so the published name stays findable.
    // An entry's extra facts (the shared speakers) must match too, so a
    // published clash through one speaker is not hidden by a draft clash
    // through another.
    if (live && draft && sessionSpan(row.live).join() === sessionSpan(row.draft).join()
      && (row.live.title || '') === (row.draft.title || '')
      && JSON.stringify(extra(row.live)) === JSON.stringify(extra(row.draft))) {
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
 * `span` words another session's times, "from 9:00 to 10:00 AM".
 */
export function roomWarning(form, rows, { ready, error, places, span: spanText = (other) => `from ${other.startTime} to ${other.endTime}` }) {
  if (!roomKey(form, places)) return '';
  // The listeners keep their last rows after a failure, so an error after
  // the first load still means the check can miss a recent change.
  if (!ready) {
    return error
      ? 'Other sessions could not be loaded, so a room clash cannot be checked. Reconnecting.'
      : 'Checking this room against other sessions…';
  }
  const named = roomClashes(form, rows, places).map((other) => {
    const which = other.version === 'published' ? ' (published version)' : other.version === 'draft' ? ' (unpublished draft)' : '';
    return `“${other.title}”${which} is in this room ${spanText(other)}.`;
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

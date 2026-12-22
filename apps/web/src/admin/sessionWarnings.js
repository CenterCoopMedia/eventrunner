// Schedule warnings for the session editor. They never stop a save: a
// plenary can run past the day's listed end, and a room can host a session
// inside its parent block. The editor names the conflict and lets the
// organizer decide.

import { getDay, sessionClockMinutes } from 'shared/time';
import { sessionCancelled } from 'shared/sessionCancelled';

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

/**
 * A session's span in minutes on its configured day's date, so a session
 * that runs past midnight meets one early on the next configured day
 * (#1682). Minutes count the wall clock, as the schedule reads it. Null for
 * a day with no readable date; such a session is compared only with its
 * own day.
 */
function datedSpan(span, dayId, eventConfig) {
  const date = getDay(eventConfig, dayId)?.date;
  const midnight = /^\d{4}-\d{2}-\d{2}$/.test(date ?? '') ? Date.parse(`${date}T00:00:00Z`) / 60000 : NaN;
  return Number.isFinite(midnight) ? [span[0] + midnight, span[1] + midnight] : null;
}

function nested(a, b) {
  return (a.parentId && a.parentId === b.id) || (b.parentId && b.parentId === a.id);
}

/**
 * Other sessions in the same room at an overlapping time, on the same day
 * or across midnight into the next configured date.
 * Publishing this session publishes no other session, so each other
 * session's published and draft versions are both checked. `version` names
 * the version when the two differ; each clashing version is listed. A draft
 * parent that is published along with this session is checked by
 * `draftParentRoomClashes`.
 *
 * @param {{ id: string, dayId: string, startTime: string, endTime: string, placeId: string, location?: string, parentId: string }} form
 * @param {Array<{ id: string, live?: object|null, draft?: object|null }>} rows every session row
 * @param {object} eventConfig config/event, for its venue places
 * @returns {Array<{ id: string, title: string, dayId: string, startTime: string, endTime: string, version: 'published'|'draft'|null }>}
 */
export function roomClashes(form, rows, eventConfig) {
  const places = eventConfig?.venue?.places ?? [];
  const own = roomKeys(form, places);
  if (own.length === 0) return [];
  return clashes(form, rows, eventConfig, (revision) => roomKeys(revision, places).some((key) => own.includes(key)));
}

/**
 * The draft-only parent that publishing this session also publishes
 * (`publishSetForSession`), with that parent's room clashes, so a clash the
 * publish makes live is named before it happens (#1572). Null when no such
 * parent rides along or it clashes with nothing. The session itself and its
 * siblings sit inside the parent and never clash with it.
 *
 * @param {{ id: string, parentId?: string }} form
 * @param {Array<{ id: string, live?: object|null, draft?: object|null }>} rows every session row
 * @param {object} eventConfig config/event
 * @returns {{ parent: { id: string, title: string }, clashes: Array<object> }|null}
 */
export function draftParentRoomClashes(form, rows, eventConfig) {
  if (!form.parentId || form.parentId === form.id) return null;
  const parent = rows.find((row) => row.id === form.parentId);
  if (!parent || parent.live || !parent.draft) return null;
  const found = roomClashes({ ...parent.draft, id: parent.id }, rows, eventConfig).filter((clash) => clash.id !== form.id);
  return found.length ? { parent: { id: parent.id, title: parent.draft.title || 'Untitled session' }, clashes: found } : null;
}

/**
 * The room attendees see a session in: its venue place while the venue
 * lists it, else the location text, else a place the venue no longer lists
 * (Removed room), else none. The schedule grid draws a column for each.
 *
 * @param {{ placeId?: string, location?: string }} session
 * @param {Array<{ id: string }>} places config/event venue places
 */
export function shownRoomKey(session, places) {
  const placeId = session.placeId || '';
  if (placeId && places.some((place) => place.id === placeId)) return `place:${placeId}`;
  const location = String(session.location ?? '').trim();
  if (location) return `location:${location}`;
  return placeId ? `place:${placeId}` : null;
}

/**
 * Every key that puts two sessions in one room: the room attendees see, and
 * a place ID the venue no longer lists, so sessions left on one removed
 * place clash whatever location text each shows (#1692).
 */
export function roomKeys(session, places) {
  const shown = shownRoomKey(session, places);
  if (!shown) return [];
  const place = session.placeId ? `place:${session.placeId}` : null;
  return place && place !== shown ? [shown, place] : [shown];
}

/**
 * Other sessions at an overlapping time on the same day that name one of
 * this session's speakers, checked like `roomClashes`. A speaker in a block
 * and in a talk inside that block is not a clash. Each entry adds
 * `speakerIds`, the shared speakers in this session's order.
 *
 * @param {{ id: string, dayId: string, startTime: string, endTime: string, parentId: string, speakerIds?: string[] }} form
 * @param {Array<{ id: string, live?: object|null, draft?: object|null }>} rows every session row
 * @param {object} eventConfig config/event, for its day dates
 */
export function speakerClashes(form, rows, eventConfig) {
  const own = Array.isArray(form.speakerIds) ? form.speakerIds : [];
  if (own.length === 0) return [];
  const shared = (revision) => own.filter((id) => Array.isArray(revision.speakerIds) && revision.speakerIds.includes(id));
  return clashes(form, rows, eventConfig, (revision) => shared(revision).length > 0, (revision) => ({ speakerIds: shared(revision) }));
}

export function clashKey({ id, version, title, dayId, startTime, endTime, speakerIds = [] }) {
  return JSON.stringify([id, version, title, dayId, startTime, endTime, [...new Set(speakerIds)].sort()]);
}

/**
 * Every clash of one session with the others, its room or one of its
 * speakers, for the list and the schedule grid. Until a draft is published
 * the public schedule shows the published version, so both of the row's
 * versions are checked. `own` names the row's version that clashes when the
 * two differ; a clash of both versions is listed once (#1692).
 *
 * @param {{ id: string, live?: object|null, draft?: object|null, current: object }} row
 * @param {Array<object>} rows every session row
 * @param {object} eventConfig config/event
 * @returns {{ room: Array<object>, speaker: Array<object> }}
 */
export function rowClashes(row, rows, eventConfig) {
  const versions = row.live && row.draft
    ? [[row.live, 'published'], [row.draft, 'draft']]
    : [[row.current, null]];
  const found = { room: [], speaker: [] };
  const seen = { room: new Map(), speaker: new Map() };
  for (const [revision, own] of versions) {
    const form = { id: row.id, ...revision };
    const each = { room: roomClashes(form, rows, eventConfig), speaker: speakerClashes(form, rows, eventConfig) };
    for (const kind of ['room', 'speaker']) {
      for (const clash of each[kind]) {
        const key = clashKey(clash);
        const earlier = seen[kind].get(key);
        if (earlier) {
          earlier.own = null;
          continue;
        }
        const entry = { ...clash, own };
        seen[kind].set(key, entry);
        found[kind].push(entry);
      }
    }
  }
  return found;
}

/**
 * The status word for a row's clashes of one kind: "Room clash", or with
 * the row's version when only one of its versions clashes.
 *
 * @param {Array<{ own?: 'published'|'draft'|null }>} list
 * @param {string} word "Room clash" or "Speaker clash"
 */
export function clashWord(list, word) {
  if (list.length === 0) return null;
  const owns = new Set(list.map((clash) => clash.own ?? null));
  if (owns.size === 1 && owns.has('published')) return `${word} (published version)`;
  if (owns.size === 1 && owns.has('draft')) return `${word} (unpublished draft)`;
  return word;
}

function clashes(form, rows, eventConfig, matches, extra = () => ({})) {
  const formSpan = sessionSpan(form);
  if (!form.dayId || !formSpan || sessionCancelled(form)) return [];
  const formDated = datedSpan(formSpan, form.dayId, eventConfig);
  const clashesWith = (revision, id) => {
    // A cancelled session (#2274) uses no room and no speaker.
    if (!revision || sessionCancelled(revision) || !matches(revision)) return false;
    const other = sessionSpan(revision);
    if (!other || nested(form, { id, ...revision })) return false;
    if (revision.dayId === form.dayId) return overlaps(formSpan, other);
    const otherDated = datedSpan(other, revision.dayId, eventConfig);
    return Boolean(formDated && otherDated) && overlaps(formDated, otherDated);
  };
  const found = [];
  for (const row of rows) {
    if (row.id === form.id) continue;
    const live = clashesWith(row.live, row.id);
    const draft = clashesWith(row.draft, row.id);
    const add = (revision, version) => found.push({
      id: row.id, title: revision.title || 'Untitled session', dayId: revision.dayId, startTime: revision.startTime, endTime: revision.endTime, version,
      ...extra(revision),
    });
    // One entry only when the two versions read the same; a renamed or
    // retimed draft lists both, so the published name stays findable.
    // An entry's extra facts (the shared speakers) must match too, so a
    // published clash through one speaker is not hidden by a draft clash
    // through another.
    if (live && draft && row.live.dayId === row.draft.dayId && sessionSpan(row.live).join() === sessionSpan(row.draft).join()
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
export function roomWarning(form, rows, { ready, error, eventConfig, span: spanText = (other) => `from ${other.startTime} to ${other.endTime}` }) {
  if (roomKeys(form, eventConfig?.venue?.places ?? []).length === 0) return '';
  // The listeners keep their last rows after a failure, so an error after
  // the first load still means the check can miss a recent change.
  if (!ready) {
    return error
      ? 'Other sessions could not be loaded, so a room clash cannot be checked. Reconnecting.'
      : 'Checking this room against other sessions…';
  }
  const named = roomClashes(form, rows, eventConfig).map((other) => {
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

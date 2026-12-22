import { compareStartTimes } from 'shared/time';
import { formatDayDate, formatDayHours } from '../lib/eventTime.js';
import { formatSessionTimeRange } from '../lib/sessionTime.js';
import { lockEditorialId } from './editorialId.js';
import { recordStateOf } from './recordState.js';

const byTimeAndTitle = (a, b) =>
  compareStartTimes(a.current, b.current)
  || String(a.current.title ?? '').localeCompare(String(b.current.title ?? ''))
  || a.id.localeCompare(b.id);

// A session can carry a dayId that names no entry in config/event.days at
// all — an operator deleted the day, or (the exact case behind #248's
// screenshot) an environment's config/event was bootstrapped with fewer
// days than its seeded sessions cover, because a seed step that already
// found config/event skips writing it. There is no day record to read a
// label or a date from here, so this is a different case from "the day
// has no label": a plain, shared heading, never the raw dayId.
/**
 * A session's times as the admin shows them: on the event's 12-hour clock
 * where the formatter can place them, otherwise as stored. A stored end the
 * formatter cannot place (text that is not a time, a day no longer set up, a time
 * in a daylight-saving gap) is still shown, so no end time is lost.
 *
 * @param {object} eventConfig
 * @param {{ dayId?: string, startTime?: string, endTime?: string }} session
 * @returns {string}
 */
export function sessionTimeText(eventConfig, session) {
  const range = formatSessionTimeRange(eventConfig, session);
  const start = range?.startLabel ?? session.startTime;
  if (!start) return 'Time not set';
  const end = range?.endLabel ?? session.endTime;
  return end ? `${start}–${end}` : start;
}

/**
 * The public schedule lists only a session stored with visible true. A
 * published session is read from its published revision, since a draft
 * changes nothing on the site until it is published.
 *
 * @param {{ live: object|null, current: object }} row
 */
export const hiddenFromSite = (row) => (row.live ?? row.current).visible !== true;

export const UNKNOWN_DAY_LABEL = 'Not on a configured day';

/**
 * A day's heading: its own label, or its date and hours, or its position — never its
 * document id (#248). An id is an internal key, not a word an operator
 * chose, so it never reaches an admin list as the thing a day is called.
 *
 * @param {{ label?: string, date?: string }} day
 * @param {number} index position in the configured day order (0-based)
 * @param {string} [timeZone] the event's IANA timezone
 * @returns {string}
 */
export function resolveDayLabel(day, index, timeZone) {
  const label = typeof day?.label === 'string' ? day.label.trim() : '';
  if (label) return label;
  // A date can hold more than one day (#1994), so an unlabelled day is
  // named by its date and hours together.
  const date = formatDayDate(day, timeZone);
  const hours = formatDayHours(day?.startTime, day?.endTime);
  if (date) return hours ? `${date} · ${hours}` : date;
  return `Day ${index + 1}`;
}

export const NO_DAY_DATE = 'no date set yet';

/**
 * A day as a picker option names its date too (#2005): "Day 1 · Thursday,
 * March 12", so an operator choosing a day does not have to look up which
 * date a custom label means. A day without a calendar date says so. The
 * date is a calendar date, so it is read in UTC and needs no event zone.
 *
 * @param {{ label?: string, date?: string }} day
 * @param {number} index position in the configured day order (0-based)
 * @param {string} [timeZone] the event's IANA timezone
 * @returns {string}
 */
export function dayOptionLabel(day, index, timeZone) {
  const name = resolveDayLabel(day, index, timeZone);
  const date = formatDayDate(day, 'UTC');
  if (!date) return `${name} · ${NO_DAY_DATE}`;
  return name.includes(date) ? name : `${name} · ${date}`;
}

export function mergeSessionRevisions(liveDocs, draftDocs, days = [], timeZone) {
  const liveById = new Map((liveDocs ?? []).map((doc) => [doc.id, doc]));
  const draftById = new Map((draftDocs ?? []).map((doc) => [doc.id, doc]));
  const rows = [...new Set([...liveById.keys(), ...draftById.keys()])].map((id) => {
    const live = liveById.get(id) ?? null;
    const draft = draftById.get(id) ?? null;
    return { id, live, draft, current: draft ?? live, state: recordStateOf({ live, draft }) };
  });
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  const dayOrder = new Map(days.map((day, index) => [day.id, index]));
  const dayLabel = new Map(
    days.map((day, index) => [day.id, resolveDayLabel(day, index, timeZone)]),
  );
  const grouped = new Map();
  for (const row of rows) {
    const id = row.current.dayId || 'unscheduled';
    const group = grouped.get(id) ?? [];
    group.push(row);
    grouped.set(id, group);
  }

  return [...grouped.entries()]
    .sort(([a], [b]) =>
      (dayOrder.get(a) ?? Number.MAX_SAFE_INTEGER) - (dayOrder.get(b) ?? Number.MAX_SAFE_INTEGER)
      || a.localeCompare(b),
    )
    .map(([dayId, dayRows]) => {
      const top = dayRows.filter((row) => {
        const parent = rowsById.get(row.current.parentId);
        return !parent || parent.current.dayId !== dayId || parent.current.parentId;
      }).sort(byTimeAndTitle);
      const flattened = [];
      const placed = new Set();
      for (const parent of top) {
        flattened.push(parent);
        placed.add(parent.id);
        const children = dayRows
          .filter((row) => row.current.parentId === parent.id)
          .sort(byTimeAndTitle);
        for (const child of children) {
          flattened.push(child);
          placed.add(child.id);
        }
      }
      for (const row of dayRows.filter((candidate) => !placed.has(candidate.id)).sort(byTimeAndTitle)) {
        flattened.push(row);
      }
      return {
        dayId,
        label:
          dayId === 'unscheduled'
            ? 'Unscheduled'
            : dayLabel.has(dayId)
              ? dayLabel.get(dayId)
              : UNKNOWN_DAY_LABEL,
        rows: flattened,
      };
    });
}

const RESERVED_SESSION_IDS = ['mine'];

/**
 * Allocate a session id once. A later title edit keeps the id already stored
 * on the form, including one locked before a failed request.
 * `mine` is reserved for the personal schedule route.
 */
export function lockSessionId(form, taken = []) {
  const used = new Set(taken ?? []);
  for (const id of RESERVED_SESSION_IDS) used.add(id);
  const id = lockEditorialId(form?.id, form?.title, used, 'session');
  if (id === form?.id) return form;
  return { ...form, id };
}

const optional = (value) => {
  const trimmed = String(value ?? '').trim();
  return trimmed || null;
};

export function sessionFields(form) {
  return {
    ...(Object.hasOwn(form, 'translations') ? {
      translations: Object.keys(form.translations ?? {}).length ? form.translations : '__cms_delete_field__',
    } : {}),
    title: String(form.title ?? '').trim(),
    description: String(form.description ?? '').trim(),
    dayId: String(form.dayId ?? '').trim(),
    startTime: String(form.startTime ?? '').trim(),
    endTime: String(form.endTime ?? '').trim(),
    track: optional(form.track),
    placeId: optional(form.placeId),
    location: optional(form.location),
    parentId: optional(form.parentId),
    recordingUrl: optional(form.recordingUrl),
    // Stored as true or not at all (null), like the other optional fields,
    // so a cleared box and a session that never had the mark read the same,
    // and a re-import with an empty cell finds nothing to change (#332).
    materialsNotNeeded: form.materialsNotNeeded === true ? true : null,
    cancelled: form.cancelled === true ? true : null,
  };
}

export function publishSetForSession(row, rows) {
  const ids = [row.id];
  const parentId = row.current.parentId;
  if (!parentId) return ids;
  const parent = rows.find((candidate) => candidate.id === parentId);
  if (parent && !parent.live && parent.draft) ids.unshift(parent.id);
  return ids;
}

// The schedule's second axis (design brief §2.1 "Grid schedule", §4.6).
//
// The schedule has one axis in the data — time — and one in the
// configuration: `config/event.tracks`, the event's concurrent lines. This
// module turns the two into the shape a two-axis grid renders from. It is
// pure: no React, no DOM, no formatting. The renderer decides how a cell
// looks; this decides what is in it.
//
// Three facts the schedule data model carries (PR3-A), and what each one
// means here:
//
//   `config/event.tracks`  a letter and a name, listed once. THE ARRAY
//                          ORDER IS THE COLUMN ORDER. A client reorders
//                          their lines by reordering the list.
//   `session.track`        the LETTER only. A session whose letter no track
//                          defines cannot be placed in a column, so it is
//                          treated the way an untracked session is: it
//                          spans the width. That is the honest reading —
//                          "this runs across the whole event" — and it is
//                          what a plenary is.
//   `session.parentId`     a top-level session on the same day. A parent
//                          and its children read as a service and its
//                          calling points (visual story, Atlas): the child
//                          renders under its parent, in its parent's time
//                          context, never as a row of its own.
//
// The write path refuses a cycle, a second level, and a cross-day parent.
// This module still refuses them itself, because a renderer meets what is
// already stored, including documents written before those checks existed.

/**
 * The event's lines, in the order the grid draws them.
 *
 * `config/event` is runtime data a live write can replace with anything, so
 * every entry is type checked. A letter is normalized to upper case once,
 * here, and matched against `session.track` the same way — that is the one
 * place the two halves of the join have to agree. A line with no name is
 * still a line: "Line B" is the plainest name the story allows, and a mark
 * without a word beside it is a puzzle rather than a sign (§4.6).
 *
 * @param {object|null} eventConfig
 * @returns {Array<{ letter: string, name: string }>}
 */
export function resolveTracks(eventConfig) {
  const stored = Array.isArray(eventConfig?.tracks) ? eventConfig.tracks : [];
  const seen = new Set();
  const tracks = [];
  for (const track of stored) {
    const letter =
      typeof track?.letter === 'string' ? track.letter.trim().toUpperCase() : '';
    if (!letter || seen.has(letter)) continue;
    seen.add(letter);
    const name = typeof track?.name === 'string' && track.name.trim() ? track.name.trim() : '';
    tracks.push({ letter, name: name || `Line ${letter}` });
  }
  return tracks;
}

/** The event's lines as grid columns, and the column each session runs on. */
export function trackColumns(tracks) {
  return {
    columns: tracks.map((track) => ({ ...track, id: track.letter })),
    columnOf: (session) =>
      typeof session?.track === 'string' ? session.track.trim().toUpperCase() : null,
  };
}

/**
 * The rooms one day uses as grid columns, and the column each session is in.
 *
 * A session's recorded place decides its room. The location text is the
 * organizer's own wording and is never matched against place names
 * (shared/venue), so a session with only that text gets the column of its
 * text. Recorded places keep the organizer's order; the rest follow in the
 * order the day meets them. Two places with one name carry their floors.
 *
 * @param {object[]} sessions one day's sessions, calling points included
 * @param {object|null} eventConfig
 * @returns {{ columns: Array<{ id: string, name: string }>, columnOf: (session: object) => string|null }}
 */
export function roomColumns(sessions, eventConfig) {
  const stored = eventConfig?.venue?.places;
  const places = (Array.isArray(stored) ? stored : []).filter(
    (place) => typeof place?.id === 'string' && typeof place.name === 'string' && place.name.trim(),
  );
  const columnOf = (session) => {
    if (places.some((place) => place.id === session?.placeId)) return `place:${session.placeId}`;
    const text = typeof session?.location === 'string' ? session.location.trim() : '';
    return text ? `text:${text.toLowerCase()}` : null;
  };
  const used = new Map();
  for (const session of sessions) {
    const id = columnOf(session);
    if (id && !used.has(id)) used.set(id, session.location?.trim());
  }
  const rooms = places.filter((place) => used.has(`place:${place.id}`));
  const nameOf = (place) => {
    const name = place.name.trim();
    const floor = typeof place.floor === 'string' ? place.floor.trim() : '';
    const shared = rooms.some((other) => other !== place && other.name.trim() === name);
    return shared && floor ? `${name}, ${floor}` : name;
  };
  return {
    columns: [
      ...rooms.map((place) => ({ id: `place:${place.id}`, name: nameOf(place) })),
      ...[...used].filter(([id]) => id.startsWith('text:')).map(([id, name]) => ({ id, name })),
    ],
    columnOf,
  };
}

/**
 * The views a day can be read in (#1735). A grid needs a second axis: the
 * event's tracks, or at least two rooms. It reads the whole day, so searching
 * or filtering never takes the picked view away. The page and its loading
 * frame both ask here, so the control is there before the page is.
 */
export function scheduleViewOptions(daySessions, eventConfig, text) {
  return [
    { value: 'list', label: text('List', 'Lista') },
    ...(resolveTracks(eventConfig).length > 0 ? [{ value: 'track', label: text('By track', 'Por tema') }] : []),
    ...(roomColumns(daySessions, eventConfig).columns.length > 1 ? [{ value: 'room', label: text('By room', 'Por sala') }] : []),
  ];
}

/**
 * The entries a room grid places: a calling point in another room than its
 * parent stands in its own room at its own time, and names its parent. One
 * in the same room, or with no room of its own, stays under its parent.
 *
 * @param {Array<{ session: object, children: object[] }>} entries
 * @param {(session: object) => string|null} columnOf from roomColumns
 * @returns {Array<{ session: object, children: object[], parent?: object }>}
 */
export function roomEntries(entries, columnOf) {
  const elsewhere = (entry) => (child) =>
    columnOf(child) !== null && columnOf(child) !== columnOf(entry.session);
  return entries
    .flatMap((entry) => [
      { ...entry, children: entry.children.filter((child) => !elsewhere(entry)(child)) },
      ...entry.children.filter(elsewhere(entry))
        .map((child) => ({ session: child, children: [], parent: entry.session })),
    ])
    .sort((a, b) => String(a.session.startTime ?? '').localeCompare(String(b.session.startTime ?? '')));
}

/**
 * A session's parent in one day, or null when the stored shape is refused
 * (see withCallingPoints). filterEntries in scheduleView.js reads the same
 * rule.
 *
 * @param {Map<string, object>} byId the day's sessions by id
 * @returns {(session: object) => object|null}
 */
export function parentFinder(byId) {
  return (session) => {
    const id = typeof session?.parentId === 'string' ? session.parentId : null;
    if (!id || id === session.id) return null;
    const parent = byId.get(id);
    if (!parent) return null;
    const grandparent =
      typeof parent.parentId === 'string' ? byId.get(parent.parentId) : null;
    return grandparent && grandparent.id !== parent.id ? null : parent;
  };
}

/**
 * One day's sessions as top-level entries, each carrying its calling points.
 *
 * A child is a session whose `parentId` names another session in the same
 * day. Three stored shapes are refused rather than rendered: a session that
 * names itself, a session whose parent is not in this day, and a session
 * whose parent is itself a child. The first two render the session on its
 * own — the reader still sees it, which is the rule that matters. The third
 * keeps "one level deep" true in the renderer even where a stored document
 * broke it.
 *
 * Order is the caller's: pass the day already sorted (scheduleView.js
 * sortSessions), and both the entries and each entry's calling points come
 * back in that order.
 *
 * @param {object[]} sessions one day's sessions, sorted
 * @returns {Array<{ session: object, children: object[] }>}
 */
export function withCallingPoints(sessions) {
  const list = Array.isArray(sessions) ? sessions : [];
  const byId = new Map(list.map((session) => [session.id, session]));
  const parentOf = parentFinder(byId);

  const callingPoints = new Map();
  for (const session of list) {
    const parent = parentOf(session);
    if (!parent) continue;
    callingPoints.set(parent.id, [...(callingPoints.get(parent.id) ?? []), session]);
  }

  return list
    .filter((session) => !parentOf(session))
    .map((session) => ({ session, children: callingPoints.get(session.id) ?? [] }));
}

/**
 * The grid's rows: time down the left, tracks or rooms across the head.
 *
 * A row is one start time. A time can produce two rows, and the order is
 * deliberate: anything that spans the width comes first (a plenary is the
 * thing everyone is at), then the columns for that same time. Both
 * rows carry the same time in the row header, the way a printed programme
 * repeats the hour beside every entry under it.
 *
 * @param {Array<{ session: object, children: object[] }>} entries
 * @param {{ columns: Array<{ id: string }>, columnOf: (session: object) => string|null }} axis
 *   from trackColumns or roomColumns
 * @returns {Array<{
 *   key: string, time: string,
 *   span?: Array<{ session: object, children: object[] }>,
 *   cells?: Array<{ column: string, entries: Array<{ session: object, children: object[] }> }>,
 * }>}
 */
export function buildGridRows(entries, { columns, columnOf }) {
  const ids = new Set(columns.map((column) => column.id));
  // A session in no column the event defines runs across the width.
  const placeOf = (entry) => {
    const id = columnOf(entry.session);
    return ids.has(id) ? id : null;
  };
  const rows = [];
  const times = [];
  for (const entry of entries) {
    const time = String(entry.session?.startTime ?? '');
    if (!times.includes(time)) times.push(time);
  }
  for (const time of times) {
    const at = entries.filter((entry) => String(entry.session?.startTime ?? '') === time);
    const span = at.filter((entry) => placeOf(entry) === null);
    const placed = at.filter((entry) => placeOf(entry) !== null);
    if (span.length > 0) rows.push({ key: `${time}-span`, time, span });
    if (placed.length > 0) {
      rows.push({
        key: `${time}-columns`,
        time,
        cells: columns.map((column) => ({
          column: column.id,
          entries: placed.filter((entry) => placeOf(entry) === column.id),
        })),
      });
    }
  }
  return rows;
}

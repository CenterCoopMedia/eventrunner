// The schedule as a listings grid (#550): time runs across, each room is a
// line, and a session fills its line from its start to its end. It is the room
// view's data (scheduleGrid.js) in the shape the drawing needs, and like that
// module it is pure: no React, no DOM.
import { roomColumns, roomEntries } from './scheduleGrid.js';
import { clock24 } from './sessionTime.js';

/** Start times that stand side by side; a day with more goes on in a next band. */
export const STARTS_PER_BAND = 4;

/** The starts in bands of at most four, as even as they go: five are 3 and 2. */
function bandsOf(starts) {
  const bands = [];
  for (let rest = starts, left = Math.ceil(starts.length / STARTS_PER_BAND); left > 0; left -= 1) {
    const size = Math.ceil(rest.length / left);
    bands.push(rest.slice(0, size));
    rest = rest.slice(size);
  }
  return bands;
}

/**
 * @param {Array<{ session: object, children: object[] }>} entries the day's shown entries
 * @param {object|null} eventConfig
 * @returns {Array<{
 *   lines: Array<{ id: string|null, name: string|null, row: number, span: number }>,
 *   slots: Array<{ time: string, column: number, items: Array<{ entry: object, room: string|null, row: number, end: number }> }>,
 * }>} rows and columns count from one. `end` is the column line a session stops
 *   at: the first start it is over by, or the band's end. Two sessions of one
 *   room that overlap take a row each, so neither covers the other. The
 *   sessions with no room have a line with no name, the last of its band.
 */
export function listingsGrid(entries, eventConfig) {
  const { columns, columnOf } = roomColumns(entries.flatMap((entry) => [entry.session, ...entry.children]), eventConfig);
  const placed = roomEntries(entries, columnOf);
  const timeOf = (entry) => clock24(entry.session.startTime) ?? '';
  return bandsOf([...new Set(placed.map(timeOf))]).map((starts) => {
    const here = placed.filter((entry) => starts.includes(timeOf(entry)));
    const slots = starts.map((time, index) => ({ time, column: index + 1, items: [] }));
    const lines = [];
    let row = 1;
    for (const { id, name } of [...columns, { id: null, name: null }]) {
      const ends = [];
      for (const entry of here.filter(({ session }) => columnOf(session) === id)) {
        const from = starts.indexOf(timeOf(entry));
        const until = clock24(entry.session.endTime);
        let end = from + 1;
        // An end at or before its start is on the next day, so it is after every start.
        const nextDay = until && until <= starts[from];
        while (until && end < starts.length && starts[end] && (nextDay || starts[end] < until)) end += 1;
        const free = ends.findIndex((taken) => taken <= from);
        const lane = free < 0 ? ends.length : free;
        ends[lane] = end;
        slots[from].items.push({ entry, room: name, row: row + lane, end: end + 1 });
      }
      if (ends.length > 0) lines.push({ id, name, row, span: ends.length });
      row += ends.length;
    }
    return { lines, slots };
  });
}

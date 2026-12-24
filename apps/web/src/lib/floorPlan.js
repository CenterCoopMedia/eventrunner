// The schedule as a floor plan (#550): one day's rooms side by side, each with
// its sessions at the height of their start time. It is the room view's data
// (scheduleGrid.js) in the shape the drawing needs, and like that module it
// is pure: no React, no DOM.
import { roomColumns, roomEntries } from './scheduleGrid.js';
import { clock24 } from './sessionTime.js';

/** Rooms that stand side by side; a day with more gets a second row. */
export const ROOMS_PER_FLOOR = 4;

/** The rooms in rows of at most four, as even as they go: five are 3
 * and 2. A search can leave only sessions with no room: that is one row too. */
function floorsOf(rooms) {
  const floors = [];
  for (let rest = rooms, left = Math.max(1, Math.ceil(rooms.length / ROOMS_PER_FLOOR)); left > 0; left -= 1) {
    const size = Math.ceil(rest.length / left);
    floors.push(rest.slice(0, size));
    rest = rest.slice(size);
  }
  return floors;
}

/**
 * @param {Array<{ session: object, children: object[] }>} entries the day's shown entries
 * @param {object|null} eventConfig
 * @returns {Array<{
 *   rows: number,
 *   times: Array<{ time: string, row: number, session: object }>,
 *   rooms: Array<{ id: string, name: string, items: Array<{ entry: object, row: number }> }>,
 *   open: Array<{ entry: object, row: number }>,
 * }>} one per row of rooms. A row number counts from one. Two sessions of
 *   one room at one time take two rows, so neither covers the other. `open`
 *   holds the sessions with no room; they are with the first row of rooms.
 */
export function floorPlan(entries, eventConfig) {
  const { columns, columnOf } = roomColumns(entries.flatMap((entry) => [entry.session, ...entry.children]), eventConfig);
  const placed = roomEntries(entries, columnOf);
  const timeOf = (entry) => clock24(entry.session.startTime) ?? '';
  return floorsOf(columns).map((columnsHere, floor) => {
    const inRoom = (id) => placed.filter((entry) => columnOf(entry.session) === id);
    const rooms = columnsHere.map((column) => ({ ...column, entries: inRoom(column.id), items: [] }));
    const openEntries = floor === 0 ? inRoom(null) : [];
    const open = [];
    const times = [];
    let row = 1;
    const here = placed.filter((entry) => openEntries.includes(entry) || rooms.some((room) => room.entries.includes(entry)));
    for (const time of new Set(here.map(timeOf))) {
      const at = (list) => list.filter((entry) => timeOf(entry) === time);
      times.push({ time, row, session: at(here)[0].session });
      for (const entry of at(openEntries)) open.push({ entry, row: row++ });
      const taken = rooms.map((room) => {
        const list = at(room.entries);
        list.forEach((entry, index) => room.items.push({ entry, row: row + index }));
        return list.length;
      });
      row += Math.max(0, ...taken);
    }
    return { rows: row - 1, times, rooms: rooms.map(({ id, name, items }) => ({ id, name, items })), open };
  });
}

import { describe, expect, it } from 'vitest';
import { floorPlan } from './floorPlan.js';

const entry = (id, startTime, location = '', children = []) => ({ session: { id, title: `[Fixture] ${id}`, startTime, location }, children });
const rooms = (floor) => floor.rooms.map((room) => [room.name, room.items.map(({ entry: { session }, row }) => `${session.id}@${row}`)]);

describe('floorPlan (issue 550)', () => {
  it('puts each session at the row of its start time, under its room', () => {
    const [floor, ...rest] = floorPlan([entry('a', '09:00', 'Hall'), entry('b', '10:00', 'Hall'), entry('c', '10:00', 'Lab')], {});
    expect(rest).toEqual([]);
    expect(rooms(floor)).toEqual([['Hall', ['a@1', 'b@2']], ['Lab', ['c@2']]]);
    expect(floor.times.map(({ time, row }) => [time, row])).toEqual([['09:00', 1], ['10:00', 2]]);
    expect(floor.rows).toBe(2);
  });

  it('gives two sessions of one room at one time a row each', () => {
    const [floor] = floorPlan([entry('a', '09:00', 'Hall'), entry('b', '09:00', 'Hall'), entry('c', '09:00', 'Lab'), entry('d', '10:00', 'Lab')], {});
    expect(rooms(floor)).toEqual([['Hall', ['a@1', 'b@2']], ['Lab', ['c@1', 'd@3']]]);
    expect(floor.times.map(({ row }) => row)).toEqual([1, 3]);
  });

  it('gives a session with no room a row of its own in the first row of rooms', () => {
    const [floor] = floorPlan([entry('a', '09:00', 'Hall'), entry('lunch', '12:00'), entry('b', '12:00', 'Lab')], {});
    expect(floor.open.map(({ entry: { session }, row }) => [session.id, row])).toEqual([['lunch', 2]]);
    expect(rooms(floor)).toEqual([['Hall', ['a@1']], ['Lab', ['b@3']]]);
  });

  it.each([[4, [4]], [5, [3, 2]], [7, [4, 3]], [9, [3, 3, 3]]])('sets %i rooms in rows of %j', (count, sizes) => {
    const floors = floorPlan(Array.from({ length: count }, (_, i) => entry(`s${i}`, '09:00', `Room ${i}`)), {});
    expect(floors.map((floor) => floor.rooms.length)).toEqual(sizes);
    // Each row of rooms has only its own hours.
    expect(floors.every((floor) => floor.times.length === 1 && floor.rows === 1)).toBe(true);
  });

  it('keeps the sessions when a search leaves none with a room', () => {
    const [floor] = floorPlan([entry('lunch', '12:00')], {});
    expect(floor.rooms).toEqual([]);
    expect(floor.open).toHaveLength(1);
    expect(floor.rows).toBe(1);
  });

  it('puts a talk in another room there, with the session it is a part of', () => {
    const talk = { id: 'talk', title: '[Fixture] talk', startTime: '09:30', location: 'Lab' };
    const [floor] = floorPlan([entry('a', '09:00', 'Hall', [talk])], {});
    expect(rooms(floor)).toEqual([['Hall', ['a@1']], ['Lab', ['talk@2']]]);
    expect(floor.rooms[1].items[0].entry.parent.id).toBe('a');
  });
});

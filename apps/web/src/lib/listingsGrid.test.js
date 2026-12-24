import { describe, expect, it } from 'vitest';
import { listingsGrid } from './listingsGrid.js';

const entry = (id, startTime, endTime, location = '', children = []) => ({ session: { id, title: `[Fixture] ${id}`, startTime, endTime, location }, children });
const cells = (band) => band.slots.flatMap(({ column, items }) => items.map(({ entry: { session }, row, end }) => [session.id, row, column, end]));
const lines = (band) => band.lines.map(({ name, row, span }) => [name, row, span]);

describe('listingsGrid (issue 550)', () => {
  it('sets each room as a line and each session from its start to its end', () => {
    const [band, ...rest] = listingsGrid([
      entry('a', '09:00', '10:00', 'Hall'), entry('long', '09:00', '11:30', 'Lab'), entry('b', '10:00', '11:00', 'Hall'), entry('c', '11:00', '12:00', 'Hall'),
    ], {});
    expect(rest).toEqual([]);
    expect(lines(band)).toEqual([['Hall', 1, 1], ['Lab', 2, 1]]);
    expect(cells(band)).toEqual([['a', 1, 1, 2], ['long', 2, 1, 4], ['b', 1, 2, 3], ['c', 1, 3, 4]]);
  });

  it('gives two sessions of one room that overlap a row each', () => {
    const [band] = listingsGrid([entry('a', '09:00', '11:00', 'Hall'), entry('b', '10:00', '11:00', 'Hall'), entry('c', '11:00', '12:00', 'Hall'), entry('d', '09:00', '10:00', 'Lab')], {});
    expect(lines(band)).toEqual([['Hall', 1, 2], ['Lab', 3, 1]]);
    expect(cells(band)).toEqual([['a', 1, 1, 3], ['d', 3, 1, 2], ['b', 2, 2, 3], ['c', 1, 3, 4]]);
  });

  it('gives sessions with no room the last line, with no name', () => {
    const [band] = listingsGrid([entry('lunch', '12:00', '13:00'), entry('a', '12:00', '13:00', 'Hall')], {});
    expect(lines(band)).toEqual([['Hall', 1, 1], [null, 2, 1]]);
  });

  it.each([[4, [4]], [5, [3, 2]], [9, [3, 3, 3]]])('sets %i start times in bands of %j, and ends a long session with its band', (count, sizes) => {
    const day = Array.from({ length: count }, (_, i) => entry(`s${i}`, `${10 + i}:00`, '23:00', `Room ${i}`));
    const bands = listingsGrid(day, {});
    expect(bands.map((band) => band.slots.length)).toEqual(sizes);
    bands.forEach((band, index) => expect(cells(band)[0][3]).toBe(sizes[index] + 1));
    expect(bands.flatMap(cells)).toHaveLength(count);
  });

  it('runs a session that ends after midnight to the end of its band', () => {
    const [band] = listingsGrid([entry('party', '21:00', '00:30', 'Hall'), entry('set', '22:00', '23:00', 'Hall'), entry('late', '23:00', '23:30', 'Lab')], {});
    expect(cells(band)).toEqual([['party', 1, 1, 4], ['set', 2, 2, 3], ['late', 3, 3, 4]]);
  });

  it('keeps a session with no times', () => {
    const [band] = listingsGrid([entry('soon', '', '', 'Hall'), entry('a', '09:00', '', 'Hall')], {});
    expect(cells(band)).toHaveLength(2);
  });
});

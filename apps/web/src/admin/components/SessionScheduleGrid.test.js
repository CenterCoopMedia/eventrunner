import { describe, expect, it } from 'vitest';
import { layoutDay } from './SessionScheduleGrid.jsx';

const places = [{ id: 'hall', name: 'Hall' }, { id: 'loft', name: 'Loft' }, { id: 'yard', name: 'Yard' }];
const row = (id, current) => ({ id, current: { title: id, ...current }, state: { id: 'live' } });

describe('layoutDay', () => {
  it('makes a column for each room in use, in venue order, then a place no longer configured', () => {
    const { columns, blocks } = layoutDay([
      row('a', { startTime: '09:00', endTime: '10:00', placeId: 'loft' }),
      row('b', { startTime: '09:00', endTime: '10:00', placeId: 'hall' }),
      row('c', { startTime: '09:00', endTime: '10:00', placeId: 'gone' }),
      row('d', { startTime: '09:00', endTime: '10:00', placeId: '' }),
    ], places);
    // A removed place stays one room, so its sessions still clash.
    expect(columns.map((column) => column.name)).toEqual(['No room', 'Hall', 'Loft', 'Removed room']);
    expect(blocks.every((block) => block.column >= 0)).toBe(true);
  });

  it('gives a session with a location but no venue place a column named by its location', () => {
    const { columns, blocks } = layoutDay([
      row('a', { startTime: '09:00', endTime: '10:00', location: 'Main hall' }),
      row('b', { startTime: '09:00', endTime: '10:00', placeId: 'hall' }),
      row('c', { startTime: '11:00', endTime: '12:00', location: 'Main hall' }),
    ], places);
    expect(columns.map((column) => column.name)).toEqual(['Hall', 'Main hall']);
    expect(blocks.filter((block) => block.column === 1).map((block) => block.row.id)).toEqual(['a', 'c']);
  });

  it('gives sessions on one removed place a column for each location attendees see', () => {
    const { columns, blocks } = layoutDay([
      row('a', { startTime: '09:00', endTime: '10:00', placeId: 'gone', location: 'Annex' }),
      row('b', { startTime: '09:00', endTime: '10:00', placeId: 'gone', location: 'Loft annex' }),
      row('c', { startTime: '11:00', endTime: '12:00', location: 'Annex' }),
    ], places);
    expect(columns.map((column) => column.name)).toEqual(['Annex', 'Loft annex']);
    expect(blocks.filter((block) => block.column === 0).map((block) => block.row.id)).toEqual(['a', 'c']);
  });

  it('runs the time range from the hour at or before the first start to the hour at or after the last end', () => {
    const { from, slots, blocks } = layoutDay([
      row('a', { startTime: '09:30', endTime: '10:15', placeId: 'hall' }),
      row('b', { startTime: '13:00', endTime: '14:00', placeId: 'hall' }),
    ], places);
    expect(from).toBe(9 * 60);
    expect(slots).toBe(((14 * 60) - (9 * 60)) / 15);
    expect(blocks.map((block) => [block.row.id, block.span.start, block.span.end])).toEqual([['a', 570, 615], ['b', 780, 840]]);
  });

  it('splits a room only while its sessions overlap, so others keep the whole column', () => {
    const { blocks, columns } = layoutDay([
      row('morning', { startTime: '09:00', endTime: '10:00', placeId: 'hall' }),
      row('one', { startTime: '13:00', endTime: '14:00', placeId: 'hall' }),
      row('two', { startTime: '13:30', endTime: '14:30', placeId: 'hall' }),
      row('three', { startTime: '14:00', endTime: '15:00', placeId: 'hall' }),
    ], places);
    const byId = Object.fromEntries(blocks.map((block) => [block.row.id, [block.lane, block.lanes]]));
    expect(byId).toEqual({ morning: [0, 1], one: [0, 2], two: [1, 2], three: [0, 2] });
    expect(columns.map((column) => column.lanes)).toEqual([2]);
  });

  it('gives a session with no end half an hour and lists one with no start under the grid', () => {
    const { blocks, untimed } = layoutDay([
      row('open', { startTime: '09:00', endTime: '', placeId: 'hall' }),
      row('loose', { startTime: '', placeId: 'hall' }),
    ], places);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].span).toEqual({ start: 540, end: 570, shownStart: 540, shownEnd: 585, open: true });
    expect(untimed.map((item) => item.id)).toEqual(['loose']);
  });

  it('runs a session that ends after midnight into the next day', () => {
    const { blocks, slots, from } = layoutDay([row('late', { startTime: '23:30', endTime: '00:15', placeId: 'hall' })], places);
    expect(blocks[0].span).toEqual({ start: 1410, end: 1455, shownStart: 1410, shownEnd: 1455, open: false });
    expect(from + slots * 15).toBe(1500);
  });

  it('draws a short session tall enough to read and sets it beside the next one in its room', () => {
    const { blocks } = layoutDay([
      row('quick', { startTime: '09:00', endTime: '09:15', placeId: 'hall' }),
      row('next', { startTime: '09:15', endTime: '10:00', placeId: 'hall' }),
    ], places);
    expect(blocks.map((block) => [block.row.id, block.span.shownEnd, block.lane, block.lanes])).toEqual([['quick', 585, 0, 2], ['next', 600, 1, 2]]);
  });

  it('gives separate lanes to blocks that share a drawn quarter hour, even when their minutes do not overlap', () => {
    const { blocks } = layoutDay([
      row('first', { startTime: '09:00', endTime: '10:01', placeId: 'hall' }),
      row('second', { startTime: '10:02', endTime: '11:00', placeId: 'hall' }),
    ], places);
    expect(blocks.map((block) => [block.row.id, block.span.shownStart, block.span.shownEnd, block.lane, block.lanes]))
      .toEqual([['first', 540, 615, 0, 2], ['second', 600, 660, 1, 2]]);
  });

  it('places nothing for a day with no timed session', () => {
    expect(layoutDay([row('loose', {})], places)).toMatchObject({ blocks: [], slots: 0, untimed: [{ id: 'loose' }] });
  });
});

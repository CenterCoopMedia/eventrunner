import { describe, expect, it } from 'vitest';
import { endsAfterDay, roomClashes } from './sessionWarnings.js';

const form = { id: 'new', dayId: 'day-1', startTime: '14:15', endTime: '15:15', placeId: 'room-4', parentId: '' };
const row = (id, current) => ({ id, current: { dayId: 'day-1', placeId: 'room-4', startTime: '14:15', endTime: '15:15', title: id, ...current } });

describe('roomClashes', () => {
  it('names another session in the same room at an overlapping time', () => {
    expect(roomClashes(form, [row('ai'), row('lunch', { startTime: '12:00', endTime: '13:00' })]))
      .toEqual([{ id: 'ai', title: 'ai', startTime: '14:15', endTime: '15:15' }]);
  });

  it('ignores the session itself, back-to-back times, other rooms, other days and its parent block', () => {
    expect(roomClashes(form, [
      row('new'),
      row('before', { startTime: '13:15', endTime: '14:15' }),
      row('other-room', { placeId: 'room-6' }),
      row('other-day', { dayId: 'day-2' }),
    ])).toEqual([]);
    expect(roomClashes({ ...form, parentId: 'block' }, [row('block', { startTime: '14:00', endTime: '16:00' })])).toEqual([]);
  });

  it('says nothing until the room, day and a valid time span are set', () => {
    expect(roomClashes({ ...form, placeId: '' }, [row('ai')])).toEqual([]);
    expect(roomClashes({ ...form, endTime: '14:00' }, [row('ai')])).toEqual([]);
  });
});

describe('endsAfterDay', () => {
  const days = [{ id: 'day-1', endTime: '16:30' }];
  it('returns the day end when the session runs past it', () => {
    expect(endsAfterDay({ dayId: 'day-1', endTime: '17:15' }, days)).toBe('16:30');
  });
  it('returns null inside the day, at its end, or when either time is missing', () => {
    expect(endsAfterDay({ dayId: 'day-1', endTime: '16:30' }, days)).toBeNull();
    expect(endsAfterDay({ dayId: 'day-1', endTime: '' }, days)).toBeNull();
    expect(endsAfterDay({ dayId: 'day-1', endTime: '17:00' }, [{ id: 'day-1' }])).toBeNull();
  });
});

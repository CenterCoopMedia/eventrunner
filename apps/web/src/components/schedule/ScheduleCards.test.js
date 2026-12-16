import { describe, expect, it } from 'vitest';
import { groupByStart, startParts } from './ScheduleCards.jsx';

describe('startParts', () => {
  it('splits a day period off a 12-hour start', () => {
    expect(startParts('10:00 AM')).toEqual({ clock: '10:00', period: 'AM' });
    expect(startParts('1:15 p. m.')).toEqual({ clock: '1:15', period: 'p. m.' });
  });

  it('keeps a 24-hour start whole', () => {
    expect(startParts('13:30')).toEqual({ clock: '13:30', period: '' });
    expect(startParts('9.30')).toEqual({ clock: '9.30', period: '' });
  });
});

describe('groupByStart', () => {
  it('keeps one start time apart when other times come between', () => {
    const entry = (id, startTime) => ({ session: { id, startTime } });
    const groups = groupByStart([entry('a', '10:00'), entry('b', '11:00'), entry('c', '10:00')]);
    expect(groups.map((group) => group.entries.map((e) => e.session.id))).toEqual([['a'], ['b'], ['c']]);
  });
});

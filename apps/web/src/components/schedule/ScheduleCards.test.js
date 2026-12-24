import { describe, expect, it } from 'vitest';
import { groupByStart, rankedRows } from './ScheduleCards.jsx';
import { startParts } from './StartTime.jsx';

describe('startParts', () => {
  it('splits a day period off a 12-hour start', () => {
    expect(startParts('10:00 AM')).toEqual({ clock: '10:00', period: 'AM' });
    expect(startParts('1:15 p. m.')).toEqual({ clock: '1:15', period: 'p. m.' });
  });

  it('keeps a 24-hour start whole', () => {
    expect(startParts('13:30')).toEqual({ clock: '13:30', period: '' });
    expect(startParts('13:30–14:15')).toEqual({ clock: '13:30–14:15', period: '' });
    expect(startParts('11:15 AM–2:15 PM')).toEqual({ clock: '11:15 AM–2:15', period: 'PM' });
    expect(startParts('9.30')).toEqual({ clock: '9.30', period: '' });
  });
});

describe('groupByStart', () => {
  it('keeps one start time apart when other times come between', () => {
    const entry = (id, startTime) => ({ session: { id, startTime } });
    const groups = groupByStart([entry('a', '10:00'), entry('b', '11:00'), entry('c', '10:00')]);
    expect(groups.map((group) => group.entries.map((e) => e.session.id))).toEqual([['a'], ['b'], ['c']]);
    expect(groups.map((group) => group.key)).toEqual(['10:00#0', '11:00#0', '10:00#1']);
  });

  it('keeps a group’s key when its sessions trade places', () => {
    const entry = (id) => ({ session: { id, startTime: '10:00' } });
    expect(groupByStart([entry('a'), entry('b')])[0].key).toBe(groupByStart([entry('b'), entry('a')])[0].key);
  });
});

describe('rankedRows', () => {
  it('gives each session its own row, keyed by the session', () => {
    const rows = rankedRows([{ session: { id: 'c', startTime: '10:00' } }, { session: { id: 'a', startTime: '10:00' } }]);
    expect(rows.map((row) => row.key)).toEqual(['c', 'a']);
  });
});

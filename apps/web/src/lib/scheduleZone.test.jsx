import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { eventZoneName, useScheduleZone, zoneChoices } from './scheduleZone.js';
import { formatSessionStart, formatSessionTimeRange } from './sessionTime.js';

const event = { timezone: 'America/New_York', days: [{ id: 'd1', date: '2026-10-15', startTime: '09:00', endTime: '17:00' }] };
const at = (startTime, endTime) => ({ dayId: 'd1', startTime, endTime });
const readerIn = (timeZone) => vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone });

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('zoneChoices', () => {
  it.each([
    ['America/Los_Angeles', { event: 'ET', yours: 'PT' }],
    ['Asia/Kolkata', { event: 'ET', yours: 'GMT+5:30' }],
    // Two names for one clock are not a choice.
    ['America/Detroit', null],
    ['America/New_York', null],
    [null, null],
  ])('for a reader in %s', (timeZone, names) => {
    expect(zoneChoices(event, timeZone)).toEqual(names);
  });

  it('offers the switch where the clocks part only for some hours of the day', () => {
    const night = { timezone: 'America/New_York', days: [{ id: 'd1', date: '2026-11-01' }] };
    expect(zoneChoices(night, 'America/Lima')).toEqual({ event: 'ET', yours: 'GMT-5' });
  });

  it('offers the switch where the clocks part for one hour in the night', () => {
    const night = { timezone: 'America/New_York', days: [{ id: 'd1', date: '2026-11-01' }] };
    expect(zoneChoices(night, 'America/Havana')).not.toBeNull();
  });

  it('names no offset that is wrong for part of an event day', () => {
    const change = { timezone: 'UTC', days: [{ id: 'd1', date: '2027-03-28' }] };
    expect(zoneChoices(change, 'Europe/Paris')).toEqual({ event: 'UTC', yours: 'France Time' });
  });

  it('names no offset that is wrong on another event day', () => {
    const across = { timezone: 'UTC', days: [{ id: 'd1', date: '2027-03-27' }, { id: 'd2', date: '2027-03-29' }] };
    expect(zoneChoices(across, 'Europe/Paris')).toEqual({ event: 'UTC', yours: 'France Time' });
  });

  it('offers nothing where the event has no dated day', () => {
    expect(zoneChoices({ timezone: 'America/New_York', days: [{ id: 'd1' }] }, 'Asia/Tokyo')).toBeNull();
    expect(zoneChoices({}, 'Asia/Tokyo')).toBeNull();
  });
});

describe('eventZoneName', () => {
  it('names the zone the same on both sides of a clock change', () => {
    const days = [{ id: 'd1', date: '2026-10-30' }, { id: 'd2', date: '2026-11-02' }];
    expect(eventZoneName({ timezone: 'America/New_York', days })).toBe('ET');
    expect(eventZoneName({ timezone: 'Europe/Paris', days: [{ date: '2027-03-27' }, { date: '2027-03-29' }] })).toBe('France Time');
  });

  it('names nothing where the event has no dated day', () => {
    expect(eventZoneName({ timezone: 'America/New_York', days: [{ id: 'd1' }] })).toBeNull();
  });
});

describe('useScheduleZone', () => {
  it('starts in event time, then keeps the reader’s pick for the next page', () => {
    readerIn('America/Los_Angeles');
    const { result, unmount } = renderHook(() => useScheduleZone(event));
    expect(result.current.timeConfig).toBe(event);
    act(() => result.current.zoneSwitch.onChange('yours'));
    expect(result.current.timeConfig).toEqual({ ...event, displayTimezone: 'America/Los_Angeles' });
    unmount();
    expect(renderHook(() => useScheduleZone(event)).result.current.zoneSwitch.value).toBe('yours');
  });

  it('ignores an old pick once the reader is in the event’s zone', () => {
    readerIn('America/Los_Angeles');
    const away = renderHook(() => useScheduleZone(event));
    act(() => away.result.current.zoneSwitch.onChange('yours'));
    away.unmount();
    readerIn('America/New_York');
    const { result } = renderHook(() => useScheduleZone(event));
    expect(result.current).toEqual({ timeConfig: event, zoneSwitch: null });
  });
});

describe('times in the reader’s zone', () => {
  const inZone = (displayTimezone) => ({ ...event, displayTimezone });

  it('names the instant, on the reader’s clock', () => {
    expect(formatSessionTimeRange(inZone('America/Los_Angeles'), at('13:00', '14:30'))).toMatchObject({
      startIso: '2026-10-15T17:00:00.000Z', startLabel: '10:00', endLabel: '11:30 AM', zone: 'PDT', startDay: null,
    });
  });

  it('opens with the weekday where the date is not the day’s own', () => {
    expect(formatSessionTimeRange(inZone('Asia/Tokyo'), at('13:00', '14:30'))).toMatchObject({ startLabel: 'Fri 2:00', endLabel: '3:30 AM' });
    expect(formatSessionStart(inZone('Asia/Tokyo'), at('13:00'))).toMatchObject({ startLabel: 'Fri 2:00 AM', startDay: 'Fri' });
    // It crosses the reader's midnight, so both ends say their own half.
    expect(formatSessionTimeRange(inZone('Asia/Tokyo'), at('10:30', '11:30'))).toMatchObject({ startLabel: '11:30 PM', endLabel: 'Fri 12:30 AM' });
  });

  it('writes a Spanish reader’s times on a 24-hour clock', () => {
    expect(formatSessionTimeRange(inZone('Asia/Tokyo'), at('13:00', '14:30'), 'es')).toMatchObject({ startLabel: 'vie 2:00', endLabel: '3:30' });
  });

  it('names both offsets where the reader’s clocks change inside a session', () => {
    const utc = { timezone: 'UTC', displayTimezone: 'Europe/London', days: [{ id: 'd1', date: '2027-03-28' }] };
    expect(formatSessionTimeRange(utc, at('00:30', '02:30'))).toMatchObject({ startLabel: '12:30 AM GMT', endLabel: '3:30 AM', zone: 'GMT+1' });
  });
});

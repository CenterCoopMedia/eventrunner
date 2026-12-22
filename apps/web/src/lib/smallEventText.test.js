import { describe, expect, it } from 'vitest';
import { eventDays, eventHours, eventPlace, eventStartTime } from './smallEventText.js';

const event = (startsAt, endsAt, more) => ({ startsAt, endsAt, timezone: 'America/New_York', ...more });
const plain = (value) => value.replace(/\s/gu, ' ');
const english = (en) => en;

describe('a small event in words', () => {
  it('uses the event zone and names it, for one day', () => {
    // 8:00 PM in New York is already the next day in UTC.
    const one = event('2027-01-15T01:00:00.000Z', '2027-01-15T02:30:00.000Z');
    expect(eventDays(one, 'en')).toBe('January 14, 2027');
    expect(plain(eventStartTime(one, 'en'))).toBe('8:00 PM EST');
    expect(plain(eventHours(one, 'en'))).toBe('Thursday, 8:00 – 9:30 PM EST');
  });

  it('writes a range of days, closed up inside one month', () => {
    const summit = event('2027-05-13T13:00:00.000Z', '2027-05-14T21:00:00.000Z');
    expect(eventDays(summit, 'en')).toBe('May 13–14, 2027');
    expect(eventDays(summit, 'es')).toBe('13–14 de mayo de 2027');
    expect(eventStartTime(summit, 'en')).toBeNull();
    expect(plain(eventDays(event('2027-05-30T13:00:00.000Z', '2027-06-02T21:00:00.000Z'), 'en'))).toBe('May 30 – June 2, 2027');
    expect(plain(eventDays(event('2026-12-30T13:00:00.000Z', '2027-01-02T21:00:00.000Z'), 'es'))).toBe('30 de diciembre de 2026 – 2 de enero de 2027');
  });

  it('says where the event is', () => {
    expect(eventPlace({ format: 'online', venueName: null }, english)).toBe('Online');
    expect(eventPlace({ format: 'in_person', venueName: 'Library' }, english)).toBe('Library');
    expect(eventPlace({ format: 'hybrid', venueName: 'Library' }, english)).toBe('Library and online');
  });
});

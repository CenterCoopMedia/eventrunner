import { describe, expect, it } from 'vitest';
import { eventDays, eventHours, eventPlace, eventReaderTime, eventStartTime, isWideCrop } from './smallEventText.js';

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

  it('adds the reader\'s own time only when their clock differs', () => {
    const noon = event('2027-01-14T19:00:00.000Z', '2027-01-14T20:00:00.000Z');
    const reader = (zone, shown = noon, language = 'en') => {
      const line = eventReaderTime(shown, language, zone);
      return line && plain(line);
    };
    expect(reader('America/New_York')).toBeNull();
    expect(reader('America/Detroit')).toBeNull();
    expect(reader('America/Los_Angeles')).toBe('Thursday, 11:00 AM – 12:00 PM PST');
    // Already Friday in Tokyo, so the date is there too.
    expect(reader('Asia/Tokyo')).toBe('Friday, January 15, 4:00 – 5:00 AM GMT+9');
    expect(reader('Asia/Tokyo', noon, 'es')).toMatch(/^viernes, 15 de enero, /);
    // Phoenix has no daylight-saving time: 2 hours behind New York in winter, 3 in summer.
    expect(reader('America/Phoenix')).toBe('Thursday, 12:00 – 1:00 PM MST');
    expect(reader('America/Phoenix', event('2027-07-15T18:00:00.000Z', '2027-07-15T19:00:00.000Z'))).toBe('Thursday, 11:00 AM – 12:00 PM MST');
    // New York moves its clocks between these two weeks and London does not.
    expect(reader('Europe/London', event('2027-03-11T19:00:00.000Z', '2027-03-11T20:00:00.000Z'))).toBe('Thursday, 7:00 – 8:00 PM GMT');
    expect(reader('Europe/London', event('2027-03-18T18:00:00.000Z', '2027-03-18T19:00:00.000Z'))).toBe('Thursday, 6:00 – 7:00 PM GMT');
    // One day in New York, two in Berlin: both ends carry their date.
    expect(reader('Europe/Berlin', event('2027-01-14T22:00:00.000Z', '2027-01-15T00:00:00.000Z'))).toMatch(/January 14, 2027.*11:00 PM.*January 15, 2027.*1:00 AM/);
  });

  it('says where the event is', () => {
    expect(eventPlace({ format: 'online', venueName: null }, english)).toBe('Online');
    expect(eventPlace({ format: 'in_person', venueName: 'Library' }, english)).toBe('Library');
    expect(eventPlace({ format: 'hybrid', venueName: 'Library' }, english)).toBe('Library and online');
  });
});

it('knows a crop for the event page by its file name', () => {
  expect(isWideCrop('cms-images/a1/hall-wide-crop.jpg')).toBe(true);
  for (const path of ['cms-images/a1/hall.jpg', 'cms-images/a1/hall-wide.jpg', 'cms-images/hall-wide-crop/hall.jpg', null]) expect(isWideCrop(path)).toBe(false);
});

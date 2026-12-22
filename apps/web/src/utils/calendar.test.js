// Calendar export tests (issue #16). Fixture config/sessions only — no
// Firebase, no network (credential-free CI).
import { describe, expect, it } from 'vitest';
import {
  buildGoogleCalendarUrl,
  buildIcsCalendar,
  buildOutlookCalendarUrl,
  smallEventCalendar,
  icsFileName,
} from './calendar.js';
import { escapeIcsText, foldIcsLine } from 'shared/ics';

// Non-UTC zone on purpose, same as Schedule.test.jsx — America/Chicago is
// UTC−5 (CDT) on the fixture dates.
const fixtureConfig = {
  name: '[Fixture] Lakeshore Docs Camp',
  shortName: '[Fixture] LDC',
  timezone: 'America/Chicago',
  venue: { name: '[Fixture] Lakeshore Hall', city: 'Fixtureville' },
  days: [{ id: 'fx-day-1', label: 'Day one', date: '2026-10-15' }],
};

const fixtureSession = {
  id: 'fx-early',
  dayId: 'fx-day-1',
  startTime: '09:05',
  endTime: '09:45',
  title: '[Fixture] Morning kickoff',
  description: '[Fixture] What the day covers.',
  location: 'Main hall',
};

describe('escapeIcsText', () => {
  it('escapes backslash, semicolon, comma, and newlines per RFC 5545', () => {
    expect(escapeIcsText('a\\b;c,d\ne\r\nf')).toBe('a\\\\b\\;c\\,d\\ne\\nf');
  });

  it('is null/undefined-safe', () => {
    expect(escapeIcsText(null)).toBe('');
    expect(escapeIcsText(undefined)).toBe('');
  });
});

describe('foldIcsLine', () => {
  const byteLength = (s) => new TextEncoder().encode(s).length;

  it('leaves short lines untouched', () => {
    expect(foldIcsLine('SUMMARY:short')).toBe('SUMMARY:short');
  });

  it('folds a long ASCII line at 75 octets with a leading-space continuation', () => {
    const long = 'DESCRIPTION:' + 'x'.repeat(100);
    const folded = foldIcsLine(long);
    const parts = folded.split('\r\n');
    expect(parts[0].length).toBe(75);
    expect(parts[1].startsWith(' ')).toBe(true);
    // Rejoining (stripping the fold) must reproduce the original text.
    expect(parts.map((p, i) => (i === 0 ? p : p.slice(1))).join('')).toBe(long);
  });

  it('folds by UTF-8 OCTETS, not UTF-16 code units — 40 CJK characters is well under', () => {
    // 40 CJK characters: 40 UTF-16 code units (well under a naive 75-unit
    // limit) but 3 bytes each in UTF-8 = 120 octets (over the real limit).
    // A code-unit-based fold would wrongly leave this on one line.
    const long = 'SUMMARY:' + '会'.repeat(40);
    const folded = foldIcsLine(long);
    const lines = folded.split('\r\n');
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(byteLength(line)).toBeLessThanOrEqual(75);
    }
    // Rejoining reproduces the original text exactly — no character lost or
    // duplicated at a fold boundary.
    expect(lines.map((l, i) => (i === 0 ? l : l.slice(1))).join('')).toBe(long);
  });

  it('never splits a multi-byte character across a fold boundary', () => {
    const long = 'DESCRIPTION:' + '日本語のテスト文字列です。'.repeat(6);
    const folded = foldIcsLine(long);
    for (const line of folded.split('\r\n')) {
      // A line ending mid-character would produce a replacement-character
      // or truncated sequence when round-tripped through the encoder; a
      // clean re-encode/re-decode round trip proves every fold landed on a
      // whole-character boundary.
      const bytes = new TextEncoder().encode(line.startsWith(' ') ? line.slice(1) : line);
      expect(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).toBe(
        line.startsWith(' ') ? line.slice(1) : line,
      );
    }
  });

  it('keeps every folded line at or under 75 octets even for a run of 4-byte characters (emoji)', () => {
    const long = 'SUMMARY:' + '🎤'.repeat(30);
    const folded = foldIcsLine(long);
    for (const line of folded.split('\r\n')) {
      expect(byteLength(line)).toBeLessThanOrEqual(75);
    }
  });
});

describe('buildIcsCalendar', () => {
  it('produces a VCALENDAR with the session on the event wall clock in UTC', () => {
    const ics = buildIcsCalendar(fixtureConfig, [fixtureSession], {
      now: new Date('2026-09-01T00:00:00Z'),
    });
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('VERSION:2.0');
    expect(ics).toContain('END:VCALENDAR');
    expect(ics).toContain('BEGIN:VEVENT');
    // 09:05 America/Chicago (CDT, UTC−5) on 2026-10-15 = 14:05 UTC.
    expect(ics).toContain('DTSTART:20261015T140500Z');
    expect(ics).toContain('DTEND:20261015T144500Z');
    expect(ics).toContain('SUMMARY:');
    expect(ics).toMatch(/\r\n/);
  });

  it('escapes session text inside the VEVENT', () => {
    const ics = buildIcsCalendar(
      fixtureConfig,
      [{ ...fixtureSession, title: 'Comma, semicolon; and\nnewline' }],
      { now: new Date('2026-09-01T00:00:00Z') },
    );
    expect(ics).toContain('SUMMARY:Comma\\, semicolon\\; and\\nnewline');
  });

  it('skips a session whose time cannot be resolved (fail soft), keeps the rest', () => {
    const unresolvable = { ...fixtureSession, id: 'fx-tba', dayId: 'no-such-day' };
    const ics = buildIcsCalendar(fixtureConfig, [unresolvable, fixtureSession], {
      now: new Date('2026-09-01T00:00:00Z'),
    });
    expect((ics.match(/BEGIN:VEVENT/g) || []).length).toBe(1);
  });

  it('produces a valid (still parseable) empty calendar for no sessions', () => {
    const ics = buildIcsCalendar(fixtureConfig, [], { now: new Date('2026-09-01T00:00:00Z') });
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('END:VCALENDAR');
    expect(ics).not.toContain('BEGIN:VEVENT');
  });

  it('gives each session a stable, distinct UID', () => {
    const other = { ...fixtureSession, id: 'fx-other', title: 'Another session' };
    const ics = buildIcsCalendar(fixtureConfig, [fixtureSession, other], {
      now: new Date('2026-09-01T00:00:00Z'),
    });
    const uids = [...ics.matchAll(/UID:([^\r\n]+)/g)].map((m) => m[1]);
    expect(new Set(uids).size).toBe(2);
  });
});

describe('icsFileName', () => {
  it('slugifies free text into a filesystem-safe .ics name', () => {
    expect(icsFileName('[Fixture] Morning Kickoff!')).toBe('fixture-morning-kickoff.ics');
  });

  it('falls back to "schedule.ics" for empty/unusable input', () => {
    expect(icsFileName('')).toBe('schedule.ics');
    expect(icsFileName('!!!')).toBe('schedule.ics');
  });
});

describe('buildGoogleCalendarUrl', () => {
  it('builds a no-OAuth "add to calendar" URL with the session on the wall clock in UTC', () => {
    const url = buildGoogleCalendarUrl(fixtureConfig, fixtureSession);
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://calendar.google.com/calendar/render');
    expect(parsed.searchParams.get('action')).toBe('TEMPLATE');
    expect(parsed.searchParams.get('dates')).toBe('20261015T140500Z/20261015T144500Z');
    expect(parsed.searchParams.get('text')).toBe(fixtureSession.title);
    expect(parsed.searchParams.get('location')).toContain('Main hall');
  });

  it('returns null when the session time cannot be resolved', () => {
    expect(buildGoogleCalendarUrl(fixtureConfig, { ...fixtureSession, dayId: 'nope' })).toBeNull();
  });
});

describe('buildOutlookCalendarUrl', () => {
  it('builds a no-OAuth "add to calendar" deep link', () => {
    const url = buildOutlookCalendarUrl(fixtureConfig, fixtureSession);
    const parsed = new URL(url);
    expect(parsed.origin).toBe('https://outlook.live.com');
    expect(parsed.searchParams.get('rru')).toBe('addevent');
    expect(parsed.searchParams.get('subject')).toBe(fixtureSession.title);
    expect(parsed.searchParams.get('startdt')).toBe('2026-10-15T14:05:00.000Z');
  });

  it('returns null when the session time cannot be resolved', () => {
    expect(buildOutlookCalendarUrl(fixtureConfig, { ...fixtureSession, dayId: 'nope' })).toBeNull();
  });
});

describe('smallEventCalendar', () => {
  it('holds the page address, the time and the place, in the file and in both links', () => {
    const url = 'https://club.example.org/events/clinic';
    const calendar = smallEventCalendar({
      title: 'Records, requests', subtitle: 'Bring one.', startsAt: '2027-01-14T19:00:00.000Z', endsAt: '2027-01-14T20:00:00.000Z',
    }, { url, location: 'Library Hall, 1 Main St' });
    const google = new URL(calendar.googleUrl).searchParams;
    expect([google.get('text'), google.get('dates'), google.get('details'), google.get('location')])
      .toEqual(['Records, requests', '20270114T190000Z/20270114T200000Z', `Bring one.\n\n${url}`, 'Library Hall, 1 Main St']);
    const outlook = new URL(calendar.outlookUrl).searchParams;
    expect([outlook.get('startdt'), outlook.get('enddt'), outlook.get('body')])
      .toEqual(['2027-01-14T19:00:00.000Z', '2027-01-14T20:00:00.000Z', `Bring one.\n\n${url}`]);
    const lines = calendar.ics(new Date('2027-01-01T00:00:00.000Z')).replaceAll('\r\n ', '').split('\r\n');
    expect(lines).toEqual(expect.arrayContaining([
      'DTSTART:20270114T190000Z', 'DTEND:20270114T200000Z', 'SUMMARY:Records\\, requests',
      `DESCRIPTION:Bring one.\\n\\n${url}`, 'LOCATION:Library Hall\\, 1 Main St', `URL:${url}`,
    ]));
  });

  it('names the co-organizers between the summary and the address', () => {
    const page = { url: 'https://club.example.org/events/clinic', location: '' };
    const event = { title: 'Clinic', subtitle: 'Bring one.', startsAt: '2027-01-14T19:00:00.000Z', endsAt: '2027-01-14T20:00:00.000Z' };
    const calendar = smallEventCalendar(event, { ...page, organizedBy: 'Organized by A and B' });
    const details = `Bring one.\n\nOrganized by A and B\n\n${page.url}`;
    expect(new URL(calendar.googleUrl).searchParams.get('details')).toBe(details);
    expect(new URL(calendar.outlookUrl).searchParams.get('body')).toBe(details);
    expect(calendar.ics().replaceAll('\r\n ', '')).toContain('Bring one.\\n\\nOrganized by A and B\\n\\n');
    const now = new Date('2027-01-01T00:00:00.000Z');
    expect(smallEventCalendar(event, { ...page, organizedBy: '' }).ics(now)).toBe(smallEventCalendar(event, page).ics(now));
  });

  it('keeps one calendar entry for an event in every page language', () => {
    const uid = (url) => smallEventCalendar({ title: 'Clinic', startsAt: '2027-01-14T19:00:00.000Z', endsAt: '2027-01-14T20:00:00.000Z' }, { url, location: '' })
      .ics().replaceAll('\r\n ', '').split('\r\n').find((line) => line.startsWith('UID:'));
    expect(uid('https://club.example.org/events/clinic?lang=es')).toBe(uid('https://club.example.org/events/clinic'));
    expect(uid('https://club.example.org/events/other')).not.toBe(uid('https://club.example.org/events/clinic'));
  });
});

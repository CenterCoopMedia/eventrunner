import { describe, expect, it } from 'vitest';
import {
  mergeSessionRevisions,
  sessionTimeText,
  publishSetForSession,
  lockSessionId,
  sessionFields,
  resolveDayLabel,
  dayOptionLabel,
} from './sessionDoc.js';

describe('session document helpers', () => {
  it('keeps translations beside the same session and explicitly clears a removed variant', () => {
    const form = { title: 'Talk', description: 'About the talk', location: 'Hall 2',
      translations: { es: { title: 'Charla', description: 'Sobre la charla' } } };
    expect(sessionFields(form)).toMatchObject(form);
    expect(sessionFields({ ...form, translations: {} }).translations).toBe('__cms_delete_field__');
    expect(sessionFields({ title: 'Talk' })).not.toHaveProperty('translations');
  });
  it('merges revisions and keeps children directly below their parent', () => {
    const live = [
      { id: 'later', dayId: 'day-1', startTime: '10:00', title: 'Later' },
      { id: 'parent', dayId: 'day-1', startTime: '09:00', title: 'Parent' },
      { id: 'child', dayId: 'day-1', startTime: '11:00', title: 'Child', parentId: 'parent' },
    ];
    const drafts = [
      { id: 'parent', dayId: 'day-1', startTime: '09:00', title: 'Parent changed', status: 'dirty' },
    ];
    const groups = mergeSessionRevisions(live, drafts, [{ id: 'day-1', label: 'Day one' }]);
    expect(groups[0].rows.map((row) => row.id)).toEqual(['parent', 'child', 'later']);
    expect(groups[0].rows[0].state.id).toBe('dirty');
  });

  it('orders older clock shapes by the time, not the text', () => {
    const live = [
      { id: 'one', dayId: 'day-1', startTime: '1:00 PM', title: 'One' },
      { id: 'ten', dayId: 'day-1', startTime: '10:00', title: 'Ten' },
      { id: 'nine', dayId: 'day-1', startTime: '9:00 AM', title: 'Nine' },
      { id: 'unset', dayId: 'day-1', title: 'Unset' },
    ];
    expect(mergeSessionRevisions(live, [], [{ id: 'day-1' }])[0].rows.map((row) => row.id)).toEqual(['unset', 'nine', 'ten', 'one']);
  });

  it('never renders a day id as its heading: date, then position, before the id', () => {
    // #248: "Day one" came from a real label, but day-2 and day-3 fell back
    // to their raw document ids the moment a day carried no label. A
    // heading must read the day's date, and only reach for its position
    // ("Day 2", 1-indexed, digits) when even the date cannot be resolved.
    const days = [
      { id: 'day-1', label: 'Day one', date: '2026-10-14' },
      { id: 'day-2', date: '2026-10-15' },
      { id: 'day-3' },
    ];
    const drafts = [
      { id: 's1', dayId: 'day-1', title: 'One' },
      { id: 's2', dayId: 'day-2', title: 'Two' },
      { id: 's3', dayId: 'day-3', title: 'Three' },
    ];
    const groups = mergeSessionRevisions([], drafts, days, 'America/New_York');
    expect(groups.map((group) => group.label)).toEqual([
      'Day one',
      'Thursday, October 15',
      'Day 3',
    ]);
  });

  it('never renders an unconfigured day id as its heading either', () => {
    // #248 review follow-up: a session can carry a dayId that is not, or is
    // no longer, in config/event.days at all — the exact case an
    // init-event-then-seed-demo-event run leaves behind when the answers
    // file configures only day-1 and the demo seed's sessions still land on
    // day-2 and day-3 (seed-demo-event.cjs skips an existing config/event
    // doc), and the case an operator makes by deleting a day sessions still
    // point at. That is a different problem from "the day has no label" —
    // there is no day record here to read a label or a date from — so it
    // gets its own plain heading rather than reusing the day-with-no-label
    // fallback, and never the raw dayId.
    const live = [
      { id: 's1', dayId: 'day-1', title: 'One' },
      { id: 's2', dayId: 'day-2', title: 'Two' },
      { id: 's3', dayId: 'day-3', title: 'Three' },
    ];
    const days = [{ id: 'day-1', label: 'Day one', date: '2027-05-13' }];
    const groups = mergeSessionRevisions(live, [], days, 'America/New_York');
    expect(groups.map((group) => group.label)).toEqual([
      'Day one',
      'Not on a configured day',
      'Not on a configured day',
    ]);
    expect(groups.map((group) => group.dayId)).toEqual(['day-1', 'day-2', 'day-3']);
  });

  it('includes a draft-only parent when publishing its child', () => {
    const groups = mergeSessionRevisions(
      [],
      [
        { id: 'parent', dayId: 'day-1', title: 'Parent' },
        { id: 'child', dayId: 'day-1', title: 'Child', parentId: 'parent' },
      ],
    );
    const rows = groups.flatMap((group) => group.rows);
    expect(publishSetForSession(rows[1], rows)).toEqual(['parent', 'child']);
  });

  it('sends structural clears as null', () => {
    expect(sessionFields({
      title: ' Session ', description: '', dayId: 'day-1', startTime: '09:00', endTime: '10:00',
      track: '', placeId: '', location: '', parentId: '', recordingUrl: '', visible: true,
    })).toEqual({
      title: 'Session', description: '', dayId: 'day-1', startTime: '09:00', endTime: '10:00',
      track: null, placeId: null, location: null, parentId: null, recordingUrl: null,
      materialsNotNeeded: null, cancelled: null,
    });
  });

  it('locks a session id once and keeps mine reserved', () => {
    const first = lockSessionId({ id: '', title: 'Opening session' }, []);
    expect(first.id).toBe('opening-session');
    const renamed = lockSessionId({ ...first, title: 'Welcome remarks' }, []);
    expect(renamed.id).toBe('opening-session');
    expect(lockSessionId({ id: '', title: 'Mine' }, []).id).toBe('mine-2');
  });

  it('sends the no-materials mark as true, or null to clear it, never anything else', () => {
    const base = { title: 'Session', description: '', dayId: 'day-1', startTime: '09:00', endTime: '10:00' };
    expect(sessionFields({ ...base, materialsNotNeeded: true }).materialsNotNeeded).toBe(true);
    expect(sessionFields({ ...base, materialsNotNeeded: 'yes' }).materialsNotNeeded).toBeNull();
    expect(sessionFields({ ...base, materialsNotNeeded: false }).materialsNotNeeded).toBeNull();
    expect(sessionFields(base).materialsNotNeeded).toBeNull();
  });

  it('sends the cancelled mark as true, or null to undo it', () => {
    expect(sessionFields({ cancelled: true }).cancelled).toBe(true);
    for (const value of [false, 'yes', undefined]) expect(sessionFields({ cancelled: value }).cancelled).toBeNull();
  });

  it('trims a recording link and sends it as it was typed', () => {
    expect(sessionFields({
      title: 'Session', description: '', dayId: 'day-1', startTime: '09:00', endTime: '10:00',
      recordingUrl: '  https://video.example.org/watch?v=abc  ',
    }).recordingUrl).toBe('https://video.example.org/watch?v=abc');
  });
});

describe('sessionTimeText', () => {
  const eventConfig = { timezone: 'America/New_York', days: [{ id: 'day-1', date: '2026-03-27' }] };
  it('reads the 12-hour clock where the formatter places both times', () => {
    expect(sessionTimeText(eventConfig, { dayId: 'day-1', startTime: '09:00', endTime: '10:30' })).toBe('9:00–10:30 AM');
  });
  it('keeps a stored end the formatter cannot place, beside a formatted start', () => {
    expect(sessionTimeText(eventConfig, { dayId: 'day-1', startTime: '09:00', endTime: 'after lunch' })).toBe('9:00 AM–after lunch');
  });
  it('shows both stored times when the day is not set up, and says when there is no time', () => {
    expect(sessionTimeText(eventConfig, { dayId: 'day-9', startTime: '9:00 AM', endTime: '10:00 AM' })).toBe('9:00 AM–10:00 AM');
    expect(sessionTimeText(eventConfig, { dayId: 'day-1', startTime: '', endTime: '' })).toBe('Time not set');
  });
});

describe('resolveDayLabel', () => {
  it('names two unlabelled days on one date apart by their hours, issue 1994', () => {
    const main = resolveDayLabel({ date: '2027-03-12', startTime: '08:30', endTime: '17:00' }, 0, 'America/New_York');
    const evening = resolveDayLabel({ date: '2027-03-12', startTime: '17:30', endTime: '19:30' }, 1, 'America/New_York');
    expect(main).not.toBe(evening);
    expect(evening).toMatch(/5:30 to 7:30 p\.?m\.?/i);
    expect(resolveDayLabel({ label: ' Happy hour ', date: '2027-03-12' }, 1, 'America/New_York')).toBe('Happy hour');
    expect(resolveDayLabel({}, 2, 'America/New_York')).toBe('Day 3');
  });
});

describe('dayOptionLabel', () => {
  it('keeps a custom label and adds the date, or says the day has no date yet, issue 2005', () => {
    expect(dayOptionLabel({ label: 'Day 1', date: '2027-03-12' }, 0, 'America/New_York')).toBe('Day 1 · Friday, March 12');
    // An unlabelled day is already named by its date, so the date is not repeated.
    expect(dayOptionLabel({ date: '2027-03-12', startTime: '09:00', endTime: '17:00' }, 0, 'America/New_York'))
      .toBe('Friday, March 12 · 9 a.m. to 5 p.m.');
    expect(dayOptionLabel({ label: 'Workshops' }, 1, 'America/New_York')).toBe('Workshops · no date set yet');
    expect(dayOptionLabel({}, 2, 'America/New_York')).toBe('Day 3 · no date set yet');
  });

  it('reads the calendar date whatever the event zone, even with none set', () => {
    // Zones a day apart at noon UTC: the date stays the configured one.
    expect(dayOptionLabel({ label: 'Day 1', date: '2027-03-12' }, 0, 'Pacific/Kiritimati')).toBe('Day 1 · Friday, March 12');
    expect(dayOptionLabel({ label: 'Day 1', date: '2027-03-12' }, 0, 'Pacific/Pago_Pago')).toBe('Day 1 · Friday, March 12');
    expect(dayOptionLabel({ date: '2027-03-12' }, 0, undefined)).toBe('Day 1 · Friday, March 12');
  });
});

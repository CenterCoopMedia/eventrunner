import { describe, expect, it } from 'vitest';
import { clashWord, draftParentRoomClashes, endsAfterDay, roomClashes, roomWarning, rowClashes, speakerClashes } from './sessionWarnings.js';

const form = { id: 'new', dayId: 'day-1', startTime: '14:15', endTime: '15:15', placeId: 'room-4', parentId: '' };
const rev = (id, patch) => ({ dayId: 'day-1', placeId: 'room-4', startTime: '14:15', endTime: '15:15', title: id, ...patch });
const row = (id, patch) => ({ id, live: null, draft: rev(id, patch) });

describe('roomClashes', () => {
  it('names another session in the same room at an overlapping time', () => {
    expect(roomClashes(form, [row('ai'), row('lunch', { startTime: '12:00', endTime: '13:00' })]))
      .toEqual([{ id: 'ai', title: 'ai', dayId: 'day-1', startTime: '14:15', endTime: '15:15', version: null }]);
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

  it('treats a location attendees see as the room when no venue place is set', () => {
    const atAnnex = { ...form, placeId: '', location: 'Annex' };
    expect(roomClashes(atAnnex, [row('annex', { placeId: '', location: ' Annex ' }), row('hall', { placeId: '', location: 'Hall' })]).map((other) => other.id))
      .toEqual(['annex']);
    expect(roomClashes({ ...atAnnex, location: '' }, [row('none', { placeId: '', location: '' })])).toEqual([]);
  });

  it('puts a place the venue no longer lists in the room attendees see, and keeps one room for its place ID', () => {
    // The venue does not list 'gone'.
    const config = { venue: { places: [{ id: 'room-4' }] } };
    const removed = { ...form, placeId: 'gone', location: 'Annex' };
    expect(roomClashes(removed, [row('same', { placeId: 'gone', location: '' })], config).map((other) => other.id)).toEqual(['same']);
    expect(roomClashes(removed, [row('annex', { placeId: '', location: 'Annex' })], config).map((other) => other.id)).toEqual(['annex']);
    expect(roomClashes(form, [row('ai')], config).map((other) => other.id)).toEqual(['ai']);
    // A listed place is the room attendees see, whatever stale location text it keeps.
    expect(roomClashes({ ...form, location: 'Annex' }, [row('annex', { placeId: '', location: 'Annex' })], config)).toEqual([]);
  });

  it('runs an end before the start into the next day', () => {
    const late = { ...form, startTime: '23:30', endTime: '00:15' };
    expect(roomClashes(late, [row('nightcap', { startTime: '23:45', endTime: '23:59' })]).map((other) => other.id)).toEqual(['nightcap']);
  });

  it('meets a session early on the next configured date, and not on a later one', () => {
    const config = { days: [{ id: 'day-1', date: '2027-06-10' }, { id: 'day-2', date: '2027-06-11' }, { id: 'day-3', date: '2027-06-13' }] };
    const late = { ...form, startTime: '23:30', endTime: '00:15', speakerIds: ['pat'] };
    const early = { startTime: '00:00', endTime: '00:30', speakerIds: ['pat'] };
    const rows = [row('next', { ...early, dayId: 'day-2' }), row('later', { ...early, dayId: 'day-3' })];
    expect(roomClashes(late, rows, config).map((other) => other.id)).toEqual(['next']);
    expect(speakerClashes(late, rows, config).map((other) => other.id)).toEqual(['next']);
    // A day without a readable date is compared only with its own day.
    expect(roomClashes(late, rows, { days: [{ id: 'day-1' }, { id: 'day-2', date: '2027-06-11' }] })).toEqual([]);
  });

  it('checks the published version of a session whose draft moves it elsewhere, and says which version clashes', () => {
    const moved = { id: 'ai', live: rev('ai'), draft: rev('ai', { placeId: 'room-6' }) };
    expect(roomClashes(form, [moved])).toEqual([{ id: 'ai', title: 'ai', dayId: 'day-1', startTime: '14:15', endTime: '15:15', version: 'published' }]);
    const movingIn = { id: 'ai', live: rev('ai', { placeId: 'room-6' }), draft: rev('ai') };
    expect(roomClashes(form, [movingIn])).toEqual([{ id: 'ai', title: 'ai', dayId: 'day-1', startTime: '14:15', endTime: '15:15', version: 'draft' }]);
    expect(roomClashes(form, [{ id: 'ai', live: rev('ai'), draft: rev('ai') }])).toEqual([{ id: 'ai', title: 'ai', dayId: 'day-1', startTime: '14:15', endTime: '15:15', version: null }]);
    const renamed = { id: 'ai', live: rev('ai', { title: 'Keynote' }), draft: rev('ai', { title: 'Panel' }) };
    expect(roomClashes(form, [renamed]).map(({ version, title }) => [version, title])).toEqual([['published', 'Keynote'], ['draft', 'Panel']]);
    const retimed = { id: 'ai', live: rev('ai', { startTime: '14:00', endTime: '14:30' }), draft: rev('ai', { startTime: '15:00', endTime: '15:30' }) };
    expect(roomClashes(form, [retimed]).map(({ version, startTime }) => [version, startTime])).toEqual([['published', '14:00'], ['draft', '15:00']]);
  });

  it('compares a legacy 12-hour or ISO stored time by the clock, not as text', () => {
    expect(roomClashes({ ...form, startTime: '09:30', endTime: '10:30' }, [row('legacy', { startTime: '9:00 AM', endTime: '10:00 AM' })]))
      .toEqual([{ id: 'legacy', title: 'legacy', dayId: 'day-1', startTime: '9:00 AM', endTime: '10:00 AM', version: null }]);
    expect(roomClashes({ ...form, startTime: '09:30', endTime: '10:30' }, [row('iso', { startTime: '2027-06-10T10:00:00', endTime: '2027-06-10T11:00:00' })]))
      .toHaveLength(1);
    expect(endsAfterDay({ dayId: 'day-1', endTime: '5:00 PM' }, [{ id: 'day-1', endTime: '16:30' }])).toBe('16:30');
  });

  it('says nothing until the room, day and a valid time span are set', () => {
    expect(roomClashes({ ...form, placeId: '' }, [row('ai')])).toEqual([]);
    expect(roomClashes({ ...form, endTime: '14:15' }, [row('ai')])).toEqual([]);
  });
});

describe('speakerClashes', () => {
  const withPat = { ...form, speakerIds: ['pat', 'rae'] };
  it('names another session at an overlapping time that shares a speaker, in any room, with the shared speakers', () => {
    expect(speakerClashes(withPat, [row('ai', { placeId: 'room-9', speakerIds: ['rae', 'lee'] })]))
      .toEqual([{ id: 'ai', title: 'ai', dayId: 'day-1', startTime: '14:15', endTime: '15:15', version: null, speakerIds: ['rae'] }]);
  });
  it('ignores sessions without a shared speaker, at other times, and the block this session is part of', () => {
    expect(speakerClashes(withPat, [
      row('other', { speakerIds: ['lee'] }),
      row('later', { startTime: '15:15', endTime: '16:00', speakerIds: ['pat'] }),
    ])).toEqual([]);
    expect(speakerClashes({ ...withPat, parentId: 'block' }, [row('block', { startTime: '14:00', endTime: '16:00', speakerIds: ['pat'] })])).toEqual([]);
    expect(speakerClashes({ ...form, speakerIds: [] }, [row('ai', { speakerIds: ['pat'] })])).toEqual([]);
  });
  it('keeps both versions when they clash through different speakers', () => {
    const split = { id: 'ai', live: rev('ai', { speakerIds: ['pat'] }), draft: rev('ai', { speakerIds: ['rae'] }) };
    expect(speakerClashes(withPat, [split]).map((clash) => [clash.version, clash.speakerIds])).toEqual([['published', ['pat']], ['draft', ['rae']]]);
  });
  it('checks the published version too, and rowClashes reads a row by its stored version', () => {
    const moved = { id: 'ai', live: rev('ai', { speakerIds: ['pat'] }), draft: rev('ai', { speakerIds: [] }) };
    expect(speakerClashes(withPat, [moved]).map((clash) => clash.version)).toEqual(['published']);
    const draft = rev('new', { speakerIds: ['pat'] });
    const self = { id: 'new', live: null, draft, current: draft };
    expect(rowClashes(self, [self, row('ai', { speakerIds: ['pat'] })])).toMatchObject({
      room: [{ id: 'ai' }], speaker: [{ id: 'ai', speakerIds: ['pat'] }],
    });
  });
});

describe('rowClashes', () => {
  it('flags two published sessions that overlap while their drafts move them apart, naming the version', () => {
    const keynote = { id: 'keynote', live: rev('keynote'), draft: rev('keynote', { startTime: '09:00', endTime: '10:00' }) };
    const panel = { id: 'panel', live: rev('panel'), draft: rev('panel', { placeId: 'room-6' }) };
    for (const each of [keynote, panel]) each.current = each.draft;
    const { room } = rowClashes(keynote, [keynote, panel]);
    expect(room).toEqual([{ id: 'panel', title: 'panel', dayId: 'day-1', startTime: '14:15', endTime: '15:15', version: 'published', own: 'published' }]);
    expect(clashWord(room, 'Room clash')).toBe('Room clash (published version)');
  });
  it('lists a clash of both versions once, with no version word', () => {
    const both = {
      id: 'both',
      live: rev('both', { speakerIds: ['pat', 'rae'] }),
      draft: rev('both', { title: 'Renamed', speakerIds: ['rae', 'pat'] }),
    };
    both.current = both.draft;
    const { room, speaker } = rowClashes(both, [both, row('ai', { speakerIds: ['pat', 'rae'] })]);
    expect(room).toMatchObject([{ id: 'ai', own: null }]);
    expect(clashWord(room, 'Room clash')).toBe('Room clash');
    expect(speaker).toMatchObject([{ id: 'ai', own: null, speakerIds: ['pat', 'rae'] }]);
  });
});

describe('roomWarning', () => {
  it('says the check is waiting or failed while the other sessions are not loaded', () => {
    expect(roomWarning(form, [], { ready: false, error: null })).toMatch(/^Checking this room/);
    expect(roomWarning(form, [], { ready: false, error: new Error('x') })).toMatch(/could not be loaded, so a room clash cannot be checked/);
    expect(roomWarning({ ...form, placeId: '' }, [], { ready: false, error: null })).toBe('');
    expect(roomWarning(form, [row('ai')], { ready: true, error: new Error('x') }))
      .toMatch(/^“ai” is in this room from 14:15 to 15:15\. .* could not be refreshed, so this check may miss a recent change/);
    expect(roomWarning(form, [], { ready: true, error: new Error('x') })).toMatch(/^Other sessions could not be refreshed/);
  });
  it('names each clash and its version once loaded, and is empty without one', () => {
    const moved = { id: 'ai', live: rev('ai', { title: 'AI' }), draft: rev('ai', { placeId: 'room-6' }) };
    expect(roomWarning(form, [moved], { ready: true, error: null }))
      .toBe('“AI” (published version) is in this room from 14:15 to 15:15. You can still save, but the sessions will list the same room at the same time.');
    expect(roomWarning(form, [], { ready: true, error: null })).toBe('');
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

describe('draftParentRoomClashes', () => {
  const child = { ...form, placeId: 'lab', parentId: 'block' };
  const block = row('block', { startTime: '13:00', endTime: '17:00' });

  it('names the clashes of a draft-only parent that the publish also publishes', () => {
    const keynote = { id: 'keynote', live: rev('keynote', { startTime: '14:00', endTime: '15:00' }), draft: null };
    const sibling = row('sibling', { parentId: 'block' });
    expect(draftParentRoomClashes(child, [block, keynote, sibling, row('new', { placeId: 'lab', parentId: 'block' })])).toEqual({
      parent: { id: 'block', title: 'block' },
      clashes: [{ id: 'keynote', title: 'keynote', dayId: 'day-1', startTime: '14:00', endTime: '15:00', version: null }],
    });
  });

  it('is null when the parent is published, missing, or clashes with nothing', () => {
    const keynote = row('keynote', { startTime: '14:00', endTime: '15:00' });
    expect(draftParentRoomClashes(child, [{ ...block, live: block.draft }, keynote])).toBeNull();
    expect(draftParentRoomClashes(child, [keynote])).toBeNull();
    expect(draftParentRoomClashes(child, [block])).toBeNull();
    expect(draftParentRoomClashes(form, [block, keynote])).toBeNull();
  });
});

describe('a cancelled session', () => {
  it('holds no room and no speaker, in either direction', () => {
    const mine = { ...form, speakerIds: ['rae'] };
    const other = { speakerIds: ['rae'], cancelled: true };
    expect(roomClashes(mine, [row('off', other)])).toEqual([]);
    expect(speakerClashes(mine, [row('off', other)])).toEqual([]);
    const on = [row('on', { speakerIds: ['rae'] })];
    expect(roomClashes(mine, on)).toHaveLength(1);
    expect(roomClashes({ ...mine, cancelled: true }, on)).toEqual([]);
    expect(speakerClashes({ ...mine, cancelled: true }, on)).toEqual([]);
  });
});

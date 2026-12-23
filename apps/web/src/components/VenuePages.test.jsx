import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({}));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => state.config }));
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => ({ uid: 'u1', profile: state.profile }) }));
const bookmarks = vi.hoisted(() => ({ stop: vi.fn(), subscribe: vi.fn() }));
vi.mock('../lib/bookmarksSource.js', () => ({ subscribeMyBookmarks: bookmarks.subscribe }));
import VenuePages from './VenuePages.jsx';

const EVENT = { timezone: 'America/New_York', announcedAt: '2027-01-01T00:00', days: [
  { date: '2027-05-13', startTime: '09:00', endTime: '17:00' }, { date: '2027-05-14', startTime: '09:00', endTime: '17:00' },
] };
let loaded;
let view;
function open(at, { profile = { registrationStatus: 'ticketed' }, features = { schedule: true, sessionBookmarks: true }, saveData = false } = {}) {
  vi.setSystemTime(new Date(at));
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { connection: { saveData, effectiveType: '4g' } }));
  Object.assign(state, { profile, config: { eventConfig: EVENT, features } });
  loaded = [];
  const route = (path, feature) => ({ path, frame: { feature }, prefetch: () => loaded.push(path) });
  view = render(<VenuePages routes={[route('schedule', 'schedule'), route('schedule/mine', ['schedule', 'sessionBookmarks']), route('schedule/:sessionId', 'schedule'), route('tickets/mine'), route('profile')]} />);
  act(() => { vi.advanceTimersByTime(5000); });
  return loaded;
}
beforeEach(() => { vi.useFakeTimers(); bookmarks.subscribe.mockReset().mockReturnValue(bookmarks.stop); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const DURING = '2027-05-13T16:00:00.000Z';
const ALL = ['schedule/mine', 'schedule/:sessionId', 'tickets/mine'];

it.each([
  ['two days before', '2027-05-11T12:00:00.000Z', []],
  ['the day before', '2027-05-12T16:00:00.000Z', ALL],
  ['during the event', DURING, ALL],
  ['between its days', '2027-05-14T03:00:00.000Z', ALL],
  ['after it', '2027-05-14T22:00:00.000Z', []],
])('loads the venue pages by date: %s', (_when, at, expected) => {
  expect(open(at)).toEqual(expected);
});

it('loads nothing for a person with no ticket, or with Save-Data on', () => {
  expect(open(DURING, { profile: null })).toEqual([]);
  expect(open(DURING, { profile: { registrationStatus: 'pending' } })).toEqual([]);
  expect(open(DURING, { saveData: true })).toEqual([]);
});

it('loads only pages the site has', () => {
  expect(open(DURING, { features: { schedule: true } })).toEqual(['schedule/:sessionId', 'tickets/mine']);
  expect(open(DURING, { features: { schedule: true, sessionBookmarks: true, events: true } })).toEqual([]);
});

it('keeps the saved sessions in memory until the page closes', async () => {

  open(DURING);
  vi.useRealTimers();
  await waitFor(() => expect(bookmarks.subscribe).toHaveBeenCalledWith('u1', expect.any(Function)));
  view.unmount();
  expect(bookmarks.stop).toHaveBeenCalledTimes(1);
});

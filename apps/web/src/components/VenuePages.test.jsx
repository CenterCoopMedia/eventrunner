import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({}));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => state.config }));
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => ({ profile: state.profile }) }));
const USER = vi.hoisted(() => ({ uid: 'u1', emailVerified: true }));
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ user: USER }) }));
const request = vi.hoisted(() => vi.fn());
vi.mock('../lib/ticketingCommerce.js', () => ({ ticketingRequest: request }));
const bookmarks = vi.hoisted(() => ({ stop: vi.fn(), subscribe: vi.fn() }));
vi.mock('../lib/bookmarksSource.js', () => ({ subscribeMyBookmarks: bookmarks.subscribe }));
const program = vi.hoisted(() => ({ stop: vi.fn(), subscribe: vi.fn() }));
vi.mock('../lib/contentSource.js', () => ({ subscribeContentCollection: program.subscribe }));
import { savedTicketsFor } from '../lib/savedTickets.js';
import VenuePages from './VenuePages.jsx';

const EVENT = { timezone: 'America/New_York', announcedAt: '2027-01-01T00:00', days: [
  { date: '2027-05-13', startTime: '09:00', endTime: '17:00' }, { date: '2027-05-14', startTime: '09:00', endTime: '17:00' },
] };
let loaded;
let view;
async function open(at, { profile = { registrationStatus: 'ticketed' }, event = EVENT, features = { schedule: true, sessionBookmarks: true }, saveData = false } = {}) {
  vi.setSystemTime(new Date(at));
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { connection: { saveData, effectiveType: '4g' } }));
  Object.assign(state, { profile, config: { eventConfig: event, features } });
  loaded = [];
  const route = (path, feature) => ({ path, frame: { feature }, prefetch: () => loaded.push(path) });
  view = render(<VenuePages routes={[route('schedule', 'schedule'), route('schedule/mine', ['schedule', 'sessionBookmarks']), route('schedule/:sessionId', 'schedule'), route('tickets/mine'), route('profile')]} />);
  await act(async () => { await import('../lib/venueData.js'); await vi.advanceTimersByTimeAsync(5000); });
  return loaded;
}
beforeEach(() => { vi.useFakeTimers(); request.mockReset().mockResolvedValue({ tickets: [{ id: 'T1' }], nextCursor: null }); bookmarks.stop.mockClear(); program.stop.mockClear(); bookmarks.subscribe.mockReset().mockReturnValue(bookmarks.stop); program.subscribe.mockReset().mockReturnValue(program.stop); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const DURING = '2027-05-13T16:00:00.000Z';
const ALL = ['schedule/mine', 'schedule/:sessionId', 'tickets/mine'];

it.each([
  ['two days before', '2027-05-11T12:00:00.000Z', []],
  ['the day before', '2027-05-12T16:00:00.000Z', ALL],
  ['during the event', DURING, ALL],
  ['between its days', '2027-05-14T03:00:00.000Z', ALL],
  ['after it', '2027-05-14T22:00:00.000Z', []],
])('loads the venue pages by date: %s', async (_when, at, expected) => {
  expect(await open(at)).toEqual(expected);
});

it('loads them the evening before an event of one day', async () => {
  const event = { ...EVENT, days: EVENT.days.slice(0, 1) };
  expect(await open('2027-05-13T00:00:00.000Z', { event })).toEqual(ALL);
  expect(await open('2027-05-12T12:00:00.000Z', { event })).toEqual([]);
  expect(await open('2027-05-13T22:00:00.000Z', { event })).toEqual([]);
});

it('loads nothing for a person with no ticket, or with Save-Data on', async () => {
  expect(await open(DURING, { profile: null })).toEqual([]);
  expect(await open(DURING, { profile: { registrationStatus: 'pending' } })).toEqual([]);
  expect(await open(DURING, { saveData: true })).toEqual([]);
});

it('loads only pages the site has', async () => {
  expect(await open(DURING, { features: { schedule: true } })).toEqual(['schedule/:sessionId', 'tickets/mine']);
  expect(await open(DURING, { features: { schedule: true, sessionBookmarks: true, events: true } })).toEqual([]);
});

it('keeps the program and the saved sessions in memory until the page closes', async () => {
  await open(DURING);
  expect(bookmarks.subscribe).toHaveBeenCalledWith('u1', expect.any(Function));
  expect(program.subscribe).toHaveBeenCalledWith('cmsSchedule', 'published', expect.any(Function));
  view.unmount();
  expect(bookmarks.stop).toHaveBeenCalledTimes(1);
  expect(program.stop).toHaveBeenCalledTimes(1);
});

it('keeps the tickets of the person in memory', async () => {
  await open(DURING);
  expect(savedTicketsFor('u1').tickets).toEqual([{ id: 'T1' }]);
  expect(savedTicketsFor('u2')).toBe(null);
});

// The organization site against a scripted listEvents: a failed load, the
// flagship's place, and paging that keeps the keyboard's place.
import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
vi.mock('../../components/AnnouncementBanners.jsx', () => ({ default: () => <p>Site banner</p> }));
import { composeDocumentTitle } from '../../lib/useDocumentTitle.js';
import OrganizerSite from './OrganizerSite.jsx';

const fetchEventList = vi.fn();
vi.mock('../../lib/organizerEvents.js', () => ({ fetchEventList: (...args) => fetchEventList(...args), subscribeSmallEvent: vi.fn() }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: { name: 'Club site', contentLanguages: language.available ? { available: language.available } : undefined }, features: { events: true, schedule: true, speakers: true, attendeeDirectory: true } }) }));
const language = vi.hoisted(() => ({ available: null, select: null }));
vi.mock('../../contexts/PublicLanguageContext.jsx', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, usePublicLanguage: () => ({ ...actual.englishLanguage, ...(language.available ? language : {}) }) };
});
const launch = vi.hoisted(() => ({ comingSoon: false }));
const user = { getIdToken: async () => 'token' };
vi.mock('../../lib/launchSource.js', () => ({ useComingSoon: () => launch.comingSoon }));
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ user }) }));
vi.mock('../../contexts/PublicLanguageProvider.jsx', () => ({ mayHaveSpanish: (config) => config.contentLanguages?.available.includes('es') === true, usePublicContent: () => ({ pages: [
  { id: 'schedule', path: '/schedule', label: 'Program', order: 1, visible: true, systemPage: true },
  { id: 'speakers', path: '/speakers', label: 'Speakers', order: 2, visible: true, systemPage: true },
  { id: 'attendees', path: '/attendees', label: 'Attendees', order: 3, visible: true, systemPage: true },
  { id: 'about', path: '/about', label: 'About us', order: 4, visible: true, systemPage: false },
  { id: 'join', kind: 'link', url: 'https://club.example.org/join', label: 'Join us', order: 5, visible: true, systemPage: false },
] }) }));

const item = (id, more) => ({
  id, title: `Event ${id}`, subtitle: null, image: null, alt: null, startsAt: '2027-05-13T17:00:00.000Z', endsAt: '2027-05-13T18:00:00.000Z',
  timezone: 'America/New_York', format: 'online', venueName: null, eventType: null, linkUrl: null, color: null, flagship: false, path: `/events/${id}`, ...more,
});
const answer = (more) => ({ organizer: { name: 'Press Club' }, flagship: null, upcoming: [], nextUpcoming: null, past: [], nextPast: null, ...more });
const open = (path) => render(<MemoryRouter initialEntries={[path]}><OrganizerSite /></MemoryRouter>);

beforeEach(() => {
  fetchEventList.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

it('offers another try after a failed load', async () => {
  fetchEventList.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(answer());
  open('/');
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No events are scheduled right now.')).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1, name: 'Press Club' })).toBeInTheDocument();
});

it('loads by itself when the signal is back, and keeps its message until then', async () => {
  let load;
  let last;
  fetchEventList.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(new Promise((resolve) => { load = resolve; }))
    .mockReturnValueOnce(new Promise((resolve) => { last = resolve; }));
  open('/');
  await screen.findByRole('button', { name: 'Try again' });
  fireEvent(window, new Event('online'));
  expect(fetchEventList).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  // A newer read ends this one, so its late answer changes nothing.
  fireEvent(window, new Event('online'));
  await act(async () => load(answer({ organizer: { name: 'Old name' } })));
  expect(screen.queryByText('Old name')).toBeNull();
  await act(async () => last(answer()));
  expect(screen.getByRole('heading', { level: 1, name: 'Press Club' })).toBeInTheDocument();
});

it('names the tab after the organizer, and leaves the served title while the list loads', async () => {
  let load;
  fetchEventList.mockReturnValueOnce(new Promise((resolve) => { load = resolve; }));
  const list = open('/events');
  expect(composeDocumentTitle('Club site')).toBeUndefined();
  await act(async () => load(answer()));
  expect(composeDocumentTitle('Club site')).toBe('Events · Press Club');
  list.unmount();
  expect(composeDocumentTitle('Club site')).toBe('Club site');

  fetchEventList.mockResolvedValueOnce(answer({ organizer: null }));
  const bare = open('/');
  await screen.findByRole('heading', { level: 1 });
  expect(composeDocumentTitle('Club site')).toBe('Club site');
  bare.unmount();

  fetchEventList.mockRejectedValueOnce(new Error('offline'));
  open('/');
  await screen.findByRole('button', { name: 'Try again' });
  expect(composeDocumentTitle('Club site')).toBe('Club site');
});

it('lists the organization’s own pages in the footer, and no conference page', async () => {
  fetchEventList.mockResolvedValue(answer());
  open('/');
  const footer = await screen.findByRole('navigation', { name: 'Site pages' });
  expect(within(footer).getAllByRole('link').map((link) => link.textContent)).toEqual(['About us', 'Join us']);
});

it('offers the languages of a bilingual site, and none elsewhere', async () => {
  fetchEventList.mockResolvedValue(answer());
  const plain = open('/');
  await screen.findByRole('heading', { level: 1 });
  expect(screen.queryByRole('group', { name: 'Site language' })).toBeNull();
  plain.unmount();
  Object.assign(language, { available: ['en', 'es'], select: vi.fn() });
  open('/events');
  // In the page header, so that landmark navigation reaches it (#2425).
  const banner = within(await screen.findByRole('banner'));
  fireEvent.click(banner.getByRole('button', { name: 'Español' }));
  expect(language.select).toHaveBeenCalledWith('es');
  language.available = null;
});

it('reads the list as the team only while visitors see the coming-soon page', async () => {
  fetchEventList.mockResolvedValue(answer());
  const open1 = open('/');
  await screen.findByRole('heading', { level: 1 });
  expect(fetchEventList).toHaveBeenLastCalledWith({}, expect.anything(), null);
  open1.unmount();
  launch.comingSoon = true;
  open('/');
  await screen.findByRole('heading', { level: 1 });
  launch.comingSoon = false;
  expect(fetchEventList).toHaveBeenLastCalledWith({}, expect.anything(), user);
});

it('shows the site banner, and reads the list again when an event ends', async () => {
  vi.useFakeTimers({ now: Date.parse('2027-05-13T17:30:00.000Z') });
  try {
    fetchEventList.mockResolvedValueOnce(answer({ upcoming: [item('clinic')] })).mockResolvedValueOnce(answer({ past: [item('clinic')] }));
    open('/');
    await act(async () => {});
    expect(screen.getByText('Site banner')).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(29 * 60_000); });
    expect(fetchEventList).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(fetchEventList).toHaveBeenCalledTimes(2);
    expect(within(screen.getByRole('region', { name: 'Past events' })).getByRole('link', { name: 'Event clinic' })).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('moves an ended event between the lists and keeps the older events already loaded', async () => {
  vi.useFakeTimers({ now: Date.parse('2027-05-13T17:30:00.000Z') });
  try {
    fetchEventList.mockResolvedValueOnce(answer({ upcoming: [item('clinic'), item('later')], past: [item('a')], nextPast: 'cursor' }))
      .mockResolvedValueOnce({ past: [item('b')], nextPast: null })
      .mockResolvedValueOnce(answer({ upcoming: [item('later')], past: [item('clinic'), item('a')], nextPast: 'cursor' }));
    open('/events');
    await act(async () => {});
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older events' })); });
    await act(async () => { vi.advanceTimersByTime(30 * 60_000); });
    const shown = (name) => within(screen.getByRole('region', { name })).getAllByRole('link').map((link) => link.textContent);
    expect(shown('Upcoming events')).toEqual(['Event later']);
    expect(shown('Past events')).toEqual(['Event clinic', 'Event a', 'Event b']);
  } finally {
    vi.useRealTimers();
  }
});

it('starts a list again when its new first page holds none of the events shown', async () => {
  vi.useFakeTimers({ now: Date.parse('2027-05-13T17:30:00.000Z') });
  try {
    fetchEventList.mockResolvedValueOnce(answer({ upcoming: [item('clinic')], past: [item('a')], nextPast: 'cursor' }))
      .mockResolvedValueOnce(answer({ past: [item('clinic'), item('gala')], nextPast: 'newer' }))
      .mockResolvedValueOnce({ past: [item('a')], nextPast: null });
    open('/events');
    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(30 * 60_000); });
    const shown = () => within(screen.getByRole('region', { name: 'Past events' })).getAllByRole('link').map((link) => link.textContent);
    expect(shown()).toEqual(['Event clinic', 'Event gala']);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older events' })); });
    expect(fetchEventList).toHaveBeenLastCalledWith({ past: 'newer' }, undefined, null);
    expect(shown()).toEqual(['Event clinic', 'Event gala', 'Event a']);
  } finally {
    vi.useRealTimers();
  }
});

it('empties a list whose new first page is empty', async () => {
  vi.useFakeTimers({ now: Date.parse('2027-05-13T17:30:00.000Z') });
  try {
    fetchEventList.mockResolvedValueOnce(answer({ upcoming: [item('clinic'), item('hidden', { endsAt: '2027-05-14T18:00:00.000Z' })] }))
      .mockResolvedValueOnce(answer({ past: [item('clinic')] }));
    open('/events');
    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(30 * 60_000); });
    expect(screen.queryByRole('link', { name: 'Event hidden' })).not.toBeInTheDocument();
    expect(screen.getByText('No events are scheduled right now.')).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('drops an ended event that the first page of past events does not name', async () => {
  vi.useFakeTimers({ now: Date.parse('2027-05-13T17:30:00.000Z') });
  try {
    const later = item('later', { endsAt: '2027-05-14T18:00:00.000Z' });
    fetchEventList.mockResolvedValueOnce(answer({ upcoming: [item('clinic'), item('talk'), later] }))
      .mockResolvedValueOnce(answer({ upcoming: [later], past: [item('clinic')], nextPast: 'cursor' }));
    open('/events');
    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(30 * 60_000); });
    expect(screen.queryByRole('link', { name: 'Event talk' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Event later' })).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the list when a later read fails, and reads it again', async () => {
  vi.useFakeTimers({ now: Date.parse('2027-05-13T17:30:00.000Z') });
  try {
    fetchEventList.mockResolvedValueOnce(answer({ upcoming: [item('clinic')] })).mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(answer({ past: [item('clinic')] }));
    open('/');
    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(30 * 60_000); });
    expect(screen.getByRole('link', { name: 'Event clinic' })).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(fetchEventList).toHaveBeenCalledTimes(3);
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(within(screen.getByRole('region', { name: 'Past events' })).getByRole('link', { name: 'Event clinic' })).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('shows the flagship once, and names the site when there is no profile', async () => {
  const flagship = item('summit', { flagship: true, linkUrl: 'https://summit.example.org/', path: null });
  fetchEventList.mockResolvedValue(answer({ organizer: null, flagship, upcoming: [item('clinic'), flagship] }));
  open('/');
  expect(await screen.findByRole('heading', { level: 1, name: 'Club site' })).toBeInTheDocument();
  expect(screen.getAllByText('Event summit')).toHaveLength(1);
  const upcoming = screen.getByRole('region', { name: 'Upcoming events' });
  expect(within(upcoming).getByRole('link', { name: 'Event clinic' })).toHaveAttribute('href', '/events/clinic');
});

it('says which events are full', async () => {
  const flagship = item('summit', { flagship: true, full: true });
  fetchEventList.mockResolvedValue(answer({ flagship, upcoming: [item('clinic', { full: true }), item('talk', { full: false }), flagship] }));
  open('/');
  const row = async (id) => (await screen.findByRole('link', { name: `Event ${id}` })).closest('li');
  expect(await row('clinic')).toHaveTextContent(/Full$/);
  expect(await row('talk')).not.toHaveTextContent('Full');
  expect(screen.getByRole('region', { name: 'Event summit' })).toHaveTextContent('Full');
});

it('adds a page of older events once, says when a page fails, and keeps the button', async () => {
  let release;
  fetchEventList.mockResolvedValueOnce(answer({ past: [item('a')], nextPast: 'cursor' }));
  open('/events');
  const button = await screen.findByRole('button', { name: 'Show older events' });
  fetchEventList.mockRejectedValueOnce(new Error('offline'));
  fireEvent.click(button);
  expect(await screen.findByText('The events could not be loaded. Try again.')).toBeInTheDocument();
  fetchEventList.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  fireEvent.click(button);
  fireEvent.click(button);
  expect(fetchEventList).toHaveBeenCalledTimes(3);
  expect(fetchEventList).toHaveBeenLastCalledWith({ past: 'cursor' }, undefined, null);
  release({ past: [item('b')], nextPast: null });
  expect(await screen.findByRole('link', { name: 'Event b' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Event a' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'All events are shown' })).toBe(button);
});

it('holds the logo\'s box before the file arrives, at its own size or at full width', async () => {
  const logo = 'cms-images/a1/logo.png';
  const image = async (logoSize) => {
    fetchEventList.mockResolvedValueOnce(answer({ organizer: { name: 'Press Club', logo }, logoSize }));
    const { container, unmount } = open('/');
    await screen.findByRole('heading', { level: 1, name: 'Press Club' });
    const { className, attributes } = container.querySelector('.organizer-header__logo');
    const found = [className.includes('--unsized'), attributes.width?.value, attributes.height?.value];
    unmount();
    return found;
  };
  expect(await image({ width: 800, height: 200 })).toEqual([false, '800', '200']);
  expect(await image(null)).toEqual([true, undefined, undefined]);
});

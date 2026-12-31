// One small event's page: the reader's own time, the calendar choices and the
// share link, and which of them a cancelled or past event keeps.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const zone = vi.hoisted(() => ({ reader: 'America/New_York' }));
vi.mock('../../lib/eventTime.js', async (importOriginal) => ({ ...await importOriginal(), readerZone: () => zone.reader }));
const subscribeSmallEvent = vi.hoisted(() => vi.fn());
const subscribeSmallEventDraft = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ loading: false, adminStatus: 'denied' }));
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => auth }));
vi.mock('../../contexts/ContentContext.jsx', () => ({ useContent: () => ({ getPublicPage: () => null }) }));
vi.mock('../../lib/organizerEvents.js', () => ({ subscribeSmallEvent, subscribeSmallEventDraft, fetchSignupState: vi.fn(async () => 'open') }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: { name: 'Club site' }, features: {} }) }));
import SmallEvent from './SmallEvent.jsx';
import { stubManifests } from '../../test/imageSizeManifests.js';

const EVENT = {
  title: 'Records clinic', subtitle: null, image: null, alt: null, description: null, people: [], cancelled: false, linkUrl: null,
  startsAt: '2027-01-14T19:00:00.000Z', endsAt: '2027-01-14T20:00:00.000Z', timezone: 'America/New_York',
  format: 'in_person', venueName: 'Library Hall', venueAddress: '1 Main St\nTrenton', eventType: null,
};
const CLUB = { name: 'Example Press Club', website: 'https://club.example.org/', logo: null };
function open(event = {}, organizer = CLUB) {
  subscribeSmallEvent.mockImplementation((id, onNext) => { onNext({ ...EVENT, ...event }); return () => {}; });
  return render(<MemoryRouter><SmallEvent id="clinic" organizer={organizer} /></MemoryRouter>);
}

beforeEach(() => { stubManifests({}); vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00.000Z'), toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); zone.reader = 'America/New_York'; });

it('shows the reader\'s time beside the event\'s own only when the two differ', () => {
  const { unmount } = open();
  expect(screen.queryByText(/Your time/)).toBeNull();
  unmount();
  zone.reader = 'America/Los_Angeles';
  open();
  expect(screen.getByText(/Your time/).textContent.replace(/\s/gu, ' ')).toBe('Your time: Thursday, 11:00 AM – 12:00 PM PST');
});

it('offers three calendars, with the page address and the whole place in them', () => {
  open();
  const trigger = screen.getByRole('button', { name: 'Add to calendar' });
  fireEvent.click(trigger);
  expect(screen.getByRole('button', { name: 'Calendar file (.ics)' })).toBeInTheDocument();
  const google = new URL(screen.getByRole('link', { name: /Google Calendar/ }).href).searchParams;
  expect(google.get('details')).toMatch(/\/events\/clinic$/);
  expect(google.get('location')).toBe('Library Hall, 1 Main St, Trenton');
  expect(screen.getByRole('link', { name: /Outlook/ })).toBeInTheDocument();
  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

it.each([['cancelled', { cancelled: true }], ['past', { startsAt: '2026-12-01T19:00:00.000Z', endsAt: '2026-12-01T20:00:00.000Z' }]])(
  'a %s event can be shared and not added to a calendar', (_state, event) => {
    open(event);
    expect(screen.getByRole('button', { name: 'Copy event link' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).toBeNull();
  },
);

it('names the organizer, then the co-organizers, on the page and in the calendar entry', () => {
  const { unmount } = open({ coOrganizers: [{ name: 'Example Library', website: 'https://library.example.org/', logo: 'cms-images/l/logo.webp' }, { name: 'Example College', website: null, logo: null }] });
  const section = screen.getByRole('region', { name: 'Organized by' });
  expect(within(section).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Example Press Club', 'Example Library', 'Example College']);
  expect(within(section).getAllByRole('link').map((link) => [link.textContent, link.href])).toEqual([
    ['Example Press Club', 'https://club.example.org/'], ['Example Library', 'https://library.example.org/'],
  ]);
  expect(section.querySelectorAll('.organizer-hosts__logo')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Add to calendar' }));
  expect(new URL(screen.getByRole('link', { name: /Google Calendar/ }).href).searchParams.get('details'))
    .toMatch(/^Organized by Example Press Club, Example Library and Example College\n\n/);
  unmount();
  // A site with no profile uses its own name.
  open({ coOrganizers: [{ name: 'Example Library' }] }, null);
  expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Club site', 'Example Library']);
});

it('is the same page with no co-organizers as before the field', () => {
  const pages = [{}, { coOrganizers: null }, { coOrganizers: [] }].map((event) => {
    const { container, unmount } = open(event);
    const html = container.innerHTML;
    unmount();
    return html;
  });
  expect(pages[0]).not.toContain('Organized by');
  expect(new Set(pages).size).toBe(1);
});

describe('the preview of a draft', () => {
  const page = () => <MemoryRouter initialEntries={['/events/clinic?preview=1']}><SmallEvent id="clinic" /></MemoryRouter>;
  const DRAFT = { ...EVENT, title: 'Draft clinic', startsAt: null, endsAt: null, format: null, venueName: null, venueAddress: null, visible: false, signup: true };
  beforeEach(() => {
    subscribeSmallEvent.mockReset().mockImplementation((id, onNext) => { onNext(null); return () => {}; });
    subscribeSmallEventDraft.mockReset().mockImplementation((id, onNext) => { onNext(DRAFT); return () => {}; });
  });
  afterEach(() => { Object.assign(auth, { loading: false, adminStatus: 'denied' }); });

  it('waits to know who asks, then shows the team an unfinished draft whose controls do nothing', async () => {
    // The sign-in is read first, and until then the status says "denied".
    auth.loading = true;
    const { rerender } = render(page());
    Object.assign(auth, { loading: false, adminStatus: 'unknown' });
    rerender(page());
    expect(screen.queryByText('This event is not available')).toBeNull();
    expect(subscribeSmallEvent).not.toHaveBeenCalled();
    auth.adminStatus = 'admin';
    rerender(page());
    expect(await screen.findByRole('heading', { level: 1, name: 'Draft clinic' })).toBeInTheDocument();
    expect(screen.getByText(/This is a preview of the saved draft/)).toBeInTheDocument();
    expect(screen.getByText('No date yet')).toBeInTheDocument();
    expect(screen.getByText('No place yet')).toBeInTheDocument();
    expect(screen.getByLabelText('Email').closest('[inert]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Copy event link', hidden: true }).closest('[inert]')).not.toBeNull();
  });

  it('takes the draft away when the reader is no longer on the team', async () => {
    auth.adminStatus = 'admin';
    const { rerender } = render(page());
    expect(await screen.findByRole('heading', { level: 1, name: 'Draft clinic' })).toBeInTheDocument();
    subscribeSmallEvent.mockImplementation(() => () => {});
    auth.adminStatus = 'denied';
    rerender(page());
    expect(screen.queryByText('Draft clinic')).toBeNull();
  });

  it('gives a visitor the published event only', async () => {
    render(page());
    expect(await screen.findByText('This event is not available')).toBeInTheDocument();
    expect(subscribeSmallEventDraft).not.toHaveBeenCalled();
  });
});

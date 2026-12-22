// One small event's page: the reader's own time, the calendar choices and the
// share link, and which of them a cancelled or past event keeps.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const zone = vi.hoisted(() => ({ reader: 'America/New_York' }));
vi.mock('../../lib/eventTime.js', async (importOriginal) => ({ ...await importOriginal(), readerZone: () => zone.reader }));
const subscribeSmallEvent = vi.hoisted(() => vi.fn());
vi.mock('../../lib/organizerEvents.js', () => ({ subscribeSmallEvent, fetchSignupState: vi.fn() }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: { name: 'Club site' }, features: {} }) }));
import SmallEvent from './SmallEvent.jsx';

const EVENT = {
  title: 'Records clinic', subtitle: null, image: null, alt: null, description: null, people: [], cancelled: false, linkUrl: null,
  startsAt: '2027-01-14T19:00:00.000Z', endsAt: '2027-01-14T20:00:00.000Z', timezone: 'America/New_York',
  format: 'in_person', venueName: 'Library Hall', venueAddress: '1 Main St\nTrenton', eventType: null,
};
function open(event = {}) {
  subscribeSmallEvent.mockImplementation((id, onNext) => { onNext({ ...EVENT, ...event }); return () => {}; });
  return render(<MemoryRouter><SmallEvent id="clinic" /></MemoryRouter>);
}

beforeEach(() => { vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00.000Z'), toFake: ['Date'] }); });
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

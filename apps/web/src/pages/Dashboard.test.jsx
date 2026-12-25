// The signed-in attendee's home (issue #168). Providers are fixtures: no
// Firebase, no network. The dashboard composes two existing cards, so what
// is under test is the shell — who gets in, what they see, and that the
// page carries no data of its own.
import { useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import AuthContext from '../contexts/AuthContext.jsx';
import ContentContext from '../contexts/ContentContext.jsx';
import EventConfigContext from '../contexts/EventConfigContext.jsx';
import ProfileContext from '../contexts/ProfileContext.jsx';
import Dashboard from './Dashboard.jsx';

// LiveUpdatesCard talks to a listener; the shell is what is under test, so
// the card is stubbed to a fixed body and its own tests cover the rest.
vi.mock('../components/LiveUpdatesCard.jsx', () => ({
  default: function LiveUpdatesCard({ onWaitingChange }) {
    useLayoutEffect(() => {
      updates.report = onWaitingChange;
      onWaitingChange(updates.waiting);
    }, [onWaitingChange]);
    return <section aria-label="Live updates fixture">Live updates</section>;
  },
}));
const updates = { waiting: false, report: null };

const READY_PROFILE = {
  displayName: '[Fixture] Alex Rivera',
  registrationStatus: 'approved',
  profileVisibility: 'attendees_only',
  badges: [],
};

const FIXTURE_SESSIONS = [
  {
    id: 'fx-s1',
    dayId: 'fx-day-1',
    startTime: '09:05',
    endTime: '09:45',
    title: '[Fixture] Morning kickoff',
    visible: true,
  },
  {
    id: 'fx-s2',
    dayId: 'fx-day-1',
    startTime: '13:30',
    endTime: '14:15',
    title: '[Fixture] Afternoon editing lab',
    visible: true,
  },
];

const FIXTURE_PAGES = [
  { id: 'travel', label: 'Travel', path: '/travel', visible: true },
  { id: 'faq', label: 'FAQ', path: '/faq', visible: true },
  { id: 'conduct', label: 'Conduct', path: '/conduct', visible: true },
  { id: 'contact', label: 'Contact', path: '/contact', visible: true },
];

function renderDashboard({
  auth = { user: { uid: 'u1' }, isAdmin: false, loading: false },
  profile = { profile: READY_PROFILE, status: 'ready', needsProfileSetup: false },
  features = { liveUpdates: true, sessionBookmarks: true },
  scheduleData = FIXTURE_SESSIONS,
  bookmarkedIds = new Set(['fx-s1', 'fx-s2']),
  pages = FIXTURE_PAGES,
  featuresStatus = 'confirmed',
  registerAt = null,
} = {}) {
  holder.bookmarkedIds = bookmarkedIds;
  return render(
    <MemoryRouter>
        <EventConfigContext.Provider
          value={{
            eventConfig: {
              timezone: 'America/Chicago',
              registration: { registerAt },
              days: [{ id: 'fx-day-1', label: 'Day one', date: '2026-10-15' }],
            },
            features,
            featuresStatus,
            theme: {},
            badges: null,
            source: 'snapshot',
          }}
        >
        <AuthContext.Provider value={auth}>
          <ProfileContext.Provider value={profile}>
            <ContentContext.Provider
              value={{
                scheduleData,
                pages,
                speakers: [],
                organizationsData: [],
                getBlock: () => null,
                getPage: () => null,
                getSectionBlocks: () => [],
              }}
            >
              <Dashboard />
            </ContentContext.Provider>
          </ProfileContext.Provider>
        </AuthContext.Provider>
      </EventConfigContext.Provider>
    </MemoryRouter>,
  );
}

// The signed-in reader's bookmarks live in a hook that subscribes; the
// tests hand the set straight through instead.
vi.mock('../hooks/useMyBookmarks.js', () => ({
  useMyBookmarks: () => ({ bookmarkedIds: holder.bookmarkedIds, loading: false }),
}));
const holder = { bookmarkedIds: new Set() };

vi.mock('../hooks/useEventClock.js', () => ({ useEventClock: () => clock.now }));
const BEFORE_EVENT = new Date('2026-10-14T12:00:00Z');
const clock = { now: BEFORE_EVENT };
afterEach(() => { clock.now = BEFORE_EVENT; });

// The registration reminder reads the form, tickets and saved answers; the
// shell test hands its state straight through.
vi.mock('../lib/useRegistrationTargets.js', () => ({
  useRegistrationTargets: () => registration.state,
}));
const NO_QUESTIONS = { status: 'ready', questionCount: 0, targets: [], saved: {} };
const registration = { state: NO_QUESTIONS };

describe('the attendee dashboard shell', () => {
  it('a signed-in attendee sees their name and their status card', () => {
    renderDashboard();
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    // The greeting carries the account's own name; the status card beside
    // it is ProfileSidebar's, which owns the registration status.
    expect(screen.getByText(/Welcome back, \[Fixture\] Alex Rivera/)).toBeInTheDocument();
    expect(screen.getByText('Registration approved')).toBeInTheDocument();
    expect(screen.getByText('Your profile')).toBeInTheDocument();
  });

  it('carries the link to the profile form', () => {
    renderDashboard();
    const link = screen.getByRole('link', { name: 'Edit your profile' });
    expect(link).toHaveAttribute('href', '/profile');
  });

  it('leads to the ticket code, except on a site with no conference', () => {
    const { unmount } = renderDashboard();
    expect(screen.getByRole('link', { name: 'Your tickets' })).toHaveAttribute('href', '/tickets/mine');
    unmount();
    renderDashboard({ features: { events: true } });
    expect(screen.queryByRole('link', { name: 'Your tickets' })).not.toBeInTheDocument();
  });

  it('says that a request to attend arrived, only to a person who waits for the approval (issue 2786)', () => {
    const show = (changes, attendeeAccess = false) => renderDashboard({
      registerAt: 'site',
      profile: { profile: { ...READY_PROFILE, registrationStatus: 'pending', ...changes }, status: 'ready', needsProfileSetup: false, attendeeAccess },
    });
    const waiting = show({});
    expect(screen.getByText(/^Your request to attend arrived/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Your tickets' })).not.toBeInTheDocument();
    waiting.unmount();
    // A speaker has access without an approval, and nobody approves the site team.
    for (const [changes, access] of [[{ speakerId: 'fx-speaker' }, true], [{ role: 'site_team' }, false]]) {
      const other = show(changes, access);
      expect(screen.queryByText(/^Your request to attend arrived/)).not.toBeInTheDocument();
      expect(screen.queryAllByText('Registration under review')).toHaveLength(access ? 0 : 1); // the profile card
      expect(screen.getByRole('link', { name: 'Your tickets' })).toBeInTheDocument();
      other.unmount();
    }
  });

  it('carries the live updates card where the event runs one', () => {
    renderDashboard();
    expect(screen.getByText('Live updates')).toBeInTheDocument();
  });

  it('an event without the live updates flag shows no dead frame', () => {
    renderDashboard({ features: { liveUpdates: false } });
    expect(screen.queryByText('Live updates')).toBeNull();
    // The status card is still there — it is the reason the reader came.
    expect(screen.getByText('Registration approved')).toBeInTheDocument();
  });

  it('a reader whose profile is not complete is still greeted and pointed at the form', () => {
    renderDashboard({
      profile: {
        profile: { displayName: '', registrationStatus: 'pending' },
        status: 'ready',
        needsProfileSetup: true,
      },
    });
    expect(screen.getByText('Welcome back. This is your place at the event.')).toBeInTheDocument();
    expect(screen.getByText('Registration under review')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Complete your profile' })).toHaveAttribute(
      'href',
      '/profile',
    );
  });

  it.each([['attendees_only', 'Not in the directory yet'], ['private', 'Hidden from the directory']])('an incomplete %s profile reads "%s" (issue 2709)', (profileVisibility, words) => {
    renderDashboard({ profile: { profile: { displayName: '', registrationStatus: 'approved', profileVisibility }, status: 'ready', needsProfileSetup: true } });
    expect(screen.getByText(words)).toBeInTheDocument();
    expect(screen.queryByText('Visible to attendees')).toBeNull();
  });

  it('a signed-out visitor gets a sign-in prompt, not an empty shell', () => {
    renderDashboard({ auth: { user: null, isAdmin: false, loading: false } });
    expect(
      screen.getByRole('heading', { name: 'Sign in to see your dashboard' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
    expect(screen.queryByText('Registration approved')).toBeNull();
  });

  // The auth handshake waits in the route's gate (components/AuthGate.jsx).
  it('waits through the account setup without flashing the shell', () => {
    renderDashboard({
      auth: { user: { uid: 'u1' }, isAdmin: false, loading: false },
      profile: { profile: null, status: 'pending-account', needsProfileSetup: false },
    });
    expect(screen.getByText('Loading your dashboard…', { selector: '.loading-status__label' })).toBeInTheDocument();
  });
});

describe('the dashboard cards', () => {
  it('lists the bookmarked sessions in programme order, with the link to the full schedule', () => {
    renderDashboard();

    const card = screen.getByRole('region', { name: 'My sessions' });
    const rows = [...card.querySelectorAll('li a')];
    expect(rows.map((row) => row.textContent)).toEqual([
      '[Fixture] Morning kickoff',
      '[Fixture] Afternoon editing lab',
    ]);
    expect(rows[0]).toHaveAttribute('href', '/schedule/fx-s1');
    expect(screen.getByRole('link', { name: 'Your full schedule' })).toHaveAttribute(
      'href',
      '/schedule/mine',
    );
  });

  it('carries the day and the time beside each session, as data', () => {
    renderDashboard();
    expect(screen.getByText(/Day one · 9:05–9:45 AM/)).toBeInTheDocument();
  });

  it('drops a finished session, marks the running one and names its room (issue 2685)', () => {
    clock.now = new Date('2026-10-15T14:30:00-05:00');
    const lab = { ...FIXTURE_SESSIONS[1], endTime: '15:00', location: 'Room 204' };
    renderDashboard({ scheduleData: [FIXTURE_SESSIONS[0], lab] });
    const card = screen.getByRole('region', { name: 'My sessions' });
    expect([...card.querySelectorAll('li')].map((row) => row.textContent)).toEqual([
      expect.stringMatching(/Afternoon editing lab Running now.*Room 204$/),
    ]);
  });

  it('says that the saved sessions are over, and still leads to them', () => {
    clock.now = new Date('2026-10-16T12:00:00Z');
    renderDashboard();
    expect(screen.getByText(/Your saved sessions have ended/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Your full schedule' })).toHaveAttribute('href', '/schedule/mine');
  });

  it('an attendee with no bookmarks gets the way back to the schedule', () => {
    renderDashboard({ bookmarkedIds: new Set() });
    expect(screen.getByText(/Bookmark sessions from the schedule/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse the schedule' })).toHaveAttribute(
      'href',
      '/schedule',
    );
  });

  it('an event without bookmarking draws no sessions card at all', () => {
    renderDashboard({ features: { liveUpdates: true, sessionBookmarks: false } });
    expect(screen.queryByText('My sessions')).toBeNull();
  });

  it('the resource cards link to the seeded pages, labelled by the page docs', () => {
    renderDashboard();
    const nav = screen.getByRole('navigation', { name: 'Event resources' });
    const links = [...nav.querySelectorAll('a')];
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Travel', '/travel'],
      ['FAQ', '/faq'],
      ['Conduct', '/conduct'],
      ['Contact', '/contact'],
    ]);
  });

  it('a hidden page draws no card, and an event with no pages draws no row', () => {
    const hidden = FIXTURE_PAGES.map((page) => ({ ...page, visible: page.id === 'travel' }));
    const { rerender } = renderDashboard({ pages: hidden });
    const nav = screen.getByRole('navigation', { name: 'Event resources' });
    expect(nav.querySelectorAll('a')).toHaveLength(1);

    rerender(
      <MemoryRouter>
        <EventConfigContext.Provider
          value={{ eventConfig: {}, features: { liveUpdates: true, sessionBookmarks: true }, theme: {}, badges: null, source: 'snapshot' }}
        >
          <AuthContext.Provider value={{ user: { uid: 'u1' }, isAdmin: false, loading: false }}>
            <ProfileContext.Provider
              value={{ profile: READY_PROFILE, status: 'ready', needsProfileSetup: false }}
            >
              <ContentContext.Provider
                value={{
                  scheduleData: FIXTURE_SESSIONS,
                  pages: [],
                  speakers: [],
                  organizationsData: [],
                  getBlock: () => null,
                  getPage: () => null,
                  getSectionBlocks: () => [],
                }}
              >
                <Dashboard />
              </ContentContext.Provider>
            </ProfileContext.Provider>
          </AuthContext.Provider>
        </EventConfigContext.Provider>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('navigation', { name: 'Event resources' })).toBeNull();
  });

  it('reminds an attendee with unanswered registration questions', () => {
    registration.state = { status: 'ready', questionCount: 2, targets: [{ id: 'account-u1', account: true }], saved: {} };
    try {
      renderDashboard();
      expect(screen.getByRole('heading', { name: 'Complete your registration' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Answer the questions' })).toHaveAttribute('href', '/registration');
    } finally {
      registration.state = NO_QUESTIONS;
    }
  });
});

describe('the cards on a slow network', () => {
  const profile = () => screen.getByRole('complementary', { name: 'Your profile' });
  const loading = () => screen.queryByText('Loading your dashboard…', { selector: '.loading-status__label' });
  const pages = () => screen.queryByRole('navigation', { name: 'Event resources' });

  afterEach(() => {
    updates.waiting = false;
    registration.state = NO_QUESTIONS;
  });

  it('stand in order: what is under a card that waits comes after its answer', () => {
    updates.waiting = true;
    renderDashboard();
    expect(profile()).toBeVisible();
    expect(screen.getByRole('region', { name: 'My sessions' })).toBeInTheDocument();
    expect(loading()).toBeInTheDocument();
    expect(pages()).toBeNull();
    act(() => updates.report(false));
    expect(loading()).toBeNull();
    expect(pages()).toBeInTheDocument();
  });

  it('a later wait hides no card that is drawn', () => {
    renderDashboard();
    act(() => updates.report(true));
    expect(loading()).toBeNull();
    expect(pages()).toBeInTheDocument();
  });

  it('time alone draws nothing under a card that waits', () => {
    vi.useFakeTimers();
    registration.state = { ...NO_QUESTIONS, status: 'loading' };
    try {
      const { container } = renderDashboard();
      act(() => vi.advanceTimersByTime(30_000));
      expect(container.querySelector('[aria-labelledby="my-sessions-heading"]').parentElement).toHaveClass('hidden');
      expect(loading()).toBeInTheDocument();
      expect(pages()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a read that cannot reach the server ends its wait', () => {
    registration.state = { ...NO_QUESTIONS, status: 'loading', unanswered: true };
    renderDashboard();
    expect(screen.queryByRole('heading', { name: /registration/ })).toBeNull();
    expect(loading()).toBeNull();
    expect(pages()).toBeInTheDocument();
  });

  it('a connection that has gone ends every wait', () => {
    updates.waiting = true;
    renderDashboard({ featuresStatus: 'cached' });
    expect(loading()).toBeNull();
    expect(pages()).toBeInTheDocument();
  });

  it('an account that cannot be read still shows the dashboard, and the profile card says why', () => {
    renderDashboard({ profile: { profile: null, status: 'pending-account', needsProfileSetup: false, profileUnanswered: true } });
    expect(profile()).toHaveTextContent('Your profile could not be loaded.');
    expect(loading()).toBeNull();
    expect(pages()).toBeInTheDocument();
  });
});

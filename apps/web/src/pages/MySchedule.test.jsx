// MySchedule — personal schedule view at /schedule/mine (issue #16). No
// Firebase, no network; useMyBookmarks is mocked directly so
// tests drive the bookmarked-id set without a Firestore listener.
import { lazy } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, useLocation } from 'react-router';
import EventConfigContext from '../contexts/EventConfigContext.jsx';
import ContentContext from '../contexts/ContentContext.jsx';
import AuthContext from '../contexts/AuthContext.jsx';
import ProfileContext from '../contexts/ProfileContext.jsx';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import { ToastProvider } from '../contexts/ToastContext.jsx';
import MySchedule from './MySchedule.jsx';
import DeferredPage from '../components/DeferredPage.jsx';
import { getDeviceBookmarks } from '../lib/deviceBookmarks.js';
import { removeDeviceBookmarks, setDeviceBookmarked } from '../lib/deviceBookmarkChanges.js';
import { createRouteAttempt, RouteLoadingContext } from '../lib/routeLoading.jsx';
import * as schedulePdf from '../lib/schedulePdf.js';
import { accountHash, chooseKeptSchedule, getKeptSchedule, keepSchedule } from '../lib/keptSchedule.js';
import { rememberSignedIn } from '../lib/signedInHint.js';

// As index.css: the handout is out of the page and of the reading order.
document.head.append(Object.assign(document.createElement('style'), { textContent: '.schedule-print { display: none; }' }));

const useMyBookmarksMock = vi.fn();
vi.mock('../hooks/useMyBookmarks.js', () => ({
  useMyBookmarks: () => useMyBookmarksMock(),
}));

// During day one of the 2099 fixture. A later value checks the open page.
const clockHolder = { now: new Date('2099-10-15T16:00:00Z') };
vi.mock('../hooks/useEventClock.js', () => ({
  useEventClock: () => clockHolder.now,
}));

const fixtureConfig = {
  name: '[Fixture] Lakeshore Docs Camp',
  timezone: 'America/Chicago',
  days: [
    { id: 'fx-day-1', label: 'Day one', date: '2099-10-15' },
    { id: 'fx-day-2', label: 'Day two', date: '2099-10-16' },
  ],
  // A surveyed venue: three places, and ONE recorded move between two of
  // them. The gaps are the point — hall → lab is recorded, lab → annex is
  // not, and the difference has to show.
  venue: {
    places: [
      { id: 'fx-hall', name: '[Fixture] Main hall', floor: 'Ground floor' },
      { id: 'fx-lab', name: '[Fixture] Editing lab', floor: 'Second floor' },
      { id: 'fx-annex', name: '[Fixture] Annex' },
    ],
    movements: [
      {
        from: 'fx-hall',
        to: 'fx-lab',
        walkingMinutes: 6,
        accessibleRoute: '[Fixture] Lift by the cloakroom, then right.',
      },
    ],
  },
};

const fixtureSessions = [
  {
    id: 'fx-early',
    dayId: 'fx-day-1',
    startTime: '09:05',
    endTime: '09:45',
    title: '[Fixture] Morning kickoff',
    placeId: 'fx-hall',
    type: 'keynote',
    speakerIds: [],
    visible: true,
  },
  {
    id: 'fx-late',
    dayId: 'fx-day-1',
    startTime: '13:30',
    endTime: '14:15',
    title: '[Fixture] Afternoon editing lab',
    placeId: 'fx-lab',
    type: 'workshop',
    speakerIds: [],
    visible: true,
  },
  // Same day as the two above, in a place the venue defines but to which
  // nobody recorded a route from the editing lab.
  {
    id: 'fx-annex-talk',
    dayId: 'fx-day-1',
    startTime: '15:00',
    endTime: '15:45',
    title: '[Fixture] Late annex talk',
    placeId: 'fx-annex',
    type: 'panel',
    speakerIds: [],
    visible: true,
  },
  {
    id: 'fx-d2',
    dayId: 'fx-day-2',
    startTime: '10:00',
    endTime: '11:00',
    title: '[Fixture] Day-two roundtable',
    type: 'panel',
    speakerIds: [],
    visible: true,
  },
  // Its dayId ('fx-day-removed') matches no entry in fixtureConfig.days —
  // simulates a session left pointing at a day an admin removed from
  // config/event.days after the session was bookmarked.
  {
    id: 'fx-orphan',
    dayId: 'fx-day-removed',
    startTime: '09:00',
    endTime: '09:30',
    title: '[Fixture] Orphaned-day session',
    type: 'panel',
    speakerIds: [],
    visible: true,
  },
];

function myScheduleElement({
  features = { schedule: true, sessionBookmarks: true },
  auth = { user: { uid: 'u1' }, loading: false },
  profile = { attendeeAccess: true },
  eventConfig = fixtureConfig,
  language = englishLanguage,
  route = <MySchedule />,
  initialEntries,
} = {}) {
  return (
    <MemoryRouter initialEntries={initialEntries}>
      <EventConfigContext.Provider
        value={{ eventConfig, features, theme: {}, badges: null, source: 'snapshot' }}
      >
        <AuthContext.Provider value={auth}>
          <ProfileContext.Provider value={{ status: auth.user ? 'ready' : 'signed-out', profileConfirmed: Boolean(auth.user), profileReady: Boolean(auth.user), ...profile }}>
            <ToastProvider>
              <ContentContext.Provider
                value={{
                  readSource: 'published',
                  isPending: () => false,
                  siteContent: {},
                  scheduleData: fixtureSessions,
                  speakers: [],
                  organizationsData: [],
                  getBlock: () => null,
                }}
              >
                <LanguageContext.Provider value={language}>{route}</LanguageContext.Provider>
              </ContentContext.Provider>
            </ToastProvider>
          </ProfileContext.Provider>
        </AuthContext.Provider>
      </EventConfigContext.Provider>
    </MemoryRouter>
  );
}

function renderMySchedule({
  bookmarkedIds = new Set(),
  bookmarksLoading = false,
  bookmarksUnread = false,
  ...options
} = {}) {
  useMyBookmarksMock.mockReturnValue({ bookmarkedIds, loading: bookmarksLoading, unread: bookmarksUnread });
  return render(myScheduleElement(options));
}

describe('MySchedule', () => {
  it('offers the reader’s own time beside the event’s (issue 1733)', () => {
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'Asia/Tokyo' });
    const { container, unmount } = renderMySchedule({ bookmarkedIds: new Set(fixtureSessions.map((session) => session.id)) });
    const shown = () => container.querySelector('.session-block time').textContent;
    const before = shown();
    fireEvent.click(screen.getByRole('radio', { name: /^Your time/ }));
    expect(shown()).not.toBe(before);
    unmount();
    zone.mockRestore();
    localStorage.clear();
  });

  beforeEach(() => {
    removeDeviceBookmarks(getDeviceBookmarks().ids);
    clockHolder.now = new Date('2099-10-15T16:00:00Z');
  });

  it('gives the route no result for the sign-in prompt when the browser keeps no bookmarks (issue 957)', async () => {
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    try {
      const attempt = createRouteAttempt({ startedAt: 0 });
      renderMySchedule({
        auth: { user: null, loading: false },
        route: <RouteLoadingContext.Provider value={attempt}><MySchedule /></RouteLoadingContext.Provider>,
      });
      expect(await screen.findByText(/Sign in to see your schedule/)).toBeInTheDocument();
      expect(attempt.result).toBeNull();
    } finally {
      refuse.mockRestore();
    }
  });

  it('shows the saves of this browser at once with no signal, where nobody was signed in', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      const { unmount } = renderMySchedule({ auth: { user: null, loading: true } });
      expect(screen.getByRole('heading', { name: 'My schedule' })).toBeInTheDocument();
      unmount();
      rememberSignedIn(true);
      renderMySchedule({ auth: { user: null, loading: true } });
      expect(screen.getByRole('heading', { name: 'Your schedule needs a connection' })).toBeInTheDocument();
    } finally {
      rememberSignedIn(false);
      onLine.mockRestore();
    }
  });

  it('says a signed-in reader offline needs a connection until the account answers (issue 1921)', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      renderMySchedule({ profile: { profileReady: false, profileConfirmed: false } });
      expect(screen.getByRole('heading', { name: 'Your schedule needs a connection' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Go to the schedule' })).toHaveAttribute('href', '/schedule');

      onLine.mockReturnValue(true);
      act(() => { globalThis.dispatchEvent(new Event('online')); });
      expect(screen.queryByRole('heading', { name: 'Your schedule needs a connection' })).toBeNull();
      expect(screen.getByText('Loading your schedule…')).toBeInTheDocument();
    } finally {
      onLine.mockRestore();
    }
  });

  it('is hidden when config/features.sessionBookmarks is off', () => {
    renderMySchedule({ features: { schedule: true, sessionBookmarks: false } });
    expect(
      screen.getByRole('heading', { name: 'This event doesn’t have a personal schedule' }),
    ).toBeInTheDocument();
  });

  it('carries a private note field on each bookmarked session, named to the owner only', () => {
    renderMySchedule({ bookmarkedIds: new Set(['fx-late']) });
    const note = screen.getByLabelText('Private note');
    // The field states who can read it, in the placeholder the reader meets
    // before they type.
    expect(note.placeholder).toBe('Only you can see this.');
    // The save answer lives in a status line beside the field, not in a
    // toast that belongs to the page.
    expect(note.closest('div').querySelector('[role="status"]')).not.toBeNull();
  });

  it('offers no calendar sync while the flag is off — the old state is the default state', () => {
    renderMySchedule({ features: { schedule: true, sessionBookmarks: true }, bookmarkedIds: new Set(['fx-late']) });
    expect(screen.queryByRole('heading', { name: 'Google Calendar' })).toBeNull();
    expect(screen.queryByRole('button', { name: /sync my sessions/i })).toBeNull();
  });

  it('offers the calendar sync when the operator turned the flag on', () => {
    renderMySchedule({
      features: { schedule: true, sessionBookmarks: true, icsExport: true, calendarSync: true },
      bookmarkedIds: new Set(['fx-late']),
    });
    expect(screen.getByRole('heading', { name: 'Google Calendar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sync my sessions/i })).toBeInTheDocument();
  });

  it('shows each calendar card once while the page changes', () => {
    const options = { features: { schedule: true, sessionBookmarks: true, icsExport: true, calendarSync: true } };
    const waiting = { bookmarkedIds: new Set(), loading: true, unread: false };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { rerender } = renderMySchedule({ ...options, bookmarksLoading: true });
    for (const ids of [['fx-late'], ['fx-late', 'fx-early'], ['fx-d2']]) {
      useMyBookmarksMock.mockReturnValue({ ...waiting, bookmarkedIds: new Set(ids), loading: false });
      rerender(myScheduleElement(options));
      for (const name of ['Keep my calendar up to date', 'Google Calendar']) expect(screen.getAllByRole('heading', { name })).toHaveLength(1);
      useMyBookmarksMock.mockReturnValue(waiting);
      rerender(myScheduleElement(options));
    }
    expect(errors.mock.calls.filter(([message]) => /same key/.test(message))).toEqual([]);
    errors.mockRestore();
  });

  it('keeps stored inconsistent flags from offering sync without the file fallback', () => {
    renderMySchedule({ features: { schedule: true, sessionBookmarks: true, calendarSync: true, icsExport: false } });
    expect(screen.queryByRole('heading', { name: 'Google Calendar' })).toBeNull();
  });

  it('keeps the file fallback and sync available after the final bookmark is removed', () => {
    renderMySchedule({ features: { schedule: true, sessionBookmarks: true, calendarSync: true, icsExport: true } });
    expect(screen.getByRole('heading', { name: 'No bookmarked sessions yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download my schedule (.ics)' })).toBeEnabled();
    expect(screen.getByRole('button', { name: /sync my sessions/i })).toBeEnabled();
  });

  it('waits for bookmarks before allowing a file download', () => {
    renderMySchedule({ bookmarksLoading: true, features: { schedule: true, sessionBookmarks: true, icsExport: true } });
    expect(screen.getByRole('button', { name: 'Download my schedule (.ics)' })).toBeDisabled();
  });

  it('offers schedule downloads and PDF retry feedback in Spanish', async () => {
    const download = vi.spyOn(schedulePdf, 'downloadMySchedulePdf')
      .mockRejectedValueOnce(new Error('The server is unavailable.'));
    const user = { uid: 'u1' };
    try {
      renderMySchedule({
        auth: { user, loading: false },
        language: { ...englishLanguage, language: 'es', text: (_en, es) => es },
        features: { schedule: true, sessionBookmarks: true, schedulePdf: true, icsExport: true },
        bookmarkedIds: new Set(['fx-early']),
      });
      expect(screen.getByRole('link', { name: 'Programa completo' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Descargar mi programa (.ics)' })).toBeEnabled();
      const pdf = screen.getByRole('button', { name: 'Descargar mi programa (PDF)' });
      fireEvent.click(pdf);
      expect(download).toHaveBeenCalledWith(expect.objectContaining({ user, language: 'es' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'No se pudo descargar tu programa en PDF. Vuelve a intentarlo.',
      );
      expect(pdf).toBeEnabled();
      download.mockRejectedValueOnce(new schedulePdf.SchedulePdfError('La descarga se detuvo.'));
      fireEvent.click(pdf);
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('La descarga se detuvo.'));
    } finally {
      download.mockRestore();
    }
  });

  it('shows a signed-out reader’s browser saves without private account controls', () => {
    setDeviceBookmarked('fx-late', true);
    renderMySchedule({ auth: { user: null, loading: false }, profile: { attendeeAccess: false },
      features: { schedule: true, sessionBookmarks: true, schedulePdf: true, calendarSync: true, icsExport: true } });
    expect(screen.getByRole('heading', { name: 'My schedule' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '[Fixture] Afternoon editing lab' })).toBeInTheDocument();
    expect(screen.getByText(/saved only in this browser/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Private note')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Share your schedule' })).toBeNull();
    expect(screen.queryByRole('button', { name: /PDF/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Google Calendar' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Download my schedule (.ics)' })).toBeInTheDocument();
  });

  it('shows browser saves when the account cannot be read, and waits when there are none', () => {
    const failed = { profile: { attendeeAccess: false, status: 'pending-account', profileConfirmed: false, profileReady: false, profileFailed: true } };
    const { unmount } = renderMySchedule(failed);
    expect(screen.getByText('Loading your schedule…')).toBeInTheDocument();
    expect(screen.queryByText('No bookmarked sessions yet')).toBeNull();
    unmount();
    setDeviceBookmarked('fx-late', true);
    renderMySchedule(failed);
    expect(screen.getByRole('heading', { name: '[Fixture] Afternoon editing lab' })).toBeInTheDocument();
    expect(screen.getByText('Your account could not be loaded. Sessions saved to it are not shown here yet.')).toBeInTheDocument();
    expect(screen.queryByText(/does not have attendee access/)).toBeNull();
  });

  it('shows a designed empty state for a signed-in user with no bookmarks', () => {
    renderMySchedule({ bookmarkedIds: new Set() });
    expect(screen.getByRole('heading', { name: 'No bookmarked sessions yet' })).toBeInTheDocument();
  });

  it('renders only bookmarked sessions, grouped by day in day order', () => {
    const { rerender } = renderMySchedule({ bookmarkedIds: new Set(['fx-late', 'fx-d2']),
      profile: { attendeeAccess: false, status: 'pending-account', profileConfirmed: false, profileReady: false } });
    expect(screen.queryByText(/does not have attendee access/)).toBeNull();
    expect(screen.queryByRole('heading', { name: 'No bookmarked sessions yet' })).toBeNull();
    expect(screen.queryByText(/saved only in this browser/)).toBeNull();
    rerender(myScheduleElement());
    const row = screen.getByRole('heading', { level: 3, name: '[Fixture] Afternoon editing lab' });
    rerender(myScheduleElement({ profile: { attendeeAccess: true, profileReady: true, profileConfirmed: false, status: 'ready' } }));
    expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Afternoon editing lab' })).toBe(row);
    expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Afternoon editing lab' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Day-two roundtable' })).toBeInTheDocument();
    expect(screen.queryByText('[Fixture] Morning kickoff')).toBeNull();
    // Both day headings render since each has a bookmarked session.
    expect(screen.getByRole('heading', { level: 2, name: /Day one/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /Day two/ })).toBeInTheDocument();
  });

  it('prints the saved sessions by day in event time, and no control', () => {
    const { container } = renderMySchedule({
      bookmarkedIds: new Set(['fx-late', 'fx-d2']), features: { schedule: true, sessionBookmarks: true, icsExport: true },
    });
    const paper = container.querySelector('.schedule-print');
    expect([...paper.querySelectorAll('.schedule-print__title')].map((title) => title.textContent))
      .toEqual(['[Fixture] Afternoon editing lab', '[Fixture] Day-two roundtable']);
    expect(paper).toHaveTextContent(/All times are event time \(CT\)\./);
    expect(paper).toHaveTextContent('[Fixture] Editing lab');
    expect(paper.querySelector('button, a, input, textarea')).toBeNull();
    // Everything else a reader can press or type in stays on the screen.
    const controls = [...container.querySelectorAll('button, a, input, textarea')];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) expect(control.closest('.no-print')).not.toBeNull();
  });

  it('keeps a past day on the page and takes off its live controls', () => {
    renderMySchedule({
      bookmarkedIds: new Set(['fx-early']),
      features: { schedule: true, sessionBookmarks: true, icsExport: true },
      eventConfig: {
        ...fixtureConfig,
        days: [
          { id: 'fx-day-1', label: 'Day one', date: '2020-01-01' },
          { id: 'fx-day-2', label: 'Day two', date: '2020-01-02' },
        ],
      },
    });
    expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Morning kickoff' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /bookmark/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).toBeNull();
  });

  it('keeps live controls after the day’s end time while a session is still to come', () => {
    clockHolder.now = new Date('2099-10-15T18:10:00Z'); // 13:10 in Chicago
    const [first, second] = fixtureConfig.days;
    renderMySchedule({
      bookmarkedIds: new Set(['fx-late']),
      features: { schedule: true, sessionBookmarks: true, icsExport: true },
      eventConfig: { ...fixtureConfig, days: [{ ...first, startTime: '09:00', endTime: '13:00' }, second] },
    });
    expect(screen.getByRole('button', { name: 'Bookmarked' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to calendar' })).toBeInTheDocument();
  });

  it('opens on the day that is left, marks its sessions, and prints in program order (issue 2685)', () => {
    clockHolder.now = new Date('2099-10-16T05:30:00Z');
    const { container } = renderMySchedule({ bookmarkedIds: new Set(['fx-late', 'fx-d2']) });
    expect(screen.getAllByRole('heading', { level: 2, name: /^Day/ }).map((day) => day.textContent)).toEqual([
      expect.stringContaining('Day two'), expect.stringContaining('Day one'),
    ]);
    expect(screen.getAllByText('Finished')).toHaveLength(1);
    expect([...container.querySelectorAll('.schedule-print__title')].map((title) => title.textContent))
      .toEqual(['[Fixture] Afternoon editing lab', '[Fixture] Day-two roundtable']);
    clockHolder.now = new Date('2099-10-15T16:00:00Z');
  });

  it('folds the finished sessions of a day that has one left, and unfolds them by a press (issue 2685)', () => {
    clockHolder.now = new Date('2099-10-15T18:30:00Z');
    const options = { bookmarkedIds: new Set(['fx-early', 'fx-late']) };
    const view = renderMySchedule(options);
    const line = screen.getByText('1 finished session');
    const fold = line.closest('details');
    expect(fold.open).toBe(false);
    expect(fold).toHaveTextContent('[Fixture] Morning kickoff');
    expect(fold).not.toHaveTextContent('[Fixture] Afternoon editing lab');
    fireEvent.click(line);
    expect(fold.open).toBe(true);
    // A session that ends while the page is open stays where the reader left it.
    clockHolder.now = new Date('2099-10-16T05:30:00Z');
    view.rerender(myScheduleElement(options));
    expect(screen.getByText('1 finished session')).toBeInTheDocument();
    clockHolder.now = new Date('2099-10-15T16:00:00Z');
  });

  it('drops row controls when the open page clock passes the day end', () => {
    const options = {
      bookmarkedIds: new Set(['fx-early']),
      features: { schedule: true, sessionBookmarks: true, icsExport: true },
    };
    const view = renderMySchedule(options);
    expect(screen.getByRole('button', { name: 'Add to calendar' })).toBeInTheDocument();
    clockHolder.now = new Date('2099-10-16T06:00:00Z');
    view.rerender(myScheduleElement(options));
    expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Morning kickoff' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).toBeNull();
    expect(screen.queryByRole('button', { name: /bookmark/i })).toBeNull();
  });

  it('omits a day heading entirely when it has no bookmarked sessions', () => {
    renderMySchedule({ bookmarkedIds: new Set(['fx-early']) });
    expect(screen.getByRole('heading', { level: 2, name: /Day one/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: /Day two/ })).toBeNull();
  });

  describe('a bookmarked session whose configured day was removed', () => {
    it('shows the "no bookmarks" empty state instead of a blank page when it is the only bookmark', () => {
      renderMySchedule({ bookmarkedIds: new Set(['fx-orphan']) });
      expect(screen.getByRole('heading', { name: 'No bookmarked sessions yet' })).toBeInTheDocument();
      expect(screen.queryByText('[Fixture] Orphaned-day session')).toBeNull();
      // Sanity: this is genuinely the "no bookmarks" branch, not a
      // coincidental blank body — no stray day-section heading either
      // (EmptyState's own "No bookmarked sessions yet" IS an <h2>).
      expect(screen.queryByRole('heading', { level: 2, name: /Day/ })).toBeNull();
    });

    it('is dropped from a mixed bookmark set — the valid session still renders, nothing is blank', () => {
      renderMySchedule({ bookmarkedIds: new Set(['fx-orphan', 'fx-early']) });
      expect(
        screen.getByRole('heading', { level: 3, name: '[Fixture] Morning kickoff' }),
      ).toBeInTheDocument();
      expect(screen.queryByText('[Fixture] Orphaned-day session')).toBeNull();
      expect(screen.getByRole('heading', { level: 2, name: /Day one/ })).toBeInTheDocument();
    });

    it('exports an empty fallback file without the orphaned session (ADR 0003)', async () => {
      renderMySchedule({
        bookmarkedIds: new Set(['fx-orphan']),
        features: { schedule: true, sessionBookmarks: true, icsExport: true },
      });
      const create = vi.fn(() => 'blob:synthetic-calendar');
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      const oldCreate = URL.createObjectURL;
      const oldRevoke = URL.revokeObjectURL;
      URL.createObjectURL = create;
      URL.revokeObjectURL = () => {};
      try {
        fireEvent.click(screen.getByRole('button', { name: /download my schedule/i }));
        const blob = create.mock.calls[0][0];
        const text = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.readAsText(blob);
        });
        expect(blob.type).toBe('text/calendar;charset=utf-8');
        expect(text).toContain('BEGIN:VCALENDAR\r\n');
        expect(text).toContain('END:VCALENDAR\r\n');
        expect(text).not.toContain('BEGIN:VEVENT');
      } finally {
        URL.createObjectURL = oldCreate;
        URL.revokeObjectURL = oldRevoke;
        click.mockRestore();
      }
    });
  });

  // THE TRANSFER LINE, AND THE ONE LIST IT BELONGS IN (design brief §4.6;
  // shared/venue.cjs). A recorded movement says what a move costs. It does
  // not say the reader is making it — here, the reader said so themselves
  // by bookmarking both ends.
  describe('a stated move between two sessions the reader chose', () => {
    it('states where, where to, and how long, from the recorded move', () => {
      renderMySchedule({ bookmarkedIds: new Set(['fx-early', 'fx-late']) });
      expect(
        screen.getByText(
          /Transfer from \[Fixture\] Main hall to \[Fixture\] Editing lab, Second floor — 6 min walk/,
        ),
      ).toBeInTheDocument();
      // The step-free way, in the operator's own words.
      expect(
        screen.getByText(/Step-free route: \[Fixture\] Lift by the cloakroom, then right\./),
      ).toBeInTheDocument();
    });

    it('says nothing where nobody recorded the route', () => {
      // Both places are defined, both sessions state one, and the reader
      // attends both — and still the site says nothing, because nobody
      // walked lab → annex and wrote it down. Silence is what an
      // unrecorded route looks like; an estimate would be the old
      // inference wearing better data.
      renderMySchedule({ bookmarkedIds: new Set(['fx-late', 'fx-annex-talk']) });
      expect(screen.queryByText(/Transfer from/)).toBeNull();
    });

    it('never opens a day with a transfer — arriving is not transferring', () => {
      renderMySchedule({ bookmarkedIds: new Set(['fx-late']) });
      expect(screen.queryByText(/Transfer from/)).toBeNull();
    });

    it('states nothing about a session that names no place', () => {
      // fx-d2 carries no placeId, so it is nowhere the reader can be routed
      // to and nowhere they can be routed from.
      renderMySchedule({ bookmarkedIds: new Set(['fx-early', 'fx-late', 'fx-d2']) });
      expect(screen.getAllByText(/Transfer from/)).toHaveLength(1);
    });
  });
});

function ScheduleProgram() {
  return <h1>Program</h1>;
}

function ScheduleRoutes({ personalSchedule }) {
  const { pathname } = useLocation();
  const personal = pathname === '/schedule/mine';
  return (
    <>
      <Link to="/schedule/mine">Open my schedule</Link>
      <DeferredPage component={personal ? personalSchedule : ScheduleProgram}
        label={personal ? 'your schedule' : 'schedule'} shape="schedule" routeKey={personal ? pathname : undefined} />
    </>
  );
}

it.each([800, 10_000])('carries a %i ms code wait through account and bookmark loading', async (codeWait) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  const heldUp = vi.fn();
  window.addEventListener('eventrunner:held-up', heldUp);
  let finish;
  const PersonalSchedule = lazy(() => new Promise((resolve) => { finish = () => resolve({ default: MySchedule }); }));
  const route = <ScheduleRoutes personalSchedule={PersonalSchedule} />;
  const auth = { user: null, loading: true };
  useMyBookmarksMock.mockReturnValue({ bookmarkedIds: new Set(), loading: true });
  const view = render(myScheduleElement({ route, auth, initialEntries: ['/schedule'] }));
  const tick = (ms) => act(() => vi.advanceTimersByTime(ms));
  const status = () => view.container.querySelector('.loading-status [role="status"]');
  const stage = () => status().closest('.loading-status');
  const late = 'This is taking longer than usual. We’re still waiting for a response.';
  try {
    expect(screen.getByRole('heading', { name: 'Program' })).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('link', { name: 'Open my schedule' })));
    expect(screen.getByText('Loading your schedule…')).toBeVisible();
    expect(status()).toBeEmptyDOMElement();
    expect(status()).toHaveAttribute('aria-live', 'polite');
    expect(stage()).toHaveAttribute('data-loading-stage', 'initial');
    expect(view.container.querySelectorAll('.loading-state__row')).toHaveLength(3);
    if (codeWait === 10_000) {
      tick(1000);
      expect(status().textContent).toBe('Loading your schedule…');
      tick(9000);
      expect(status().textContent).toBe(late);
    } else {
      tick(codeWait);
      expect(status()).toBeEmptyDOMElement();
    }
    await act(async () => finish());
    expect(view.container.querySelectorAll('.loading-state__row')).toHaveLength(3);

    if (codeWait === 800) {
      tick(199);
      expect(stage()).toHaveAttribute('data-loading-stage', 'initial');
      expect(view.container.querySelector('.held-figure')).toBeNull();
      tick(1);
      expect(stage()).toHaveAttribute('data-loading-stage', 'active');
      expect(status().textContent).toBe('Loading your schedule…');
      expect(view.container.querySelector('.held-figure')).toBeInTheDocument();
      tick(600);
      view.rerender(myScheduleElement({ route, auth: { user: { uid: 'u1' }, loading: false }, profile: { profileReady: false } }));
      expect(stage()).toHaveAttribute('data-loading-stage', 'active');
      tick(8_400);
      expect(status().textContent).toBe(late);
    } else {
      tick(50);
      expect(status()).toBeEmptyDOMElement();
    }
    expect(stage().querySelector('.loading-status__detail').textContent).toBe(late);
    view.rerender(myScheduleElement({ route }));
    expect(screen.getByRole('heading', { name: 'My schedule' })).toBeInTheDocument();
    tick(50);
    expect(status()).toBeEmptyDOMElement();
    expect(stage().querySelector('.loading-status__detail').textContent).toBe(late);
    expect(view.container.querySelectorAll('.loading-state__row')).toHaveLength(3);
    expect(heldUp).toHaveBeenCalledTimes(1);

    useMyBookmarksMock.mockReturnValue({ bookmarkedIds: new Set(), loading: false });
    view.rerender(myScheduleElement({ route }));
    expect(screen.getByRole('heading', { name: 'No bookmarked sessions yet' })).toBeInTheDocument();
    expect(status()).toBeNull();
    expect(view.container.querySelector('.held-figure')).toBeNull();
    // The route settles after the commit that ends its last wait. A browser
    // runs that check before the next event; flush it here the same way.
    await act(async () => {});

    useMyBookmarksMock.mockReturnValue({ bookmarkedIds: new Set(), loading: true });
    view.rerender(myScheduleElement({ route }));
    expect(stage()).toHaveAttribute('data-loading-stage', 'initial');
  } finally {
    view.unmount();
    window.removeEventListener('eventrunner:held-up', heldUp);
    vi.useRealTimers();
  }
});

describe('My schedule kept on this device', () => {
  const WAITING = { attendeeAccess: false, profileReady: false, profileConfirmed: false };
  const NOBODY_YET = { auth: { user: null, loading: true }, profile: WAITING };
  const question = 'Keep my schedule on this device, so it opens without a signal?';
  let onLine;

  beforeEach(() => {
    localStorage.clear();
    removeDeviceBookmarks(getDeviceBookmarks().ids);
    rememberSignedIn(true);
    onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    document.head.insertAdjacentHTML('beforeend', '<meta name="eventrunner-saved-build" content="id|2099-10-14|2099-10-14">');
  });
  afterEach(() => {
    document.querySelector('meta[name="eventrunner-saved-build"]')?.remove();
    onLine.mockRestore();
    localStorage.clear();
    vi.useRealTimers();
  });

  const keep = (uid = 'u1', ids = ['fx-late']) => {
    chooseKeptSchedule(accountHash(uid), true);
    keepSchedule(uid, ids, new Date(2099, 9, 14, 21, 5).getTime());
  };

  it('asks once, below the sessions, and remembers a yes and a no', () => {
    const { container, unmount } = renderMySchedule({ bookmarkedIds: new Set(['fx-late']) });
    const asked = screen.getByText(question);
    expect(container.querySelector('.session-block').compareDocumentPosition(asked)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    expect(getKeptSchedule()).toMatchObject({ account: accountHash('u1'), keep: false, list: null });
    expect(screen.getByRole('button', { name: 'Keep it on this device' })).toHaveFocus();
    unmount();
    renderMySchedule({ bookmarkedIds: new Set(['fx-late']) });
    expect(screen.queryByText(question)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it on this device' }));
    expect(getKeptSchedule().keep).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Do not keep it' }));
    expect(getKeptSchedule().keep).toBe(false);
  });

  it.each([
    ['before a first saved session', {}],
    ['without attendee access', { bookmarkedIds: new Set(['fx-late']), profile: { attendeeAccess: false } }],
    ['while the sessions load', { bookmarkedIds: new Set(['fx-late']), bookmarksLoading: true }],
  ])('does not ask %s', (_name, options) => {
    renderMySchedule(options);
    expect(screen.queryByText(question)).toBeNull();
  });

  it('does not ask where the site keeps no copy', () => {
    document.querySelector('meta[name="eventrunner-saved-build"]').remove();
    renderMySchedule({ bookmarkedIds: new Set(['fx-late']) });
    expect(screen.queryByText(question)).toBeNull();
  });

  it.each([
    ['before the account is known', NOBODY_YET],
    ['with the account known and not confirmed', { profile: WAITING }],
  ])('shows the kept sessions with no signal %s, to read only', (_name, options) => {
    keep('u1', ['fx-late', 'fx-gone']);
    onLine.mockReturnValue(false);
    renderMySchedule(options);
    expect(screen.getByRole('heading', { name: '[Fixture] Afternoon editing lab' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '[Fixture] Morning kickoff' })).toBeNull();
    expect(screen.getByText(/^Kept on this device Oct 14, 9:05\sPM\.$/)).toBeInTheDocument();
    expect(screen.getByText('1 saved session is not in this copy of the schedule.')).toBeInTheDocument();
    const saved = screen.getByRole('button', { name: 'Bookmarked' });
    expect(saved).toHaveAttribute('aria-disabled', 'true');
    expect(saved).not.toHaveAttribute('aria-busy');
    fireEvent.click(saved);
    expect(getDeviceBookmarks().ids).toEqual([]);
    expect(screen.getByLabelText('Private note')).toBeDisabled();
    expect(screen.getByPlaceholderText('Your note shows when the signal is back.')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Remove it from this device' }));
    expect(getKeptSchedule().list).toBeNull();
    expect(screen.getByRole('heading', { name: 'Your schedule needs a connection' })).toBeInTheDocument();
  });

  it.each([
    ['the bookmarks', { bookmarksUnread: true }, false],
    ['the account', { profile: { ...WAITING, profileFailed: true } }, true],
  ])('keeps the list, to read only, after a failed read of %s', (_name, options, browserSave) => {
    keep();
    if (browserSave) setDeviceBookmarked('fx-early', true);
    renderMySchedule(options);
    expect(screen.getByRole('heading', { name: '[Fixture] Afternoon editing lab' })).toBeInTheDocument();
    for (const saved of screen.getAllByRole('button', { name: 'Bookmarked' })) {
      expect(saved).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(saved);
    }
    expect(getDeviceBookmarks().ids).toEqual(browserSave ? ['fx-early'] : []);
    expect(screen.queryByText('No bookmarked sessions yet')).toBeNull();
  });

  it('never shows the kept sessions of another account, or after a sign-out', () => {
    onLine.mockReturnValue(false);
    keep('another');
    const other = renderMySchedule({ profile: WAITING });
    expect(screen.getByRole('heading', { name: 'Your schedule needs a connection' })).toBeInTheDocument();
    other.unmount();
    rememberSignedIn(false);
    renderMySchedule(NOBODY_YET);
    expect(screen.queryByRole('heading', { name: '[Fixture] Afternoon editing lab' })).toBeNull();
  });

  it('shows the kept sessions after five seconds of a signal that brings no answer, and until the account answers', () => {
    vi.useFakeTimers();
    keep();
    const { rerender } = renderMySchedule({ profile: WAITING });
    act(() => { vi.advanceTimersByTime(4900); });
    expect(screen.queryByRole('heading', { name: '[Fixture] Afternoon editing lab' })).toBeNull();
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getByRole('heading', { name: '[Fixture] Afternoon editing lab' })).toBeInTheDocument();
    useMyBookmarksMock.mockReturnValue({ bookmarkedIds: new Set(), loading: true });
    rerender(myScheduleElement());
    expect(screen.getByRole('heading', { name: '[Fixture] Afternoon editing lab' })).toBeInTheDocument();
    useMyBookmarksMock.mockReturnValue({ bookmarkedIds: new Set(['fx-early']), loading: false });
    rerender(myScheduleElement());
    expect(screen.getByRole('heading', { name: '[Fixture] Morning kickoff' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '[Fixture] Afternoon editing lab' })).toBeNull();
  });

  it('says when this browser has no room for the list', () => {
    renderMySchedule({ bookmarkedIds: new Set(['fx-late']) });
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    act(() => keepSchedule('u1', ['fx-late'], 1000));
    refuse.mockRestore();
    expect(screen.getByText('This browser has no room to keep your schedule on this device.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Do not keep it' }));
    expect(getKeptSchedule().keep).toBe(false);
  });

  it('says when this browser has no room for the first yes, and tries again', () => {
    renderMySchedule({ bookmarkedIds: new Set(['fx-late']) });
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    refuse.mockRestore();
    expect(screen.queryByText(question)).toBeNull();
    expect(screen.getByText('This browser has no room to keep your schedule on this device.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it on this device' }));
    expect(getKeptSchedule()).toMatchObject({ keep: true, full: false });
  });

  it('asks and answers in Spanish', () => {
    renderMySchedule({ bookmarkedIds: new Set(['fx-late']), language: SPANISH });
    expect(screen.getByText('¿Guardar mi programa en este dispositivo para abrirlo sin señal?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sí' }));
    expect(screen.getByText('Tu programa todavía no está en este dispositivo. Se guardará cuando vuelva la señal.')).toBeInTheDocument();
    act(() => keepSchedule('u1', ['fx-late'], 1000));
    expect(screen.getByText('Tu programa está guardado en este dispositivo y se abre sin señal.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quitarlo de este dispositivo' })).toHaveFocus();
  });
});

const SPANISH = { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish };

describe('my schedule in Spanish', () => {
  const words = () => document.body.textContent;
  it.each([
    ['no saved sessions', {}, 'Todavía no guardaste sesiones', 'Mira el programa y guarda las sesiones que no te quieres perder.'],
    ['an event with no personal schedule', { features: { schedule: true } }, 'Este evento no tiene un programa personal', 'Encontrarás todo lo demás del evento en la página del programa.'],
  ])('reads in Spanish for %s', (_name, options, heading, description) => {
    renderMySchedule({ ...options, language: SPANISH });
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    expect(words()).toContain(description);
  });

  it('says where the browser saves are, for one and for two sessions', () => {
    setDeviceBookmarked('fx-late', true);
    const signedOut = renderMySchedule({ auth: { user: null, loading: false }, profile: { attendeeAccess: false }, language: SPANISH });
    expect(words()).toContain('Estas sesiones están guardadas solo en este navegador. La configuración del navegador puede borrarlas.');
    signedOut.unmount();
    const one = renderMySchedule({ language: SPANISH });
    expect(words()).toContain('Hay 1 sesión guardada en este navegador que no está en tu cuenta.');
    expect(words()).toContain('Guardada en este navegador, pero todavía no en tu cuenta.');
    one.unmount();
    setDeviceBookmarked('fx-early', true);
    renderMySchedule({ language: SPANISH });
    expect(words()).toContain('Hay 2 sesiones guardadas en este navegador que no están en tu cuenta.');
  });
});

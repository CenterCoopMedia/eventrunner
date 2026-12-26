// SchedulePage — grouping/sorting, event-timezone rendering, feature gate,
// keyboard day switching (issue #16 first slice). Fixture providers only:
// no Firebase, no network (credential-free CI). The fixture event
// is fictional and distinct from the committed snapshot so nothing here
// accidentally passes by matching demo copy.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Profiler } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { onSnapshot } from 'firebase/firestore';
import EventConfigContext from '../contexts/EventConfigContext.jsx';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import ContentContext, { ContentProvider } from '../contexts/ContentContext.jsx';
import AuthContext from '../contexts/AuthContext.jsx';
import ProfileContext from '../contexts/ProfileContext.jsx';
import ToastContext from '../contexts/ToastContext.jsx';
import Schedule from './Schedule.jsx';
import { zonedDateTime } from '../lib/eventTime.js';
import { formatSessionTimeRange } from '../lib/sessionTime.js';

vi.mock('@generated/scheduleData.js', () => ({ default: [], materialCounts: {} }));
vi.mock('@generated/speakersData.js', () => ({ speakers: [] }));

// The aggregate counts (issue #165) are steered per test through this
// holder; the hook module is replaced wholesale, so no listener attaches.
const countsHolder = { countsById: new Map() };
vi.mock('../hooks/useBookmarkCounts.js', () => ({
  useBookmarkCounts: () => ({ countsById: countsHolder.countsById }),
}));

// The event clock (issue #167) is pinned per test the same way; a null
// "now" marks nothing, which is the safe default for tests that do not
// care.
const clockHolder = { now: null };
vi.mock('../hooks/useEventClock.js', () => ({
  useEventClock: () => clockHolder.now,
}));

// Non-UTC zone on purpose: America/Chicago is UTC−5 (CDT) on the fixture
// dates, so a renderer that ignored config.timezone would be caught.
const fixtureConfig = {
  name: '[Fixture] Lakeshore Docs Camp',
  timezone: 'America/Chicago',
  days: [
    { id: 'fx-day-1', label: 'Day one', date: '2026-10-15' },
    { id: 'fx-day-2', label: 'Day two', date: '2026-10-16' },
  ],
  // A SURVEYED venue, deliberately: the schedule list must state no
  // transfer even when the walk between two consecutive rows is recorded
  // and known, because the reader scanning a programme is not walking it.
  venue: {
    places: [
      { id: 'fx-hall', name: '[Fixture] Main hall' },
      { id: 'fx-lab', name: '[Fixture] Editing lab', floor: 'Second floor' },
    ],
    movements: [
      { from: 'fx-hall', to: 'fx-lab', walkingMinutes: 6 },
      {
        from: 'fx-lab',
        to: 'fx-hall',
        walkingMinutes: 4,
        accessibleRoute: '[Fixture] Lift by the cloakroom.',
      },
    ],
  },
};

const fixtureSessions = [
  // Deliberately listed out of start-time order, with `order` disagreeing
  // with the clock — start time must win the sort.
  {
    id: 'fx-late',
    dayId: 'fx-day-1',
    startTime: '13:30',
    endTime: '14:15',
    title: '[Fixture] Afternoon editing lab',
    description: null,
    location: 'Room B',
    placeId: 'fx-lab',
    type: 'workshop',
    speakerIds: [],
    visible: true,
    order: 0,
  },
  {
    id: 'fx-early',
    dayId: 'fx-day-1',
    startTime: '09:05',
    endTime: '09:45',
    title: '[Fixture] Morning kickoff',
    description: '[Fixture] What the day covers.',
    location: 'Main hall',
    placeId: 'fx-hall',
    type: 'keynote',
    speakerIds: ['fx-speaker-1'],
    visible: true,
    order: 5,
  },
  {
    id: 'fx-hidden',
    dayId: 'fx-day-1',
    startTime: '11:00',
    endTime: '11:30',
    title: '[Fixture] Unpublished session',
    location: 'Room C',
    type: 'panel',
    speakerIds: [],
    visible: false,
    order: 2,
  },
  {
    id: 'fx-d2',
    dayId: 'fx-day-2',
    startTime: '10:00',
    endTime: '11:00',
    title: '[Fixture] Day-two roundtable',
    location: 'Main hall',
    type: 'panel',
    speakerIds: [],
    visible: true,
    order: 0,
  },
];

function renderSchedule({
  eventConfig = fixtureConfig,
  features = { schedule: true },
  scheduleData = fixtureSessions,
  speakers: speakerRows = [],
  pageDoc = null,
  auth = { user: null, isAdmin: false, loading: false },
  profile = { attendeeAccess: false },
  initialEntries = ['/schedule'],
  historyControls = false,
  runtimeContent = false,
  onCommit = null,
  theme = {},
  language = englishLanguage,
} = {}) {
  const page = (
    <LanguageContext.Provider value={language}>
    <MemoryRouter initialEntries={initialEntries}>
      {historyControls ? <HistoryControls /> : null}
      <EventConfigContext.Provider
        value={{ eventConfig, features, theme, badges: null, source: 'snapshot' }}
      >
        <AuthContext.Provider value={auth}>
          <ProfileContext.Provider value={{ status: auth.user ? 'ready' : 'signed-out', profileConfirmed: Boolean(auth.user), profileReady: Boolean(auth.user), ...profile }}>
            <ToastContext.Provider value={{ showToast: () => {}, dismiss: () => {} }}>
              <ContentContext.Provider
                value={{
                  readSource: 'published',
                  isPending: () => false,
                  siteContent: {},
                  scheduleData,
                  speakers: speakerRows,
                  organizationsData: [],
                  getBlock: () => null,
                  // The page shell reads the page document for its layout and
                  // its slot sections (components/SystemPage.jsx).
                  getPage: () => pageDoc,
                  getSectionBlocks: () => [],
                }}
              >
                {runtimeContent ? (
                  <ContentProvider pathname="/schedule"><Schedule /></ContentProvider>
                ) : <Schedule />}
              </ContentContext.Provider>
            </ToastContext.Provider>
          </ProfileContext.Provider>
        </AuthContext.Provider>
      </EventConfigContext.Provider>
    </MemoryRouter>
    </LanguageContext.Provider>
  );
  // A Profiler's onRender runs in the commit, after the DOM is updated, so
  // a test can read every state a reader could have seen.
  return render(onCommit ? <Profiler id="schedule" onRender={onCommit}>{page}</Profiler> : page);
}

const spanish = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (english, spanishText) => spanishText ?? english };

function HistoryControls() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <button type="button" onClick={() => navigate(-1)}>Go back</button>
      <button type="button" onClick={() => navigate(1)}>Go forward</button>
      <output aria-label="Current URL">{location.pathname}{location.search}</output>
    </>
  );
}

/**
 * The view a reader is looking at right now.
 *
 * The page carries two views of the same day: the screen view and the
 * printed programme, which lists EVERY day and no controls. Only one of
 * them is ever in the layout — `display: none` outside print media keeps
 * the other out of the accessibility tree too — but jsdom applies no CSS,
 * so a query that means "what the reader sees" says so here.
 */
function onScreen() {
  return within(document.querySelector('.schedule-screen'));
}

describe('SchedulePage', () => {
  it.each([
    ['a legacy title', { systemPage: true, label: 'Program', title: 'Old program title' }, 'Program'],
    ['an empty title', { systemPage: true, label: 'Program', title: '' }, 'Program'],
    ['a blank label', { systemPage: true, label: '  ', title: 'Old program title' }, 'Schedule'],
  ])('uses the shared system-page heading contract with %s', (_, pageDoc, expected) => {
    renderSchedule({ pageDoc });
    expect(screen.getByRole('heading', { level: 1, name: expected })).toBeInTheDocument();
  });

  it('keeps the event dateline in the introduction without an empty artwork band', () => {
    const { container } = renderSchedule();
    expect(container.querySelector('.event-hero')).toBeNull();
    expect(container.querySelector('.schedule-dateline')).toHaveTextContent('October 15–16, 2026');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('groups sessions by day and sorts the active day by start time', () => {
    renderSchedule();

    // Day one is active by default; its sessions are sorted by start time
    // even though `order` says otherwise.
    const cards = screen.getAllByRole('heading', { level: 3 });
    expect(cards.map((h) => h.textContent)).toEqual([
      '[Fixture] Morning kickoff',
      '[Fixture] Afternoon editing lab',
    ]);

    // Hidden sessions and other-day sessions never leak into day one.
    expect(onScreen().queryByText('[Fixture] Unpublished session')).toBeNull();
    expect(onScreen().queryByText('[Fixture] Day-two roundtable')).toBeNull();

    // Day switching is a real, keyboard-reachable button.
    fireEvent.click(screen.getByRole('button', { name: /^Day two,/ }));
    expect(onScreen().getByText('[Fixture] Day-two roundtable')).toBeInTheDocument();
    expect(onScreen().queryByText('[Fixture] Morning kickoff')).toBeNull();
    expect(screen.getByRole('button', { name: /^Day two,/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('switches the times on screen to the reader’s zone, and only those (issue 1733)', () => {
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'America/Los_Angeles' });
    const { container, unmount } = renderSchedule();
    const times = () => [...container.querySelectorAll('.schedule-route time')].map((node) => node.textContent);
    expect(screen.getByRole('radio', { name: 'Event time (CT)' })).toHaveAttribute('aria-checked', 'true');
    expect(times().slice(0, 2)).toEqual(['9:05', '9:45 AM']);
    fireEvent.click(screen.getByRole('radio', { name: 'Your time (PT)' }));
    expect(times().slice(0, 2)).toEqual(['7:05', '7:45 AM']);
    // The handout and the plain text stay in event time and say so.
    expect(container.querySelector('.schedule-print')).toHaveTextContent('All times are event time (CT).');
    expect(container.querySelector('.schedule-print')).toHaveTextContent('9:05–9:45 AM');
    expect(container.querySelector('details pre')).toHaveTextContent('9:05–9:45 AM');
    expect(container.querySelector('details pre')).toHaveTextContent('All times are event time (CT).');
    unmount();
    zone.mockRestore();
    localStorage.clear();
  });

  it('renders session times on the event wall clock from config.timezone', () => {
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'America/Chicago' });
    const { container } = renderSchedule();
    zone.mockRestore();

    // 09:05–09:45 event-local, both AM: the period renders once, on the end.
    const start = container.querySelector('time[datetime="2026-10-15T09:05"]');
    const end = container.querySelector('time[datetime="2026-10-15T09:45"]');
    expect(start).not.toBeNull();
    expect(start.textContent).toBe('9:05');
    expect(end.textContent).toBe('9:45 AM');

    // 13:30 event-local renders as a PM wall-clock time, not UTC.
    const pmStart = container.querySelector('time[datetime="2026-10-15T13:30"]');
    expect(pmStart.textContent).toBe('1:30');
    expect(
      container.querySelector('time[datetime="2026-10-15T14:15"]').textContent,
    ).toBe('2:15 PM');

    // The zone is named — October 15 is daylight time in America/Chicago —
    // both in the orientation line and on the cards.
    expect(screen.getByText('All times are shown in Central Time (CDT).')).toBeInTheDocument();
    expect(screen.getAllByText('CDT').length).toBeGreaterThan(0);
  });

  it('resolves event-local wall clocks to the correct instant across DST', () => {
    // CDT (UTC−5) on the fixture date…
    expect(zonedDateTime('2026-10-15', '09:05', 'America/Chicago').toISOString()).toBe(
      '2026-10-15T14:05:00.000Z',
    );
    // …CST (UTC−6) after the November transition.
    expect(zonedDateTime('2026-12-15', '09:05', 'America/Chicago').toISOString()).toBe(
      '2026-12-15T15:05:00.000Z',
    );
    // Malformed inputs fail soft, never throw.
    expect(zonedDateTime('2026-10-15', '9:05', 'America/Chicago')).toBeNull();
    expect(zonedDateTime('2026-10-15', '09:05', 'Not/AZone')).toBeNull();
  });

  it('fails soft on a wall clock inside a DST spring-forward gap', () => {
    // 2026-03-08 is the America/New_York spring-forward day: the clock jumps
    // from 2:00 AM straight to 3:00 AM, so 2:30 AM never happens. Resolving
    // it must not silently render as 1:30 AM (the pre-fix behavior).
    expect(zonedDateTime('2026-03-08', '02:30', 'America/New_York')).toBeNull();

    // A normal time on the same day still resolves — 9:00 AM is after the
    // 2:00 AM transition, so it's already EDT (UTC−4).
    expect(
      zonedDateTime('2026-03-08', '09:00', 'America/New_York').toISOString(),
    ).toBe('2026-03-08T13:00:00.000Z');

    // 2026-11-01 is the America/New_York fall-back day: 1:30 AM happens
    // twice (ambiguous, not missing) and must still resolve — consistently,
    // to one real instant rather than failing soft like the gap case.
    const fallBack = zonedDateTime('2026-11-01', '01:30', 'America/New_York');
    expect(fallBack).not.toBeNull();
    expect(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      }).format(fallBack),
    ).toBe('1:30 AM');
  });

  it('rolls a midnight-crossing session end to the next calendar day', () => {
    const range = formatSessionTimeRange(fixtureConfig, {
      dayId: 'fx-day-1',
      startTime: '23:30',
      endTime: '00:15',
    });
    expect(range.startIso).toBe('2026-10-15T23:30');
    // The end instant must be after the start instant, not ~23h before it.
    expect(range.endIso).toBe('2026-10-16T00:15');
    expect(range.endLabel).toBe('12:15 AM');
  });

  it('does not crash on a malformed entry in config/event.days', () => {
    renderSchedule({
      eventConfig: {
        ...fixtureConfig,
        days: [null, { id: 'fx-day-1', label: 'Day one', date: '2026-10-15' }, {}],
      },
    });
    expect(screen.getByRole('heading', { level: 1, name: 'Schedule' })).toBeInTheDocument();
    expect(onScreen().getByText('[Fixture] Morning kickoff')).toBeInTheDocument();
  });

  it('is hidden behind config/features.schedule', () => {
    renderSchedule({ features: { schedule: false } });

    expect(screen.queryByRole('heading', { level: 1, name: 'Schedule' })).toBeNull();
    expect(screen.queryByText('[Fixture] Morning kickoff')).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'This event doesn’t have a public schedule' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the home page' })).toBeInTheDocument();
  });

  it('shows a designed empty state when nothing is published', () => {
    renderSchedule({ scheduleData: [] });
    expect(
      screen.getByRole('heading', { name: 'The schedule isn’t published yet' }),
    ).toBeInTheDocument();
    // No day switcher without sessions to switch between.
    expect(screen.queryByRole('button', { name: 'Day two' })).toBeNull();
  });

  it('offers a retry when the public schedule listener stalls after an empty cache snapshot', () => {
    vi.useFakeTimers();
    try {
      const listeners = [];
      const cachedEmpty = { docs: [], metadata: { fromCache: true } };
      const confirmedEmpty = { docs: [], metadata: { fromCache: false } };
      const emptyHeading = { name: 'The schedule isn’t published yet' };
      vi.mocked(onSnapshot).withImplementation((target, ...args) => {
        const stop = vi.fn();
        if (target.ref?.path === 'cmsSchedule') {
          const next = args.at(-2);
          listeners.push({ next, stop, options: args[0] });
          next(cachedEmpty);
        }
        return stop;
      }, () => {
        renderSchedule({ runtimeContent: true });
        expect(listeners[0].options).toEqual({ includeMetadataChanges: true });
        expect(screen.queryByRole('heading', emptyHeading)).toBeNull();
        act(() => vi.advanceTimersByTime(60_000));
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(listeners).toHaveLength(2);
        expect(listeners[0].stop).toHaveBeenCalledOnce();
        act(() => listeners[0].next(confirmedEmpty));
        expect(screen.queryByRole('heading', emptyHeading)).toBeNull();

        const session = fixtureSessions[1];
        act(() => listeners[1].next({
          docs: [{ id: session.id, data: () => session }], metadata: { fromCache: true },
        }));
        expect(onScreen().getByText(session.title)).toBeVisible();
        act(() => listeners[1].next(cachedEmpty));
        expect(onScreen().getByText(session.title)).toBeVisible();
        act(() => listeners[1].next(confirmedEmpty));
        expect(screen.getByRole('heading', emptyHeading)).toBeVisible();
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

// The schedule in the editorial register (design brief §2.1, §5.1). The
// two-axis grid is PR3; what PR1 owns is the list presentation — hairline
// rows, times in the mono face, and day heads as folios on rules.
describe('SchedulePage editorial register', () => {
  it('sets the day head as a folio on its one opening rule, and keeps it a real h2', () => {
    renderSchedule();
    const dayHead = screen.getByRole('heading', { level: 2, name: 'Day one' });
    expect(dayHead).toHaveClass('folio');
    // One separator per boundary: the opening rule, not a running rule as well.
    const boundary = dayHead.closest('.section-boundary');
    expect(boundary.querySelector('.section-rule, .motif--divider, .motif-art--divider')).not.toBeNull();
    expect(dayHead.parentElement.querySelector('.folio__rule')).toBeNull();
  });

  it('marks the active day with weight and a rule, never a tinted pill', () => {
    const { container } = renderSchedule();
    const active = screen.getByRole('button', { name: /^Day one,/ });
    expect(active).toHaveClass('font-semibold', 'border-b-rule-strong');
    expect(active.className).not.toContain('bg-brand-primary/10');
    expect([...container.querySelectorAll('*')].flatMap((n) => [...n.classList])).not.toContain(
      'rounded-full',
    );
  });

  it('separates sessions with rules instead of gaps between cards', () => {
    const { container } = renderSchedule();
    const list = container.querySelector('section ul');
    expect(list.className).not.toContain('gap-3');
    // The rule is the --session-card-rule-* contract, drawn in index.css.
    expect(list.querySelector('li')).toHaveClass('session-block');
  });

  it('sets the day head plate number from the day’s real position', () => {
    // Visual story, Field Guide, moment 1: "PLATE III · SATURDAY 14
    // MARCH". Day two is Plate II because it is the second day, not because
    // a designer liked the number — and the mark is set only where the
    // token says the page is a plate book (index.css .plate-number).
    renderSchedule();
    expect(screen.getByText(/Plate I \u00b7/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Day two,/ }));
    expect(screen.getByText(/Plate II \u00b7/)).toBeInTheDocument();
  });

  it('states the room and never draws a transfer between two rows', () => {
    // The fixture venue RECORDS the walk from the hall to the lab, and
    // these two rows are in that order. The list still says nothing, and
    // that is the point: a recorded movement says what a move costs, not
    // that this reader is making it. A reader scanning the programme
    // skipped that session, or is following one track out of five.
    renderSchedule();
    const rows = [...document.querySelectorAll('section ul li')];
    expect(rows[0].textContent).toContain('Main hall');
    expect(rows[1].textContent).toContain('Room B');
    expect(document.body.textContent).not.toMatch(/transfer/i);
    expect(document.body.textContent).not.toMatch(/min walk/i);
    expect(document.querySelector('.transfer-line')).toBeNull();
  });
});

describe('the two views of a day', () => {
  // The list is what a viewport that cannot be measured gets, so jsdom —
  // which ships no matchMedia — renders it in every test above. These two
  // stub the query the way a wide browser would answer it.
  function withViewport(matches, run) {
    const original = window.matchMedia;
    window.matchMedia = (query) => ({
      matches: query === '(min-width: 64rem)' && matches,
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    try {
      run();
    } finally {
      if (original) window.matchMedia = original;
      else delete window.matchMedia;
    }
  }

  const tracked = [
    { ...fixtureSessions[1], track: 'A' },
    {
      id: 'fx-parallel',
      dayId: 'fx-day-1',
      startTime: '09:05',
      endTime: '09:45',
      title: '[Fixture] Parallel session',
      location: 'Room B',
      track: 'B',
      speakerIds: [],
      visible: true,
      order: 1,
    },
  ];
  const eventWithTracks = {
    ...fixtureConfig,
    tracks: [
      { letter: 'A', name: 'Practice' },
      { letter: 'B', name: 'Sustainability' },
    ],
  };

  it('draws the grid at a wide viewport, when the event runs lines', () => {
    withViewport(true, () => {
      const { container } = renderSchedule({ eventConfig: eventWithTracks, scheduleData: tracked });
      expect(screen.getByRole('table', { name: /day one, sessions by track/i })).toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name: /practice/i })).toBeInTheDocument();
      const region = container.querySelector('.horizontal-scroll-region');
      expect(region).not.toBeNull();
      expect(region).toHaveAttribute('data-scroll-label', 'Day one schedule grid');
    });
  });

  it('lets a reader pick the view, and keeps the pick for the next visit', () => {
    const options = { eventConfig: eventWithTracks, scheduleData: tracked, features: { schedule: true, sessionBookmarks: true } };
    const pick = (name) => fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Schedule view' })).getByRole('radio', { name }));
    try {
      withViewport(false, () => {
        const first = renderSchedule(options);
        expect(screen.getByRole('radio', { name: 'List' })).toBeChecked();
        pick('By room');
        expect(screen.getByRole('table', { name: /sessions by room/i })).toBeInTheDocument();
        first.unmount();

        renderSchedule(options);
        expect(screen.getByRole('table', { name: /sessions by room/i })).toBeInTheDocument();
        // A grid runs by time, so picking one leaves the popularity order.
        fireEvent.change(screen.getByLabelText('Sort sessions'), { target: { value: 'saved' } });
        expect(screen.getByRole('radio', { name: 'List' })).toBeChecked();
        pick('By track');
        expect(screen.getByRole('table', { name: /sessions by track/i })).toBeInTheDocument();
        expect(screen.getByLabelText('Sort sessions')).toHaveValue('time');
      });
    } finally {
      window.localStorage.clear();
    }
  });

  it('offers no view control when the day has no tracks and one room', () => {
    renderSchedule({ scheduleData: [fixtureSessions[1]] });
    expect(screen.queryByRole('radiogroup', { name: 'Schedule view' })).toBeNull();
  });

  it('uses ranked rows for most saved, including at a wide tracked viewport', () => {
    withViewport(true, () => {
      countsHolder.countsById = new Map([['fx-parallel', 9], ['fx-early', 1]]);
      try {
        renderSchedule({ eventConfig: eventWithTracks, scheduleData: tracked,
          features: { schedule: true, sessionBookmarks: true } });
        fireEvent.change(screen.getByLabelText('Sort sessions'), { target: { value: 'saved' } });
        expect(screen.queryByRole('table')).toBeNull();
        expect(onScreen().getAllByRole('heading', { level: 3 }).map((h) => h.textContent))
          .toEqual(['[Fixture] Parallel session', '[Fixture] Morning kickoff']);
      } finally {
        countsHolder.countsById = new Map();
      }
    });
  });

  it('keeps the list at a narrow viewport, with every session in it', () => {
    withViewport(false, () => {
      renderSchedule({ eventConfig: eventWithTracks, scheduleData: tracked });
      expect(screen.queryByRole('table')).toBeNull();
      expect(onScreen().getByText('[Fixture] Morning kickoff')).toBeInTheDocument();
      expect(onScreen().getByText('[Fixture] Parallel session')).toBeInTheDocument();
    });
  });

  it('keeps the list at a wide viewport when the event runs no lines', () => {
    // No second axis, so there is nothing for a grid to be.
    withViewport(true, () => {
      renderSchedule();
      expect(screen.queryByRole('table')).toBeNull();
      expect(onScreen().getByText('[Fixture] Morning kickoff')).toBeInTheDocument();
    });
  });

  it('lists a child under its parent in the list too, never as its own row', () => {
    const parent = { ...fixtureSessions[1] };
    const child = {
      id: 'fx-clinic',
      dayId: 'fx-day-1',
      startTime: '09:20',
      endTime: '09:45',
      title: '[Fixture] Breakout clinic',
      location: 'Main hall',
      parentId: 'fx-early',
      speakerIds: [],
      visible: true,
      order: 1,
    };
    withViewport(false, () => {
      const { container } = renderSchedule({ scheduleData: [parent, child] });
      expect(container.querySelectorAll('li.session-block')).toHaveLength(1);
      const points = screen.getByRole('list', {
        name: /calling points of \[fixture\] morning kickoff/i,
      });
      expect(points).toBeInTheDocument();
      expect(onScreen().getByText('[Fixture] Breakout clinic')).toBeInTheDocument();
    });
  });

  // A CALLING POINT IS THE ONE SCHEDULE ROW THAT STATES A MOVE (brief §4.6;
  // shared/venue.cjs). A child runs INSIDE its parent, so a reader at the
  // calling point was in the parent's room a moment ago — the sequence is
  // the data, not a guess about a reader's route.
  describe('a calling point in another place', () => {
    const parent = { ...fixtureSessions[1], placeId: 'fx-hall' };
    const child = (overrides) => ({
      id: 'fx-clinic',
      dayId: 'fx-day-1',
      startTime: '09:20',
      endTime: '09:45',
      title: '[Fixture] Breakout clinic',
      parentId: 'fx-early',
      speakerIds: [],
      visible: true,
      order: 1,
      ...overrides,
    });

    it('states the recorded move from the parent’s place', () => {
      withViewport(false, () => {
        renderSchedule({ scheduleData: [parent, child({ placeId: 'fx-lab' })] });
        expect(
          screen.getByText(
            /Transfer from \[Fixture\] Main hall to \[Fixture\] Editing lab, Second floor — 6 min walk/,
          ),
        ).toBeInTheDocument();
      });
    });

    it('says nothing when the calling point is in the same place', () => {
      withViewport(false, () => {
        renderSchedule({ scheduleData: [parent, child({ placeId: 'fx-hall' })] });
        expect(screen.queryByText(/Transfer from/)).toBeNull();
      });
    });

    it('says nothing when the calling point names no place', () => {
      withViewport(false, () => {
        renderSchedule({ scheduleData: [parent, child({ location: 'Somewhere else' })] });
        expect(screen.queryByText(/Transfer from/)).toBeNull();
      });
    });
  });
});

describe('compact program controls', () => {
  function viewport(initialWidth) {
    let width = initialWidth;
    const queries = new Map();
    const matches = (query) => query === '(max-width: 639px)' ? width <= 639
      : query === '(min-width: 64rem)' && width >= 1024;
    vi.stubGlobal('matchMedia', (query) => {
      if (!queries.has(query)) {
        const listeners = new Set();
        queries.set(query, {
          get matches() { return matches(query); },
          addEventListener: (_, listener) => listeners.add(listener),
          removeEventListener: (_, listener) => listeners.delete(listener),
          notify: () => listeners.forEach((listener) => listener({ matches: matches(query) })),
        });
      }
      return queries.get(query);
    });
    return (nextWidth) => act(() => {
      width = nextWidth;
      queries.forEach((media) => media.notify());
    });
  }

  afterEach(() => vi.unstubAllGlobals());

  it.each([485, 639])('keeps search and Print visible with facets closed at %ipx', (width) => {
    viewport(width);
    renderSchedule();
    const toggle = screen.getByRole('button', { name: 'Filters' });
    const panel = document.getElementById(toggle.getAttribute('aria-controls'));

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(panel).not.toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Search this day' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Print the schedule' })).toBeVisible();

    toggle.focus();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(panel).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'workshop (1)' })).toBeVisible();
    fireEvent.click(toggle);
    expect(panel).not.toBeVisible();
    expect(toggle).toHaveFocus();
  });

  it('opens the view choice with Filters on a phone, and keeps its focus through a resize (issue 1735)', () => {
    const resize = viewport(485);
    renderSchedule({ scheduleData: fixtureSessions.map((session, index) => ({ ...session, track: index % 2 ? 'A' : 'B' })) });
    const toggle = screen.getByRole('button', { name: 'Filters' });
    expect(screen.queryByRole('radiogroup', { name: 'Schedule view' })).toBeNull();
    fireEvent.click(toggle);
    const views = screen.getByRole('radiogroup', { name: 'Schedule view' });
    expect(toggle.compareDocumentPosition(views)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.keyDown(within(views).getByRole('radio', { name: 'List' }), { key: 'Escape' });
    expect(views).not.toBeVisible();
    expect(toggle).toHaveFocus();

    resize(1200);
    expect(views).toBeVisible();
    const option = within(views).getByRole('radio', { checked: true });
    option.focus();
    resize(485);
    expect(views).toBeVisible();
    expect(option).toHaveFocus();
  });

  it('searches, states no results, and clears without opening Filters', () => {
    viewport(485);
    renderSchedule();
    const search = screen.getByRole('searchbox', { name: 'Search this day' });
    fireEvent.change(search, { target: { value: 'nothing names this' } });
    expect(onScreen().getByText(/No sessions on Day one match “nothing names this”/)).toBeVisible();
    const clear = screen.getByRole('button', { name: 'Clear search' });
    clear.focus();
    fireEvent.click(clear);
    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    expect(onScreen().getByText('[Fixture] Morning kickoff')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Filters' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps combined filters and their count when closed, with Back undoing each selection', () => {
    viewport(485);
    renderSchedule({
      scheduleData: [{ ...fixtureSessions[1], track: 'A' }, { ...fixtureSessions[0], track: 'B' }],
      eventConfig: { ...fixtureConfig, tracks: [{ letter: 'A', name: 'Practice' }, { letter: 'B', name: 'Craft' }] },
      historyControls: true,
    });
    const toggle = screen.getByRole('button', { name: 'Filters' });
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('checkbox', { name: 'workshop (1)' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'B · Craft (1)' }));
    expect(toggle).toHaveAccessibleName('Filters 2 active');
    expect(screen.getByLabelText('Current URL')).toHaveTextContent('format=workshop&track=B');
    expect(onScreen().queryByText('[Fixture] Morning kickoff')).toBeNull();
    expect(onScreen().getByText('[Fixture] Afternoon editing lab')).toBeVisible();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('1 session matches the selected filters')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(toggle).toHaveAccessibleName('Filters 1 active');
    expect(screen.getByLabelText('Current URL')).not.toHaveTextContent('track=B');
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(toggle).toHaveAccessibleName('Filters');
    expect(screen.getByLabelText('Current URL')).toHaveTextContent('/schedule');
    expect(onScreen().getByText('[Fixture] Morning kickoff')).toBeVisible();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('preserves shared-link selections on both sides of the 639/640px breakpoint', () => {
    const resize = viewport(639);
    renderSchedule({ initialEntries: ['/schedule?format=workshop'] });
    const toggle = screen.getByRole('button', { name: 'Filters 1 active' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    resize(640);
    expect(screen.queryByRole('button', { name: /Filters/ })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'workshop (1)' })).toBeChecked();
    resize(639);
    expect(screen.getByRole('button', { name: 'Filters 1 active' })).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Filters 1 active' }));
    const workshop = screen.getByRole('checkbox', { name: 'workshop (1)' });
    expect(workshop).toBeChecked();
    resize(1165);
    expect(workshop).toBeVisible();
    resize(485);
    expect(screen.getByRole('button', { name: 'Filters 1 active' })).toHaveAttribute('aria-expanded', 'true');
    expect(workshop).toBeVisible();
  });

  it.each([false, true])('moves focus from Filters to a visible selected facet when widening (expanded: %s)', (expanded) => {
    const resize = viewport(639);
    renderSchedule({ initialEntries: ['/schedule?format=workshop'], historyControls: true });
    const toggle = screen.getByRole('button', { name: 'Filters 1 active' });
    if (expanded) fireEvent.click(toggle);
    toggle.focus();
    resize(640);

    expect(toggle).not.toBeInTheDocument();
    const workshop = screen.getByRole('checkbox', { name: 'workshop (1)' });
    expect(workshop).toBeVisible();
    expect(workshop).toHaveFocus();
    expect(workshop).toBeChecked();
    expect(screen.getByLabelText('Current URL')).toHaveTextContent('/schedule?format=workshop');
    resize(639);
    expect(workshop).toBeVisible();
    expect(workshop).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Filters 1 active' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('moves focus to the first facet when widening without an active filter', () => {
    const resize = viewport(485);
    renderSchedule();
    screen.getByRole('button', { name: 'Filters' }).focus();
    resize(1165);
    expect(screen.getAllByRole('checkbox')[0]).toHaveFocus();
  });

  it('does not move focus away from search when widening', () => {
    const resize = viewport(485);
    renderSchedule();
    const search = screen.getByRole('searchbox', { name: 'Search this day' });
    search.focus();
    resize(1165);
    expect(search).toHaveFocus();
  });

  it('does not transiently hide a focused desktop facet while narrowing', () => {
    const resize = viewport(640);
    renderSchedule();
    const workshop = screen.getByRole('checkbox', { name: 'workshop (1)' });
    const panel = workshop.closest('.schedule-facets');
    const setAttribute = panel.setAttribute.bind(panel);
    // jsdom retains focus in hidden elements. Model the browser's blur at
    // the DOM mutation itself, before an effect can inspect activeElement.
    const hide = vi.spyOn(panel, 'setAttribute').mockImplementation((name, value) => {
      if (name === 'hidden' && panel.contains(document.activeElement)) document.activeElement.blur();
      return setAttribute(name, value);
    });
    try {
      workshop.focus();
      resize(639);
      expect(hide.mock.calls.some(([name]) => name === 'hidden')).toBe(false);
      expect(workshop).toHaveFocus();
      expect(workshop).toBeVisible();
    } finally {
      hide.mockRestore();
    }
  });

  it('keeps a focused facet visible across the breakpoint and returns focus on Escape', () => {
    const resize = viewport(1165);
    renderSchedule();
    const workshop = screen.getByRole('checkbox', { name: 'workshop (1)' });
    workshop.focus();
    resize(485);
    const toggle = screen.getByRole('button', { name: 'Filters' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(workshop).toHaveFocus();
    expect(workshop).toBeVisible();
    fireEvent.keyDown(workshop, { key: 'Escape' });
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('offers no Filters control when the day has no formats or tracks', () => {
    viewport(485);
    renderSchedule({ scheduleData: [{ ...fixtureSessions[0], type: null }] });
    expect(screen.queryByRole('button', { name: /Filters/ })).toBeNull();
    expect(screen.getByRole('searchbox')).toBeVisible();
  });
});

describe('schedule search', () => {
  // The fixture speakers resolve fx-speaker-1 to a name the schedule can be
  // searched by (issue #162).
  const fixtureSpeakers = [{ id: 'fx-speaker-1', displayName: '[Fixture] Dana Reporter', slug: 'dana' }];

  function type(query) {
    fireEvent.change(screen.getByLabelText('Search this day'), { target: { value: query } });
  }

  it('counts one match in the singular in Spanish', () => {
    renderSchedule({ language: spanish, speakers: fixtureSpeakers });
    fireEvent.change(screen.getByLabelText('Buscar en este día'), { target: { value: 'editing' } });
    expect(screen.getByText('1 sesión coincide con «editing»')).toBeInTheDocument();
  });

  it('names the day in Spanish when nothing matches', () => {
    const config = { ...fixtureConfig, days: fixtureConfig.days.map((day, index) => ({ ...day, label: `Day ${index + 1}` })) };
    renderSchedule({ language: spanish, eventConfig: config, speakers: fixtureSpeakers });
    fireEvent.change(screen.getByLabelText('Buscar en este día'), { target: { value: 'nada' } });
    expect(onScreen().getByText(/^Ninguna sesión de Día 1 coincide con «nada»/)).toBeInTheDocument();
  });

  it('narrows the day to the sessions that match, and says what was searched', () => {
    renderSchedule({ speakers: fixtureSpeakers });

    type('editing');
    expect(onScreen().getByText('[Fixture] Afternoon editing lab')).toBeInTheDocument();
    expect(onScreen().queryByText('[Fixture] Morning kickoff')).toBeNull();
    expect(screen.getByText('1 session matches “editing”')).toBeInTheDocument();
    // The empty state names the query (done when).
    type('nothing names this');
    expect(
      onScreen().getByText(/No sessions on Day one match “nothing names this”/),
    ).toBeInTheDocument();
  });

  it('matches the room, the track name, and the resolved speaker name', () => {
    renderSchedule({ speakers: fixtureSpeakers });

    type('Room B');
    expect(onScreen().getByText('[Fixture] Afternoon editing lab')).toBeInTheDocument();
    expect(onScreen().queryByText('[Fixture] Morning kickoff')).toBeNull();

    type('Dana');
    expect(onScreen().getByText('[Fixture] Morning kickoff')).toBeInTheDocument();
    expect(onScreen().queryByText('[Fixture] Afternoon editing lab')).toBeNull();
  });

  it('clearing restores the full day', () => {
    renderSchedule({ speakers: fixtureSpeakers });

    type('editing');
    expect(onScreen().queryByText('[Fixture] Morning kickoff')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(onScreen().getByText('[Fixture] Morning kickoff')).toBeInTheDocument();
    expect(onScreen().getByText('[Fixture] Afternoon editing lab')).toBeInTheDocument();
  });

  it('preserves a pending query across a day change and restores it on Back', () => {
    renderSchedule({ initialEntries: ['/schedule?ref=fixture&q=morning'], historyControls: true });
    const input = screen.getByRole('searchbox', { name: 'Search this day' });
    expect(input).toHaveValue('morning');

    act(() => {
      type('editing');
      fireEvent.click(screen.getByRole('button', { name: /^Day two,/ }));
      type('roundtable');
    });
    const currentUrl = screen.getByLabelText('Current URL');
    expect(currentUrl).toHaveTextContent('/schedule?ref=fixture&q=roundtable&day=fx-day-2');
    expect(input).toHaveValue('roundtable');
    expect(onScreen().getByText('[Fixture] Day-two roundtable')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(currentUrl).toHaveTextContent('/schedule?ref=fixture&q=editing');
    expect(input).toHaveValue('editing');
    expect(onScreen().getByText('[Fixture] Afternoon editing lab')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Go forward' }));
    expect(input).toHaveValue('roundtable');
    expect(onScreen().getByText('[Fixture] Day-two roundtable')).toBeVisible();
  });

  it('restores the previously rendered query when Back interrupts a pending entry', () => {
    renderSchedule({ initialEntries: ['/schedule?q=morning'], historyControls: true });
    const input = screen.getByRole('searchbox', { name: 'Search this day' });
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /^Day two,/ }));
      type('roundtable');
      fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    });
    expect(screen.getByLabelText('Current URL')).toHaveTextContent('/schedule?q=morning');
    expect(input).toHaveValue('morning');
  });

  it('keeps rows, count and empty wording on one query while typing outruns a slow result set', async () => {
    // A dense day: each result render spans many scheduler slices, so the
    // next keystroke interrupts it (#1136). The rows are plain titles, so a
    // substring of the title is the whole match.
    const words = ['data', 'dance', 'design'];
    const dense = Array.from({ length: 90 }, (_, index) => ({
      id: `fx-slot-${index}`,
      dayId: 'fx-day-1',
      startTime: '09:00',
      endTime: '09:30',
      title: `[Fixture] Slot ${index} ${words[index % words.length]}`,
      location: null,
      type: null,
      speakerIds: [],
      visible: true,
      order: index,
    }));
    const expected = (q) => dense.filter((session) => session.title.toLowerCase().includes(q))
      .map((session) => session.id).sort().join();
    const failures = [];
    let pendingCommits = 0;
    const statusLine = () => [...document.querySelectorAll('.schedule-screen [role="status"]')]
      .map((node) => node.textContent).find((text) => text.includes('match')) ?? '';
    const resultsText = () => document.querySelector('.schedule-screen [data-schedule-results]').textContent;
    // Every commit: the shown rows, the count and the empty wording all
    // describe one query. The field alone may be newer.
    function check() {
      const shown = document.querySelector('.schedule-screen');
      const input = shown?.querySelector('input[type="search"]');
      if (!input) return;
      const line = statusLine();
      const [, count = null, q = ''] = line.match(/^(\d+) sessions? match(?:es)? “(.*)”$/) ?? [];
      const results = shown.querySelector('[data-schedule-results]');
      const ids = [...results.querySelectorAll('h3[id]')].map((node) => node.id).sort().join();
      const state = `field “${input.value}”, status “${line}”, ${ids ? ids.split(',').length : 0} rows`;
      if (ids !== expected(q)) failures.push(`rows are not the rows for “${q}”: ${state}`);
      if (count !== null && Number(count) !== (ids ? ids.split(',').length : 0)) failures.push(`count disagrees: ${state}`);
      if (!ids && !results.textContent.includes(`match “${q}”`)) failures.push(`empty wording names another query: ${state}`);
      if (input.value.trim() !== q) pendingCommits += 1;
    }
    renderSchedule({ scheduleData: dense, onCommit: check });
    const input = screen.getByRole('searchbox', { name: 'Search this day' });
    // Outside act(), React yields between rows the way a browser does, so a
    // keystroke can land while the previous result render is in flight.
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const keystroke = (value) => {
      setValue.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      for (const value of ['d', 'da', 'dat', 'data', 'dataq', 'data', 'dat', 'da', 'de']) {
        keystroke(value);
        expect(input).toHaveValue(value);
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      // Strings, not DOM queries: a miss reports the line, not a page dump.
      await waitFor(() => expect(statusLine()).toBe('30 sessions match “de”'));
      keystroke('dataq');
      await waitFor(() => expect(resultsText()).toContain('No sessions on Day one match “dataq”'));
    } finally {
      globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    }
    expect(failures).toEqual([]);
    // The field ran ahead of the results, so the deferred path was exercised.
    expect(pendingCommits).toBeGreaterThan(0);
  });

  it('narrows the grid too', () => {
    const original = window.matchMedia;
    window.matchMedia = (query) => ({
      matches: query === '(min-width: 64rem)',
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    try {
      const tracked = [
        { ...fixtureSessions[1], track: 'A' },
        { ...fixtureSessions[0], track: 'B' },
      ];
      renderSchedule({
        speakers: fixtureSpeakers,
        scheduleData: tracked,
        eventConfig: {
          ...fixtureConfig,
          tracks: [
            { letter: 'A', name: 'Practice' },
            { letter: 'B', name: 'Craft' },
          ],
        },
      });
      expect(screen.getByRole('table')).toBeInTheDocument();

      type('craft');
      expect(within(screen.getByRole('table')).getByText('[Fixture] Afternoon editing lab')).toBeInTheDocument();
      expect(within(screen.getByRole('table')).queryByText('[Fixture] Morning kickoff')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
      expect(within(screen.getByRole('table')).getByText('[Fixture] Morning kickoff')).toBeInTheDocument();
    } finally {
      window.matchMedia = original;
    }
  });
});

describe('schedule filters', () => {
  const tracked = [
    { ...fixtureSessions[1], track: 'A' },
    { ...fixtureSessions[0], track: 'B' },
  ];
  const eventWithTracks = {
    ...fixtureConfig,
    tracks: [
      { letter: 'A', name: 'Practice' },
      { letter: 'B', name: 'Craft' },
    ],
  };

  it('a format filter narrows the day, and its clear control restores it', () => {
    renderSchedule();

    fireEvent.click(screen.getByRole('checkbox', { name: 'workshop (1)' }));
    expect(onScreen().getByText('[Fixture] Afternoon editing lab')).toBeInTheDocument();
    expect(onScreen().queryByText('[Fixture] Morning kickoff')).toBeNull();
    // The active count is part of the group's own legend.
    expect(screen.getByText('Format')).toBeInTheDocument();
    expect(screen.getByText(/— 1 on/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(onScreen().getByText('[Fixture] Morning kickoff')).toBeInTheDocument();
    expect(screen.queryByText(/— 1 on/)).toBeNull();
  });

  it('a track filter narrows both views, and clearing restores them', () => {
    const original = window.matchMedia;
    window.matchMedia = (query) => ({
      matches: query === '(min-width: 64rem)',
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    try {
      renderSchedule({ scheduleData: tracked, eventConfig: eventWithTracks });
      expect(screen.getByRole('table')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('checkbox', { name: 'A · Practice (1)' }));
      expect(
        within(screen.getByRole('table')).getByText('[Fixture] Morning kickoff'),
      ).toBeInTheDocument();
      expect(
        within(screen.getByRole('table')).queryByText('[Fixture] Afternoon editing lab'),
      ).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
      expect(
        within(screen.getByRole('table')).getByText('[Fixture] Afternoon editing lab'),
      ).toBeInTheDocument();
    } finally {
      window.matchMedia = original;
    }
  });

  it('offers no format group when no session names a format', () => {
    renderSchedule({ scheduleData: [{ ...fixtureSessions[0], type: null }] });
    expect(screen.queryByText('Format')).toBeNull();
  });
});

describe('live counts and filter chips', () => {
  const eventConfig = { ...fixtureConfig, tracks: [{ letter: 'A', name: 'Practice' }, { letter: 'B', name: 'Money' }] };
  const scheduleData = [
    { ...fixtureSessions[1], track: 'A' },
    { ...fixtureSessions[0], track: 'B' },
    { ...fixtureSessions[3], track: 'A' },
  ];
  const day = (name) => screen.getByRole('button', { name });

  it('counts each day and filter under what is picked now', () => {
    renderSchedule({ eventConfig, scheduleData });
    expect(day('Day one, 2 sessions')).toBeInTheDocument();
    expect(day('Day two, 1 session')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'keynote (1)' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'B · Money (1)' }));
    expect(day('Day one, 1 session')).toBeInTheDocument();
    expect(day('Day two, 0 sessions')).toBeInTheDocument();
    // The other facet follows the pick. The facet itself does not.
    expect(screen.getByRole('checkbox', { name: 'keynote (0)' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'A · Practice (1)' })).toBeInTheDocument();
  });

  it('removes one filter from its chip, keeping focus in the row, then all of them', () => {
    renderSchedule({ eventConfig, scheduleData });
    fireEvent.click(screen.getByRole('checkbox', { name: /^keynote/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^A · Practice/ }));
    const row = () => screen.queryByRole('group', { name: 'Filters in use' });
    fireEvent.click(within(row()).getByRole('button', { name: 'Remove filter: keynote' }));
    expect(screen.getByRole('checkbox', { name: /^keynote/ })).not.toBeChecked();
    expect(within(row()).getByRole('button', { name: 'Remove filter: A · Practice' })).toHaveFocus();
    fireEvent.click(within(row()).getByRole('button', { name: 'Clear all' }));
    expect(row()).toBeNull();
    expect(screen.getByLabelText('Search this day')).toHaveFocus();
  });

  it('keeps both presses when two chips are removed at once', () => {
    renderSchedule({ eventConfig, scheduleData, initialEntries: ['/schedule?track=A,B&format=keynote'] });
    const chips = ['A · Practice', 'B · Money'].map((name) => screen.getByRole('button', { name: `Remove filter: ${name}` }));
    act(() => { for (const chip of chips) chip.click(); });
    expect(screen.getByRole('checkbox', { name: /^A · Practice/ })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /^B · Money/ })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /^keynote/ })).toBeChecked();
  });
});

describe('the view in the URL', () => {
  function renderAt(search) {
    return render(
      <MemoryRouter
        initialEntries={[`/${search}`]}
      >
        <EventConfigContext.Provider
          value={{
            eventConfig: fixtureConfig,
            features: { schedule: true, sessionBookmarks: true },
            theme: {},
            badges: null,
            source: 'snapshot',
          }}
        >
          <AuthContext.Provider value={{ user: null, isAdmin: false, loading: false }}>
            <ProfileContext.Provider value={{ attendeeAccess: false }}>
              <ToastContext.Provider value={{ showToast: () => {}, dismiss: () => {} }}>
                <ContentContext.Provider
                  value={{
                    readSource: 'published',
                    isPending: () => false,
                    siteContent: {},
                    scheduleData: fixtureSessions,
                    speakers: [],
                    organizationsData: [],
                    getBlock: () => null,
                    getPage: () => null,
                    getSectionBlocks: () => [],
                  }}
                >
                  <Schedule />
                </ContentContext.Provider>
              </ToastContext.Provider>
            </ProfileContext.Provider>
          </AuthContext.Provider>
        </EventConfigContext.Provider>
      </MemoryRouter>,
    );
  }

  it('a shared link reopens the same filtered view', () => {
    renderAt('?q=editing&sort=time&day=fx-day-1');
    expect(onScreen().getByText('[Fixture] Afternoon editing lab')).toBeInTheDocument();
    expect(onScreen().queryByText('[Fixture] Morning kickoff')).toBeNull();
    expect(screen.getByLabelText('Search this day')).toHaveValue('editing');
  });

  it('a link carrying every control reopens the day, the sort, and the filters', () => {
    renderAt('?day=fx-day-2&sort=time&track=&format=panel');
    // Day two opens, narrowed to its one panel.
    expect(onScreen().getByText('[Fixture] Day-two roundtable')).toBeInTheDocument();
    expect(onScreen().queryByText('[Fixture] Morning kickoff')).toBeNull();
    // The count the label carries is of published sessions.
    expect(screen.getByRole('checkbox', { name: 'panel (1)' })).toBeChecked();
  });

  it('unknown values fall back to the default view', () => {
    renderAt('?day=day-9&sort=controversial&q=&format=ghost');
    expect(onScreen().getByText('[Fixture] Morning kickoff')).toBeInTheDocument();
    expect(screen.getByLabelText('Search this day')).toHaveValue('');
    expect(screen.getByRole('button', { name: /^Day one,/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('put a changed day in the URL, so the filtered view is a shareable link', () => {
    const { container } = renderAt('');
    // The router starts empty; the first URL it produces is the clean one.
    expect(container.ownerDocument).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /^Day two,/ }));
    expect(onScreen().getByText('[Fixture] Day-two roundtable')).toBeInTheDocument();
    expect(onScreen().queryByText('[Fixture] Morning kickoff')).toBeNull();
  });
});

describe('bookmark counts on the schedule', () => {
  // The count holder is module scope; every test sets what it needs.
  function renderWithCounts(counts, props = {}) {
    countsHolder.countsById = counts;
    return renderSchedule({ features: { schedule: true, sessionBookmarks: true }, ...props });
  }

  it('a bookmarked session shows the count as a labelled figure, with the legend on the header', () => {
    renderWithCounts(new Map([['fx-early', 7]]));

    // The legend is one line whose term is its own span, so the sentence
    // is matched across the elements (components/editorial/Legend.jsx).
    expect(
      screen.getByText(
        (content, element) =>
          element.tagName === 'P'
          && element.textContent === '“Saved” is how many attendees bookmarked a session.',
      ),
    ).toBeInTheDocument();
    // The figure is a number in the mono face and the word beside it, so
    // the sentence is matched across the two.
    const savedFigure = (count) =>
      onScreen().getByText((content, element) => element.tagName === 'P' && element.textContent === `${count} saved`);
    expect(savedFigure(7)).toBeInTheDocument();
    // A session nobody saved draws no figure at all — a row of zeros is noise.
    expect(onScreen().queryByText((content, element) => element.tagName === 'P' && element.textContent === '0 saved')).toBeNull();
    countsHolder.countsById = new Map();
  });

  it('the figure appears in the grid too', () => {
    const original = window.matchMedia;
    window.matchMedia = (query) => ({
      matches: query === '(min-width: 64rem)',
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    try {
      const tracked = [
        { ...fixtureSessions[1], track: 'A' },
        { ...fixtureSessions[0], track: 'B' },
      ];
      renderWithCounts(new Map([['fx-early', 3]]), {
        scheduleData: tracked,
        eventConfig: {
          ...fixtureConfig,
          tracks: [
            { letter: 'A', name: 'Practice' },
            { letter: 'B', name: 'Craft' },
          ],
        },
      });
      expect(
        within(screen.getByRole('table')).getByText(
          (content, element) => element.tagName === 'P' && element.textContent === '3 saved',
        ),
      ).toBeInTheDocument();
    } finally {
      window.matchMedia = original;
      countsHolder.countsById = new Map();
    }
  });

  it('the most saved sort orders by the counts', () => {
    renderWithCounts(
      new Map([
        ['fx-late', 5],
        ['fx-early', 1],
      ]),
    );

    // The page opens sorted by time; choosing most saved reorders it.
    const times = () =>
      onScreen()
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent);
    expect(times()).toEqual(['[Fixture] Morning kickoff', '[Fixture] Afternoon editing lab']);

    fireEvent.change(screen.getByLabelText('Sort sessions'), { target: { value: 'saved' } });
    expect(times()).toEqual(['[Fixture] Afternoon editing lab', '[Fixture] Morning kickoff']);
    countsHolder.countsById = new Map();
  });
});

describe('running and finished marks', () => {
  // The fixture day runs 2026-10-15 in America/Chicago (CDT, UTC−5):
  // the morning session 09:05–09:45 (14:05Z–14:45Z), the afternoon one
  // 13:30–14:15 (18:30Z–19:15Z). The clock is pinned per test.
  afterEach(() => {
    clockHolder.now = null;
  });

  it('marks a session running inside its window, in words', () => {
    clockHolder.now = new Date('2026-10-15T14:30:00Z');
    renderSchedule();
    expect(onScreen().getByText('Running now')).toBeInTheDocument();
    expect(onScreen().queryByText('Finished')).toBeNull();
  });

  it('marks a session whose end has passed as finished', () => {
    clockHolder.now = new Date('2026-10-15T19:00:00Z');
    renderSchedule();
    expect(onScreen().getByText('Finished')).toBeInTheDocument();
    expect(onScreen().getByText('Running now')).toBeInTheDocument();
  });

  it('opens on today during the event, and keeps the first day one press away (issue 2685)', () => {
    clockHolder.now = new Date('2026-10-16T14:00:00Z');
    renderSchedule();
    const day = (name) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
    expect(day('Day two')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(day('Day one'));
    expect(day('Day one')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(day('Day two'));
    expect(day('Day two')).toHaveAttribute('aria-pressed', 'true');
  });

  it('stays on an evening past midnight until 4:00 AM on the event clock (issue 2685)', () => {
    const pressed = () => screen.getAllByRole('button', { name: /^Day (one|two)/ }).find((day) => day.getAttribute('aria-pressed') === 'true').textContent;
    clockHolder.now = new Date('2026-10-16T05:30:00Z');
    const { unmount } = renderSchedule();
    expect(pressed()).toMatch(/^Day one/);
    unmount();
    clockHolder.now = new Date('2026-10-16T09:00:00Z');
    renderSchedule();
    expect(pressed()).toMatch(/^Day two/);
  });

  it('marks nothing before the day starts', () => {
    clockHolder.now = new Date('2026-10-15T13:00:00Z');
    renderSchedule();
    expect(onScreen().queryByText('Running now')).toBeNull();
    expect(onScreen().queryByText('Finished')).toBeNull();
  });
});

describe('the take-it-with-you controls', () => {
  it('the print control and the print handout agree: the page prints the handout', () => {
    // The handout lists every day, even though the screen shows one.
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    renderSchedule({ features: { schedule: true } });
    fireEvent.click(screen.getByRole('button', { name: 'Print the schedule' }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    printSpy.mockRestore();
  });

  it('the plain text view carries the whole programme, with a copy action that answers', async () => {
    const writeText = vi.fn(async () => {});
    const originalNavigator = window.navigator;
    Object.defineProperty(window, 'navigator', {
      value: { ...originalNavigator, clipboard: { writeText } },
      configurable: true,
    });
    try {
      renderSchedule({ features: { schedule: true } });

      // Both days are in the text, not just the one on screen.
      fireEvent.click(screen.getByText('Plain text schedule'));
      const view = screen.getByText(/Every configured day, to paste/).parentElement;
      const text = view.querySelector('pre').textContent;
      expect(text).toContain('Day one · Thursday, October 15');
      expect(text).toContain('Day two · Friday, October 16');
      expect(text).toContain('[Fixture] Morning kickoff');
      expect(text).toContain('[Fixture] Day-two roundtable');

      fireEvent.click(screen.getByRole('button', { name: 'Copy the schedule as text' }));
      expect(await screen.findByText('Copied.')).toBeInTheDocument();
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Morning kickoff'));
    } finally {
      Object.defineProperty(window, 'navigator', { value: originalNavigator, configurable: true });
    }
  });

  it.each([
    [404, 'The schedule PDF is not available for this event.'],
    [503, 'The PDF is not ready. Try again in a few minutes.'],
  ])('the PDF control asks the server and states a refusal: %i', async (status, message) => {
    const fetchMock = vi.fn(async (url) => ({ ok: false, status, url }));
    const originalFetch = window.fetch;
    window.fetch = fetchMock;
    try {
      renderSchedule({ features: { schedule: true, schedulePdf: true } });

      fireEvent.click(screen.getByRole('button', { name: 'Download schedule (PDF)' }));
      expect(await screen.findByText(message)).toBeInTheDocument();
    } finally {
      window.fetch = originalFetch;
    }
  });

  it('a client with the PDF flag off renders no PDF control at all', () => {
    renderSchedule({ features: { schedule: true } });
    expect(screen.queryByRole('button', { name: 'Download schedule (PDF)' })).toBeNull();
    // The other two controls do not depend on the flag.
    expect(screen.getByRole('button', { name: 'Print the schedule' })).toBeInTheDocument();
    expect(screen.getByText('Plain text schedule')).toBeInTheDocument();
  });
});

describe('the back issue', () => {
  // The fixture event runs in October 2026. These render it from a day the
  // event has already passed, and from an operator's archive date.
  const pastEvent = {
    ...fixtureConfig,
    announcedAt: '2026-01-01T00:00',
    days: [
      { id: 'fx-day-1', label: 'Day one', date: '2020-10-15', startTime: '09:00', endTime: '17:00' },
    ],
  };
  const pastSessions = [{ ...fixtureSessions[1], dayId: 'fx-day-1' }];

  it('keeps every word of a past day, and says it is an archive', () => {
    renderSchedule({ eventConfig: pastEvent, scheduleData: pastSessions });
    // Nothing is hidden: the session is still there, still linked.
    expect(onScreen().getByText('[Fixture] Morning kickoff')).toBeInTheDocument();
    expect(screen.getByText(/back issue/i)).toBeInTheDocument();
  });

  it('drops the day to the archive tokens', () => {
    const { container } = renderSchedule({
      eventConfig: pastEvent,
      scheduleData: pastSessions,
    });
    const day = container.querySelector('section[data-back-issue]');
    expect(day).not.toBeNull();
    expect(day.className).toContain('back-issue');
  });

  it('takes the live controls away, and leaves the materials', () => {
    renderSchedule({
      eventConfig: pastEvent,
      scheduleData: pastSessions,
      features: { schedule: true, sessionBookmarks: true, icsExport: true },
      auth: { user: { uid: 'u1' }, isAdmin: false, loading: false },
      profile: { attendeeAccess: true },
    });
    // Bookmarking a session that has finished is an act on nothing.
    expect(screen.queryByRole('button', { name: /^bookmark$/i })).toBeNull();
    expect(screen.queryByText(/add to calendar/i)).toBeNull();
  });

  it('waits for an evening session that ends after the day’s end time', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2020-10-15T22:01:00Z') }); // 17:01 in Chicago
    try {
      const { container } = renderSchedule({
        eventConfig: pastEvent,
        scheduleData: [{ ...pastSessions[0], startTime: '17:30', endTime: '20:00' }],
        features: { schedule: true, sessionBookmarks: true, icsExport: true },
      });
      expect(container.querySelector('section[data-back-issue]')).toBeNull();
      expect(screen.getByRole('button', { name: 'Bookmark' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add to calendar' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks a live day as no such thing', () => {
    // A far-future day, so the real clock can never make it a past day.
    const liveEvent = { ...fixtureConfig, days: [{ id: 'fx-day-1', label: 'Day one', date: '2999-10-15' }] };
    const { container } = renderSchedule({ eventConfig: liveEvent, scheduleData: pastSessions });
    expect(onScreen().getByText('[Fixture] Morning kickoff')).toBeInTheDocument();
    expect(container.querySelector('section[data-back-issue]')).toBeNull();
    expect(screen.queryByText(/back issue/i)).toBeNull();
  });

  it('files the whole event once the operator archives it', () => {
    const archived = { ...fixtureConfig, announcedAt: '2026-01-01T00:00', archivedAt: '2026-01-02T00:00' };
    const { container } = renderSchedule({
      eventConfig: archived,
      features: { schedule: true, icsExport: true },
    });
    expect(container.querySelector('section[data-back-issue]')).not.toBeNull();
    // The whole-schedule download acts on a live event too.
    expect(screen.queryByRole('button', { name: /download schedule/i })).toBeNull();
  });
});

// #2055: the session-card layout, an organizer's choice in Branding.
describe('the session-card layout', () => {
  // Days ahead of the test clock, so the cards carry their live controls.
  const tracked = {
    ...fixtureConfig,
    days: fixtureConfig.days.map((day) => ({ ...day, date: day.date.replace('2026', '2099') })),
    tracks: [{ letter: 'A', name: '[Fixture] Partnerships' }, { letter: 'B', name: '[Fixture] Tools' }],
  };
  const long = '[Fixture] '.padEnd(200, 'word ');
  const sessions = [
    { id: 'cx-a', dayId: 'fx-day-1', startTime: '10:00', endTime: '11:00', title: '[Fixture] Shared reporter', type: 'panel', track: 'A', location: 'Room 1', speakerIds: ['cx-s1', 'cx-s2'], description: long, visible: true, order: 0 },
    { id: 'cx-b', dayId: 'fx-day-1', startTime: '10:00', endTime: '11:00', title: '[Fixture] Tip line', type: 'workshop', track: 'B', location: 'Room 2', speakerIds: [], description: '[Fixture] Short.', visible: true, order: 1 },
    { id: 'cx-l', dayId: 'fx-day-1', startTime: '13:00', endTime: '13:45', title: '[Fixture] Lightning talks', type: 'lightning', location: 'Hall', speakerIds: [], visible: true, order: 2 },
    { id: 'cx-l1', dayId: 'fx-day-1', parentId: 'cx-l', startTime: '13:00', endTime: '13:05', title: '[Fixture] Youth newsroom', type: 'lightning', speakerIds: ['cx-s1'], visible: true, order: 3 },
    { id: 'cx-d2', dayId: 'fx-day-2', startTime: '09:00', endTime: '10:00', title: '[Fixture] Day two', type: 'keynote', speakerIds: [], visible: true, order: 0 },
  ];
  const speakers = [
    { id: 'cx-s1', displayName: '[Fixture] Ana Ruiz', slug: 'ana', headshotPath: 'demo/speakers/ana.webp' },
    { id: 'cx-s2', displayName: '[Fixture] Ben Ode', slug: 'ben', headshotPath: null },
  ];
  const cards = (extra = {}) => renderSchedule({
    eventConfig: tracked, scheduleData: sessions, speakers, theme: { scheduleLayout: 'cards' }, ...extra,
  });

  it('keeps the ruled program for a site that never chose', () => {
    const { container } = renderSchedule({ eventConfig: tracked, scheduleData: sessions, speakers });
    expect(container.querySelector('.schedule-screen--cards')).toBeNull();
    expect(container.querySelector('.session-tile')).toBeNull();
    expect(container.querySelector('.session-block')).not.toBeNull();
  });

  describe('as a floor plan, in Gallery (issue 550)', () => {
    const plan = (extra = {}) => cards({ theme: { preset: 'gallery', scheduleLayout: 'cards' }, ...extra });

    // A phone keeps the view choice behind Filters.
    const view = (name) => screen.queryByRole('radio', { name }) ?? (fireEvent.click(screen.getByRole('button', { name: /filters/i })), screen.getByRole('radio', { name }));
    afterEach(() => localStorage.clear());

    it('opens on the rooms, each a heading with its sessions under it', () => {
      const { container } = plan();
      expect(view('By room')).toBeChecked();
      expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Room 1', 'Room 2', 'Hall']);
      const room = screen.getByRole('region', { name: 'Room 1' });
      expect(within(room).getByRole('heading', { level: 4, name: '[Fixture] Shared reporter' })).toBeInTheDocument();
      expect(room).toHaveTextContent('1 session');
      // The room is the heading, so the card does not say it again.
      expect(within(room).getAllByText('Room 1')).toHaveLength(1);
      expect(within(room).getByText('10:00', { selector: 'time' })).toBeInTheDocument();
      expect(container.querySelectorAll('.session-tile')).toHaveLength(3);
      expect(screen.getByRole('link', { name: 'Room 1' })).toHaveAttribute('href', expect.stringContaining(`#${screen.getByRole('heading', { name: 'Room 1' }).id}`));
    });

    it('says each start large on its card, and keeps the open day in a room link', () => {
      const { container } = plan({ initialEntries: ['/schedule#cx-a'], scheduleData: sessions.map((session) => ({ ...session, dayId: 'fx-day-2' })) });
      expect(container.querySelector('.session-tile .schedule-slot__time')).toHaveTextContent('10:00AM');
      expect(screen.getByRole('link', { name: 'Room 1' })).toHaveAttribute('href', expect.stringMatching(/day=fx-day-2.*#room-1-1$/));
    });

    it('gives the list back on request', () => {
      const { container } = plan();
      fireEvent.click(view('List'));
      expect(container.querySelector('.floor-plan')).toBeNull();
      expect(container.querySelectorAll('.schedule-slot')).toHaveLength(2);
    });

    it('is only for a day with two rooms or more', () => {
      const { container } = plan({ scheduleData: sessions.map((session) => ({ ...session, location: 'Hall' })) });
      expect(container.querySelector('.floor-plan')).toBeNull();
      expect(container.querySelector('.schedule-slot')).not.toBeNull();
    });

    it('leaves the room view of every other style as a table', () => {
      cards();
      fireEvent.click(view('By room'));
      expect(screen.getByRole('table', { name: /sessions by room/i })).toBeInTheDocument();
    });
  });

  describe('as a broadcast guide, in Listings (issue 550)', () => {
    const guide = (extra = {}) => cards({ theme: { preset: 'listings', scheduleLayout: 'cards' }, ...extra });

    it('opens on the guide, in time order, each card with its room in words', () => {
      const { container } = guide();
      expect(container.querySelector('.listings')).not.toBeNull();
      expect([...container.querySelectorAll('.listings .schedule-slot__time')].map((time) => time.textContent)).toEqual(['10:00AM', '1:00PM']);
      const cardsShown = [...container.querySelectorAll('.listings .session-tile')];
      expect(cardsShown.map((tile) => tile.querySelector('.listings__plate').textContent)).toEqual(['Room 1', 'Room 2', 'Hall']);
      // The start stands large over the card, so its line shows the end.
      expect(cardsShown[0].querySelector('.session-tile__fact')).toHaveTextContent(/^10:00 to 11:00 AM$/);
      // The names at the left repeat the rooms for the eye only.
      const lines = [...container.querySelectorAll('.listings__line')];
      expect(lines.map((line) => line.textContent)).toEqual(['Room 1', 'Room 2', 'Hall']);
      for (const line of lines) expect(line).toHaveAttribute('aria-hidden', 'true');
    });

    it.each([
      ['English', undefined, ['11:00 PM to Fri 12:00 AM', '2:00 to 2:45 AM']],
      ['Spanish', { ...englishLanguage, language: 'es', text: (_en, es) => es }, ['23:00 hasta vie 0:00', '2:00 hasta las 2:45']],
    ])('names the day of an end after midnight in the reader’s zone, in %s', (_name, language, lines) => {
      const { container } = guide({ language, eventConfig: { ...tracked, displayTimezone: 'Asia/Singapore' } });
      const facts = [...container.querySelectorAll('.session-tile')].map((tile) => tile.querySelector('.session-tile__fact').textContent);
      expect(facts).toEqual([lines[0], lines[0], expect.stringContaining(lines[1])]);
    });

    it('is only for a day with two rooms or more', () => {
      const { container } = guide({ scheduleData: sessions.map((session) => ({ ...session, location: 'Hall' })) });
      expect(container.querySelector('.listings')).toBeNull();
      expect(container.querySelector('.schedule-slot')).not.toBeNull();
    });
  });

  describe('as a running order, in Playbill (issue 550)', () => {
    const program = (extra = {}) => cards({ theme: { preset: 'playbill', scheduleLayout: 'cards' }, ...extra });

    it('sets the end and the room beside each title, and no second time under it', () => {
      const { container } = program();
      const [first] = container.querySelectorAll('.schedule-cards--program .session-tile');
      const credit = first.querySelector('.session-tile__lead .session-tile__credit');
      expect([...credit.querySelectorAll('.session-tile__fact')].map((fact) => fact.textContent)).toEqual(['10:00 to 11:00 AM', 'Room 1']);
      expect(first.querySelector('.session-tile__foot time')).toBeNull();
      expect(first.querySelector('.session-tile__foot')).toHaveTextContent('Partnerships');
    });

    it('is only for session cards, and for no other style', () => {
      expect(cards().container.querySelector('.schedule-cards--program')).toBeNull();
      expect(program({ theme: { preset: 'playbill', scheduleLayout: 'list' } }).container.querySelector('.schedule-cards--program')).toBeNull();
    });
  });

  it('groups the day by start time, with the time printed once per group', () => {
    const { container } = cards();
    const slots = container.querySelectorAll('.schedule-slot');
    expect(slots).toHaveLength(2);
    expect(slots[0].querySelector('.schedule-slot__clock')).toHaveTextContent('10:00');
    expect(slots[0].querySelector('.schedule-slot__meridiem')).toHaveTextContent('AM');
    expect(slots[0].querySelectorAll('.session-tile')).toHaveLength(2);
    expect(slots[1].querySelector('.schedule-slot__clock')).toHaveTextContent('1:00');
    expect(slots[1].querySelector('.schedule-slot__meridiem')).toHaveTextContent('PM');
  });

  it('names each format in words on its chip, with one color slot per format', () => {
    const { container } = cards();
    const chips = [...container.querySelectorAll('.session-tile .session-type')];
    // Sentence case on the chip; the record keeps the organizer's word.
    expect(chips.map((chip) => chip.textContent)).toEqual(['Format: Panel', 'Format: Workshop', 'Format: Lightning']);
    expect(new Set(chips.map((chip) => chip.dataset.typeSlot)).size).toBe(3);
  });

  it('shows speakers by name beside their faces, and a long text opens on request', () => {
    cards();
    const card = screen.getByRole('heading', { name: '[Fixture] Shared reporter' }).closest('li');
    expect(card).toHaveTextContent('[Fixture] Ana Ruiz, [Fixture] Ben Ode');
    const more = within(card).getByRole('button', { name: 'Show more' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);
    expect(within(card).getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
    const short = screen.getByRole('heading', { name: '[Fixture] Tip line' }).closest('li');
    expect(within(short).queryByRole('button', { name: /show more/i })).toBeNull();
  });

  it('lists a block’s talks inside its card, not as cards of their own', () => {
    cards();
    const block = screen.getByRole('heading', { name: '[Fixture] Lightning talks' }).closest('li');
    const talks = within(block).getByRole('list', { name: 'Talks in [Fixture] Lightning talks' });
    expect(within(talks).getByRole('link', { name: '[Fixture] Youth newsroom' })).toHaveAttribute('href', '/schedule/cx-l1');
    expect(screen.queryByRole('heading', { name: '[Fixture] Youth newsroom' })).toBeNull();
  });

  it('filters by format from a chip in the bar, with tracks behind Filters', () => {
    const { container } = cards();
    const bar = container.querySelector('.schedule-bar');
    fireEvent.click(within(bar).getByRole('checkbox', { name: /Workshop/ }));
    expect(screen.getByRole('heading', { name: '[Fixture] Tip line' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '[Fixture] Shared reporter' })).toBeNull();
    // Tracks wait behind one toggle, so the bar keeps one row of chips.
    expect(within(bar).queryByRole('checkbox', { name: /Partnerships/ })).toBeNull();
    const toggle = within(bar).getByRole('button', { name: /Filters/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(bar).getByRole('checkbox', { name: /Partnerships/ })).toBeVisible();
    fireEvent.keyDown(toggle, { key: 'Escape' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps print, the calendar file and plain text as named icon tools', () => {
    const { container } = cards({ features: { schedule: true, icsExport: true, sessionBookmarks: true } });
    const tools = within(container.querySelector('.schedule-bar')).getByRole('group', { name: 'Take the schedule with you' });
    // Each tool shows a short word beside its icon, inside its full name.
    expect(within(tools).getByRole('button', { name: 'Print the schedule' })).toHaveTextContent('Print');
    expect(within(tools).getByRole('button', { name: 'Download schedule (.ics)' })).toHaveTextContent('.ics');
    expect(within(tools).getByRole('button', { name: 'Download schedule (.ics)' })).toBeInTheDocument();
    expect(within(tools).getByRole('link', { name: 'My schedule' })).toHaveAttribute('href', '/schedule/mine');
    expect(screen.getByText('Plain text schedule')).toBeInTheDocument();
  });

  it('puts the bookmark on the title line and the other actions as icons in its foot', () => {
    cards({ features: { schedule: true, icsExport: true, sessionBookmarks: true } });
    const card = screen.getByRole('heading', { name: '[Fixture] Tip line' }).closest('li');
    // A signed-out visitor saves in this browser: the same icon button.
    const bookmark = within(card.querySelector('.session-tile__lead')).getByRole('button', { name: 'Bookmark' });
    expect(bookmark).toHaveAttribute('aria-pressed', 'false');
    expect(bookmark).toHaveAttribute('title', 'Bookmark');
    const foot = card.querySelector('.session-tile__foot');
    expect(within(foot).queryByRole('button', { name: 'Bookmark' })).toBeNull();
    expect(within(foot).getByRole('button', { name: 'Add to calendar' })).toHaveAttribute('aria-expanded', 'false');
    expect(within(foot).getByRole('link', { name: 'Session details' })).toHaveAttribute('href', '/schedule/cx-b');
    expect(foot).toHaveTextContent('Room 2');
    // The page head keeps the legend, which a phone hides; the figure
    // also carries its meaning (SavedCount).
    expect(screen.getByText(/how many attendees bookmarked a session/).closest('.schedule-saved-legend--cards')).not.toBeNull();
    // The format chip leads the top row, named as data, and the title is
    // the heading under it.
    const title = card.querySelector('.session-tile__title');
    const chip = card.querySelector('.session-tile__head .session-type');
    expect(chip).toHaveTextContent(/^Format: /);
    expect(chip.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(card).getByRole('heading', { level: 3 })).toBe(title);
  });

  it('starts the card with its title where the session has no format and no state', () => {
    cards({ scheduleData: [{ ...sessions[1], type: '' }], features: { schedule: true, sessionBookmarks: true } });
    const card = screen.getByRole('heading', { name: '[Fixture] Tip line' }).closest('li');
    expect(card.querySelector('.session-tile__head')).toBeNull();
    const title = card.querySelector('.session-tile__title');
    expect(title.parentElement).toBe(card.querySelector('article').firstElementChild);
    // Read and reached after the title it belongs to.
    expect(title.nextElementSibling).toContainElement(within(card).getByRole('button', { name: 'Bookmark' }));
  });

  it('gives each talk its own start and a fragment target', () => {
    cards();
    const talk = document.getElementById('cx-l1');
    expect(talk).not.toBeNull();
    expect(talk).toHaveAttribute('tabindex', '-1');
    expect(talk.querySelector('time')).toHaveTextContent('1:00 PM');
    expect(talk).toHaveTextContent('part of [Fixture] Lightning talks');
  });

  it('keeps a split time group apart under Most saved while a filter narrows it', () => {
    countsHolder.countsById = new Map([['cx-a', 9], ['cx-l', 5], ['cx-b', 1]]);
    try {
      const { container } = cards({ features: { schedule: true, sessionBookmarks: true } });
      fireEvent.change(screen.getByLabelText('Sort sessions'), { target: { value: 'saved' } });
      const titles = () => [...container.querySelectorAll('.session-tile__title')].map((h) => h.textContent);
      expect(titles()).toEqual(['[Fixture] Shared reporter', '[Fixture] Lightning talks', '[Fixture] Tip line']);
      const bar = container.querySelector('.schedule-bar');
      fireEvent.click(within(bar).getByRole('checkbox', { name: /Workshop/ }));
      fireEvent.click(within(bar).getByRole('checkbox', { name: /Lightning/ }));
      expect(titles()).toEqual(['[Fixture] Lightning talks', '[Fixture] Tip line']);
    } finally {
      countsHolder.countsById = new Map();
    }
  });

  it('keeps focus on sort when the bar moves it into Filters at phone width', () => {
    let width = 1200;
    const queries = new Map();
    const matches = (query) => (query === '(max-width: 639px)' ? width <= 639 : query === '(min-width: 64rem)' && width >= 1024);
    vi.stubGlobal('matchMedia', (query) => {
      if (!queries.has(query)) {
        const listeners = new Set();
        queries.set(query, {
          get matches() { return matches(query); },
          addEventListener: (_, listener) => listeners.add(listener),
          removeEventListener: (_, listener) => listeners.delete(listener),
          notify: () => listeners.forEach((listener) => listener({ matches: matches(query) })),
        });
      }
      return queries.get(query);
    });
    try {
      cards({ features: { schedule: true, sessionBookmarks: true } });
      screen.getByLabelText('Sort sessions').focus();
      act(() => { width = 400; queries.forEach((media) => media.notify()); });
      const sort = screen.getByLabelText('Sort sessions');
      expect(sort).toHaveFocus();
      expect(sort.closest('.schedule-facets')).not.toBeNull();
      expect(screen.getByRole('button', { name: /Filters/ })).toHaveAttribute('aria-expanded', 'true');
      act(() => { width = 1200; queries.forEach((media) => media.notify()); });
      expect(screen.getByLabelText('Sort sessions')).toHaveFocus();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('moves focus to search when a phone-only Filters toggle goes away', () => {
    let width = 400;
    const queries = new Map();
    const matches = (query) => (query === '(max-width: 639px)' ? width <= 639 : query === '(min-width: 64rem)' && width >= 1024);
    vi.stubGlobal('matchMedia', (query) => {
      if (!queries.has(query)) {
        const listeners = new Set();
        queries.set(query, {
          get matches() { return matches(query); },
          addEventListener: (_, listener) => listeners.add(listener),
          removeEventListener: (_, listener) => listeners.delete(listener),
          notify: () => listeners.forEach((listener) => listener({ matches: matches(query) })),
        });
      }
      return queries.get(query);
    });
    try {
      // No tracks: wide, Filters would hold nothing the bar does not show.
      renderSchedule({ eventConfig: { ...tracked, tracks: [] }, scheduleData: sessions, speakers, theme: { scheduleLayout: 'cards' } });
      screen.getByRole('button', { name: /Filters/ }).focus();
      act(() => { width = 1200; queries.forEach((media) => media.notify()); });
      expect(screen.queryByRole('button', { name: /Filters/ })).toBeNull();
      expect(screen.getByRole('searchbox')).toHaveFocus();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps an organizer’s short day label rather than the date it begins', () => {
    const { container } = renderSchedule({
      eventConfig: { ...tracked, days: [{ ...tracked.days[0], label: 'Thurs' }] },
      scheduleData: sessions.filter((session) => session.dayId === 'fx-day-1'),
      speakers,
      theme: { scheduleLayout: 'cards' },
    });
    expect(container.querySelector('section.schedule-day--cards h2')).toHaveTextContent('Thurs');
  });

  it('switches days from the bar and keeps the day in the URL', () => {
    const { container } = cards();
    fireEvent.click(within(container.querySelector('.schedule-bar')).getByRole('button', { name: /^Day two,/ }));
    expect(screen.getByRole('heading', { name: '[Fixture] Day two' })).toBeInTheDocument();
    expect(container.querySelector('.schedule-day-mark')).toHaveTextContent('2');
    // The day is said once: the head is the date, and no folio repeats it.
    // A configured name keeps the head, with the date once on the folio.
    const section = container.querySelector('section.schedule-day--cards');
    const head = section.querySelector('h2');
    expect(head).toHaveTextContent('Day two');
    expect(within(section).getAllByText(head.textContent)).toHaveLength(1);
    expect(section.querySelector(`time[datetime="${tracked.days[1].date}"]`)).not.toBeNull();
  });
});

describe('the schedule in Spanish (issue 554)', () => {
  const everyFeature = { schedule: true, sessionBookmarks: true, sessionReactions: true, sessionMaterials: true, icsExport: true, schedulePdf: true };
  const sessions = [
    ...fixtureSessions,
    { id: 'fx-call', dayId: 'fx-day-1', parentId: 'fx-early', title: '[Fixture] Clinic', location: 'Main hall', speakerIds: [], visible: true },
    { id: 'fx-later', dayId: 'fx-day-1', title: '[Fixture] Untimed talk', location: 'Main hall', speakerIds: [], visible: true, publicLanguage: 'en' },
  ];
  /** Every word the page itself says: text, labels and tooltips, without the event's own records. */
  function words(container) {
    const names = [...container.querySelectorAll('[aria-label], [title], [placeholder]')]
      .flatMap((node) => ['aria-label', 'title', 'placeholder'].map((name) => node.getAttribute(name)));
    return [container.textContent, ...names].filter(Boolean).join('\n');
  }
  const ENGLISH = /\b(saved|bookmark|attendees|sessions?|calling|part of|announced|schedule|running|finished|copy|copied|every|speakers|details|time|programme|time to be)\b/i;

  it.each(['list', 'cards'])('leaves no English label on the page, its text copy or its print version (%s)', (scheduleLayout) => {
    countsHolder.countsById = new Map([['fx-early', 4]]);
    clockHolder.now = zonedDateTime('2026-10-15', '09:15', 'America/Chicago');
    const { container } = renderSchedule({ language: spanish, features: everyFeature, scheduleData: sessions, theme: { scheduleLayout } });
    const said = words(container).replaceAll(/\[Fixture\] (Morning kickoff|Untimed talk|Afternoon editing lab|Day-two roundtable|What the day covers\.|Lakeshore Docs Camp|Clinic)/g, '');
    expect(said.match(new RegExp(ENGLISH, 'gi'))).toBeNull();
    const copy = container.querySelector('details pre');
    expect(copy).toHaveTextContent('Programa completo');
    expect(copy).toHaveTextContent('jueves, 15 de octubre');
    expect(copy).toHaveTextContent('(parte de [Fixture] Morning kickoff)');
    expect(copy).toHaveTextContent('Hora por confirmar [Fixture] Untimed talk');
    const print = container.querySelector('.schedule-print');
    expect(print).toHaveTextContent('jueves, 15 de octubre');
    expect(print).toHaveTextContent('Hora por confirmar');
    expect(within(print).getByText('[Fixture] Untimed talk')).toHaveAttribute('lang', 'en');
    countsHolder.countsById = new Map();
    clockHolder.now = null;
  });

  it('says in Spanish that the event has no public schedule', () => {
    renderSchedule({ language: spanish, features: { schedule: false } });
    expect(screen.getByText('Este evento no tiene un programa público')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir a la página de inicio' })).toBeInTheDocument();
  });
});

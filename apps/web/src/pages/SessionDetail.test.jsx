// SessionDetail — one published session at /schedule/:sessionId (issue #16).
// No Firebase, no network; context providers only, same pattern
// as Schedule.test.jsx.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { getRouteTitlePart, resetRouteTitleForTest } from '../lib/useDocumentTitle.js';
import EventConfigContext from '../contexts/EventConfigContext.jsx';
import ContentContext from '../contexts/ContentContext.jsx';
import AuthContext from '../contexts/AuthContext.jsx';
import ProfileContext from '../contexts/ProfileContext.jsx';
import { ToastProvider } from '../contexts/ToastContext.jsx';
import SessionDetail from './SessionDetail.jsx';

// session_materials_public (issue #23) — mocked the same way bookmarksSource
// would be, keeping this file Firebase-free. Default: no rows.
const subscribeSessionMaterialsMock = vi.fn((sessionId, onNext) => {
  onNext([]);
  return () => {};
});
vi.mock('../lib/materialsSource.js', () => ({
  subscribeSessionMaterials: (...args) => subscribeSessionMaterialsMock(...args),
  fetchSessionMaterialUrl: vi.fn(),
}));

// During the 2099 fixture day. A test that moves this past the day end
// checks that the open page reads the event clock.
const clockHolder = { now: new Date('2099-10-15T16:00:00Z') };
vi.mock('../hooks/useEventClock.js', () => ({
  useEventClock: () => clockHolder.now,
}));

beforeEach(() => {
  clockHolder.now = new Date('2099-10-15T16:00:00Z');
  subscribeSessionMaterialsMock.mockReset().mockImplementation((sessionId, onNext) => {
    onNext([]);
    return () => {};
  });
});

const fixtureConfig = {
  name: '[Fixture] Lakeshore Docs Camp',
  timezone: 'America/Chicago',
  days: [{ id: 'fx-day-1', label: 'Day one', date: '2099-10-15' }],
};

const fixtureSessions = [
  {
    id: 'fx-early',
    dayId: 'fx-day-1',
    startTime: '09:05',
    endTime: '09:45',
    title: '[Fixture] Morning kickoff',
    description: '[Fixture] What the day covers.',
    location: 'Main hall',
    type: 'keynote',
    speakerIds: [],
    visible: true,
  },
  {
    id: 'fx-recorded',
    dayId: 'fx-day-1',
    startTime: '10:00',
    endTime: '10:45',
    title: '[Fixture] Recorded panel',
    type: 'panel',
    speakerIds: [],
    recordingUrl: 'https://video.example.org/watch?v=fx-recorded',
    visible: true,
  },
  {
    id: 'fx-hidden',
    dayId: 'fx-day-1',
    startTime: '11:00',
    endTime: '11:30',
    title: '[Fixture] Unpublished session',
    type: 'panel',
    speakerIds: [],
    visible: false,
  },
];

function detailElement(
  sessionId,
  {
    eventConfig = fixtureConfig,
    features = { schedule: true },
    scheduleData = fixtureSessions,
    auth = { user: null },
    profile = { attendeeAccess: false },
    search = '',
    theme = {},
  } = {},
) {
  return (
    <MemoryRouter
      initialEntries={[`/schedule/${sessionId}${search}`]}
    >
      <EventConfigContext.Provider
        value={{ eventConfig, features, theme, badges: null, source: 'snapshot' }}
      >
        <AuthContext.Provider value={auth}>
          <ProfileContext.Provider value={{ status: auth.user ? 'ready' : 'signed-out', profileConfirmed: Boolean(auth.user), profileReady: Boolean(auth.user), ...profile }}>
            <ToastProvider>
              <ContentContext.Provider
                value={{
                  readSource: 'published',
                  siteContent: {},
                  scheduleData,
                  speakers: [],
                  organizationsData: [],
                  getBlock: () => null,
                }}
              >
                <Routes>
                  <Route path="/schedule/:sessionId" element={<SessionDetail />} />
                </Routes>
              </ContentContext.Provider>
            </ToastProvider>
          </ProfileContext.Provider>
        </AuthContext.Provider>
      </EventConfigContext.Provider>
    </MemoryRouter>
  );
}

function renderDetail(sessionId, options) {
  return render(detailElement(sessionId, options));
}

it('shares the session title and public route without the current query', async () => {
  const share = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { share });
  try {
    renderDetail('fx-early', { search: '?day=one' });
    fireEvent.click(screen.getByRole('button', { name: 'Share session' }));
    expect(share).toHaveBeenCalledWith({ title: fixtureSessions[0].title, url: 'http://localhost:3000/schedule/fx-early' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Share session' })).not.toHaveAttribute('aria-busy', 'true'));
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('SessionDetail', () => {
  it('names the room of a session with no location text', () => {
    renderDetail('fx-recorded', {
      eventConfig: { ...fixtureConfig, venue: { places: [{ id: 'river-room', name: 'River room' }] } },
      scheduleData: [{ ...fixtureSessions[1], placeId: 'river-room' }],
    });
    expect(screen.getByText('River room')).toBeInTheDocument();
  });

  it('offers the reader’s own time beside the event’s (issue 1733)', () => {
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'Asia/Tokyo' });
    const { container, unmount } = renderDetail('fx-early');
    const shown = () => container.querySelector('header time').textContent;
    expect(shown()).toBe('9:05');
    fireEvent.click(screen.getByRole('radio', { name: /^Your time/ }));
    expect(shown()).toBe('11:05');
    unmount();
    zone.mockRestore();
    localStorage.clear();
  });

  it('renders the session title, time, location, and description', () => {
    renderDetail('fx-early');
    expect(
      screen.getByRole('heading', { level: 1, name: '[Fixture] Morning kickoff' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Main hall')).toBeInTheDocument();
    expect(screen.getByText('[Fixture] What the day covers.')).toBeInTheDocument();
    expect(screen.getByText('Day one')).toBeInTheDocument();
  });

  it('sets the title in the heading face on the type-scale step, and the time in the mono face', () => {
    // Design brief §2.1/§3.2: real typographic hierarchy carries the
    // structure, and a changing value (the time) reads in the mono face
    // with tabular figures — never a card, never a colored edge.
    const { container } = renderDetail('fx-early');
    const title = screen.getByRole('heading', { level: 1, name: '[Fixture] Morning kickoff' });
    expect(title).toHaveClass('font-heading', 'title-fits-words');
    // The size gives way to the longest word, "[Fixture]" (index.css).
    expect(title.style.getPropertyValue('--title-word-chars')).toBe('9');
    expect(title.parentElement).toHaveClass('[container-type:inline-size]');
    const time = container.querySelector('header time');
    expect(time.closest('.font-mono')).not.toBeNull();
  });

  it('404s (designed empty state) for an unknown session id', () => {
    renderDetail('no-such-session');
    expect(
      screen.getByRole('heading', { name: 'This session is not available' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the schedule' })).toHaveAttribute(
      'href',
      '/schedule',
    );
  });

  it('carries ?preview=1 into both "back to the schedule" links', () => {
    renderDetail('fx-early', { search: '?preview=1' });
    expect(
      screen.getByRole('link', { name: '← Back to the schedule' }),
    ).toHaveAttribute('href', '/schedule?preview=1');
  });

  it('carries ?preview=1 into the 404 state\'s "back to the schedule" link too', () => {
    renderDetail('no-such-session', { search: '?preview=1' });
    expect(screen.getByRole('link', { name: 'Back to the schedule' })).toHaveAttribute(
      'href',
      '/schedule?preview=1',
    );
  });

  it('404s for a hidden (visible:false) session — no ID enumeration', () => {
    renderDetail('fx-hidden');
    expect(
      screen.getByRole('heading', { name: 'This session is not available' }),
    ).toBeInTheDocument();
  });

  it('is hidden behind config/features.schedule even via direct navigation', () => {
    renderDetail('fx-early', { features: { schedule: false } });
    expect(
      screen.getByRole('heading', { name: 'This event doesn’t have a public schedule' }),
    ).toBeInTheDocument();
  });

  it('names the session in the tab, and names nothing when the schedule is switched off', () => {
    resetRouteTitleForTest();
    renderDetail('fx-early');
    expect(getRouteTitlePart()).toBe('[Fixture] Morning kickoff');
    cleanup();

    // With the feature off this route renders "not available"; a tab
    // naming a session over that page would advertise what the event has
    // turned off, which is the same reason the server refuses the route.
    resetRouteTitleForTest();
    renderDetail('fx-early', { features: { schedule: false } });
    expect(getRouteTitlePart()).toBeNull();
  });

  it('names nothing for a session that is not published', () => {
    resetRouteTitleForTest();
    renderDetail('fx-hidden');
    expect(getRouteTitlePart()).toBeNull();
  });

  it('renders no pill row when every relevant feature flag is off', () => {
    renderDetail('fx-early');
    expect(screen.queryByRole('button', { name: /bookmark/i })).toBeNull();
  });

  it('links the recording on a session that has one, with every feature flag off', () => {
    // The recording is a field on the session record, not a feature, so it
    // reaches the page even on a deployment that runs none of the optional
    // session features.
    renderDetail('fx-recorded');
    expect(
      screen.getByRole('link', { name: /^Watch the recording of \[Fixture\] Recorded panel\b/ }),
    ).toHaveAttribute('href', 'https://video.example.org/watch?v=fx-recorded');
  });

  it('says nothing about a recording on a session without one', () => {
    renderDetail('fx-early');
    expect(screen.queryByText(/recording/i)).toBeNull();
  });

  it('offers a signed-out visitor a browser save when features.sessionBookmarks is on', () => {
    renderDetail('fx-early', { features: { schedule: true, sessionBookmarks: true } });
    expect(screen.getByRole('button', { name: /^Bookmark$/i })).toHaveAttribute('aria-pressed', 'false');
  });

  it('takes live controls off a past day and keeps the recording', () => {
    renderDetail('fx-recorded', {
      eventConfig: {
        ...fixtureConfig,
        days: [{ id: 'fx-day-1', label: 'Day one', date: '2020-01-01' }],
      },
      features: {
        schedule: true,
        sessionBookmarks: true,
        sessionReactions: true,
        icsExport: true,
      },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
    });
    expect(screen.queryByRole('button', { name: /bookmark/i })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Sign in to save sessions' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).toBeNull();
    expect(screen.queryByRole('group', { name: /session reactions/i })).toBeNull();
    expect(
      screen.getByRole('link', { name: /^Watch the recording of \[Fixture\] Recorded panel\b/ }),
    ).toBeInTheDocument();
  });

  it('drops live controls when the open page clock passes the day end', () => {
    const options = {
      features: { schedule: true, sessionBookmarks: true, sessionReactions: true, icsExport: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
    };
    const view = renderDetail('fx-early', options);
    expect(screen.getByRole('group', { name: /session reactions/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to calendar' })).toBeInTheDocument();
    clockHolder.now = new Date('2099-10-16T06:00:00Z');
    view.rerender(detailElement('fx-early', options));
    expect(screen.getByRole('heading', { level: 1, name: '[Fixture] Morning kickoff' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /session reactions/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).toBeNull();
    expect(screen.queryByRole('button', { name: /bookmark/i })).toBeNull();
  });

  it('keeps live controls after the day’s end time while the session is still to come', () => {
    clockHolder.now = new Date('2099-10-15T22:01:00Z'); // 17:01 in Chicago
    renderDetail('fx-reception', {
      eventConfig: { ...fixtureConfig, days: [{ ...fixtureConfig.days[0], startTime: '09:00', endTime: '17:00' }] },
      scheduleData: [{ ...fixtureSessions[0], id: 'fx-reception', startTime: '17:30', endTime: '20:00' }],
      features: { schedule: true, sessionBookmarks: true, icsExport: true },
    });
    expect(screen.getByRole('button', { name: 'Bookmark' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to calendar' })).toBeInTheDocument();
  });

  it('puts the reactions on the session\u2019s own page, where a row never had them', () => {
    renderDetail('fx-early', {
      features: { schedule: true, sessionReactions: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
    });
    expect(screen.getByRole('group', { name: /session reactions/i })).toBeInTheDocument();
  });

  it.each([
    [{ preset: 'civic', sessionPage: 'save-first' }, true],
    // A site that picked its style before the choice existed keeps its page.
    [{ preset: 'sketchbook', scheduleLayout: 'cards' }, false],
    [{}, false],
  ])('with %o has Save in the head of the page: %s, and the reactions after the description', (theme, first) => {
    renderDetail('fx-early', {
      theme,
      features: { schedule: true, sessionBookmarks: true, sessionReactions: true, icsExport: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
    });
    const head = screen.getByRole('heading', { level: 1 }).closest('header');
    const save = screen.getByRole('button', { name: 'Bookmark' });
    const copy = screen.getByRole('button', { name: 'Copy session link' });
    expect(head.contains(save)).toBe(first);
    expect(head).toContainElement(copy);
    // The one boxed control in the row is the one that leads.
    expect(save.classList.contains('border-control')).toBe(first);
    expect(copy.classList.contains('border-control')).toBe(!first);
    expect(head).not.toContainElement(screen.getByRole('group', { name: /session reactions/i }));
  });

  it('renders no materials section when the session has no approved materials', () => {
    renderDetail('fx-early', { features: { schedule: true, sessionMaterials: true } });
    expect(screen.queryByRole('heading', { name: 'Materials' })).toBeNull();
  });

  it('lists approved materials from session_materials_public when features.sessionMaterials is on', () => {
    // Two hooks subscribe independently here (MaterialsLink's count and the
    // list itself), so this stubs every call, not just the first.
    subscribeSessionMaterialsMock.mockImplementation((sessionId, onNext) => {
      onNext([
        { id: 'm1', sessionId, type: 'link', filename: 'Opening slides', reviewStatus: 'approved' },
        { id: 'm2', sessionId, type: 'file', filename: 'handout.pdf', reviewStatus: 'approved' },
      ]);
      return () => {};
    });
    renderDetail('fx-early', { features: { schedule: true, sessionMaterials: true } });
    expect(screen.getByRole('heading', { name: 'Materials' })).toBeInTheDocument();
    // A link material says in its own name that it opens a tab (#253); a
    // file material downloads in place and says nothing.
    expect(screen.getByRole('button', { name: 'Opening slides (opens in a new tab)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'handout.pdf' })).toBeInTheDocument();
  });

  it('does not render the materials section when config/features.sessionMaterials is off, even with rows available', () => {
    subscribeSessionMaterialsMock.mockImplementationOnce((sessionId, onNext) => {
      onNext([{ id: 'm1', sessionId, type: 'link', filename: 'Slides', reviewStatus: 'approved' }]);
      return () => {};
    });
    renderDetail('fx-early', { features: { schedule: true, sessionMaterials: false } });
    expect(screen.queryByRole('heading', { name: 'Materials' })).toBeNull();
  });
});

// The footer stays back while the page can still grow (index.css reads the marks).
describe('the end of the page on a slow network', () => {
  const features = { schedule: true, sessionMaterials: true };
  const held = () => document.querySelector('[data-page-load]') !== null;
  let answer;

  beforeEach(() => {
    vi.useFakeTimers();
    subscribeSessionMaterialsMock.mockImplementation((sessionId, onNext) => {
      answer = () => act(() => onNext([{ id: 'm1', sessionId, type: 'link', filename: '[Fixture] Slides', reviewStatus: 'approved' }]));
      return () => {};
    });
  });
  afterEach(() => vi.useRealTimers());

  it('waits for the materials', () => {
    renderDetail('fx-early', { features });
    expect(held()).toBe(true);
    answer();
    expect(held()).toBe(false);
    expect(screen.getByRole('heading', { name: 'Materials' })).toBeVisible();
  });

  it('waits three seconds at most', () => {
    renderDetail('fx-early', { features });
    act(() => vi.advanceTimersByTime(2_999));
    expect(held()).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(held()).toBe(false);
  });

  it('does not wait when the event has no materials or reactions', () => {
    renderDetail('fx-early', { features: { schedule: true } });
    expect(held()).toBe(false);
  });

  it('shows the list at once to a reader who follows a link to it', () => {
    renderDetail('fx-early', { features, search: '#session-materials' });
    expect(document.querySelector('[data-page-load]')).not.toHaveAttribute('hidden');
  });
});

// SessionActions — which controls a session gets, and where.
//
// The set is different on the two surfaces, and that difference is the
// point of the component, so it is tested first and by name. No Firebase,
// no network: every source module is mocked.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import AuthContext from '../../contexts/AuthContext.jsx';
import ProfileContext from '../../contexts/ProfileContext.jsx';
import { ToastProvider } from '../../contexts/ToastContext.jsx';
import { englishLanguage, LanguageContext } from '../../contexts/PublicLanguageContext.jsx';
import SessionActions from './SessionActions.jsx';
import { getDeviceBookmarks } from '../../lib/deviceBookmarks.js';
import { removeDeviceBookmarks, setDeviceBookmarked } from '../../lib/deviceBookmarkChanges.js';
import { installBusyControlFigures } from '../../lib/busyControlFigures.js';
import { rememberSignedIn } from '../../lib/signedInHint.js';

const setSessionBookmarkedMock = vi.fn();
vi.mock('../../lib/bookmarksSource.js', () => ({
  setSessionBookmarked: (...args) => setSessionBookmarkedMock(...args),
}));

const subscribeSessionMaterialsMock = vi.fn((sessionId, onNext) => {
  onNext([]);
  return () => {};
});
vi.mock('../../lib/materialsSource.js', () => ({
  subscribeSessionMaterials: (...args) => subscribeSessionMaterialsMock(...args),
}));

const setSessionReactionMock = vi.fn();
vi.mock('../../lib/reactionsSource.js', () => ({
  REACTION_KINDS: ['👍', '❤️', '🎉', '💡', '👏'],
  setSessionReaction: (...args) => setSessionReactionMock(...args),
}));

const EMPTY_COUNTS = { '👍': 0, '❤️': 0, '🎉': 0, '💡': 0, '👏': 0 };
const useSessionReactionsMock = vi.fn(() => ({
  counts: EMPTY_COUNTS,
  myReaction: null,
  loading: false,
}));
vi.mock('../../hooks/useSessionReactions.js', () => ({
  useSessionReactions: (...args) => useSessionReactionsMock(...args),
}));

const downloadIcsMock = vi.fn();
vi.mock('../../utils/calendar.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, downloadIcs: (...args) => downloadIcsMock(...args) };
});

const fixtureConfig = {
  shortName: '[Fixture] LDC',
  timezone: 'America/Chicago',
  venue: { name: '[Fixture] Hall', city: 'Fixtureville' },
  days: [{ id: 'fx-day-1', label: 'Day one', date: '2026-10-15' }],
};

const fixtureSession = {
  id: 'fx-1',
  dayId: 'fx-day-1',
  startTime: '09:05',
  endTime: '09:45',
  title: '[Fixture] Morning kickoff',
  location: 'Main hall',
  type: 'keynote',
  speakerIds: [],
  visible: true,
};

const EVERY_FEATURE = {
  sessionBookmarks: true,
  sessionMaterials: true,
  sessionReactions: true,
  icsExport: true,
};

function actionsTree({
  surface = 'row',
  features = {},
  auth = { user: null },
  profile = { attendeeAccess: false },
  bookmarked = false,
  language = englishLanguage,
  backIssue = false,
  initialEntries = ['/schedule'],
  session = fixtureSession,
} = {}) {
  return (
    <MemoryRouter
      initialEntries={initialEntries}
    >
      <AuthContext.Provider value={auth}>
        <ProfileContext.Provider value={{ status: auth.user ? 'ready' : 'signed-out', profileConfirmed: Boolean(auth.user), profileReady: Boolean(auth.user), ...profile }}>
          <LanguageContext.Provider value={language}><ToastProvider>
            <SessionActions
              surface={surface}
              session={session}
              eventConfig={fixtureConfig}
              features={features}
              bookmarked={bookmarked}
              backIssue={backIssue}
            />
          </ToastProvider></LanguageContext.Provider>
        </ProfileContext.Provider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

function renderActions(props = {}) {
  const result = render(actionsTree(props));
  return {
    ...result,
    // Rerenders the SAME tree shape with new props so a test can simulate
    // the `bookmarked` prop changing underneath an already-mounted
    // BookmarkAction (a subscription update, an identity switch) without
    // unmounting it.
    rerenderActions: (nextProps) => result.rerender(actionsTree(nextProps)),
  };
}

const twoMaterials = (sessionId, onNext) => {
  onNext([
    { id: 'm1', sessionId, type: 'link', filename: 'Slides', reviewStatus: 'approved' },
    { id: 'm2', sessionId, type: 'file', filename: 'handout.pdf', reviewStatus: 'approved' },
  ]);
  return () => {};
};

beforeEach(() => {
  removeDeviceBookmarks(getDeviceBookmarks().ids);
  setSessionBookmarkedMock.mockReset();
  subscribeSessionMaterialsMock.mockReset().mockImplementation((sessionId, onNext) => {
    onNext([]);
    return () => {};
  });
  setSessionReactionMock.mockReset();
  downloadIcsMock.mockReset();
  useSessionReactionsMock.mockReset();
  useSessionReactionsMock.mockReturnValue({
    counts: EMPTY_COUNTS,
    myReaction: null,
    loading: false,
  });
});

describe('which controls each surface gets', () => {
  const approved = {
    auth: { user: { uid: 'u1' } },
    profile: { attendeeAccess: true },
    features: EVERY_FEATURE,
  };

  it('gives a row a bookmark, a materials link, one calendar control, and one way in', () => {
    subscribeSessionMaterialsMock.mockImplementation(twoMaterials);
    renderActions({ ...approved, surface: 'row' });
    expect(screen.getByRole('button', { name: /^bookmark$/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Materials (2)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to calendar' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Session details' })).toHaveAttribute(
      'href',
      '/schedule/fx-1',
    );
  });

  it('keeps reactions off the row entirely', () => {
    useSessionReactionsMock.mockReturnValue({
      counts: { ...EMPTY_COUNTS, '👍': 9 },
      myReaction: null,
      loading: false,
    });
    renderActions({ ...approved, surface: 'row' });
    expect(screen.queryByRole('group', { name: /session reactions/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /react with/i })).toBeNull();
  });

  it('gives the detail page the reactions, and no link back to itself', () => {
    subscribeSessionMaterialsMock.mockImplementation(twoMaterials);
    renderActions({ ...approved, surface: 'detail' });
    expect(screen.getByRole('group', { name: /session reactions/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Session details' })).toBeNull();
    // The materials list itself is on this page, so the count link is not.
    expect(screen.queryByRole('link', { name: /^Materials/ })).toBeNull();
  });

  it('renders no more than three separate targets on a row', () => {
    // The shelf this replaced could reach ten: five reaction chips, three
    // calendar buttons, a materials box, and a bookmark. Closed, a row now
    // carries the bookmark, the calendar disclosure, and the way in — plus
    // the materials count when a session has any.
    renderActions({ ...approved, surface: 'row' });
    const targets = [...screen.getByRole('link', { name: 'Session details' }).parentElement.children];
    expect(targets).toHaveLength(3);
  });

  it('renders nothing at all on a detail page whose every feature is off', () => {
    const { container } = renderActions({ surface: 'detail', features: {} });
    expect(container.querySelector('.session-actions')).toBeNull();
  });

  it('takes the live controls off a back issue and keeps the materials count', () => {
    subscribeSessionMaterialsMock.mockImplementation(twoMaterials);
    renderActions({ ...approved, surface: 'row', backIssue: true });
    expect(screen.queryByRole('button', { name: /bookmark/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Materials (2)' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Session details' })).toBeInTheDocument();
  });

  it('draws no bordered box around any control on a row', () => {
    // The shelf is the pattern that went; a class assertion is the only
    // thing that keeps it gone through the next restyle.
    subscribeSessionMaterialsMock.mockImplementation(twoMaterials);
    const { container } = renderActions({ ...approved, surface: 'row' });
    const classes = [...container.querySelectorAll('a, button')].flatMap((node) => [
      ...node.classList,
    ]);
    expect(classes).not.toContain('border-hairline');
    expect(classes).not.toContain('rounded-brand');
    expect(classes).not.toContain('rounded-full');
  });
});

describe('BookmarkAction', () => {
  it('lets a signed-out visitor save in this browser without a server write', () => {
    renderActions({ features: { sessionBookmarks: true }, auth: { user: null } });
    fireEvent.click(screen.getByRole('button', { name: /^Bookmark$/i }));
    expect(screen.getByRole('button', { name: /bookmarked/i })).toHaveAttribute('aria-pressed', 'true');
    expect(getDeviceBookmarks().ids).toEqual(['fx-1']);
    expect(setSessionBookmarkedMock).not.toHaveBeenCalled();
  });

  it('waits for a remembered session instead of offering the browser bookmark', () => {
    rememberSignedIn(true);
    try {
      renderActions({ features: { sessionBookmarks: true }, auth: { user: null, loading: true } });
      const checking = screen.getByRole('button', { name: 'Checking your saved sessions…' });
      expect(checking).toHaveAttribute('aria-busy', 'true');
      fireEvent.click(checking);
      expect(getDeviceBookmarks().ids).toEqual([]);
      expect(setSessionBookmarkedMock).not.toHaveBeenCalled();
    } finally {
      rememberSignedIn(false);
    }
  });

  it('keeps the browser bookmark for a visitor with no remembered session while auth loads', () => {
    renderActions({ features: { sessionBookmarks: true }, auth: { user: null, loading: true } });
    expect(screen.getByRole('button', { name: /^Bookmark$/i })).not.toHaveAttribute('aria-busy');
  });

  it('keeps an ineligible account’s saves in this browser without a server write', () => {
    renderActions({
      features: { sessionBookmarks: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: false },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Bookmark$/i }));
    expect(screen.getByRole('button', { name: /bookmarked/i })).toHaveAttribute('aria-pressed', 'true');
    expect(getDeviceBookmarks().ids).toEqual(['fx-1']);
    expect(setSessionBookmarkedMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/sign in/i)).toBeNull();
    expect(document.querySelector('[aria-disabled="true"]')).toBeNull();
  });

  it('keeps the sign-in fallback when browser storage refuses writes', () => {
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage blocked'); });
    try {
      removeDeviceBookmarks([]);
      renderActions({ features: { sessionBookmarks: true }, auth: { user: null } });
      expect(screen.getByRole('link', { name: 'Sign in to save sessions' })).toHaveAttribute('href', '/signin');
      expect(setSessionBookmarkedMock).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it('joins the one-figure queue with its own 1em glyph slot during a held write, keeping the label', async () => {
    vi.useFakeTimers();
    const uninstall = installBusyControlFigures(document.body);
    try {
      let finish;
      setSessionBookmarkedMock.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      renderActions({
        features: { sessionBookmarks: true },
        auth: { user: { uid: 'u1' } },
        profile: { attendeeAccess: true, profileReady: true, profileConfirmed: true, status: 'ready' },
        bookmarked: false,
      });
      fireEvent.click(screen.getByRole('button', { name: /^Bookmark$/i }));
      const button = screen.getByRole('button', { name: /^Bookmarked$/i });
      const glyph = button.querySelector('[data-held-glyph]');
      expect(button).toHaveAttribute('aria-busy', 'true');
      expect(button).toHaveAttribute('data-held-slot');
      expect(glyph).toHaveClass('w-[1em]');
      // Let the observer see the busy attribute before the clock moves.
      await act(() => Promise.resolve());
      await act(async () => { vi.advanceTimersByTime(999); });
      expect(button).not.toHaveAttribute('data-held-stage');
      await act(async () => { vi.advanceTimersByTime(1); });
      // heldFigure.css draws the ampersand over the star from this stage.
      expect(button).toHaveAttribute('data-held-stage', 'active');
      expect(glyph.textContent).toBe('★');
      expect(button).toHaveAccessibleName('Bookmarked');
      await act(async () => { finish({ bookmarked: true, count: 1 }); });
      expect(button).not.toHaveAttribute('aria-busy');
      expect(button).not.toHaveAttribute('data-held-stage');
    } finally {
      uninstall();
      vi.useRealTimers();
    }
  });

  it('keeps its glyph slot while the profile loads, so a long check still queues for the figure', () => {
    renderActions({
      features: { sessionBookmarks: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: false, status: 'pending-account', profileConfirmed: false, profileReady: false },
    });
    const checking = screen.getByRole('button', { name: 'Checking your saved sessions…' });
    expect(checking).toHaveAttribute('aria-busy', 'true');
    expect(checking).toHaveAttribute('data-held-slot');
    expect(checking.querySelector('[data-held-glyph]')).toHaveClass('w-[1em]');
    expect(checking.querySelector('[data-held-glyph]').textContent).toBe('\u00a0');
  });

  it('lets an approved attendee toggle the bookmark, optimistically', () => {
    setSessionBookmarkedMock.mockResolvedValue({ bookmarked: true, count: 1 });
    const attendee = {
      features: { sessionBookmarks: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
      bookmarked: false,
    };
    const { rerenderActions } = renderActions({ ...attendee,
      profile: { attendeeAccess: false, status: 'pending-account', profileConfirmed: false, profileReady: false } });
    const checking = screen.getByRole('button', { name: 'Checking your saved sessions…' });
    checking.focus();
    fireEvent.click(checking);
    expect(checking).toHaveAttribute('aria-busy', 'true');
    expect(checking).not.toHaveAttribute('aria-pressed');
    expect(setSessionBookmarkedMock).not.toHaveBeenCalled();
    expect(getDeviceBookmarks().ids).toEqual([]);
    rerenderActions(attendee);
    rerenderActions({ ...attendee, profile: { attendeeAccess: true, profileReady: true, profileConfirmed: false, status: 'ready' } });
    const button = screen.getByRole('button', { name: /bookmark/i });
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: /bookmarked/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(setSessionBookmarkedMock).toHaveBeenCalledWith({
      user: { uid: 'u1' },
      sessionId: 'fx-1',
      bookmarked: true,
    });
  });

  it.each([false, true])('keeps focus and the desired state during an account write (browser save: %s)', async (fromDevice) => {
    if (fromDevice) setDeviceBookmarked('fx-1', true);
    let settle;
    setSessionBookmarkedMock.mockReturnValue(
      new Promise((resolve) => {
        settle = () => resolve({ bookmarked: !fromDevice, count: fromDevice ? 0 : 1 });
      }),
    );
    renderActions({
      features: { sessionBookmarks: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
      bookmarked: false,
    });
    screen.getByRole('button', { name: /bookmark/i }).focus();
    fireEvent.click(screen.getByRole('button', { name: /bookmark/i }));
    // The word is already there: the label flipped optimistically.
    const label = fromDevice ? /^Bookmark$/i : /^Bookmarked$/i;
    const busy = screen.getByRole('button', { name: label });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveAttribute('aria-pressed', String(!fromDevice));
    expect(busy).toHaveFocus();
    await act(async () => {
      settle();
    });
    expect(screen.getByRole('button', { name: label })).not.toHaveAttribute('aria-busy');
    expect(screen.getByRole('button', { name: label })).toHaveFocus();
    expect(getDeviceBookmarks().ids).toEqual([]);
  });

  it('does not put a browser save back after a removal with no answer', async () => {
    setDeviceBookmarked('fx-1', true);
    setSessionBookmarkedMock.mockRejectedValue(Object.assign(
      new Error('The server did not confirm the bookmark. It may be saved. Your schedule shows what is stored.'),
      { code: 'unconfirmed' },
    ));
    renderActions({
      features: { sessionBookmarks: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
      bookmarked: false,
    });
    fireEvent.click(screen.getByRole('button', { name: /bookmark/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('It may be saved. Your schedule shows what is stored.');
    expect(getDeviceBookmarks().ids).toEqual([]);
  });

  it('reverts the optimistic toggle when the request fails', async () => {
    setSessionBookmarkedMock.mockRejectedValue(new Error('The bookmark could not be saved.'));
    renderActions({
      features: { sessionBookmarks: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
      bookmarked: false,
    });
    fireEvent.click(screen.getByRole('button', { name: /bookmark/i }));
    expect(await screen.findByRole('button', { name: /^Bookmark$/i })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('The bookmark could not be saved.');
  });

  it('drops the optimistic override once an external change updates the subscribed prop', async () => {
    setSessionBookmarkedMock.mockResolvedValue({ bookmarked: true, count: 1 });
    const attendee = {
      features: { sessionBookmarks: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
    };
    const { rerenderActions } = renderActions({ ...attendee, bookmarked: false });
    fireEvent.click(screen.getByRole('button', { name: /bookmark/i }));
    await screen.findByRole('button', { name: /bookmarked/i });

    // The subscription catches up and confirms the write.
    rerenderActions({ ...attendee, bookmarked: true });
    expect(await screen.findByRole('button', { name: /bookmarked/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Someone else unbookmarks it from elsewhere (another tab, an admin
    // action). Before the fix a stale `optimistic` masked every later
    // update, so the control stayed stuck on "Bookmarked" forever.
    rerenderActions({ ...attendee, bookmarked: false });
    const button = await screen.findByRole('button', { name: /^Bookmark$/i });
    expect(button).toHaveAttribute('aria-pressed', 'false');

    // A later click now sends the CORRECT desired state, not the inverse
    // of a stale optimistic value.
    setSessionBookmarkedMock.mockClear();
    fireEvent.click(button);
    expect(setSessionBookmarkedMock).toHaveBeenCalledWith({
      user: { uid: 'u1' },
      sessionId: 'fx-1',
      bookmarked: true,
    });
    await screen.findByRole('button', { name: /bookmarked/i });
  });

  it('resets the optimistic override when the signed-in identity changes', async () => {
    setSessionBookmarkedMock.mockResolvedValue({ bookmarked: true, count: 1 });
    const { rerenderActions } = renderActions({
      features: { sessionBookmarks: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
      bookmarked: false,
    });
    fireEvent.click(screen.getByRole('button', { name: /bookmark/i }));
    await screen.findByRole('button', { name: /bookmarked/i });

    rerenderActions({
      features: { sessionBookmarks: true },
      auth: { user: { uid: 'u2' } },
      profile: { attendeeAccess: true },
      bookmarked: false,
    });
    expect(await screen.findByRole('button', { name: /^Bookmark$/i })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });
});

describe('CalendarMenu', () => {
  it('is one closed disclosure until the reader opens it', () => {
    renderActions({ features: { icsExport: true } });
    const trigger = screen.getByRole('button', { name: 'Add to calendar' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: /^Google Calendar\b/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Outlook\b/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /\.ics/ })).toBeNull();
  });

  it('opens onto the three destinations, and only then', () => {
    renderActions({ features: { icsExport: true } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to calendar' }));
    expect(screen.getByRole('button', { name: 'Add to calendar' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('link', { name: /^Google Calendar\b/ })).toHaveAttribute(
      'href',
      expect.stringContaining('calendar.google.com'),
    );
    expect(screen.getByRole('link', { name: /^Outlook\b/ })).toHaveAttribute(
      'href',
      expect.stringContaining('outlook.live.com'),
    );
    expect(screen.getByRole('button', { name: 'Calendar file (.ics)' })).toBeInTheDocument();
  });

  it('downloads the file and closes itself', () => {
    renderActions({ features: { icsExport: true } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to calendar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Calendar file (.ics)' }));
    expect(downloadIcsMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Add to calendar' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('closes on Escape and gives focus back to the control that opened it', () => {
    renderActions({ features: { icsExport: true } });
    const trigger = screen.getByRole('button', { name: 'Add to calendar' });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('link', { name: /^Google Calendar\b/ }), { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('renders no control for a session whose time cannot be resolved', () => {
    renderActions({
      features: { icsExport: true },
      session: { ...fixtureSession, dayId: 'no-such-day' },
    });
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).toBeNull();
  });
});

describe('MaterialsLink', () => {
  it('says nothing when a session has no approved materials', () => {
    renderActions({ features: { sessionMaterials: true } });
    expect(screen.queryByText(/material/i)).toBeNull();
  });

  it('counts the live rows and goes to the list it counts', () => {
    subscribeSessionMaterialsMock.mockImplementation(twoMaterials);
    renderActions({ features: { sessionMaterials: true } });
    expect(screen.getByRole('link', { name: 'Materials (2)' })).toHaveAttribute(
      'href',
      '/schedule/fx-1#session-materials',
    );
  });

  it('carries the preview query string into the link', () => {
    subscribeSessionMaterialsMock.mockImplementation(twoMaterials);
    renderActions({
      features: { sessionMaterials: true },
      initialEntries: ['/schedule?preview=1'],
    });
    expect(screen.getByRole('link', { name: 'Materials (2)' })).toHaveAttribute(
      'href',
      '/schedule/fx-1?preview=1#session-materials',
    );
  });
});

describe('RecordingLink', () => {
  const recorded = {
    ...fixtureSession,
    recordingUrl: 'https://video.example.org/watch?v=fx1',
  };

  it('says nothing when a session has no recording', () => {
    renderActions({ surface: 'row' });
    expect(screen.queryByRole('link', { name: /recording/i })).toBeNull();
  });

  it('links a recorded session on the row', () => {
    renderActions({ surface: 'row', session: recorded });
    const link = screen.getByRole('link', { name: /^Watch the recording/ });
    expect(link).toHaveAttribute('href', 'https://video.example.org/watch?v=fx1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noreferrer'));
  });

  it('names the session in the link, so thirty rows are thirty distinct links', () => {
    // The visible words are the same on every row. A reader pulling up the
    // links on the page hears which session each one belongs to.
    renderActions({ surface: 'row', session: recorded });
    const link = screen.getByRole('link', { name: /^Watch the recording/ });
    // The name also carries the new-tab sentence every outbound link
    // carries (issue 236).
    expect(link).toHaveAccessibleName(
      'Watch the recording of [Fixture] Morning kickoff (opens in a new tab)',
    );
    // The title is heard, not seen: the visible words stay the same three
    // on every row, so the programme keeps its rhythm.
    expect(link.querySelector('.sr-only')).toHaveTextContent('of [Fixture] Morning kickoff');
  });

  it('links a recorded session on its detail page', () => {
    renderActions({ surface: 'detail', session: recorded });
    expect(screen.getByRole('link', { name: /^Watch the recording/ })).toBeInTheDocument();
  });

  it('keeps the recording on a back issue, where the recording is the point', () => {
    renderActions({ surface: 'row', session: recorded, backIssue: true });
    expect(screen.getByRole('link', { name: /^Watch the recording/ })).toBeInTheDocument();
  });

  it('renders nothing for an unsafe or blank stored link', () => {
    for (const recordingUrl of ['javascript:alert(1)', 'video.example.org/x', '   ', null]) {
      const { unmount } = render(
        actionsTree({ surface: 'detail', session: { ...fixtureSession, recordingUrl } }),
      );
      expect(screen.queryByRole('link', { name: /recording/i })).toBeNull();
      unmount();
    }
  });

  it('draws no bordered box around the recording link', () => {
    const { container } = renderActions({ surface: 'row', session: recorded });
    const link = container.querySelector('a[href^="https://video.example.org"]');
    expect([...link.classList]).not.toContain('rounded-full');
    expect([...link.classList]).not.toContain('border-hairline');
  });
});

describe('ReactionGroup, on the detail surface', () => {
  const onDetail = (props) => renderActions({ surface: 'detail', ...props });

  it('renders nothing for a signed-out visitor when every count is zero', () => {
    onDetail({ features: { sessionReactions: true }, auth: { user: null } });
    expect(screen.queryByRole('group', { name: /session reactions/i })).toBeNull();
  });

  it('shows read-only counts to a signed-out visitor when a session has reactions', () => {
    useSessionReactionsMock.mockReturnValue({
      counts: { ...EMPTY_COUNTS, '👍': 3 },
      myReaction: null,
      loading: false,
    });
    onDetail({ features: { sessionReactions: true }, auth: { user: null } });
    expect(screen.queryByRole('button', { name: /react with/i })).toBeNull();
    expect(screen.getByRole('group', { name: /session reactions/i })).toHaveTextContent('3');
  });

  it('shows read-only counts for a signed-in user without attendee access', () => {
    useSessionReactionsMock.mockReturnValue({
      counts: { ...EMPTY_COUNTS, '👍': 1 },
      myReaction: null,
      loading: false,
    });
    onDetail({
      features: { sessionReactions: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: false },
    });
    expect(screen.queryByRole('button', { name: /react with/i })).toBeNull();
  });

  it('lets an approved attendee pick a reaction, optimistically', () => {
    setSessionReactionMock.mockResolvedValue({ emoji: '👍', counts: { ...EMPTY_COUNTS, '👍': 1 } });
    onDetail({
      features: { sessionReactions: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
    });
    const button = screen.getByRole('button', { name: /react with 👍/i });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: /react with 👍/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(setSessionReactionMock).toHaveBeenCalledWith({
      user: { uid: 'u1' },
      sessionId: 'fx-1',
      emoji: '👍',
    });
  });

  it('shows an already-reacted user the right count, still selected, with no click in flight', () => {
    // Regression test for the optimistic-sentinel collision: `counts`
    // already includes this user's own reaction, so with no click in flight
    // the displayed count must NOT be decremented.
    useSessionReactionsMock.mockReturnValue({
      counts: { ...EMPTY_COUNTS, '👍': 1 },
      myReaction: '👍',
      loading: false,
    });
    onDetail({
      features: { sessionReactions: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
    });
    const button = screen.getByRole('button', { name: /react with 👍/i });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(button).toHaveAccessibleName('React with 👍, 1');
  });

  it('clears the reaction you already left: unselects at once, decrements exactly once', async () => {
    useSessionReactionsMock.mockReturnValue({
      counts: { ...EMPTY_COUNTS, '👍': 1 },
      myReaction: '👍',
      loading: false,
    });
    // Resolves only when told to, so the assertions below observe the
    // OPTIMISTIC state, not the post-confirmation one.
    let resolveRequest;
    setSessionReactionMock.mockReturnValue(
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
    );
    onDetail({
      features: { sessionReactions: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
    });
    fireEvent.click(screen.getByRole('button', { name: /react with 👍/i }));

    const cleared = screen.getByRole('button', { name: /^React with 👍$/i });
    expect(cleared).toHaveAttribute('aria-pressed', 'false');
    expect(cleared).toHaveAccessibleName('React with 👍');
    expect(setSessionReactionMock).toHaveBeenCalledWith({
      user: { uid: 'u1' },
      sessionId: 'fx-1',
      emoji: null,
    });

    resolveRequest({ emoji: null, counts: EMPTY_COUNTS });
    await screen.findByRole('button', { name: /^React with 👍$/i });
  });

  it('says a reaction with no answer may be saved and shows the stored state', async () => {
    setSessionReactionMock.mockRejectedValue(Object.assign(
      new Error('The server did not confirm the reaction. It may be saved. The session shows what is stored.'),
      { code: 'unconfirmed' },
    ));
    onDetail({
      features: { sessionReactions: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
    });
    fireEvent.click(screen.getByRole('button', { name: /react with 👍/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('It may be saved. The session shows what is stored.');
    expect(screen.getByRole('button', { name: /react with 👍/i })).toHaveAttribute('aria-pressed', 'false');
  });

  it.each([
    ['unconfirmed', 'Es posible que esté guardada.'],
    ['offline', 'No tienes conexión, así que no se envió nada.'],
    ['a-new-code', 'No se pudo guardar la reacción.'],
  ])('answers a %s reaction in Spanish', async (code, words) => {
    setSessionReactionMock.mockRejectedValue(Object.assign(new Error('English from the server.'), { code }));
    onDetail({
      features: { sessionReactions: true }, auth: { user: { uid: 'u1' } }, profile: { attendeeAccess: true },
      language: { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish },
    });
    fireEvent.click(screen.getByRole('button', { name: /👍/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
  });

  it('reverts the optimistic pick when the request fails', async () => {
    setSessionReactionMock.mockRejectedValue(new Error('The reaction could not be saved.'));
    onDetail({
      features: { sessionReactions: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
    });
    fireEvent.click(screen.getByRole('button', { name: /react with 👍/i }));
    expect(await screen.findByRole('button', { name: /react with 👍/i })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('The reaction could not be saved.');
  });

  it('resets the optimistic override when the signed-in identity changes', async () => {
    setSessionReactionMock.mockResolvedValue({ emoji: '👍', counts: { ...EMPTY_COUNTS, '👍': 1 } });
    const { rerenderActions } = renderActions({
      surface: 'detail',
      features: { sessionReactions: true },
      auth: { user: { uid: 'u1' } },
      profile: { attendeeAccess: true },
    });
    fireEvent.click(screen.getByRole('button', { name: /react with 👍/i }));
    await screen.findByRole('button', { name: /react with 👍.*1/i });

    rerenderActions({
      surface: 'detail',
      features: { sessionReactions: true },
      auth: { user: { uid: 'u2' } },
      profile: { attendeeAccess: true },
    });
    expect(await screen.findByRole('button', { name: /react with 👍$/i })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });
});

// #1007: after a ticket resource policy is published, the server answers 403
// access-updating or ticket-resource (functions/src/ticketing/resourceAccess.cjs).
describe('ticket access states', () => {
  const refusal = (code) => Object.assign(new Error('server words'), { code, status: 403 });
  const signedIn = (uid = 'u1') => ({ auth: { user: { uid } }, profile: { attendeeAccess: true } });

  it('states access updating beside the bookmark, keeps it usable, and clears on success', async () => {
    setSessionBookmarkedMock.mockRejectedValueOnce(refusal('access-updating'));
    renderActions({ features: { sessionBookmarks: true }, ...signedIn() });
    fireEvent.click(screen.getByRole('button', { name: /bookmark/i }));
    expect(await screen.findByText('Access updating. Try again in a few minutes.')).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('alert')).toBeNull();
    const button = screen.getByRole('button', { name: /^Bookmark$/i });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(button).not.toHaveAttribute('aria-disabled');

    setSessionBookmarkedMock.mockResolvedValueOnce({ bookmarked: true, count: 1 });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(screen.queryByText('Access updating. Try again in a few minutes.')).toBeNull();
  });

  it('keeps the same focused bookmark button when the refusal appears and goes', async () => {
    setSessionBookmarkedMock.mockRejectedValueOnce(refusal('ticket-resource'));
    renderActions({ features: { sessionBookmarks: true }, ...signedIn() });
    const button = screen.getByRole('button', { name: /bookmark/i });
    button.focus();
    fireEvent.click(button);
    await screen.findByText('Your ticket does not include this session.');
    expect(screen.getByRole('button', { name: /^Bookmark$/i })).toBe(button);
    expect(button).toHaveFocus();
    setSessionBookmarkedMock.mockResolvedValueOnce({ bookmarked: true, count: 1 });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(screen.queryByText('Your ticket does not include this session.')).toBeNull();
    expect(screen.getByRole('button', { name: /bookmark/i })).toBe(button);
    expect(button).toHaveFocus();
  });

  it('says the ticket does not include the session, and forgets it for another account', async () => {
    setSessionBookmarkedMock.mockRejectedValueOnce(refusal('ticket-resource'));
    const { rerenderActions } = renderActions({ features: { sessionBookmarks: true }, ...signedIn() });
    fireEvent.click(screen.getByRole('button', { name: /bookmark/i }));
    expect(await screen.findByText('Your ticket does not include this session.')).toBeInTheDocument();
    rerenderActions({ features: { sessionBookmarks: true }, ...signedIn('u2') });
    expect(screen.queryByText('Your ticket does not include this session.')).toBeNull();
  });

  it('states a reaction refusal under the reactions, not as a toast', async () => {
    setSessionReactionMock.mockRejectedValueOnce(refusal('ticket-resource'));
    renderActions({ surface: 'detail', features: { sessionReactions: true }, ...signedIn() });
    fireEvent.click(screen.getByRole('button', { name: /react with 👍/i }));
    expect(await screen.findByText('Your ticket does not include reactions to this session.')).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: /react with 👍/i })).toHaveAttribute('aria-pressed', 'false');
  });

  describe('a cancelled session', () => {
    const cancelled = { ...fixtureSession, cancelled: true };
    const draw = (props) => render(
      <MemoryRouter>
        <ToastProvider>
          <AuthContext.Provider value={{ user: { uid: 'u1' }, loading: false }}>
            <ProfileContext.Provider value={{ attendeeAccess: true, profileReady: true }}>
              <SessionActions session={cancelled} eventConfig={fixtureConfig} features={EVERY_FEATURE} {...props} />
            </ProfileContext.Provider>
          </AuthContext.Provider>
        </ToastProvider>
      </MemoryRouter>,
    );

    it('takes no new save, reaction or calendar entry, and still opens', () => {
      setSessionBookmarkedMock.mockClear();
      draw({ surface: 'detail' });
      expect(screen.queryByRole('group', { name: 'Session reactions' })).toBeNull();
      expect(screen.queryByText('Add to calendar')).toBeNull();
      const save = screen.getByRole('button', { name: 'Saving is closed' });
      expect(save).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(save);
      expect(setSessionBookmarkedMock).not.toHaveBeenCalled();
    });

    it('lets a reader who reacted earlier take the reaction back, and offers no other', async () => {
      useSessionReactionsMock.mockReturnValue({ counts: { ...EMPTY_COUNTS, '👍': 2, '🎉': 4 }, myReaction: '👍', loading: false });
      setSessionReactionMock.mockResolvedValue({ emoji: null, counts: EMPTY_COUNTS });
      draw({ surface: 'detail' });
      expect(screen.queryByRole('button', { name: /react with/i })).toBeNull();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove your reaction' })); });
      expect(setSessionReactionMock).toHaveBeenCalledTimes(1);
      expect(setSessionReactionMock).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'fx-1', emoji: null }));
    });

    it('waits for the reader’s own reaction, which adds a control', () => {
      const waiting = vi.fn();
      useSessionReactionsMock.mockReturnValue({ counts: EMPTY_COUNTS, myReaction: null, loading: false, mineLoading: true });
      draw({ surface: 'detail', onReactionsWaitingChange: waiting });
      expect(waiting).toHaveBeenLastCalledWith(true);
      cleanup();
      useSessionReactionsMock.mockReturnValue({ counts: EMPTY_COUNTS, myReaction: '👍', loading: false, mineLoading: false });
      draw({ surface: 'detail', onReactionsWaitingChange: waiting });
      expect(waiting).toHaveBeenLastCalledWith(false);
    });

    it('lets a reader who saved it earlier remove it, and keeps the control in place', async () => {
      setSessionBookmarkedMock.mockReset().mockResolvedValue({ bookmarked: false, count: 0 });
      draw({ bookmarked: true });
      const save = screen.getByRole('button', { name: 'Bookmarked' });
      await act(async () => { fireEvent.click(save); });
      expect(setSessionBookmarkedMock).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'fx-1', bookmarked: false }));
      expect(save).toBeInTheDocument();
      expect(save).toHaveAccessibleName('Saving is closed');
    });
  });
});

it.each([
  ['unconfirmed', false, 'El servidor no confirmó el cambio. Es posible que esté guardado.'],
  ['offline', false, 'No tienes conexión, así que no se envió nada.'],
  ['auth/network-request-failed', false, 'No tienes conexión, así que no se envió nada.'],
  ['session-cancelled', false, 'Esta sesión está cancelada, así que no se puede guardar.'],
  ['forbidden', false, 'Tu cuenta no tiene acceso de asistente.'],
  ['a-new-code', false, 'No se pudo guardar la sesión.'],
  ['a-new-code', true, 'No se pudo quitar la sesión guardada.'],
])('answers a %s bookmark change in Spanish (saved before: %s)', async (code, bookmarked, words) => {
  setSessionBookmarkedMock.mockRejectedValue(Object.assign(new Error('English from the server.'), { code }));
  renderActions({
    features: { sessionBookmarks: true }, auth: { user: { uid: 'u1' } }, profile: { attendeeAccess: true }, bookmarked,
    language: { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish },
  });
  fireEvent.click(screen.getByRole('button', { name: bookmarked ? 'Guardada' : 'Guardar' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(words);
  expect(screen.getByRole('alert')).not.toHaveTextContent('English');
});

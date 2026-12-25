// Attendee directory: the feature gate, the two query shapes, and the
// fail-soft states (issue #17).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { act, render, screen, within } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { onSnapshot } from 'firebase/firestore';

let features;
let badgesConfig;
let eventConfig;
let theme;
let profileValue;
let authValue;
const subscribeDirectoryMock = vi.fn();
const reportCustomBadgeMock = vi.fn();

vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features, badges: badgesConfig, eventConfig, theme }),
}));
vi.mock('../contexts/AuthContext.jsx', async () => {
  const { createContext } = await import('react');
  return { default: createContext(null) };
});
vi.mock('../lib/customBadgeReportSource.js', () => ({
  reportCustomBadge: (...args) => reportCustomBadgeMock(...args),
}));
vi.mock('../contexts/ProfileContext.jsx', () => ({
  useProfile: () => profileValue,
}));
vi.mock('../lib/profileSource.js', () => ({
  subscribeDirectory: (...args) => subscribeDirectoryMock(...args),
}));
// The page shell reads the cmsPages document for its layout and its slot
// sections (components/SystemPage.jsx). This route has no seeded page, which
// is exactly the "no document, default layout, no sections" case.
vi.mock('../contexts/ContentContext.jsx', () => ({
  useContent: () => ({ getPage: () => null, getSectionBlocks: () => [] }),
}));

// The feed has its own boundary tests (components/AttendeeFeed.test.jsx);
// this file covers the directory, which the feed leaves unchanged, and the
// failure the feed reports to the page's route result.
let feedFails = false;
let feedOpens = false;
vi.mock('../components/AttendeeFeed.jsx', async () => {
  const { useLayoutEffect } = await import('react');
  return {
    default: function AttendeeFeed({ onFailedChange, onOpenChange }) {
      const failed = feedFails;
      const open = feedOpens;
      useLayoutEffect(() => { onOpenChange(open); }, [onOpenChange, open]);
      useLayoutEffect(() => {
        if (!failed) return undefined;
        onFailedChange(true);
        return () => onFailedChange(false);
      }, [failed, onFailedChange]);
      return open ? <h2>The feed</h2> : null;
    },
  };
});

const { default: Attendees, visibleDirectorySnapshot } = await import('./Attendees.jsx');
const { default: AuthContext } = await import('../contexts/AuthContext.jsx');
const { default: DeferredPage } = await import('../components/DeferredPage.jsx');

function renderPage() {
  return render(
    <AuthContext.Provider value={authValue}>
      <MemoryRouter>
        <Attendees />
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

/** Push a directory result through the captured subscription. */
function pushProfiles(profiles) {
  const [, onNext] = subscribeDirectoryMock.mock.calls.at(-1);
  act(() => onNext(profiles));
}

beforeEach(() => {
  sessionStorage.clear();
  feedFails = false;
  feedOpens = false;
  theme = {};
  features = { attendeeDirectory: true, publicAttendeeProfiles: false, badges: false };
  badgesConfig = null;
  eventConfig = { legal: { conductEmail: null, supportEmail: null } };
  authValue = null;
  reportCustomBadgeMock.mockReset();
  profileValue = { status: 'ready', attendeeAccess: true, profile: null, needsProfileSetup: false };
  subscribeDirectoryMock.mockReset();
  subscribeDirectoryMock.mockReturnValue(() => {});
});

describe('Attendees', () => {
  it('gates the route behind config/features.attendeeDirectory, not just the nav link', () => {
    features.attendeeDirectory = false;
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Attendees' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'This event doesn’t have an attendee directory' }),
    ).toBeInTheDocument();
    expect(subscribeDirectoryMock).not.toHaveBeenCalled();
  });

  it('asks a signed-out visitor’s browser for public profiles only', () => {
    features.publicAttendeeProfiles = true;
    profileValue = { status: 'signed-out', attendeeAccess: false, profile: null, needsProfileSetup: false };
    renderPage();
    expect(subscribeDirectoryMock.mock.calls[0][0]).toEqual({ includeAttendeesOnly: false });
  });

  it('sends a signed-out visitor to sign-in when the event has no public profiles', () => {
    profileValue = { status: 'signed-out', attendeeAccess: false, profile: null, needsProfileSetup: false };
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Attendees' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Sign in to see who’s attending' }),
    ).toBeInTheDocument();
    expect(subscribeDirectoryMock).not.toHaveBeenCalled();
  });

  it('asks for the full directory once the viewer has attendee access', () => {
    renderPage();
    expect(subscribeDirectoryMock.mock.calls[0][0]).toEqual({ includeAttendeesOnly: true });
  });

  it('says why the list is short when the ticket does not open the full directory, until it does', () => {
    renderPage();
    const [, onNext] = subscribeDirectoryMock.mock.calls.at(-1);
    const words = /^Your ticket does not include the full directory, or your access is updating\. Only public profiles appear here\.$/;
    act(() => onNext([{ id: 'a', displayName: 'Ada Example' }], true));
    expect(screen.getByText(words)).toHaveAttribute('role', 'status');
    expect(screen.getByText('Ada Example')).toBeInTheDocument();
    act(() => onNext([], true));
    expect(screen.getByRole('heading', { name: 'No public profiles' })).toBeInTheDocument();
    act(() => onNext([{ id: 'a', displayName: 'Ada Example' }], false));
    expect(screen.queryByText(words)).not.toBeInTheDocument();
  });

  it('offers a retry when the public directory listener stalls after an empty cache snapshot', async () => {
    const { subscribeDirectory } = await vi.importActual('../lib/profileSource.js');
    profileValue = { ...profileValue, attendeeAccess: false };
    subscribeDirectoryMock.mockImplementation(subscribeDirectory);
    vi.useFakeTimers();
    try {
      const listeners = [];
      const emptyHeading = { name: 'No attendee profiles yet' };
      vi.mocked(onSnapshot).withImplementation((target, ...args) => {
        const stop = vi.fn();
        if (target.ref?.path === 'users_public') {
          const next = args.at(-2);
          listeners.push({ next, stop, options: args[0] });
          next({ docs: [], metadata: { fromCache: true } });
        }
        return stop;
      }, () => {
        renderPage();
        expect(listeners[0].options).toEqual({ includeMetadataChanges: true });
        expect(screen.queryByRole('heading', emptyHeading)).toBeNull();
        act(() => vi.advanceTimersByTime(60_000));
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(listeners).toHaveLength(2);
        expect(listeners[0].stop).toHaveBeenCalledOnce();
        expect(screen.queryByRole('heading', emptyHeading)).toBeNull();
        act(() => listeners[1].next({ docs: [], metadata: { fromCache: false } }));
        expect(screen.getByRole('heading', emptyHeading)).toBeVisible();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells a pending attendee what they are seeing and why', () => {
    profileValue = { status: 'ready', attendeeAccess: false, profile: null, needsProfileSetup: false };
    renderPage();
    expect(screen.getByText(/full directory opens up once your registration is approved/i))
      .toBeInTheDocument();
  });

  it('renders each card’s photo, and a lettered avatar for a profile without one', () => {
    renderPage();
    pushProfiles([
      { id: 'u1', displayName: 'Amara Diallo', photoPath: 'profile-photos/u1/photo.png' },
      { id: 'u2', displayName: 'Zeke Alvarez' },
    ]);
    // The lettered avatar, not the "Z" letter head above the group — the
    // index now has both, and they are different devices.
    const avatars = screen.getByRole('article').querySelectorAll('.attendee-index__entry span');
    expect([...avatars].some((node) => node.textContent === 'Z')).toBe(true);
    const images = screen.getByRole('article').querySelectorAll('img');
    expect(images).toHaveLength(1);
    expect(images[0].getAttribute('src')).toContain(
      encodeURIComponent('profile-photos/u1/photo.png'),
    );
  });

  it('renders profile cards linked to the individual profile page, sorted by name', () => {
    renderPage();
    pushProfiles([
      { id: 'u2', displayName: 'Zeke Alvarez', jobTitle: 'Editor', organization: 'The Weekly' },
      { id: 'u1', displayName: 'Amara Diallo', speakerId: 'spk-1' },
      // No display name yet: an unfinished profile is not a directory card.
      { id: 'u3', displayName: '' },
    ]);
    // Scope to the directory itself: ProfileSidebar renders its own links.
    const links = within(screen.getByRole('article')).getAllByRole('link');
    const names = links.map((link) => link.textContent);
    expect(names).toEqual(['Amara Diallo', 'Zeke Alvarez']);
    expect(screen.getByRole('link', { name: 'Amara Diallo' })).toHaveAttribute(
      'href',
      '/attendees/u1',
    );
    expect(screen.getByText('Speaker')).toBeInTheDocument();
    expect(screen.getByText('Editor · The Weekly')).toBeInTheDocument();
  });

  it('shows a loading state until a snapshot arrives, and the empty state only for a real empty result', () => {
    renderPage();
    // No snapshot yet: "nobody signed up" would be a lie at this point.
    expect(screen.getByText('Loading the attendee directory…', { selector: '.loading-status__label' }))
      .toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'No attendee profiles yet' })).toBeNull();

    pushProfiles([]);
    expect(screen.getByRole('heading', { name: 'No attendee profiles yet' })).toBeInTheDocument();
    expect(screen.queryByText('Loading the attendee directory…', { selector: '.loading-status__label' })).toBeNull();
  });

  it('renders a profile whose fields are the wrong type instead of crashing the directory', () => {
    renderPage();
    pushProfiles([
      { id: 'u1', displayName: 'Amara Diallo', pronouns: { a: 1 }, jobTitle: ['Editor'] },
    ]);
    expect(screen.getByRole('link', { name: 'Amara Diallo' })).toBeInTheDocument();
  });

  it('renders badge labels resolved from live config, dropping ids no longer configured', () => {
    features.badges = true;
    badgesConfig = {
      categories: [{ id: 'craft', label: 'Craft', maxPicks: 2, badges: [{ id: 'writer', label: 'Writer' }] }],
    };
    renderPage();
    pushProfiles([
      { id: 'u1', displayName: 'Amara Diallo', badges: ['writer', 'left-over-id'] },
    ]);
    expect(screen.getByText('Writer')).toBeInTheDocument();
    expect(screen.queryByText('left-over-id')).toBeNull();
  });

  it('renders no badges section when config/features.badges is off', () => {
    features.badges = false;
    badgesConfig = {
      categories: [{ id: 'craft', label: 'Craft', maxPicks: 2, badges: [{ id: 'writer', label: 'Writer' }] }],
    };
    renderPage();
    pushProfiles([{ id: 'u1', displayName: 'Amara Diallo', badges: ['writer'] }]);
    expect(screen.queryByText('Writer')).toBeNull();
  });

  it('renders only custom badges allowed by live config when their feature is on', () => {
    features.customBadges = true;
    badgesConfig = { customBadgeBlockList: ['crypto'] };
    renderPage();
    pushProfiles([
      {
        id: 'u1',
        displayName: 'Amara Diallo',
        customBadges: ['News nerd', 'Crypto fan', 'Speaker'],
      },
    ]);

    expect(screen.getByText('News nerd')).toBeInTheDocument();
    expect(screen.queryByText('Crypto fan')).toBeNull();
    expect(screen.queryByText('Speaker')).toBeNull();
  });

  describe('custom badge reports (issue 1534)', () => {
    const reporter = { uid: 'viewer-1', getIdToken: async () => 'token' };
    const entries = [
      { id: 'u1', displayName: 'Amara Diallo', profileVisibility: 'public', customBadges: ['News nerd'] },
      { id: 'u2', displayName: 'Bo Reyes', profileVisibility: 'private', customBadges: ['Night owl'] },
      { id: 'viewer-1', displayName: 'Cy Park', profileVisibility: 'attendees_only', customBadges: ['Early bird'] },
    ];

    function signedIn() {
      authValue = { user: reporter };
      profileValue = { ...profileValue, uid: 'viewer-1' };
    }

    it('offers Report only on another attendee’s entry where a report is stored, with the report address', () => {
      features.customBadges = true;
      eventConfig = { legal: { conductEmail: 'conduct@example.org', supportEmail: 'help@example.org' } };
      signedIn();
      renderPage();
      pushProfiles(entries);
      expect(screen.getByRole('button', { name: 'Report Amara Diallo’s badge “News nerd”' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Report Bo Reyes’s badge “Night owl”' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Report Cy Park’s badge “Early bird”' })).toBeNull();
      expect(screen.getByText(/To report a custom badge, use Report next to it where shown, or write to/)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'conduct@example.org' })).toHaveAttribute('href', 'mailto:conduct@example.org');
    });

    it('shows a signed-out visitor no Report control, only the address', () => {
      features.customBadges = true;
      features.publicAttendeeProfiles = true;
      eventConfig = { legal: { conductEmail: null, supportEmail: 'help@example.org' } };
      profileValue = { ...profileValue, status: 'signed-out', attendeeAccess: false };
      renderPage();
      pushProfiles(entries.slice(0, 1));
      expect(screen.queryByRole('button', { name: /^Report .*badge/ })).toBeNull();
      expect(screen.getByText(/To report a custom badge, write to/)).toBeInTheDocument();
    });

    it('clears an open badge report when the directory viewer changes accounts', () => {
      features.customBadges = true;
      signedIn();
      const page = (user) => (
        <AuthContext.Provider value={{ user }}>
          <MemoryRouter><Attendees /></MemoryRouter>
        </AuthContext.Provider>
      );
      const { rerender } = render(page(reporter));
      pushProfiles(entries);
      const trigger = screen.getByRole('button', { name: 'Report Amara Diallo’s badge “News nerd”' });
      fireEvent.click(trigger);
      expect(trigger).toHaveAttribute('aria-expanded', 'true');

      profileValue = { ...profileValue, uid: 'viewer-2' };
      rerender(page({ ...reporter, uid: 'viewer-2' }));
      pushProfiles(entries);
      expect(screen.getByRole('button', { name: 'Report Amara Diallo’s badge “News nerd”' }))
        .toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('button', { name: 'Send report' })).toBeNull();
    });

    it('sends the attendee and label from the directory, and returns focus to the trigger on Escape', async () => {
      features.customBadges = true;
      signedIn();
      reportCustomBadgeMock.mockResolvedValue({ ok: true });
      renderPage();
      pushProfiles(entries);
      const trigger = screen.getByRole('button', { name: 'Report Amara Diallo’s badge “News nerd”' });
      fireEvent.click(trigger);
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('group', { name: 'Report about Amara Diallo' })).toContainElement(screen.getByRole('button', { name: 'Send report' }));
      fireEvent.keyDown(screen.getByRole('button', { name: 'Send report' }), { key: 'Escape' });
      await waitFor(() => expect(trigger).toHaveFocus());
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
      expect(await screen.findByText(/Report sent for “News nerd”\./)).toHaveFocus();
      expect(reportCustomBadgeMock).toHaveBeenCalledWith({ user: reporter, uid: 'u1', badge: 'News nerd' });
    });

    it('keeps the open report on screen when a trigger is pressed mid-send, so a failure is still shown', async () => {
      features.customBadges = true;
      signedIn();
      let answer;
      reportCustomBadgeMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      renderPage();
      pushProfiles([{ ...entries[0], customBadges: ['News nerd', 'Night owl'] }]);
      const trigger = screen.getByRole('button', { name: 'Report Amara Diallo’s badge “News nerd”' });
      const other = screen.getByRole('button', { name: 'Report Amara Diallo’s badge “Night owl”' });
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
      expect(other).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(trigger);
      fireEvent.click(other);
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      expect(other).toHaveAttribute('aria-expanded', 'false');
      await act(async () => answer({ ok: false, error: 'Too many reports. Try again later.' }));
      expect(screen.getByRole('alert')).toHaveTextContent('Too many reports. Try again later.');
    });

    it('frees the other Report controls when the open report’s badge is removed live', () => {
      features.customBadges = true;
      signedIn();
      renderPage();
      pushProfiles([{ ...entries[0], customBadges: ['News nerd', 'Night owl'] }]);
      fireEvent.click(screen.getByRole('button', { name: 'Report Amara Diallo’s badge “News nerd”' }));
      pushProfiles([{ ...entries[0], customBadges: ['Night owl'] }]);
      expect(screen.queryByRole('button', { name: 'Send report' })).toBeNull();
      const other = screen.getByRole('button', { name: 'Report Amara Diallo’s badge “Night owl”' });
      expect(other).not.toHaveAttribute('aria-disabled');
      fireEvent.click(other);
      expect(other).toHaveAttribute('aria-expanded', 'true');
      pushProfiles([{ ...entries[0], customBadges: ['News nerd', 'Night owl'] }]);
      expect(screen.getByRole('button', { name: 'Report Amara Diallo’s badge “News nerd”' })).toHaveAttribute('aria-expanded', 'false');
    });
  });

  it('does not render custom badges unless their feature is exactly true', () => {
    features.customBadges = 'true';
    renderPage();
    pushProfiles([
      { id: 'u1', displayName: 'Amara Diallo', customBadges: ['News nerd'] },
    ]);
    expect(screen.queryByText('News nerd')).toBeNull();
  });

  it('adds only allowed custom badges to the profile sidebar count when enabled', () => {
    features.customBadges = true;
    badgesConfig = { customBadgeBlockList: ['crypto'] };
    profileValue = {
      status: 'ready',
      attendeeAccess: true,
      needsProfileSetup: false,
      profile: {
        displayName: 'Amara Diallo',
        badges: ['writer'],
        customBadges: ['News nerd', 'Crypto fan', 'Speaker'],
      },
    };

    renderPage();

    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  it('drops the full directory when attendee access is removed', () => {
    const view = renderPage();
    pushProfiles([
      { id: 'u1', displayName: 'Private Person' },
      { id: 'u2', displayName: 'Public Person' },
    ]);
    expect(screen.getByText('Private Person')).toBeInTheDocument();

    const previousOnNext = subscribeDirectoryMock.mock.calls.at(-1)[1];
    profileValue = { status: 'ready', attendeeAccess: false, profile: null, needsProfileSetup: false };
    view.rerender(
      <MemoryRouter>
        <Attendees />
      </MemoryRouter>,
    );

    expect(screen.queryByText('Private Person')).toBeNull();
    expect(screen.getByText('Loading the attendee directory…', { selector: '.loading-status__label' })).toBeInTheDocument();
    expect(subscribeDirectoryMock.mock.calls.at(-1)[0]).toEqual({ includeAttendeesOnly: false });

    act(() => previousOnNext([{ id: 'u1', displayName: 'Private Person' }]));
    expect(screen.queryByText('Private Person')).toBeNull();

    pushProfiles([{ id: 'u2', displayName: 'Public Person' }]);
    expect(screen.getByText('Public Person')).toBeInTheDocument();
    expect(screen.queryByText('Private Person')).toBeNull();
  });

  it('hides a stored directory when the access key changes before the effect', () => {
    const stored = {
      key: 'full',
      profiles: [{ id: 'u1', displayName: 'Private Person' }],
      failed: false,
    };
    expect(visibleDirectorySnapshot(stored, 'public')).toEqual({ profiles: null, failed: false });
    expect(visibleDirectorySnapshot(stored, 'closed')).toEqual({ profiles: null, failed: false });
    expect(visibleDirectorySnapshot(stored, 'full').profiles).toEqual(stored.profiles);
    expect(visibleDirectorySnapshot(
      { key: 'public', profiles: null, failed: true },
      'public',
    )).toEqual({ profiles: null, failed: true });
  });

  it('drops the full directory when a viewer with public profiles signs out', () => {
    features.publicAttendeeProfiles = true;
    const view = renderPage();
    pushProfiles([{ id: 'u1', displayName: 'Private Person' }]);

    profileValue = { status: 'signed-out', attendeeAccess: false, profile: null, needsProfileSetup: false };
    view.rerender(
      <MemoryRouter>
        <Attendees />
      </MemoryRouter>,
    );

    expect(screen.queryByText('Private Person')).toBeNull();
    expect(screen.getByText('Loading the attendee directory…', { selector: '.loading-status__label' })).toBeInTheDocument();
    expect(subscribeDirectoryMock.mock.calls.at(-1)[0]).toEqual({ includeAttendeesOnly: false });
  });

  it('keeps the count, wording and groups together while a live removal takes effect', () => {
    renderPage();
    const publicRow = { id: 'u2', displayName: 'Public Person' };
    pushProfiles([{ id: 'u1', displayName: 'Hidden Person' }, publicRow]);
    const input = screen.getByRole('searchbox', { name: 'Search the directory' });
    fireEvent.change(input, { target: { value: 'Hidden' } });
    expect(screen.getByText('1 attendee matches “Hidden”')).toBeVisible();

    const [, onNext] = subscribeDirectoryMock.mock.calls.at(-1);
    act(() => {
      flushSync(() => fireEvent.change(input, { target: { value: 'Person' } }));
      expect(input).toHaveValue('Person');
      expect(screen.getByText('1 attendee matches “Hidden”')).toBeVisible();
      expect(screen.getByRole('link', { name: 'Hidden Person' })).toBeVisible();

      flushSync(() => onNext([publicRow]));
      expect(screen.queryByRole('link', { name: 'Hidden Person' })).toBeNull();
      expect(screen.getByText('0 attendees match “Hidden”')).toBeVisible();
      expect(screen.getByText(/Nothing in the directory matches “Hidden”/)).toBeVisible();
    });
    expect(screen.getByText('1 attendee matches “Person”')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Public Person' })).toBeVisible();
  });

  it('hides a refused full directory during a deferred search until the public rows arrive (issue 1136)', () => {
    renderPage();
    const publicRow = { id: 'u2', displayName: 'Public Person' };
    pushProfiles([{ id: 'u1', displayName: 'Hidden Person' }, publicRow]);
    const input = screen.getByRole('searchbox', { name: 'Search the directory' });
    fireEvent.change(input, { target: { value: 'Hidden' } });
    expect(screen.getByRole('link', { name: 'Hidden Person' })).toBeVisible();

    const [, onNext] = subscribeDirectoryMock.mock.calls.at(-1);
    act(() => {
      flushSync(() => fireEvent.change(input, { target: { value: 'Person' } }));
      // The rules refuse the full directory while the new query is deferred.
      flushSync(() => onNext(null));
      expect(screen.queryByRole('link', { name: 'Hidden Person' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Public Person' })).toBeNull();
      expect(screen.getByText('Loading the attendee directory…', { selector: '.loading-status__label' }))
        .toBeInTheDocument();
    });
    expect(screen.queryByRole('link', { name: 'Hidden Person' })).toBeNull();

    pushProfiles([publicRow]);
    expect(screen.queryByRole('link', { name: 'Hidden Person' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Public Person' })).toBeVisible();
  });

  it('waits for a fresh snapshot when the directory is disabled and re-enabled', () => {
    const view = renderPage();
    pushProfiles([{ id: 'u1', displayName: 'Hidden Person' }]);
    expect(screen.getByRole('link', { name: 'Hidden Person' })).toBeVisible();
    const [, previousOnNext] = subscribeDirectoryMock.mock.calls.at(-1);
    const page = <MemoryRouter><Attendees /></MemoryRouter>;

    features = { ...features, attendeeDirectory: false };
    view.rerender(page);
    expect(screen.queryByRole('link', { name: 'Hidden Person' })).toBeNull();
    features = { ...features, attendeeDirectory: true };
    view.rerender(<MemoryRouter><Attendees /></MemoryRouter>);
    act(() => previousOnNext([{ id: 'u1', displayName: 'Hidden Person' }]));
    expect(screen.queryByRole('link', { name: 'Hidden Person' })).toBeNull();
    expect(screen.getByText('Loading the attendee directory…', { selector: '.loading-status__label' })).toBeVisible();
  });

  it('says the directory is unavailable when the listener fails, rather than showing it empty', () => {
    renderPage();
    const [, , onFail] = subscribeDirectoryMock.mock.calls[0];
    act(() => onFail(new Error('permission denied')));
    expect(
      screen.getByRole('heading', { name: 'The directory is unavailable right now' }),
    ).toBeInTheDocument();
  });

  // THE INDEX (this review): letter groups, because a reader here is
  // searching for a name rather than reading a list.
  describe('the letter index', () => {
    it('heads each letter group and counts the people under it', () => {
      renderPage();
      pushProfiles([
        { id: 'u1', displayName: 'Amara Diallo' },
        { id: 'u2', displayName: 'Ada Okonkwo' },
        { id: 'u3', displayName: 'Zeke Alvarez' },
      ]);
      const directory = within(screen.getByRole('article'));
      expect(directory.getByRole('heading', { level: 2, name: /^A/ })).toBeInTheDocument();
      expect(directory.getByRole('heading', { level: 2, name: /^Z/ })).toBeInTheDocument();
      expect(directory.getByText('2 people')).toBeInTheDocument();
      expect(directory.getByText('1 person')).toBeInTheDocument();
    });

    it('files a name this alphabet does not cover under # rather than under A', () => {
      // A group nobody can find is worse than a group with an odd name.
      renderPage();
      pushProfiles([
        { id: 'u1', displayName: '3Sixty Media' },
        { id: 'u2', displayName: 'Amara Diallo' },
      ]);
      const directory = within(screen.getByRole('article'));
      expect(directory.getByRole('heading', { level: 2, name: /^#/ })).toBeInTheDocument();
      expect(directory.getByText('3Sixty Media')).toBeInTheDocument();
    });

    it('files an accented first letter with its base letter, in one group', () => {
      // The sort puts Édouard between Eaa and Ezra, and Łucja between La and
      // Lz. A group per raw first character would cut E and L in two, with
      // two headings of one id.
      renderPage();
      pushProfiles([
        { id: 'u1', displayName: 'Eaa Jones' },
        { id: 'u2', displayName: 'Édouard Roy' },
        { id: 'u3', displayName: 'Ezra Klein' },
        { id: 'u4', displayName: 'La Monte' },
        { id: 'u5', displayName: 'Łucja Nowak' },
        { id: 'u6', displayName: 'Lz Park' },
      ]);
      const heads = [...screen.getByRole('article').querySelectorAll('h2')];
      expect(heads.map((h) => h.id)).toEqual(['attendee-letter-E', 'attendee-letter-L']);
    });

    it('groups follow the list’s own sort, never a second disagreeing rule', () => {
      renderPage();
      pushProfiles([
        { id: 'u3', displayName: 'Zeke Alvarez' },
        { id: 'u1', displayName: 'Amara Diallo' },
      ]);
      const heads = [...screen.getByRole('article').querySelectorAll('h2')].map((h) =>
        h.textContent.trim(),
      );
      expect(heads[0].startsWith('A')).toBe(true);
      expect(heads[1].startsWith('Z')).toBe(true);
    });
  });
});

describe('the route result with the attendee feed (PR 1874 review)', () => {
  function renderRoute() {
    return render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter>
          <DeferredPage component={Attendees} label="attendees" routeKey="/attendees" />
        </MemoryRouter>
      </AuthContext.Provider>,
    );
  }

  /** The directory answers after the 300 ms below which a route says nothing. */
  async function loadDirectory() {
    await waitFor(() => expect(subscribeDirectoryMock).toHaveBeenCalled());
    await act(() => new Promise((resolve) => { setTimeout(resolve, 350); }));
    pushProfiles([{ id: 'u1', displayName: 'Amara Diallo', badges: [] }]);
    await screen.findByText('Amara Diallo');
    await act(async () => {});
  }

  it('says it finished loading when the directory and the feed both load', async () => {
    renderRoute();
    await loadDirectory();
    await waitFor(() => expect(document.querySelector('[data-route-result]')).toHaveTextContent('Finished loading attendees.'));
  });

  it('does not say it finished loading when the feed failed', async () => {
    feedFails = true;
    renderRoute();
    await loadDirectory();
    await act(() => new Promise((resolve) => { setTimeout(resolve, 50); }));
    expect(document.querySelector('[data-route-result]')?.textContent ?? '').not.toMatch(/Finished loading/);
  });
});

describe('directory search and organization filter', () => {
  const PEOPLE = [
    { id: 'u1', displayName: 'Amara Diallo', organization: 'Acme News', jobTitle: 'Editor' },
    { id: 'u2', displayName: 'Zeke Alvarez', organization: 'Borealis Post', jobTitle: 'Reporter' },
    { id: 'u3', displayName: 'Ana Costa', organization: 'Acme News', jobTitle: 'Publisher' },
  ];

  it('the query narrows the index, and the letter groups follow the narrowed set', () => {
    renderPage();
    pushProfiles(PEOPLE);

    fireEvent.change(screen.getByLabelText('Search the directory'), { target: { value: 'acme' } });
    const index = document.querySelector('.attendee-index');
    const heads = index ? [...index.querySelectorAll('h2')] : [];
    expect(heads.map((head) => head.textContent)).toEqual(['A']);
    expect(screen.getByText('2 attendees match “acme”')).toBeInTheDocument();

    // Clearing restores the whole index.
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect([...document.querySelector('.attendee-index').querySelectorAll('h2')].map((head) => head.textContent)).toEqual(['A', 'Z']);
  });

  it('the organization filter narrows the index, and its clear control restores it', () => {
    renderPage();
    pushProfiles(PEOPLE);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Borealis Post (1)' }));
    expect([...document.querySelector('.attendee-index').querySelectorAll('h2')].map((head) => head.textContent)).toEqual(['Z']);
    expect(screen.queryByText('Ana Costa')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Clear organization filter' }));
    expect(screen.getByText('Ana Costa')).toBeInTheDocument();
  });

  it('restores the directory search and organization after going back or reloading', async () => {
    const routes = [
      { path: '/attendees', element: <Attendees /> },
      { path: '/attendees/:id', element: <h1>Attendee profile</h1> },
    ];
    const router = createMemoryRouter(routes, { initialEntries: ['/attendees'] });
    const view = render(<RouterProvider router={router} />);
    pushProfiles(PEOPLE);

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the directory' }), { target: { value: 'ana' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Acme News (2)' }));
    fireEvent.click(screen.getByRole('link', { name: 'Ana Costa' }));
    expect(await screen.findByRole('heading', { name: 'Attendee profile' })).toBeVisible();

    await act(() => router.navigate(-1));
    pushProfiles(PEOPLE);
    expect(screen.getByRole('searchbox', { name: 'Search the directory' })).toHaveValue('ana');
    expect(screen.getByRole('checkbox', { name: 'Acme News (2)' })).toBeChecked();
    const { pathname, search, hash } = router.state.location;
    expect(`${pathname}${search}${hash}`).toBe('/attendees');

    view.unmount();
    const freshRouter = createMemoryRouter(routes, { initialEntries: [pathname] });
    render(<RouterProvider router={freshRouter} />);
    pushProfiles(PEOPLE);
    expect(screen.getByRole('searchbox', { name: 'Search the directory' })).toHaveValue('ana');
    expect(screen.getByRole('checkbox', { name: 'Acme News (2)' })).toBeChecked();
    expect(screen.getByRole('link', { name: 'Ana Costa' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Amara Diallo' })).toBeNull();
  });

  it('does not show a prior account’s filters after sign-out or an account change', () => {
    features.publicAttendeeProfiles = true;
    profileValue.uid = 'first';
    const view = renderPage();
    pushProfiles(PEOPLE);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the directory' }), { target: { value: 'ana' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Acme News (2)' }));

    profileValue = { status: 'signed-out', uid: null, attendeeAccess: false };
    view.rerender(<MemoryRouter><Attendees /></MemoryRouter>);
    pushProfiles(PEOPLE);
    expect(screen.getByRole('searchbox', { name: 'Search the directory' })).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: 'Acme News (2)' })).not.toBeChecked();

    view.unmount();
    profileValue = { status: 'ready', uid: 'second', attendeeAccess: true };
    renderPage();
    pushProfiles(PEOPLE);
    expect(screen.getByRole('searchbox', { name: 'Search the directory' })).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: 'Acme News (2)' })).not.toBeChecked();
  });

  it('ignores a saved organization filter when that organization is gone', () => {
    const view = renderPage();
    pushProfiles(PEOPLE);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Acme News (2)' }));

    view.unmount();
    renderPage();
    pushProfiles([{ id: 'u2', displayName: 'Zeke Alvarez' }]);
    expect(screen.getByRole('link', { name: 'Zeke Alvarez' })).toBeVisible();
  });

  it('offers the organization filter from two organizations on, and forgets a saved one below that', () => {
    const view = renderPage();
    pushProfiles(PEOPLE);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Acme News (2)' }));

    view.unmount();
    renderPage();
    pushProfiles([PEOPLE[0], { id: 'u4', displayName: 'Zeke Alvarez' }]);
    expect(screen.queryByRole('group', { name: 'Organization' })).toBeNull();
    // The saved filter has no control to clear it, so it hides nobody.
    expect(screen.getByRole('link', { name: 'Zeke Alvarez' })).toBeVisible();
  });

  it('folds the organization filter behind one line on a phone where people come first, and names what is on', () => {
    theme = { attendeesPage: 'people-first' };
    renderPage();
    pushProfiles(PEOPLE);
    const line = screen.getByRole('button', { name: 'Organization: all' });
    const panel = document.getElementById(line.getAttribute('aria-controls'));
    expect(line).toHaveAttribute('aria-expanded', 'false');
    expect(panel).toHaveClass('max-sm:hidden');

    fireEvent.click(line);
    expect(line).toHaveAttribute('aria-expanded', 'true');
    expect(panel).not.toHaveClass('max-sm:hidden');
    fireEvent.click(within(panel).getByRole('checkbox', { name: 'Acme News (2)' }));
    expect(line).toHaveTextContent('Organization: Acme News');
  });

  it('leaves the organization filter open where the feed comes first', () => {
    renderPage();
    pushProfiles(PEOPLE);
    expect(screen.queryByRole('button', { name: /^Organization:/ })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Acme News (2)' })).toBeVisible();
  });

  it('an empty result states what was searched', () => {
    renderPage();
    pushProfiles(PEOPLE);

    fireEvent.change(screen.getByLabelText('Search the directory'), { target: { value: 'nobody' } });
    expect(screen.getByRole('heading', { name: 'No attendees match' })).toBeInTheDocument();
    expect(screen.getByText(/Nothing in the directory matches “nobody”/)).toBeInTheDocument();
  });
});

describe('what comes first (issue 2745)', () => {
  const PEOPLE = [{ id: 'u1', displayName: 'Amara Diallo' }];

  it.each([
    // A site from before the choice existed keeps its page.
    [{ preset: 'sketchbook' }, false],
    [{ attendeesPage: 'feed-first' }, false],
    [{ attendeesPage: 'people-first' }, true],
  ])('with %o the people come before the feed: %s', (saved, peopleFirst) => {
    theme = saved;
    feedOpens = true;
    renderPage();
    pushProfiles(PEOPLE);
    const feed = screen.getByRole('heading', { name: 'The feed' });
    const person = screen.getByRole('link', { name: 'Amara Diallo' });
    expect(Boolean(person.compareDocumentPosition(feed) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(peopleFirst);
    // Beside the people the feed is out of the directory's own column, with a way to it beside the title.
    expect(screen.getByRole('article').contains(feed)).toBe(!peopleFirst);
    const jump = screen.queryByRole('link', { name: 'Attendee feed' });
    if (peopleFirst) expect(jump).toHaveAttribute('href', '/#attendee-feed-title');
    else expect(jump).toBeNull();
  });

  it('has no link to a feed that this reader cannot read', () => {
    theme = { attendeesPage: 'people-first' };
    renderPage();
    pushProfiles(PEOPLE);
    expect(screen.queryByRole('link', { name: 'Attendee feed' })).toBeNull();
  });
});
